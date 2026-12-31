import ts from "./compiler.js";

function hasNull(value: unknown): boolean {
	return !!value && typeof value === "object" && !Array.isArray(value) &&
		Object.values(value).some(v => v === null || hasNull(v));
}

/** RAI049. Follow local const aliases and imports without executing consumer code. */
export function implicitDeletes(tree: ts.SourceFile, checker: ts.TypeChecker, report: (node: ts.Node) => void) {
	const deleted = new Set<ts.Symbol>();
	const adopted = new Set<ts.Symbol>();
	const decl = (id: ts.Identifier) => checker.getSymbolAtLocation(id)?.declarations?.[0];
	function source(id: ts.Identifier) {
		const d = decl(id);
		return d && ts.isVariableDeclaration(d) && ts.isVariableDeclarationList(d.parent) &&
			(d.parent.flags & ts.NodeFlags.Const) ? d.initializer : undefined;
	}
	function imported(id: ts.Node) {
		if (!ts.isIdentifier(id)) return;
		const d = decl(id);
		if (!d || !ts.isImportSpecifier(d)) return;
		const imp = ts.findAncestor(d, ts.isImportDeclaration);
		if (imp && ts.isStringLiteral(imp.moduleSpecifier) &&
			/^(?:npm:)?@raikeep\/cava-json(?:@[^/]+)?$/.test(imp.moduleSpecifier.text)) {
			return d.propertyName?.text ?? d.name.text;
		}
	}
	function kind(e: ts.Expression | undefined, depth = 0): string | undefined {
		if (!e || depth > 12) return;
		if (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e)) return kind(e.expression, depth + 1);
		if (ts.isNewExpression(e)) return imported(e.expression);
		if (ts.isIdentifier(e)) {
			const d = decl(e);
			if (d && (ts.isParameter(d) || ts.isVariableDeclaration(d)) && d.type && ts.isTypeReferenceNode(d.type)) {
				return imported(d.type.typeName);
			}
			return kind(source(e), depth + 1);
		}
		if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) &&
			e.expression.name.text === "get" && kind(e.expression.expression, depth + 1) === "Pit") return "live";
	}
	function bad(v: ts.Expression | undefined, payload = false, depth = 0): boolean {
		if (!v || depth > 24) return false;
		if (ts.isIdentifier(v)) return bad(source(v), payload, depth + 1);
		if (ts.isAsExpression(v) || ts.isParenthesizedExpression(v)) return bad(v.expression, payload, depth + 1);
		if (ts.isNewExpression(v) && imported(v.expression) === "PitItem") return bad(v.arguments?.[0], true, depth + 1);
		if (ts.isObjectLiteralExpression(v)) return v.properties.some(p =>
			ts.isPropertyAssignment(p) ? bad(p.initializer, false, depth + 1) ||
				(payload && p.name.getText().replace(/["']/g, "") === "Deleted" && p.initializer.kind === ts.SyntaxKind.TrueKeyword) :
			ts.isShorthandPropertyAssignment(p) && bad(p.name, false, depth + 1));
		if (payload && ts.isCallExpression(v) && v.expression.getText() === "JSON.parse") {
			let arg = v.arguments[0];
			if (arg && ts.isIdentifier(arg)) arg = source(arg) ?? arg;
			if (arg && ts.isStringLiteralLike(arg)) {
				try { return hasNull(JSON.parse(arg.text)); } catch { return false; }
			}
		}
		return v.kind === ts.SyntaxKind.NullKeyword;
	}
	function visit(node: ts.Node) {
		if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
			const receiver = node.expression.expression, method = node.expression.name.text;
			if (["add", "extendWith", "deleteProperty", "deletePropertyPath"].includes(method)) {
				const type = kind(receiver), arg = node.arguments[0];
				if (type === "Pit" && method === "add" && arg) {
					const sym = checker.getSymbolAtLocation(arg);
					if (bad(arg, true) || sym && deleted.has(sym)) report(node);
					else if (sym) adopted.add(sym);
				} else if (type === "PitItem" || type === "live") {
					if (method === "extendWith" && bad(arg, true)) report(node);
					if (method.startsWith("delete") && ts.isIdentifier(receiver) && type === "PitItem" &&
						ts.isExpressionStatement(node.parent) && ts.isNewExpression(source(receiver) ?? receiver)) {
						const sym = checker.getSymbolAtLocation(receiver);
						if (sym && !adopted.has(sym)) deleted.add(sym);
					}
				}
			}
		}
		if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
			(ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) &&
			["PitItem", "live"].includes(kind(node.left.expression) ?? "") && bad(node.right)) report(node);
		ts.forEachChild(node, visit);
	}
	visit(tree);
}
