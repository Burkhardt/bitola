import ts from "./compiler.js";

const trivial = new Set(["ctx", "opts", "options", "req", "res", "err"]);
type Member = { name: string; at: ts.Node };
type Cluster = { names: Set<string>; members: Set<Member> };

export function clusters(tree: ts.SourceFile) {
	const pairs = new Map<string, Cluster>();
	function add(at: ts.Node, name: string, parameters: ts.NodeArray<ts.ParameterDeclaration>) {
		const member = { at, name };
		const names = [...new Set(parameters.map(p => p.name).filter(ts.isIdentifier)
			.map(n => n.text).filter(n => n.length > 1 && !trivial.has(n)))].sort();
		for (const [i, first] of names.entries()) {
			for (const second of names.slice(i + 1)) {
				const key = first + "," + second;
				if (!pairs.has(key)) pairs.set(key, { names: new Set([first, second]), members: new Set() });
				pairs.get(key)!.members.add(member);
			}
		}
	}
	for (const node of tree.statements) {
		if (ts.isFunctionDeclaration(node) && node.name && node.body) add(node, node.name.text, node.parameters);
		if (ts.isVariableStatement(node) && node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
			for (const decl of node.declarationList.declarations) {
				if (ts.isIdentifier(decl.name) && decl.initializer && ts.isArrowFunction(decl.initializer)) {
					add(node, decl.name.text, decl.initializer.parameters);
				}
			}
		}
	}
	const groups = new Set<Cluster>();
	for (const pair of pairs.values()) {
		if (pair.members.size < 4) continue;
		for (const group of groups) {
			if (![...pair.members].some(m => group.members.has(m))) continue;
			for (const m of group.members) pair.members.add(m);
			for (const name of group.names) pair.names.add(name);
			groups.delete(group);
		}
		groups.add(pair);
	}
	return groups;
}
