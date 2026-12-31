import { implicitDeletes } from "./implicit-delete.js";
import { hygiene } from "./hygiene.js";
import { workspace, type HygieneRule, type Scope } from "./workspace.js";
import { accessVisitor, providerSource, type AccessRule } from "./file-access.js";
import { Architecture, type DesignRule } from "./architecture.js";
import { bind } from "./project.js";
import ts from "./compiler.js";
import { type CraftRule, type Measurement, measure } from "./measurements.js";
export type { Measurement } from "./measurements.js";
export { version } from "./version.js";
type Guard = "RAI024" | "RAI026";
export type Rule = "RAI049" | HygieneRule | Guard | AccessRule | CraftRule | DesignRule | "RAI031";
export type Severity = "error" | "warning" | "recommendation";
export interface Analysis {
	mode: "text" | "typed";
	ok: boolean;
	diagnostics: Diagnostic[];
	measurements: Measurement[];
}
const rank = { recommendation: 0, warning: 1, error: 2 };
export function passes(diagnostics: Diagnostic[], threshold: Severity = "error"): boolean {
	return !diagnostics.some(d => rank[d.severity] >= rank[threshold]);
}
export interface Diagnostic {
	file: string;
	line: number;
	column: number;
	endLine: number;
	endColumn: number;
	ruleId: Rule;
	severity: Severity;
	message: string;
	suggestion: string;
}
export interface Finding {
	start: number;
	end: number;
	diagnostic: Diagnostic;
}
export function inspect(file: string, source: string): Finding[] {
	return inspectFiles([{ file, source }])[0].findings;
}

export function analyze(file: string, source: string): Analysis {
	return analyzeFiles([{ file, source }]);
}

type Input = { file: string; source: string };
export function analyzeFiles(inputs: Input[], scope: Scope = {}): Analysis {
	return summarize(inspectFiles(inputs, scope), "text");
}

export function analyzeProgram(program: ts.Program, checker = program.getTypeChecker(),
	trees = program.getSourceFiles().filter(f => !f.isDeclarationFile && !program.isSourceFileFromExternalLibrary(f)),
	scope: Scope = {}): Analysis {
	return summarize(run(trees, checker, scope, true), "typed");
}

export function analyzeBoundFiles(trees: ts.SourceFile[], checker: ts.TypeChecker, scope: Scope): Analysis {
	return summarize(run(trees, checker, scope, false), "text");
}

function summarize(results: ReturnType<typeof run>, mode: Analysis["mode"]): Analysis {
	const diagnostics = results.flatMap(r => r.findings.map(f => f.diagnostic));
	return { mode, ok: passes(diagnostics), diagnostics, measurements: results.flatMap(r => r.measurements) };
}

