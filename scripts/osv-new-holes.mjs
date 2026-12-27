/**
 * scripts/osv-new-holes.mjs — list the security holes a pull request adds.
 *
 * Reads two osv-scanner JSON reports, one for the base branch and one for
 * the head, and prints each hole (package, version, advisory id) that the
 * head has and the base does not. A hole already on the base branch never
 * counts. Exit 1 when the head adds one, 0 when it adds none.
 */

import fs from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const holesOf = (report) => {
	const holes = new Set();
	for (const result of report?.results ?? []) {
		for (const entry of result.packages ?? []) {
			for (const vulnerability of entry.vulnerabilities ?? []) {
				holes.add(`${entry.package.name}@${entry.package.version} ${vulnerability.id}`);
			}
		}
	}
	return holes;
};

export const newHoles = (base, head) => {
	const known = holesOf(base);
	return [...holesOf(head)].filter((hole) => !known.has(hole)).sort();
};

// An empty or missing report file is a scan that found nothing, such as a
// base branch with no lockfile yet.
const readReport = (file) => {
	const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "";
	return text === "" ? {} : JSON.parse(text);
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const [baseFile, headFile] = process.argv.slice(2);
	const added = newHoles(readReport(baseFile), readReport(headFile));
	for (const hole of added) {
		console.log(`new hole: ${hole}`);
	}
	process.exitCode = added.length > 0 ? 1 : 0;
}
