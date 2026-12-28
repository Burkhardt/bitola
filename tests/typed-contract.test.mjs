import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { analyzeProgram } from "../dist/index.js";
import { resolve } from "node:path";

test("Lastro ItemId survives inference, renaming and an unrelated list in a host program", () => {
	const file = resolve("consumer.ts");
	const hostOptions = { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ESNext, strict: true, skipLibCheck: true };
	const host = ts.createCompilerHost(hostOptions);
	const read = host.readFile;
	const source = `import { itemId as make, deriveTree, parseFile } from "@raikeep/lastro";
const myId=make("Example123");
const alias=myId, renamed=alias;
renamed.slice(0,8);
deriveTree("Example123").storageItemId.substring(0,10);
parseFile("Example123.jpg").itemId.slice(0,8);
const itemId = [1,2]; itemId.slice(0,8);
const ext="pit"; const NAME="Driver.pit";
declare const Deno: { open(path:string): void };
Deno.open("Driver."+ext);
Deno.open("/data/"+NAME);`;
	host.readFile = f => f === file ? source : read(f);
	const program = ts.createProgram([file], hostOptions, host);
	assert.deepEqual(program.getSemanticDiagnostics().map(d=>d.messageText), []);
	assert.deepEqual(analyzeProgram(program).diagnostics.map(d=>[d.ruleId,d.line]), [
		["RAI024",4],["RAI024",5],["RAI024",6],["RAI025",10],["RAI025",11],
	]);
});
