import ts from "./compiler.js";
import { generated } from "./measurements.js";

export type HygieneRule = `RAI0${39|40|41|42|43|44|45|46|47|48}`;
export type Report = (rule: HygieneRule, node: ts.Node, message: string, suggestion: string) => void;
export type Scope = { publicFiles?: string[]; references?: ts.SourceFile[] };
export const testFile = /(?:^|[/\\])tests?[/\\]|[._](?:test|spec)\.[cm]?[jt]sx?$/i;
const config = /(?:^|[/\\])(?:config|migrations?|lastro|amafu)(?:[/\\]|\.)|(?:^|[/\\])[^/\\]*[._-]config\./i;
export const exemptLiteral = (tree: ts.SourceFile) => testFile.test(tree.fileName) || config.test(tree.fileName);

export function workspace(trees: ts.SourceFile[], checker: ts.TypeChecker, scope: Scope) {
	const files = scope.references ?? trees;
	const used = new Set<ts.Symbol>();
	const hosts = new Map<string, Set<string>>();
	const api = new Set(scope.publicFiles);
	function mark(symbol?: ts.Symbol) {
		if (!symbol) return;
		used.add(symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);
	}
	for (const file of files) {
		const exported = checker.getSymbolAtLocation(file);
		if (exported && api.has(file.fileName)) checker.getExportsOfModule(exported).forEach(mark);
		function visit(n: ts.Node) {
			if (ts.isExportDeclaration(n) && n.moduleSpecifier && !n.exportClause) {
				const target = checker.getSymbolAtLocation(n.moduleSpecifier);
				if (target) checker.getExportsOfModule(target).forEach(mark);
			}
			if (ts.isStringLiteralLike(n) && !exemptLiteral(file) && /^(?:rsb@|umshadisi@|http:\/\/127\.0\.0\.1:\d+)/.test(n.text)) {
				const group = hosts.get(n.text) ?? new Set<string>();
				group.add(file.fileName);
				hosts.set(n.text, group);
			}
			if (ts.isIdentifier(n) && files.length > 1) {
				const sym = checker.getSymbolAtLocation(n);
				if (sym && (sym.flags & ts.SymbolFlags.Alias || sym.declarations?.some(d => d.getSourceFile() !== file))) mark(sym);
			}
			ts.forEachChild(n, visit);
		}
		visit(file);
	}
	return (file: ts.SourceFile, report: Report) => {
		if (generated(file) || file.isDeclarationFile) return;
		function visit(n: ts.Node) {
			if (ts.isStringLiteralLike(n) && !exemptLiteral(file) && (hosts.get(n.text)?.size ?? 0) > 1)
				report("RAI041", n, "Repeated host or endpoint", "Resolve through fleet configuration.");
			ts.forEachChild(n, visit);
		}
		visit(file);
		if (files.length < 2 || api.has(file.fileName)) return;
		const module = checker.getSymbolAtLocation(file);
		if (!module) return;
		for (const sym of checker.getExportsOfModule(module)) {
			if (used.has(sym)) continue;
			for (const d of sym.declarations ?? []) {
				if (d.getSourceFile() !== file || !(ts.isClassDeclaration(d) || ts.isFunctionDeclaration(d) ||
					ts.isTypeAliasDeclaration(d) || ts.isInterfaceDeclaration(d) ||
					ts.isVariableDeclaration(d) && ts.isVariableDeclarationList(d.parent) && d.parent.flags & ts.NodeFlags.Const)) continue;
				if (d.name) report("RAI043", d.name, "Export has no external references in this workspace", "Remove it or keep it module-private.");
			}
		}
	};
}
