import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { analyze } from "../dist/index.js";
import plugin from "../dist/plugin.js";

const ids = (source, file = "consumer.ts") => analyze(file, source).diagnostics.map(d => d.ruleId);

for (const source of [
	'let p = "Driver.pit"; Deno.open(p)',
	'const ext="pit"; Deno.open(["Driver",ext].join("."))',
	'const ext="pit"; Deno.readTextFile("Driver." + ext)',
	'const NAME="Driver.pit"; Deno.readFile(dir + "/" + NAME)',
	'const ext="PIT"; const x = join(root, `Driver.${ext}`); fs.openSync(x, "r")',
	'import {readFile as read} from "node:fs/promises"; read(path.join(root,"Dri"+"ver.pit"))',
	'import {join as assemble} from "node:path"; Deno.open(assemble(dir, "Driver.pit"))',
	'const fs2 = require("node:fs"); fs2.promises.readFile(`${dir}/Driver.p`+"it")',
	'const {open: load} = require("fs/promises"); load("Driver.pit")',
	'const name="abc.pit" as const; Deno.writeTextFile(name,"{}")',
]) {
	test("mandatory access " + source, () => {
		const input = "// bitola-ignore RAI025 -- no exception\n" + source;
		const data = analyze("app.ts", input);
		assert.equal(data.ok, false);
		assert.deepEqual(data.diagnostics.map(d => [d.ruleId,d.severity]), [["RAI025","error"]]);
		const reports = [];
		plugin.rules.rai025.create({filename:"app.ts", sourceCode:{getText:()=>input},report:r=>reports.push(r)}).Program();
		assert.equal(reports.length, 1);
	});
}

test("dynamic tails, shadowed names, backups, contents and cyclic constants stay advisory", () => {
	for (const s of [
		'let p="x.pit"; p="ok.txt"; Deno.readFile(p)',
		'Deno.readFile("x.pit"+suffix)', 'Deno.writeTextFile("a.json","x.pit")',
		'const file="x.pit"; function read(file){Deno.open(file)}',
		'const x=y,y=x; Deno.open(x)', 'Deno.open("x.pit.bak")',
	]) assert.deepEqual(ids(s), ["RAI002"]);
});

test("directory and file operations include named, default and namespace Node imports", () => {
	const source = [
		'import io from "node:fs"; import {mkdir as make} from "fs/promises";',
		'import * as asyncIO from "node:fs/promises";',
		'make(dir); Deno.readDirSync(dir); io.promises.readdir(dir);',
		'io.readFileSync(path); asyncIO.writeFile(path,data); Deno.stat(path);',
	].join("\n");
	const data = analyze("file.ts",source);
	assert.equal(data.ok,true);
	assert.deepEqual(ids(source),["RAI001","RAI001","RAI001","RAI002","RAI002","RAI002"]);
	assert.ok(data.diagnostics.every(d => d.severity === "recommendation" && /lastro/i.test(d.suggestion)));
	assert.deepEqual(ids("function f(fs){fs.readFile(path)} client.open(path);"), []);
});

test("provider boundaries and narrow exceptions leave coordination mandatory", () => {
	const source = 'Deno.mkdir(dir); Deno.readTextFile("Driver.pit"); Deno.rename(tmp,"Master.flag")';
	for (const file of ["/project/lastro/src/index.ts","cava-json/src/store.ts"]) assert.deepEqual(ids(source,file),["RAI026"]);
	assert.deepEqual(ids(source,"lastro/src/../tests/client.ts"), ["RAI001","RAI025","RAI026","RAI002"]);
	assert.deepEqual(ids("// bitola-ignore RAI001 -- provider gap\nDeno.readDir(dir)"),[]);
	assert.deepEqual(ids("// bitola-ignore RAI002: reviewed gap\nDeno.stat(file)"), []);
	assert.deepEqual(ids("// bitola-ignore RAI002 -- \nDeno.readFile(path)"),["RAI002"]);
});

test("CLI rejects folded pit access at the error gate", () => {
	const input = 'const ext="pit";\n// bitola-ignore RAI025 -- no\nDeno.readTextFile("Driver."+ext)';
	const result = spawnSync(process.execPath, ["dist/cli.js","check","--stdin","--json"], {input,encoding:"utf8"});
	assert.equal(result.status,1);
	const data=JSON.parse(result.stdout);
	assert.equal(data.ok,false);
	assert.deepEqual(data.diagnostics,analyze("stdin.ts",input).diagnostics);
});
