import ts from "./compiler.js";
import { dirname, resolve, join, relative } from "node:path";
import { existsSync } from "node:fs";
import { analyzeBoundFiles, analyzeProgram, analyzeFiles, type Analysis } from "./index.js";

type Input = { file: string; source: string };
function exportsOf(value: unknown): string[] {
	if (typeof value === "string") return [value];
	return value && typeof value === "object" ? Object.values(value).flatMap(exportsOf) : [];
}
function metadata(root: string) {
	const names: string[] = [];
	let library = false;
	for (const file of ["deno.json", "package.json"]) {
		const path = join(root, file);
		if (!existsSync(path)) continue;
		const { config } = ts.readConfigFile(path, ts.sys.readFile);
		if (!config) continue;
		library ||= config.bitola?.publicApi === true;
		for (const entry of exportsOf(config.exports)) {
			const dest = resolve(root, entry);
			names.push(dest, dest.replace(/\.js$/, ".ts").replace(/([/\\])dist([/\\])/, "$1src$2"));
		}
	}
	return { names, library };
}

export function checkProject(inputs: Input[]): Analysis & { fallback?: string } {
	if (!inputs.length) return analyzeFiles(inputs);
	const start = dirname(resolve(inputs[0].file));
	const tsconfig = ts.findConfigFile(start, ts.sys.fileExists);
	const deno = ts.findConfigFile(start, ts.sys.fileExists, "deno.json");
	const config = [tsconfig, deno].filter((f): f is string => !!f).sort((a,b) => b.length - a.length)[0];
	const manifest = config ?? ts.findConfigFile(start, ts.sys.fileExists, "package.json");
	const root = manifest ? dirname(manifest) : start;
	const api = metadata(root);
	const fallback = (reason?: string) => {
		const publicFiles = inputs.filter(i => api.library || api.names.includes(resolve(i.file))).map(i => i.file);
		return { ...analyzeFiles(inputs, { publicFiles }), fallback: reason };
	};
	if (!config && (!manifest || inputs.length < 2)) return fallback();
	if (inputs.some(i => relative(root, resolve(i.file)).startsWith(".."))) return fallback("Multiple project roots");
	const raw = config ? ts.readConfigFile(config, ts.sys.readFile) : { config: { files: [] }, error: undefined };
	if (raw.error) return fallback("Cannot parse project configuration");
	const parsed = ts.parseJsonConfigFileContent(raw.config, ts.sys, root);
	if (tsconfig && config === tsconfig && parsed.errors.some(e => e.code !== 18003)) return fallback("Unsupported TypeScript project options");
	const requested = inputs.map(i => resolve(i.file));
	const roots = new Set([...requested, ...parsed.fileNames]);
	if (inputs.length > 1) {
		for (const dir of ["src", "tests"]) {
			for (const f of ts.sys.readDirectory(join(root, dir), [".ts",".tsx",".js",".jsx",".mts",".cts"], ["node_modules","dist"])) roots.add(f);
		}
	}
	const options: ts.CompilerOptions = {
		noEmit: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
		...parsed.options, allowJs: true, allowImportingTsExtensions: true,
	};
	const program = ts.createProgram([...roots], options);
	const trees = requested.map(f => program.getSourceFile(f));
	if (trees.some(t => !t)) return fallback("Some inputs are outside the project");
	const references = program.getSourceFiles().filter(f => !f.isDeclarationFile && roots.has(f.fileName));
	const incomplete = deno && config === deno && references.some(t => ts.preProcessFile(t.text).importedFiles.some(i =>
		/^(npm:|jsr:|https?:)/.test(i.fileName) || Object.hasOwn(raw.config.imports ?? {}, i.fileName)));

	const scope = {
		publicFiles: api.library ? requested : api.names, references: inputs.length > 1 ? references : trees as ts.SourceFile[],
	};
	const result = !config || incomplete ? { ...analyzeBoundFiles(trees as ts.SourceFile[], program.getTypeChecker(), scope),
		fallback: incomplete ? "Deno import mappings or remote modules require a host-supplied program" : undefined }
		: analyzeProgram(program, program.getTypeChecker(), trees as ts.SourceFile[], scope);
	const original = new Map(inputs.map(i => [resolve(i.file), i.file]));
	for (const d of result.diagnostics) d.file = original.get(d.file) ?? d.file;
	return result;
}
