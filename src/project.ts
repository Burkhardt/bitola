import ts from "./compiler.js";

// Only bind sources supplied by the caller. Never read a tsconfig, resolve packages
// from disk or execute user code in an editor buffer.
function key(path: string) {
	const parts: string[] = [];
	for (const part of path.replaceAll("\\", "/").split("/")) {
		if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
		else if (part && part !== ".") parts.push(part);
	}
	return "/" + parts.join("/");
}

export function bind(trees: ts.SourceFile[]) {
	// Give relative roots enough virtual parent segments for leading ../ paths.
	const levels = trees.reduce((n, tree) => Math.max(n, tree.fileName.split(/[\\/]/).length), 1);
	const cwd = "/workspace".repeat(levels) + "/";
	const files = new Map<string, ts.SourceFile>();
	for (const tree of trees) {
		const name = tree.fileName;
		const path = key(name.startsWith("/") ? name : cwd + name);
		// Unnamed editor buffers still need a compiler-recognized extension.
		const file = /\.[cm]?[jt]sx?$/i.test(path) ? path : path + ".ts";
		if (files.has(file)) throw new Error("Duplicate source path " + name);
		files.set(file, tree);
	}
	const options: ts.CompilerOptions = {
		allowJs: true, noLib: true, types: [], target: ts.ScriptTarget.Latest,
		module: ts.ModuleKind.ESNext, moduleDetection: ts.ModuleDetectionKind.Force,
	};
	const host: ts.CompilerHost = {
		getSourceFile: file => files.get(key(file)),
		getDefaultLibFileName: () => "",
		writeFile: () => {},
		getCurrentDirectory: () => "/",
		getCanonicalFileName: name => name,
		useCaseSensitiveFileNames: () => true,
		getNewLine: () => "\n",
		fileExists: file => files.has(key(file)),
		readFile: file => files.get(key(file))?.text,
		resolveModuleNames: (names, from) => names.map(name => {
			if (!name.startsWith(".")) return undefined;
			const path = key(from.slice(0, from.lastIndexOf("/") + 1) + name);
			const stem = path.replace(/\.([cm]?)jsx?$/, ".$1ts");
			const resolvedFileName = [path, stem, stem + "x", path + ".ts", path + ".js", path + "/index.ts"]
				.find(candidate => files.has(candidate));
			return resolvedFileName ? { resolvedFileName } : undefined;
		}),
	};
	return ts.createProgram([...files.keys()], options, host).getTypeChecker();
}

export function declaration(checker: ts.TypeChecker, expression: ts.Expression) {
	let symbol = checker.getSymbolAtLocation(expression);
	if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
	return symbol?.valueDeclaration;
}