function inspectFiles(inputs: Input[], scope: Scope = {}) {
	const trees = inputs.map(({ file, source }) => ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
	const checker = bind(trees);
	const names = new Set(scope.publicFiles);
	const results = run(trees, checker, { ...scope, publicFiles: trees.filter((_,i) => names.has(inputs[i].file)).map(t => t.fileName) }, false);
	results.forEach((result, i) => {
		for (const f of result.findings) f.diagnostic.file = inputs[i].file;
	});
	return results;
}

function run(trees: ts.SourceFile[], checker: ts.TypeChecker, scope: Scope, typed: boolean) {
	const architecture = new Architecture(checker);
	const cross = workspace(trees, checker, scope);
	const results = trees.map(tree => collect(tree, architecture, checker, typed, cross));
	architecture.finish();
	return results;
}

function collect(tree: ts.SourceFile, architecture: Architecture, checker: ts.TypeChecker, typed: boolean,
	cross: ReturnType<typeof workspace>) {
	const file = tree.fileName, source = tree.text;
	const findings: Finding[] = [];
	const lines = source.split(/\r\n?|[\n\u2028\u2029]/);
	function report(start: number, end: number, ruleId: Rule, severity: Severity, message: string, suggestion: string) {
		const a = tree.getLineAndCharacterOfPosition(start), b = tree.getLineAndCharacterOfPosition(end);
		const separator = /^RAI0(?:0[12]|3[2-9]|4[0-8])$/.test(ruleId) ? "(?::|\\s+--)" : " --";
		const ignore = new RegExp("^\\s*//\\s*bitola-ignore " + ruleId + separator + "\\s+\\S");
		if (ruleId !== "RAI025" && ruleId !== "RAI026" && ruleId !== "RAI031" && ignore.test(lines[a.line - 1] ?? "")) return;
		findings.push({
			start, end,
			diagnostic: {
				file, line: a.line + 1, column: a.character + 1, endLine: b.line + 1, endColumn: b.character + 1,
				ruleId, severity, message, suggestion,
			},
		});
	}

	// TypeScript recovers a partial tree on invalid input. Read the parser's diagnostics
	// from that same tree, without a program, module resolution or semantic checks.
	const errors = (tree as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics;
	for (const error of errors) {
		const start = error.start ?? 0;
		report(start, start + (error.length ?? 0), "RAI031", "error",
			ts.flattenDiagnosticMessageText(error.messageText, "\n"), "Correct the syntax and check again.");
	}
	if (errors.length) return { findings, measurements: [] };

	const access = providerSource(file) ? undefined : accessVisitor(checker, (call, id, message, suggestion) =>
		report(call.getStart(tree), call.end, id, id === "RAI025" ? "error" : "recommendation", message, suggestion));
	const advise: import("./workspace.js").Report = (id, node, message, suggestion) =>
		report(node.getStart(tree), node.end, id, "recommendation", message, suggestion);
	implicitDeletes(tree, checker, node => report(node.getStart(tree), node.end, "RAI049", "error",
		"Implicit deletion in a Pit change", "Omit unchanged properties. Use deleteProperty or deletePropertyPath on the live item."));
	hygiene(tree, checker, advise);
	cross(tree, advise);
	guard(tree, typed ? checker : undefined, access, (node, ruleId, message) => {
		const suggestion = ruleId === "RAI026"
			? "Use optimistic Master.flag tickets, recheck ownership and write in place."
			: "Use lastro ItemTreePath or ImageTreeFile.";
		report(node.getStart(tree), node.end, ruleId, ruleId === "RAI024" ? "warning" : "error", message, suggestion);
	});
	const measurements = measure(tree, lines, (id, node, message, suggestion) => {
		const start = node.getStart(tree);
		const end = id === "RAI028" ? tree.getFirstToken()?.end ?? start : node.end;
		report(start, end, id, "recommendation", message, suggestion);
	}, architecture);
	return { findings, measurements };
}

function guard(tree: ts.SourceFile, checker: ts.TypeChecker | undefined, access: ((node: ts.Node) => void) | undefined, warn: (node: ts.Node, ruleId: Guard, message: string) => void) {
	const id = /^(?:(?:source|target)?item_?id|album8|imageName|videoName|itemName)$/i;
	function name(e: ts.Expression) {
		return ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : "";
	}
	let aliases = new Map<string, Set<string>>();
	function has(e: ts.Expression, kind: string): boolean {
		if (checker && kind === "id") {
			const type = checker.getTypeAtLocation(e);
			const parts = type.isUnion() ? type.types : [type];
			if (parts.some(t => t.aliasSymbol?.name === "ItemId" || t.getProperties().some(p =>
				p.name === "__itemId" || p.name.startsWith("__@itemIdBrand@")))) return true;
			if (parts.some(t => checker.isArrayType(t) || checker.isTupleType(t) ||
				(t.flags & ts.TypeFlags.Object && !t.isIntersection())) ) return false;
		}
		if (ts.isIdentifier(e) && aliases.get(e.text)?.has(kind)) return true;
		if (kind === "ticket") {
			if (ts.isStringLiteralLike(e) || ts.isTemplateExpression(e)) {
				const suffix = ts.isTemplateExpression(e) ? e.templateSpans.at(-1)!.literal.text : e.text;
				return /(?:\.pit|master\.flag|\.cava-claim|\.pit\.lock|\.flag\.lock)$/i.test(suffix);
			}
			if (/^(masterFlag|masterFlagFile|pitFile|pitPath|canonicalFile)$/i.test(name(e))) return true;
			if (
				ts.isPropertyAccessExpression(e) && e.expression.kind === ts.SyntaxKind.ThisKeyword &&
				/^(master|processFlag)$/.test(name(e))
			) return true;
			if (ts.isAwaitExpression(e) || ts.isParenthesizedExpression(e)) return has(e.expression, kind);
			if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
				return has(e.right, kind);
			}
			if (ts.isNewExpression(e) && /^(RaiFile|TextFile|PitFile)$/.test(name(e.expression))) {
				return !!e.arguments?.some((arg) =>
					has(arg, kind) ||
					ts.isPropertyAccessExpression(arg) && name(arg) === "filename" &&
						ts.isPropertyAccessExpression(arg.expression) && name(arg.expression) === "file" &&
						arg.expression.expression.kind === ts.SyntaxKind.ThisKeyword
				);
			}
			if (ts.isPropertyAccessExpression(e) && /^(fullName|path|fd|fullPath)$/i.test(name(e))) {
				return has(e.expression, kind);
			}
			if (ts.isCallExpression(e)) {
				const fn = name(e.expression);
				if (/^(join|resolve|open|openSync|create|createSync)$/.test(fn)) {
					return e.arguments.some((arg) => has(arg, kind));
				}
			}
		}
		if (kind === "id" && id.test(name(e))) return true;
		if (ts.isCallExpression(e)) {
			if (
				kind === "id" && ts.isPropertyAccessExpression(e.expression) &&
				["replace", "trim", "normalize"].includes(name(e.expression))
			) return has(e.expression.expression, kind);
		}
		return false;
	}
	function visit(n: ts.Node) {
		if (ts.isFunctionLike(n) || ts.isBlock(n)) {
			const outer = aliases;
			aliases = new Map(outer);
			if (ts.isFunctionLike(n)) { for (const p of n.parameters) aliases.delete(p.name.getText(tree)); }
			ts.forEachChild(n, visit);
			aliases = outer;
			return;
		}
		if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
			aliases.set(
				n.name.text,
				new Set(["id", "ticket"].filter((k) => n.initializer && has(n.initializer, k))),
			);
		}
		if (
			ts.isNewExpression(n) && /^(FileLock|Mutex|RaiFile|TextFile)$/.test(name(n.expression)) &&
			n.arguments?.some((a) => has(a, "ticket")) && (/^(FileLock|Mutex)$/.test(name(n.expression)) ||
				n.arguments.some((a) => {
					const suffix = ts.isBinaryExpression(a) ? a.right : a;
					return ts.isStringLiteralLike(suffix) && /\.cava-claim$/i.test(suffix.text);
				}))
		) {
			warn(n, "RAI026", "Auxiliary JsonPit claim or file lock");
		}
		if (ts.isCallExpression(n)) {
			const fn = name(n.expression),
				arg = n.arguments[0],
				obj = ts.isPropertyAccessExpression(n.expression) ? n.expression.expression : undefined;
			const protectedPath = (obj && has(obj, "ticket")) ||
				n.arguments.slice(0, 2).some((a) => has(a, "ticket"));
			const swaps = /^(rename|replaceFile|move)(Sync)?$/.test(fn);
			const locks = /^(flock|lock|tryLock|writeNewDurable)(Sync)?$/.test(fn);
			const mode = n.arguments[1];
			const exclusive = /^open(Sync)?$/.test(fn) && mode && (
				ts.isStringLiteralLike(mode) && /^(wx|ax|xw|xa)\+?$/.test(mode.text) ||
				ts.isObjectLiteralExpression(mode) && mode.properties.some((p) =>
						ts.isPropertyAssignment(p) &&
						p.name.getText(tree) === "createNew" && p.initializer.kind === ts.SyntaxKind.TrueKeyword
					)
			);
			// Lastro writeAllText stages and renames. Replicated files require writeInPlace.
			const staged = fn === "writeAllText" && obj && has(obj, "ticket");
			if (protectedPath && (swaps || locks || exclusive) || staged) {
				warn(n, "RAI026", "JsonPit file locking or staged replacement");
			}

			if (obj && arg) {
				const second = n.arguments[1];
				if (
					has(obj, "id") && ["slice", "substring", "substr"].includes(fn) &&
					((arg.getText(tree) === "0" && second &&
						(/^(8|10)$/.test(second.getText(tree)) || /^Math\.min\(\s*(8|10),/.test(second.getText(tree)))) ||
						/^(8|10)$/.test(arg.getText(tree)))
				) warn(n, "RAI024", "Hard-coded ItemTree prefix");
				if (
					has(obj, "id") && ["split", "lastIndexOf", "indexOf"].includes(fn) && ts.isStringLiteralLike(arg) &&
					["_", "."].includes(arg.text)
				) warn(n, "RAI024", "Manual ItemTree parsing");
				if (
					(["match", "matchAll", "search"].includes(fn) && has(obj, "id")) ||
					(["test", "exec"].includes(fn) && has(arg, "id"))
				) warn(n, "RAI024", "ItemTree regular expression");
			}
		}
		if (ts.isTemplateExpression(n)) {
			for (let i = 0; i < n.templateSpans.length - 1; i++) {
				const left = n.templateSpans[i], right = n.templateSpans[i + 1];
				if (
					left.literal.text === "_" &&
						(has(left.expression, "id") || /^show$/i.test(name(left.expression))) ||
					left.literal.text === "" && /^album8$/i.test(name(left.expression)) &&
						/^vnr$/i.test(name(right.expression))
				) {
					warn(n, "RAI024", "Manual ItemTree stem");
					break;
				}
			}
		}
		if (
			ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken &&
			ts.isStringLiteralLike(n.right) && n.right.text === "_" && has(n.left, "id")
		) warn(n.parent && ts.isBinaryExpression(n.parent) ? n.parent : n, "RAI024", "Manual ItemTree stem");
		access?.(n);
		ts.forEachChild(n, visit);
	}
	visit(tree);
}
