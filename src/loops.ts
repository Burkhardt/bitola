import ts from "typescript";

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
	const unresolved = new Set<string>();
	const calls: ts.CallExpression[] = [];
	let exits = false;
	function visit(node: ts.Node) {
		if (ts.isFunctionLike(node)) return;
		if (ts.isBreakStatement(node) || ts.isReturnStatement(node)) exits = true;
		const target = writeTarget(node);
		if (target) {
			const base = root(target);
			const symbol = checker.getSymbolAtLocation(base);
			if (!symbol && ts.isIdentifier(base)) unresolved.add(base.text);
			const decl = symbol?.valueDeclaration;
			if (symbol && (!decl || decl.pos < loop.statement.pos || decl.end > loop.statement.end)) changed.add(symbol);
		}
		if (ts.isAwaitExpression(node) && ts.isCallExpression(node.expression)) calls.push(node.expression);
		if (!ts.isIterationStatement(node, false)) ts.forEachChild(node, visit);
	}
	visit(loop.statement);
	function dependent(node: ts.Node): boolean {
		if (ts.isIdentifier(node)) {
			const symbol = ts.isShorthandPropertyAssignment(node.parent)
				? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
			return symbol ? changed.has(symbol) : unresolved.has(node.text);
		}
		return !!ts.forEachChild(node, dependent);
	}
	return !exits && calls.some(call => !dependent(call));
}
