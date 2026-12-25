import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { inspect } from "../dist/index.js";
import plugin from "../dist/plugin.js";
const cases = [
	["itemId.substring(0, 8)", "RAI024"],
	["itemId.slice(0,10)", "RAI024"],
	['itemId.split("_")', "RAI024"],
	['itemId.lastIndexOf("_")', "RAI024"],
	["itemId.match(/_(\\d+)$/)", "RAI024"],
	["`${itemId}_${template}.jpg`", "RAI024"],
	["`${show}_${seq}`", "RAI024"],
	['Deno.readTextFile("Person.pit")', "RAI025"],
	["fs.writeFileSync(`${id}.pit`, payload)", "RAI025"],
];
for (const [expr, rule] of cases) {
	test(expr, () => {
		const prefix = 'const emoji = "👩‍💻"; ';
		const source = "// Monaco\r\n" + prefix + expr;
		const [result] = inspect("script.ts", source);
		const { line, column, endLine, endColumn, ruleId } = result.diagnostic;
		assert.deepEqual([line, column, endLine, endColumn, ruleId], [
			2,
			prefix.length + 1,
			2,
			prefix.length + expr.length + 1,
			rule,
		]);
		const reports = [];
		plugin.rules[rule.toLowerCase()].create({
			filename: "script.ts",
			sourceCode: { getText: () => source },
			report: (r) => reports.push(r),
		}).Program();
		assert.equal(source.slice(...reports[0].range), expr);
	});
}
test("ordinary strings and explicit exemption", () => {
	assert.deepEqual(
		inspect(
			"input.ts",
			'token.slice(0,8); if(n<200)check(); client.readFile("info.json");\n// bitola-ignore RAI024 -- resolver implementation\nitemId.slice(0,10)',
		),
		[],
	);
});
test("Engenho alias + indirect file access", () => {
	assert.deepEqual(
		inspect(
			"a.ts",
			'const stem=itemId.replace(/x/,"");stem.substring(0,Math.min(8,stem.length)); const p=join(root,"x.pit");Deno.readTextFile(p)',
		).map((f) => f.diagnostic.ruleId),
		["RAI024", "RAI025"],
	);
});
test("stdin warning, gated warning, misuse", () => {
	for (const [flags, exit] of [[[], 0], [["--fail-on", "warning"], 1], [["--bad"], 2]]) {
		const r = spawnSync(process.execPath, [
			"dist/cli.js",
			"check",
			"--stdin",
			"--json",
			"--filename",
			"ActivityScript.ts",
			...flags,
		], { input: "itemId.slice(0,8)" });
		assert.equal(r.status, exit);
		const output = JSON.parse(r.stdout);
		assert.equal(output.ok, exit === 0);
		if (exit !== 2) assert.equal(output.diagnostics[0].file, "ActivityScript.ts");
	}
});
test("Bitola shares the CLI heading and keeps redirected and machine output clean", () => {
	const invoke = (...args) =>
		spawnSync(process.execPath, ["dist/cli.js", ...args], { encoding: "utf8" }).stdout;
	const help = invoke("-h");
	assert.match(help, /bitola CLI \(v.+\) on /);
	assert.doesNotMatch(help, /\x1b/);
	assert.match(invoke("check", "-n", "-h"), /^Usage: bitola check/);
	assert.equal(invoke("-v"), "bitola v" + invoke("--version"));
});

for (
	const source of [
		'const gate = new RaiFile(this.dir, ".cava-claim"); gate.writeNewDurable(owner)',
		'const gate = new RaiFile(folder.mkdir(), key + ".cava-claim"); gate.writeNewDurable(owner)',
		'const p = join(root, "Master.flag"); fs.renameSync(tmp, p)',
		"await Deno.rename(tmp, `${name}.pit`)",
		'const f = await Deno.open("Master.flag"); await f.lock(true)',
		'fs.openSync("Driver.pit.lock", "wx")',
		"this.master.writeAllText(ticket)",
		"new TextFile(this.directory, this.file.filename).writeAllText(text)",
	]
) {
	test("RAI026 " + source, () => {
		const hits = inspect("storage.ts", source).filter((f) => f.diagnostic.ruleId === "RAI026");
		assert.ok(hits.length);
		assert.equal(hits[0].diagnostic.severity, "error");
		const reports = [];
		plugin.rules.rai026.create({
			filename: "storage.ts",
			sourceCode: { getText: () => source },
			report: (r) => reports.push(r),
		}).Program();
		assert.deepEqual(reports.map((r) => r.range), hits.map((f) => [f.start, f.end]));
	});
}
test("RAI026 permits immutable batches, in-place writes and unrelated renames", () => {
	const source =
		'change.writeNewDurable(payload); this.master.writeInPlace(ticket); fs.renameSync(temp,"cache.json");';
	assert.deepEqual(inspect("storage.ts", source).map(f => f.diagnostic.ruleId), ["RAI002"]);
});

test("RAI026 blocks a staged ticket through the Monaco stdin interface", () => {
	const result = spawnSync(process.execPath, [
		"dist/cli.js",
		"check",
		"--stdin",
		"--filename",
		"Claim.ts",
		"--json",
	], { input: 'const flag = "Master.flag";\nDeno.renameSync(tmp, flag);', encoding: "utf8" });
	assert.equal(result.status, 1);
	const { ok, diagnostics } = JSON.parse(result.stdout);
	assert.equal(ok, false);
	assert.deepEqual(diagnostics.map((d) => [d.ruleId, d.severity, d.line, d.column]), [[
		"RAI026",
		"error",
		2,
		1,
	], ["RAI002", "recommendation", 2, 1]]);
});
