#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type Diagnostic, inspect, version } from "./index.js";
import { CliHelpStyle } from "@raikeep/lastro";
const style = new CliHelpStyle();
const raw = process.argv.slice(2);
const args = raw.filter((x) => x !== "-n" && x !== "--nologo");
const json = args.includes("--json");
const diagnostics: Diagnostic[] = [];
function scan(file: string) {
	if (statSync(file).isDirectory()) {
		for (const d of readdirSync(file, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			if (
				!d.isSymbolicLink() && ![".git", "node_modules", "dist"].includes(d.name) &&
				(d.isDirectory() || /\.[cm]?[jt]sx?$/.test(d.name))
			) scan(join(file, d.name));
		}
	} else diagnostics.push(...inspect(file, readFileSync(file, "utf8")).map((r) => r.diagnostic));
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
					"Usage: bitola check [--json] [--fail-on <warning|error>] [<paths...>|--stdin [--filename <virtual.ts>]]",
					"",
					"",
				],
				["Options:", "", ""],
				["-h, --help", "\uf059", "print command usage"],
				["-v, --version", "\uea74", "print version info"],
				["-n, --nologo", "\ueb24", "do not display the banner"],
				["--stdin", "\uea7b", "read source from stdin instead of scanning paths"],
				["--filename <name>", "\uea7b", "name for stdin diagnostics (default: stdin.ts)"],
				["--json", "\ueabd", "emit machine-readable diagnostics"],
				["--fail-on <severity>", "\uf071", "fail on warning or error (default: error)"],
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
	if (!["error", "warning"].includes(threshold) || (stdin && paths.length) || (!stdin && filename)) {
		throw Error("Invalid input options");
	}
	if (stdin) {
		diagnostics.push(...inspect(filename || "stdin.ts", readFileSync(0, "utf8")).map((x) => x.diagnostic));
	} else (paths.length ? paths : ["."]).forEach(scan);
	const ok = !diagnostics.some((d) => d.severity === "error" || threshold === "warning");
	if (json) console.log(JSON.stringify({ tool: "bitola", version, ok, diagnostics }));
	else {for (const d of diagnostics) {
			console.log(
				d.file + "(" + d.line + "," + d.column + ") " +
					style.paint(d.ruleId, d.severity === "error" ? "31" : "93") + " " + d.message + ". " + d.suggestion,
			);
		}}
	process.exitCode = ok ? 0 : 1;
}
try {
	main();
} catch (e) {
	const error = String(e);
	if (json) console.log(JSON.stringify({ tool: "bitola", version, ok: false, diagnostics: [], error }));
	else console.error(style.paint(error, "31"));
	process.exitCode = 2;
}
