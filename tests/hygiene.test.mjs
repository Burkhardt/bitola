import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { analyze, analyzeFiles, analyzeProgram } from "../dist/index.js";

const hits = (id, source, file = "main.ts") => analyze(file, source).diagnostics.filter(d => d.ruleId === id);
const ladder = n => "function choose(x){" + Array.from({length:n}, (_,i) => 'if(x==="'+i+'")return '+i+';').join("else ") + "}";
const rows = (n, content) => "const catalog = [" + Array(n).fill("{"+content+"}").join(",") + "]";
const cases = [
	["RAI039", "f(['a','b','c']);g(['a','b','c'])", "f(['a','b','c']);g(['a','b','d'])"],
	["RAI039", "f(['a','b','c','d','e','f'])", "f(['a b','b','c','d','e','f'])"],
	["RAI040", ladder(8), ladder(7)],
	["RAI040", "function f(){let a,b,c,d,e,f;"+ "\n".repeat(149)+"}", "function f(){let a,b,c,d,e;"+ "\n".repeat(149)+"}"],
	["RAI041", 'Os.CloudRoot("OneDrive")', 'Os.CloudRoot(Os.Config.LiveDataCloud)'],
	["RAI041", 'const x=arg ?? "DropboxMedia"', 'const x={openapi:"3.1.0",schemaVersion:"1.2.3"}'],
	["RAI041", 'use("5.1.1")', 'const VERSION="5.1.1"'],
	["RAI042", rows(10,"k:2"), rows(9,"k:2")],
	["RAI044", rows(3,"name:'x',binary:'x',gamma:1.0,offset:0,defaultWinner:false"), rows(3,"hasToken:false,count:1")],
	["RAI045", 'new Deno.Command(cmd,{args:line.split(" ")})', 'new Deno.Command(cmd,{args:argv})'],
	["RAI045", String.raw`JSON.parse(x.replace(/\/\/.*$/gm, ""))`, 'JSON5.parse(\'{url:"https://host"}\')'],
	["RAI045", 'JSON.parse(output.stdout)', 'try{JSON.parse(output.stdout)}catch(e){throw e}'],
	["RAI045", 'x.slice(x.indexOf("{"),x.lastIndexOf("}")+1)', 'x.split("===WORKER_JSON===")'],
	["RAI046", 'const s=["print(1)","print(2)"].join("\\n");ctx.exec({cmd:"python3",args:["-"],stdin:s})', 'ctx.exec({cmd:"python3",args:["worker.py"]})'],
	["RAI046", 'async function f(){const g=()=>Deno.statSync(p)}','async function f(){const g=()=>Deno.stat(p)}'],
	["RAI047", 'await ctx.exec({cmd:"git",args:["push","origin"]})','const r=await ctx.exec({cmd:"git",args:["push"]});if(r.code)throw Error()'],
	["RAI047", 'for(let i=0;i<5;i++){await poll();if(done)break}', 'for(let i=0;i<5;i++){await poll();if(done)break}if(!done)throw Error()'],
	["RAI048", 'new RegExp(`v${oldVersion}`)', 'new RegExp(`v${RegExp.escape(oldVersion)}`)'],
	["RAI048", 'const API_TOKEN=env ?? "0123456789abcdef"', 'const hasToken=Boolean(env)'],
];
for (const [i,[id,bad,good]] of cases.entries()) test(id + " boundaries " + i, () => {
	assert.equal(hits(id,bad)[0]?.severity, "recommendation");
	assert.equal(hits(id,good).length, 0);
	for (const sep of [":"," --"]) assert.equal(hits(id,"// bitola-ignore "+id+sep+" intentional\n"+bad).length,0);
	assert.equal(hits(id,bad,"x.generated.ts").length,0);
});
test("file exemptions and workspace-only diagnostics", () => {
	for (const f of ["x.test.ts","x.spec.ts"]) assert.equal(hits("RAI039", cases[0][1], f).length,0);
	for (const f of ["lastro/src/config.ts","Amafu/src/scan.ts","x.test.ts"]) assert.equal(hits("RAI041", cases[4][1], f).length,0);
	assert.equal(hits("RAI043","export const unused=1").length,0);
	const inputs = [{file:"a.ts",source:'export const used=1, unused=2; call("rsb@host")'}, {file:"b.ts",source:'import {used} from "./a"; call("rsb@host",used)'}];
	const rows = analyzeFiles(inputs).diagnostics;
	assert.equal(rows.filter(d=>d.ruleId==="RAI041").length,2);
	assert.equal(rows.filter(d=>d.ruleId==="RAI043").length,1);
	assert.equal(analyzeFiles(inputs,{publicFiles:["a.ts"]}).diagnostics.some(d=>d.ruleId==="RAI043"),false);
});

