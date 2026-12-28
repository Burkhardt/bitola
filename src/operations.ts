import ts from "./compiler.js";
import type { Report } from "./workspace.js";
import { declaration } from "./project.js";

function ancestor(n: ts.Node, test: (p: ts.Node) => boolean) {
	for (let p = n.parent; p; p = p.parent) if (test(p)) return p;
}
function composite(e: ts.Expression, checker: ts.TypeChecker, depth = 0): boolean {
	if (depth > 5) return false;
	if (ts.isIdentifier(e)) {
		const d = declaration(checker, e);
		return !!d && ts.isVariableDeclaration(d) && !!d.initializer && composite(d.initializer, checker, depth + 1);
	}
	if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "join") {
		const sep = e.arguments[0];
		return !!sep && ts.isStringLiteralLike(sep) && sep.text === "\n";
	}
	return ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken;
}
function pipedScript(n: ts.CallExpression, checker: ts.TypeChecker) {
	if (!ts.isPropertyAccessExpression(n.expression) || n.expression.name.text !== "write") return false;
	const receiver = n.expression.expression;
	const def = ts.isIdentifier(receiver) && declaration(checker, receiver);
	const writer = def && ts.isVariableDeclaration(def) ? def.initializer : receiver;
	if (!writer || !/\.stdin\b/.test(writer.getText())) return false;
	let base = writer;
	while (ts.isPropertyAccessExpression(base) || ts.isCallExpression(base)) base = base.expression;
	const process = ts.isIdentifier(base) && declaration(checker, base);
	if (!interpreter(process ? process.getText() : writer.getText())) return false;
	const payload = n.arguments[0];
	return payload && composite(ts.isCallExpression(payload) && payload.expression.getText().endsWith(".encode")
		? payload.arguments[0] ?? payload : payload, checker);
}
function interpreter(text: string) {
	return /["'` ](?:python3?|bash|sh|pwsh|powershell|deno)(?:\.exe)?["'` ]/.test(text);
}
function command(n: ts.CallExpression, checker: ts.TypeChecker) {
	const expr = n.expression;
	if (!ts.isPropertyAccessExpression(expr) || !/^(exec|run|output|outputSync|spawn|command)$/.test(expr.name.text)) return;
	let text = n.getText();
	if (ts.isIdentifier(expr.expression)) {
		const d = declaration(checker, expr.expression);
		if (d && ts.isVariableDeclaration(d) && d.initializer) text += d.initializer.getText();
	}
	if (!/["'](?:systemctl|launchctl)["']|["']git(?:\s+|["'][^;]{0,90}?["'])(?:push|tag|add|checkout)\b/.test(text)) return;
	let value: ts.Node = n;
	while (ts.isAwaitExpression(value.parent) || ts.isParenthesizedExpression(value.parent) || ts.isVoidExpression(value.parent)) value = value.parent;
	if (ts.isExpressionStatement(value.parent)) return true;
	const d = value.parent;
	if (!ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name)) return;
	const sym = checker.getSymbolAtLocation(d.name);
	let checked = false;
	function use(x: ts.Node) {
		if (ts.isIdentifier(x) && x.pos >= d.end && checker.getSymbolAtLocation(x) === sym) {
			const p = x.parent;
			if (!ts.isPropertyAccessExpression(p) || /^(success|code|exitCode|status)$/.test(p.name.text)) checked = true;
		}
		ts.forEachChild(x, use);
	}
	use(d.parent.parent.parent);
	return !checked;
}
function stdoutSlice(n: ts.CallExpression, checker: ts.TypeChecker) {
	const parts = n.arguments.map(a => {
		const d = ts.isIdentifier(a) && declaration(checker, a);
		return d && ts.isVariableDeclaration(d) ? d.initializer?.getText() : a.getText();
	}).join(" ");
	return /indexOf\(\s*["']\{["']/.test(parts) && /lastIndexOf\(\s*["']\}["']/.test(parts);
}
function silentPoll(n: ts.ForStatement) {
	if (!n.condition || !ts.isBinaryExpression(n.condition) || ![ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken].includes(n.condition.operatorToken.kind)) return false;
	const body = n.statement.getText();
	if (!/\bawait\b/.test(body) || !/\bbreak\b/.test(body)) return false;
	const parent = n.parent;
	const rest = ts.isBlock(parent) || ts.isSourceFile(parent) ? parent.statements.filter(s => s.pos >= n.end).map(s => s.getText()).join("\n") : "";
	return !/\bthrow\b|\breturn\s+(?:false|[^;]*(?:error|timeout|failed|ok:\s*false))|(?:status|failed|timedOut)\s*=\s*(?:true|["'](?:failed|timeout))/i.test(rest);
}
function unescaped(e: ts.Expression): boolean {
	if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e)) return false;
	if (ts.isTemplateExpression(e)) return e.templateSpans.some(s => unescaped(s.expression));
	if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return unescaped(e.left) || unescaped(e.right);
	return !ts.isCallExpression(e) || !/escape/i.test(e.expression.getText());
}
export function operational(checker: ts.TypeChecker, report: Report) {
	return (n: ts.Node) => {
		const parsing = () => report("RAI045", n, "Fragile argument or JSON parsing", "Use typed argv, comment-aware JSON5 and guarded, framed stdout.");
		const script = () => report("RAI046", n, "Embedded script or blocking closure", "Use a checked worker file and asynchronous I/O.");
		const status = () => report("RAI047", n, "Unchecked command or silent poll exhaustion", "Check exit status and explicitly report timeout.");
		if (ts.isNewExpression(n) && n.expression.getText() === "RegExp" && n.arguments?.[0] && unescaped(n.arguments[0]))
			report("RAI048", n, "Dynamic regular expression", "Escape interpolated text or use literal replaceAll.");
		if (ts.isBinaryExpression(n) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(n.operatorToken.kind) &&
			ts.isStringLiteralLike(n.right) && /^[\w+/=.-]{16,}$/.test(n.right.text) &&
			/token|secret|api[_-]?key/i.test(n.left.getText() + (ts.isVariableDeclaration(n.parent) || ts.isPropertyAssignment(n.parent) ? n.parent.name.getText() : "")))
			report("RAI048", n, "Embedded credential fallback", "Require a configured credential and fail closed.");
		if (ts.isForStatement(n) && silentPoll(n)) status();
		if (ts.isPropertyAssignment(n) && /^["']?stdin["']?$/.test(n.name.getText()) && composite(n.initializer, checker) &&
			interpreter(n.parent.getText())) script();
		if (!ts.isCallExpression(n)) return;
		const fn = n.expression.getText();
		if (/\.split$/.test(fn) && ts.isPropertyAssignment(n.parent) && n.parent.name.getText() === "args" &&
			ancestor(n, p => ts.isNewExpression(p) && p.expression.getText() === "Deno.Command")) parsing();
		if (fn === "JSON.parse" && n.arguments[0]) {
			const source = n.arguments[0];
			const d = ts.isIdentifier(source) && declaration(checker, source);
			const arg = source.getText() + (d && ts.isVariableDeclaration(d) ? d.initializer?.getText() ?? "" : "");
			if (/\.replace\s*\(\s*\//.test(arg) && arg.includes("\\/") ||
				/\bstdout\b/i.test(arg) && !ancestor(n, ts.isTryStatement)) parsing();
		}
		if (/\.(slice|substring)$/.test(fn) && stdoutSlice(n, checker)) parsing();
		if (/^(Deno\.\w+Sync|.*\.outputSync)$/.test(fn)) {
			const local = ancestor(n, ts.isFunctionLike);
			if (local && (ts.isArrowFunction(local) || ts.isFunctionExpression(local)) &&
				!local.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) &&
				ancestor(local, p => ts.isFunctionLike(p) && ts.canHaveModifiers(p) && !!ts.getModifiers(p)?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword))) script();
		}
		if (/(?:^|\.)(exec|run|spawn)$/.test(fn) && interpreter(n.getText()) && n.arguments.slice(1).some(a => composite(a, checker))) script();
		if (pipedScript(n, checker)) script();
		if (command(n, checker)) status();
	};
}
