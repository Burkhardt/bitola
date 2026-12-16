import ts from "typescript";
export { version } from "./version.js";
export type Rule = "RAI024" | "RAI025";
export interface Diagnostic {
	file: string;
	line: number;
	column: number;
	endLine: number;
	endColumn: number;
	ruleId: Rule;
	severity: "warning" | "error";
	message: string;
	suggestion: string;
}
export interface Finding {
	start: number;
	end: number;
	diagnostic: Diagnostic;
}
export function inspect(file: string, source: string): Finding[] {
	const tree = ts.createSourceFile(
		file,
		source,
		ts.ScriptTarget.Latest,
		true,
		file.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	);
	const results: Finding[] = [];
	const lines = source.split(/\r?\n/);
	function warn(node: ts.Node, ruleId: Rule, message: string) {
		const start = node.getStart(tree), end = node.getEnd();
		const a = tree.getLineAndCharacterOfPosition(start), b = tree.getLineAndCharacterOfPosition(end);
		if (new RegExp("^\\s*//\\s*bitola-ignore " + ruleId + " -- \\S").test(lines[a.line - 1] ?? "")) return;
		results.push({
			start,
			end,
			diagnostic: {
				file,
				line: a.line + 1,
				column: a.character + 1,
				endLine: b.line + 1,
				endColumn: b.character + 1,
				ruleId,
				severity: ruleId === "RAI024" ? "warning" : "error",
				message,
				suggestion: ruleId === "RAI024"
					? "Use lastro ItemTreePath or ImageTreeFile."
					: "Open the pit through cava-json Pit.",
			},
		});
	}
	const id = /^(?:(?:source|target)?item_?id|album8|imageName|videoName|itemName)$/i;
	function name(e: ts.Expression) {
		return ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : "";
	}
	let aliases = new Map<string, Set<string>>();
	function has(e: ts.Expression, kind: string): boolean {
		if (ts.isIdentifier(e) && aliases.get(e.text)?.has(kind)) return true;
		if (kind === "id" && id.test(name(e))) return true;
		if (kind === "pit" && (ts.isStringLiteralLike(e) || ts.isTemplateExpression(e))) {
			return /\.pit$/i.test(ts.isTemplateExpression(e) ? e.templateSpans.at(-1)!.literal.text : e.text);
		}
		if (ts.isCallExpression(e)) {
			if (kind === "pit" && ["join", "resolve"].includes(name(e.expression)) && e.arguments.length) {
				return has(e.arguments.at(-1)!, kind);
			}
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
				new Set(["id", "pit"].filter((k) => n.initializer && has(n.initializer, k))),
			);
		}
		if (ts.isCallExpression(n)) {
			const fn = name(n.expression),
				arg = n.arguments[0],
				obj = ts.isPropertyAccessExpression(n.expression) ? n.expression.expression : undefined;
			if (
				arg &&
				/^(readFile|readTextFile|writeFile|writeTextFile|appendFile|open|create|createReadStream|createWriteStream|truncate|parse)(Sync)?$/
					.test(fn) &&
				has(arg, "pit")
			) warn(n, "RAI025", "Direct .pit access");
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
		ts.forEachChild(n, visit);
	}
	visit(tree);
	return results;
}