test("host program sees aliases, excludes an unrelated list and resolves literal paths", () => {
	const path = "sample.ts";
	const source = `type ItemId=string & {readonly __itemId:true};
declare const src:ItemId;
const a=src,b=a; b.slice(0,8);
const itemId=[1,2]; itemId.slice(0,8);
declare const file:"Driver.pit";
// bitola-ignore RAI025 -- no
Deno.open(file);
const broken:number="type errors belong to the host";`;
	const opts={target:ts.ScriptTarget.ESNext};
	const host=ts.createCompilerHost(opts), read=host.readFile;
	host.readFile=p=>p===path?source:read(p);
	const program=ts.createProgram([path],opts,host);
	const result=analyzeProgram(program,program.getTypeChecker(),[program.getSourceFile(path)]);
	assert.equal(result.mode,"typed");
	assert.deepEqual(result.diagnostics.map(d=>[d.ruleId,d.line]),[["RAI024",3],["RAI025",7]]);
});

test("CLI respects Deno exports, checks test references and reports fallback", () => {
	const root=mkdtempSync(join(tmpdir(),"bitola-"));
	try {
		writeFileSync(join(root,"deno.json"),JSON.stringify({exports:"./public.ts"}));
		writeFileSync(join(root,"public.ts"),"export const api=1");
		writeFileSync(join(root,"internal.ts"),"export const dead=1");
		const run=()=>JSON.parse(spawnSync(process.execPath,["dist/cli.js","check","--json",root],{encoding:"utf8"}).stdout);
		assert.equal(run().mode,"typed");
		assert.deepEqual(run().diagnostics.map(d=>d.ruleId),["RAI043"]);
		writeFileSync(join(root,"use.test.ts"),'import {dead} from "./internal.ts"; print(dead); import "jsr:some";');
		const result=run();
		assert.equal(result.mode,"text");
		assert.match(result.fallback,/Deno/);
		assert.deepEqual(result.diagnostics,[]);
	} finally {rmSync(root,{recursive:true,force:true});}
});

test("project suppressions for exports require a reason", () => {
	for (const sep of [":"," --"]) {
		const inputs = (why) => [{file:"a.ts",source:"// bitola-ignore RAI043"+sep+" "+why+"\nexport const api=1"}, {file:"b.ts",source:"export {}"}];
		assert.equal(analyzeFiles(inputs("public contract")).diagnostics.length,0);
		assert.equal(analyzeFiles(inputs("")).diagnostics[0].ruleId,"RAI043");
	}
});

test("typed tsconfig CLI and text stdin preserve different analysis modes", () => {
	const dir=mkdtempSync(join(tmpdir(),"bitola-"));
	try {
		writeFileSync(join(dir,"tsconfig.json"),"{}");
		const source='type ItemId=string & {readonly __itemId:true};declare const renamed:ItemId; renamed.slice(0,8)';
		writeFileSync(join(dir,"main.ts"),source);
		const run=(...args)=>JSON.parse(spawnSync(process.execPath,["dist/cli.js","check","--json",...args],{input:source,encoding:"utf8"}).stdout);
		const project=run(dir);
		assert.equal(project.mode,"typed");
		assert.equal(project.diagnostics[0].ruleId,"RAI024");
		assert.equal(run("--stdin").mode,"text");
	} finally {rmSync(dir,{recursive:true,force:true});}
});

test("Deno stdin writer detects encoded concatenation without flagging ordinary text", () => {
	const prefix = 'const p=new Deno.Command("python3",{args:["-"],stdin:"piped"}).spawn();const w=p.stdin.getWriter();';
	assert.equal(hits("RAI046", prefix+'w.write(new TextEncoder().encode("print(" + x + ")"))').length,1);
	assert.equal(hits("RAI046", prefix+'w.write(new TextEncoder().encode(input))').length,0);
});

test("large executable objects are not catalogs", () => {
	assert.equal(hits("RAI042", "export const runner={run(){"+ "go();\n".repeat(65)+"}}").length,0);
});
