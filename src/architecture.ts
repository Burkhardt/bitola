import ts from "./compiler.js";
import { clusters } from "./clusters.js";
import { sequential } from "./loops.js";
import { declaration } from "./project.js";

export type DesignRule = "RAI032" | "RAI033" | "RAI034" | "RAI035" | "RAI036" | "RAI037" | "RAI038";
export type Advise = (id: DesignRule, node: ts.Node, message: string, suggestion: string) => void;

function command(expr: ts.Expression | undefined) {
	return expr && ts.isNewExpression(expr) && ts.isPropertyAccessExpression(expr.expression) &&
		ts.isIdentifier(expr.expression.expression) && expr.expression.expression.text === "Deno" &&
		expr.expression.name.text === "Command";
}

function shell(node: ts.Node) {
	const value = ts.isNewExpression(node) && command(node) ? node.arguments?.[0]
		: ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
			node.name.text === "cmd" ? node.initializer : undefined;
	return value && ts.isStringLiteralLike(value) && /^(?:bash|sh|zsh|cmd\.exe|powershell(?:\.exe)?)$/i
		.test(value.text.split(/[\\/]/).at(-1)!);
}

function blocking(expr: ts.Expression, checker: ts.TypeChecker) {
	if (!ts.isPropertyAccessExpression(expr)) return false;
	const receiver = expr.expression;
	if (ts.isIdentifier(receiver) && receiver.text === "Deno" && expr.name.text.endsWith("Sync")) return true;
	if (expr.name.text !== "outputSync") return false;
	if (command(receiver)) return true;
	const def = declaration(checker, receiver);
	return def && ts.isVariableDeclaration(def) && command(def.initializer);
}

function helper(expr: ts.Expression, checker: ts.TypeChecker) {
	const target = declaration(checker, expr);
	if (target && (ts.isVariableDeclaration(target) || ts.isPropertyAssignment(target) ||
		ts.isPropertyDeclaration(target))) return target.initializer;
	return target;
}

function isAsync(node: ts.Node) {
	return ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword);
}

// Index direct async callees and blocking sites together. Emit each site once,
// even if several async callers reach the same helper in another module.
export class Architecture {
	private readonly reached = new Set<ts.Node>();
	private readonly sites: { owner: ts.Node; call: ts.CallExpression; advise: Advise }[] = [];
	constructor(private readonly checker: ts.TypeChecker) {}

	private call(call: ts.CallExpression, advise: Advise) {
		const owner = ts.findAncestor(call.parent, ts.isFunctionLike);
		if (!owner) return;
		const expr = call.expression;
		if (isAsync(owner)) {
			if (ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr)) {
				const target = helper(expr, this.checker);
				if (target) this.reached.add(target);
			}
			this.reached.add(owner);
		}
		if (blocking(expr, this.checker)) this.sites.push({ owner, call, advise });
	}

	finish() {
		for (const { owner, call, advise } of this.sites) {
			if (this.reached.has(owner)) advise("RAI035", call,
				"Synchronous operation blocks the event loop " + (isAsync(owner) ? "in async code" : "in a directly called helper"),
				"Use the asynchronous counterpart.");
		}
	}

	visitor(tree: ts.SourceFile, advise: Advise) {
		for (const group of clusters(tree)) {
			const members = [...group.members].sort((a, b) => a.at.pos - b.at.pos);
			const names = [...group.names].sort().join(", ");
			advise("RAI033", members[0].at, "Shared state parameters (" + names + ") across " +
				members.map(m => m.name).join(", "), "Consider a class with private fields initialized once.");
		}
		return (node: ts.Node) => {
			if (shell(node)) advise("RAI032", node, "Shell interpreter wrapper",
				"Use direct Deno.Command argument arrays, Deno filesystem APIs or a typed remote worker.");
			if ((ts.isForStatement(node) || ts.isForOfStatement(node)) && sequential(node, this.checker)) {
				advise("RAI034", node, "Await inside a loop runs sequentially",
					"Check ordering, cloud timing and rate limits before considering bounded concurrency or Promise.all.");
			}
			if (ts.isCallExpression(node)) this.call(node, advise);
			if (ts.isCatchClause(node) && !node.block.statements.length &&
				!tree.text.slice(node.block.getStart(tree) + 1, node.block.end - 1).trim()) {
				advise("RAI036", node, "Empty catch silently discards errors",
					"Log or rethrow the error, or document why it can be ignored.");
			}
			if (ts.isFunctionLike(node) && "body" in node && node.body) {
				const count = node.parameters.filter(p => !(ts.isIdentifier(p.name) && p.name.text === "this")).length;
				if (count >= 5) advise("RAI037", node, "Function declares " + count + " positional parameters",
					"Group related arguments into a typed options object or class fields.");
			}
		};
	}
}
