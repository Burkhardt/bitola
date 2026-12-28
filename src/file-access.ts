import ts from "./compiler.js";

export function providerSource(file: string) {
	const parts: string[] = [];
	for (const part of file.replaceAll("\\", "/").split("/")) {
		if (part === "..") parts.pop();
		else if (part && part !== ".") parts.push(part);
	}
	return parts.some((part, i) => (part === "lastro" || part === "cava-json") && parts[i + 1] === "src");
}

export type AccessRule = "RAI001" | "RAI002" | "RAI025";
type Report = (id: AccessRule, message: string, suggestion: string) => void;
const dirs = new Set("mkdir mkdirp mkdtemp mkdtempDisposable makeTempDir readDir readdir opendir rmdir chdir cwd glob".split(" "));
const files = new Set(("readFile readTextFile writeFile writeTextFile appendFile open openAsBlob create createReadStream " +
	"createWriteStream truncate stat statfs lstat realPath realpath remove unlink rename copyFile copy cp link symlink " +
	"readLink readlink chmod chown lchmod lchown utime utimes lutimes exists access watch watchFs watchFile unwatchFile " +
	"makeTempFile read write readv writev fstat fsync fdatasync ftruncate fchmod fchown futimes close").split(" "));
const twoPaths = new Set(["copy", "cp", "copyFile", "rename", "link", "symlink"]);
const fsModule = /^(?:node:)?fs(?:\/promises)?$/;

function literalModule(node: ts.Expression) {
	if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require" &&
		node.arguments.length && ts.isStringLiteral(node.arguments[0])) return node.arguments[0].text;
}

function binding(id: ts.Identifier, checker: ts.TypeChecker) {
	return checker.getSymbolAtLocation(id)?.declarations?.[0];
}

function imported(id: ts.Identifier, checker: ts.TypeChecker) {
	const decl = binding(id, checker);
	if (!decl) return;
	if (ts.isVariableDeclaration(decl) && decl.initializer) return literalModule(decl.initializer);
	if (ts.isBindingElement(decl) && ts.isVariableDeclaration(decl.parent.parent) && decl.parent.parent.initializer) {
		return literalModule(decl.parent.parent.initializer);
	}
	if (ts.isNamespaceImport(decl) || ts.isImportClause(decl) || ts.isImportSpecifier(decl)) {
		const imp = ts.findAncestor(decl, ts.isImportDeclaration);
		if (imp && ts.isStringLiteral(imp.moduleSpecifier)) return imp.moduleSpecifier.text;
	}
}

function original(id: ts.Identifier, checker: ts.TypeChecker) {
	const decl = binding(id, checker);
	if (decl && (ts.isImportSpecifier(decl) || ts.isBindingElement(decl))) return decl.propertyName?.getText() ?? id.text;
	return id.text;
}

function operation(expr: ts.Expression, checker: ts.TypeChecker) {
	if (ts.isIdentifier(expr) && fsModule.test(imported(expr, checker) ?? "")) return original(expr, checker);
	if (!ts.isPropertyAccessExpression(expr)) return;
	let base = expr.expression;
	if (ts.isPropertyAccessExpression(base) && base.name.text === "promises") base = base.expression;
	if (ts.isIdentifier(base)) {
		if (fsModule.test(imported(base, checker) ?? "")) return expr.name.text;
		if (["Deno", "fs"].includes(base.text) && (!binding(base, checker) || binding(base, checker)?.getSourceFile().isDeclarationFile)) return expr.name.text;
	}
	if (fsModule.test(literalModule(base) ?? "")) return expr.name.text;
}

