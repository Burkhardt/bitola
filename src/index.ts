import ts from "typescript";
export { version } from "./version.js";
export type Rule = "RAI024" | "RAI025" | "RAI026";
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
		if (
			ruleId !== "RAI026" &&
			new RegExp("^\\s*//\\s*bitola-ignore " + ruleId + " -- \\S").test(lines[a.line - 1] ?? "")
		) return;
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
				suggestion: ruleId === "RAI026"
					? "Use optimistic Master.flag tickets, recheck ownership and write in place."
					: ruleId === "RAI024"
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
				new Set(["id", "pit", "ticket"].filter((k) => n.initializer && has(n.initializer, k))),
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
