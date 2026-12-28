import ts from "./compiler.js";
import { generated } from "./measurements.js";
import { exemptLiteral, testFile, type Report } from "./workspace.js";
import { operational } from "./operations.js";

const providers = new Set(["OneDrive","OneDriveData","GoogleDrive","Dropbox","DropboxData","DropboxMedia","ICloudDrive","SyncRootData","SyncRootMedia"]);
function literal(n: ts.StringLiteralLike, report: Report) {
	const p = n.parent;
	const key = ts.isPropertyAssignment(p) || ts.isVariableDeclaration(p) ? p.name.getText().replace(/['"]/g,"") : "";
	const version = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(n.text) && !/^(openapi|schemaVersion)$/i.test(key) &&
		!(ts.isVariableDeclaration(p) && ts.isVariableDeclarationList(p.parent) && p.parent.flags & ts.NodeFlags.Const && /version$/i.test(key));
	const cloud = providers.has(n.text) && (
		ts.isCallExpression(p) && /\bOs\.CloudRoot$/i.test(p.expression.getText()) ||
		ts.isBinaryExpression(p) && p.right === n && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(p.operatorToken.kind) ||
		/^(default|targetCloud)$/.test(key));
	if (version || cloud || /^(?:\/Users\/[^/]+\/|C:\\Users\\[^\\]+\\)/i.test(n.text))
		report("RAI041", n, "Physical provider, version or home path embedded in source", "Use semantic cloud roles or configuration and fail if missing.");
}

function staticData(n: ts.Node): boolean {
	if (ts.isFunctionLike(n) || ts.isCallExpression(n) || ts.isNewExpression(n) || ts.isSpreadAssignment(n)) return false;
	return !ts.forEachChild(n, child => !staticData(child));
}

function catalog(n: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression, report: Report, test: boolean) {
	const entries: readonly ts.Expression[] = ts.isArrayLiteralExpression(n) ? n.elements : n.properties.filter(ts.isPropertyAssignment).map(p => p.initializer);
	const rows = entries.filter(ts.isObjectLiteralExpression);
	const parent = n.parent;
	if (!test && ts.isVariableDeclaration(parent) && ts.isVariableDeclarationList(parent.parent) &&
		ts.isVariableStatement(parent.parent.parent) && ts.isSourceFile(parent.parent.parent.parent) &&
		!/help|usage/i.test(parent.name.getText())) {
		const signatures = new Map<string, number>();
		for (const row of rows) {
			const signature = row.properties.map(p => p.name?.getText()).sort().join(",");
			signatures.set(signature, (signatures.get(signature) ?? 0) + 1);
		}
		if ((n.getText().split("\n").length >= 60 || [...signatures.values()].some(count => count >= 10)) && staticData(n))
			report("RAI042", n, "Large static catalog", "Load versioned data once from configuration.");
	}
	if (rows.length < 3) return;
	const counts = new Map<string, Set<ts.Node>>();
	for (const row of rows) {
		const props = row.properties.filter(ts.isPropertyAssignment);
		const name = props.find(p => p.name.getText() === "name")?.initializer;
		for (const p of props) {
			const key = p.name.getText().replace(/['"]/g, ""), value = p.initializer;
			if (/^has[A-Z]/.test(key)) continue;
			const identity = key === "binary" && name && ts.isStringLiteralLike(name) && ts.isStringLiteralLike(value) && name.text === value.text;
			if (!(identity || value.kind === ts.SyntaxKind.FalseKeyword || value.kind === ts.SyntaxKind.NullKeyword ||
				ts.isStringLiteralLike(value) && !value.text || ts.isArrayLiteralExpression(value) && !value.elements.length ||
				ts.isNumericLiteral(value) && (Number(value.text) === 0 && /offset|desat|bias/i.test(key) ||
					Number(value.text) === 1 && /multiplier|contrast|gamma|scale|factor/i.test(key)))) continue;
			const signature = key + ":" + (identity ? "identity" : ts.isStringLiteralLike(value) ? "empty" : value.getText());
			const group = counts.get(signature) ?? new Set();
			group.add(row);
			counts.set(signature, group);
		}
	}
	const keys = [...counts].filter(([,rows]) => rows.size >= 3).map(([key]) => key.split(":")[0]);
	if (keys.length) report("RAI044", n, "Repeated defaults for " + keys.join(", "), "Omit redundant fields where the schema supplies the default.");
}

function ladder(first: ts.IfStatement) {
	let key: string | undefined, arms = 0;
	for (let cur: ts.Statement | undefined = first; cur && ts.isIfStatement(cur); cur = cur.elseStatement) {
		const e = cur.expression;
		if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken || !ts.isStringLiteralLike(e.right)) break;
		key ??= e.left.getText();
		if (e.left.getText() !== key) break;
		arms++;
	}
	return arms >= 8;
}

export function hygiene(tree: ts.SourceFile, checker: ts.TypeChecker, report: Report) {
	if (generated(tree) || tree.isDeclarationFile) return;
	const lists = new Map<string, ts.ArrayLiteralExpression[]>();
	const test = testFile.test(tree.fileName), checkLiteral = !exemptLiteral(tree);
	const operation = operational(checker, report);
	function visit(n: ts.Node) {
		if (ts.isArrayLiteralExpression(n) && !test && n.elements.length >= 3 &&
			n.elements.every(e => ts.isStringLiteralLike(e) && e.text && !/\s/.test(e.text))) {
			const key = JSON.stringify(n.elements.map(e => (e as ts.StringLiteralLike).text));
			const group = lists.get(key) ?? [];
			group.push(n);
			lists.set(key, group);
		}
		if (ts.isArrayLiteralExpression(n) || ts.isObjectLiteralExpression(n)) catalog(n, report, test);
		if (checkLiteral && ts.isStringLiteralLike(n)) literal(n, report);
		if (ts.isFunctionLike(n) && "body" in n && n.body) {
			let mutable = 0, longChain = false;
			function count(x: ts.Node) {
				if (ts.isFunctionLike(x)) return;
				if (ts.isVariableDeclarationList(x) && x.flags & ts.NodeFlags.Let) mutable += x.declarations.length;
				if (ts.isIfStatement(x) && ladder(x)) longChain = true;
				ts.forEachChild(x, count);
			}
			count(n.body);
			if (longChain || mutable >= 6 && n.body.getText().split("\n").length >= 150)
				report("RAI040", n, "Procedural state or long dispatch ladder", "Split into stages or use a dispatch map.");
		}
		operation(n);
		ts.forEachChild(n, visit);
	}
	visit(tree);
	for (const group of lists.values()) if (group.length > 1 || group[0].elements.length >= 6)
		for (const n of group) report("RAI039", n, "Repeated or large string list", "Share a named constant or load a catalog.");
}