// An unknown fragment breaks concatenation. Only four trailing characters
// matter, so neither interpolation nor chains of constants expand unboundedly.
function pitPath(path: ts.Expression, checker: ts.TypeChecker, mutable: Map<ts.Symbol, ts.Expression>) {
	let budget = 128;
	function fold(e: ts.Expression): string {
		if (--budget < 0) return "\0";
		if (ts.isStringLiteralLike(e)) return e.text.slice(-4);
		const type = checker.getTypeAtLocation(e);
		if (type.isStringLiteral()) return type.value.slice(-4);
		if (ts.isIdentifier(e)) {
			const symbol = checker.getSymbolAtLocation(e);
			const value = symbol && mutable.get(symbol);
			if (value) return fold(value);
			const decl = binding(e, checker);
			if (decl && ts.isVariableDeclaration(decl) && decl.initializer && decl.getSourceFile() === e.getSourceFile() &&
				ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & ts.NodeFlags.Const)) return fold(decl.initializer);
		}
		if (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) ||
			ts.isSatisfiesExpression(e)) return fold(e.expression);
		if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
			return (fold(e.left) + fold(e.right)).slice(-4);
		}
		if (ts.isTemplateExpression(e)) {
			let value = e.head.text.slice(-4);
			for (const span of e.templateSpans) value = (value + fold(span.expression) + span.literal.text).slice(-4);
			return value;
		}
		if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) &&
			e.expression.name.text === "join" && ts.isArrayLiteralExpression(e.expression.expression)) {
			const separator = e.arguments[0];
			return e.expression.expression.elements.map(fold).join(separator ? fold(separator) : ",").slice(-4);
		}
		if (ts.isCallExpression(e) && e.arguments.length) {
			const name = ts.isIdentifier(e.expression) ? original(e.expression, checker)
				: ts.isPropertyAccessExpression(e.expression) ? e.expression.name.text : "";
			if (name === "join" || name === "resolve") return ("/" + fold(e.arguments.at(-1)!)).slice(-4);
		}
		return "\0";
	}
	return fold(path).toLowerCase() === ".pit";
}

export function accessVisitor(checker: ts.TypeChecker, report: (node: ts.CallExpression, ...args: Parameters<Report>) => void) {
	const mutable = new Map<ts.Symbol, ts.Expression>();
	return (node: ts.Node) => {
		if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
			ts.isVariableDeclarationList(node.parent) && !(node.parent.flags & ts.NodeFlags.Const)) {
			const symbol = checker.getSymbolAtLocation(node.name);
			if (symbol) mutable.set(symbol, node.initializer);
		}
		if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left) &&
			node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
			const symbol = checker.getSymbolAtLocation(node.left);
			if (symbol && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) mutable.set(symbol, node.right);
			else if (symbol) mutable.delete(symbol);
		}
		if (ts.isCallExpression(node)) fileAccess(node, checker, mutable, (...args) => report(node, ...args));
	};
}

function fileAccess(call: ts.CallExpression, checker: ts.TypeChecker, mutable: Map<ts.Symbol, ts.Expression>, report: Report) {
	const expr = call.expression;
	const raw = operation(expr, checker);
	const method = raw ?? (ts.isPropertyAccessExpression(expr) ? expr.name.text : ts.isIdentifier(expr) ? expr.text : "");
	const verb = method.replace(/Sync$/, "");
	if ((raw && files.has(verb)) || /^(readFile|readTextFile|writeFile|writeTextFile|appendFile|open|create|createReadStream|createWriteStream|truncate)$/.test(verb)) {
		const paths = call.arguments.slice(0, twoPaths.has(verb) ? 2 : 1);
		if (paths.some(arg => pitPath(arg, checker, mutable))) {
			report("RAI025", "Direct .pit access", "Open the pit through cava-json Pit.");
			return;
		}
	}
	if (!raw || (!dirs.has(verb) && !files.has(verb))) return;
	const suggestion = verb === "mkdir" ? "Use lastro RaiPath.mkdir for recursive creation."
		: verb === "readTextFile" || verb === "readFile" ? "For UTF-8 text use lastro TextFile.readAllText."
		: verb === "writeTextFile" || verb === "writeFile" ? "For ordinary text snapshots use lastro TextFile.writeAllText."
		: "Lastro has no direct equivalent for " + method + ". Request support or document a narrow exception.";
	report(dirs.has(verb) ? "RAI001" : "RAI002", "Raw filesystem operation " + method, suggestion);
}
