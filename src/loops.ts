import ts from "./compiler.js";

function root(expr: ts.Expression): ts.Expression {
	while (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) expr = expr.expression;
	return expr;
}

function writeTarget(node: ts.Node) {
	if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
		node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return node.left;
	if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
		(node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) return node.operand;
}

// A conservative screen for order-sensitive loops, not a proof of independence.
export function sequential(loop: ts.ForStatement | ts.ForOfStatement, checker: ts.TypeChecker) {
	if (ts.isForOfStatement(loop) && loop.awaitModifier) return false;
	const changed = new Set<ts.Symbol>();
	const locals: [ts.Symbol, ts.Expression][] = [];
	const unresolved = new Set<string>();
	const calls: ts.CallExpression[] = [];
	let exits = false;
	function visit(node: ts.Node) {
		if (ts.isFunctionLike(node)) return;
		if (ts.isBreakStatement(node) || ts.isReturnStatement(node)) exits = true;
		if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
			const symbol = checker.getSymbolAtLocation(node.name);
			if (symbol) locals.push([symbol, node.initializer]);
		}
		const target = writeTarget(node);
		if (target) {
			const base = root(target);
			const symbol = checker.getSymbolAtLocation(base);
			if (!symbol && ts.isIdentifier(base)) unresolved.add(base.text);
			const decl = symbol?.valueDeclaration;
			if (symbol && (!decl || decl.pos < loop.statement.pos || decl.end > loop.statement.end)) {
				changed.add(symbol);
			} else if (symbol && ts.isIdentifier(target) && ts.isBinaryExpression(node)) {
				locals.push([symbol, node.right]);
			}
		}
		if (ts.isAwaitExpression(node) && ts.isCallExpression(node.expression)) calls.push(node.expression);
		if (!ts.isIterationStatement(node, false)) ts.forEachChild(node, visit);
	}
	visit(loop.statement);
	if (exits || !calls.length) return false;
	function dependent(node: ts.Node): boolean {
		if (ts.isIdentifier(node)) {
			const symbol = ts.isShorthandPropertyAssignment(node.parent)
				? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
			return symbol ? changed.has(symbol) : unresolved.has(node.text);
		}
		return !!ts.forEachChild(node, dependent);
	}
	// A later write can reveal a carried dependency in an earlier initializer.
	// Symbol identity keeps shadowed locals separate, even in cyclic assignments.
	let before: number;
	do {
		before = changed.size;
		for (const [symbol, value] of locals) {
			if (!changed.has(symbol) && dependent(value)) changed.add(symbol);
		}
	} while (changed.size !== before);
	return calls.some(call => !dependent(call));
}
