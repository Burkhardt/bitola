#!/usr/bin/env node
import { checkProject } from "./cli-project.js";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { providerSource } from "./file-access.js";
import { join, resolve } from "node:path";
import { analyzeFiles, passes, version } from "./index.js";
import { CliHelpStyle } from "@raikeep/lastro";
const style = new CliHelpStyle();
const raw = process.argv.slice(2);
const args = raw.filter((x) => x !== "-n" && x !== "--nologo");
const json = args.includes("--json");
const inputs: { file: string; source: string }[] = [];
const seen = new Set<string>();
function check(file: string, source: string) {
	const path = resolve(file);
	if (!seen.has(path)) inputs.push({ file: providerSource(path) ? path : file, source });
	seen.add(path);
}
function scan(file: string) {
	if (statSync(file).isDirectory()) {
		for (const d of readdirSync(file, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			if (
				!d.isSymbolicLink() && ![".git", "node_modules", "dist", ".next", "coverage"].includes(d.name) &&
				(d.isDirectory() || /\.[cm]?[jt]sx?$/.test(d.name))
			) scan(join(file, d.name));
		}
	} else check(file, readFileSync(file, "utf8"));
}
function main() {
	if (args.includes("--version")) return console.log(version);
	if (args.includes("-v")) return console.log("bitola v" + version);
	const showHelp = !args.length || args.includes("--help") || args.includes("-h");
	if (!json && raw.length === args.length) console.log(style.heading("bitola", version));
	if (showHelp) {
		console.log(
			style.rows([
				[
					"Usage: bitola check [--json] [--fail-on <error|warning|recommendation>] [<paths...>|--stdin [--filename <virtual.ts>]]",
					"",
					"",
				],
				["Options:", "", ""],
				["-h, --help", "\uf059", "print command usage"],
				["-v, --version", "\uea74", "print version info"],
				["-n, --nologo", "\ueb24", "do not display the banner"],
				["--stdin", "\uea7b", "read source from stdin instead of scanning paths"],
				["--filename <name>", "\uea7b", "name for stdin diagnostics (default: stdin.ts)"],
				["--json", "\ueabd", "emit diagnostics and function measurements"],
				["--fail-on <severity>", "\uf071", "minimum severity that blocks the check (default: error)"],
			]).join("\n"),
		);
		return;
	}
	if (args.shift() !== "check") throw Error("Expected check");
	let stdin = false, filename = "", threshold = "error";
	const paths: string[] = [];
	while (args.length) {
		const arg = args.shift()!;
		if (arg === "--stdin") stdin = true;
		else if (arg === "--filename" || arg === "--fail-on") {
			const value = args.shift();
			if (!value || value.startsWith("-")) throw Error("Missing value for " + arg);
			if (arg === "--filename") filename = value;
			else threshold = value;
		} else if (arg === "--json") continue;
		else if (arg.startsWith("-")) throw Error("Unknown option " + arg);
		else paths.push(arg);
	}
	if ((threshold !== "error" && threshold !== "warning" && threshold !== "recommendation") || (stdin && paths.length) || (!stdin && filename)) {
		throw Error("Invalid input options");
	}
	if (stdin) {
		check(filename || "stdin.ts", readFileSync(0, "utf8"));
	} else (paths.length ? paths : ["."]).forEach(scan);
	const result = stdin ? analyzeFiles(inputs) : checkProject(inputs);
	const { diagnostics, measurements, mode } = result;
	const fallback = "fallback" in result ? result.fallback : undefined;
	if (!json && fallback) console.error("Bitola using text mode. " + fallback);
	const ok = passes(diagnostics, threshold);
	if (json) console.log(JSON.stringify({ tool: "bitola", version, ok, mode, fallback, diagnostics, measurements }));
	else {
		for (const d of diagnostics) {
			console.log(
				d.file + "(" + d.line + "," + d.column + ") " +
					style.paint(d.severity + " " + d.ruleId, { error: "31", warning: "93", recommendation: "36" }[d.severity]) + " " + d.message + ". " + d.suggestion,
			);
		}
	}
	process.exitCode = ok ? 0 : 1;
}
try {
	main();
} catch (e) {
	const error = String(e);
	if (json) console.log(JSON.stringify({ tool: "bitola", version, ok: false, diagnostics: [], measurements: [], error }));
	else console.error(style.paint(error, "31"));
	process.exitCode = 2;
}
