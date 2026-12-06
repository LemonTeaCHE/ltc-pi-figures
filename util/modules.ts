import { findPackageJSON } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getPackageDir } from "@earendil-works/pi-coding-agent";

let aliases: Readonly<Record<string, string>> | undefined;

export function hostModuleAliases(): Readonly<Record<string, string>> {
	if (aliases) return aliases;
	const base = pathToFileURL(join(getPackageDir(), "package.json"));
	const entries: Record<string, string> = {};
	for (const name of ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", "@earendil-works/pi-tui", "typebox"]) {
		const file = findPackageJSON(name, base);
		if (!file) throw new Error(`The Pi host cannot resolve ${name}.`);
		const pkg = JSON.parse(readFileSync(file, "utf8"));
		const entry = typeof pkg.exports === "string" ? pkg.exports : pkg.exports?.["."]?.import ?? pkg.exports?.["."]?.default ?? pkg.module ?? pkg.main;
		if (typeof entry !== "string") throw new Error(`The Pi host does not expose the ${name} entry.`);
		entries[name] = resolve(dirname(file), entry);
	}
	const subpaths: Record<string, string> = {};
	for (const api of ["transform-messages", "openai-completions", "openai-responses-shared", "constrained-sampling"]) {
		subpaths[`@earendil-works/pi-ai/api/${api}`] = join(dirname(entries["@earendil-works/pi-ai"]!), "api", `${api}.js`);
	}
	for (const subpath of ["value", "compile"]) subpaths[`typebox/${subpath}`] = join(dirname(entries.typebox!), subpath, "index.mjs");
	return aliases = { ...subpaths, ...entries };
}
