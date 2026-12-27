/**
 * scripts/release-due.mjs — decide whether a release is due.
 *
 * A release is due when a file that users run (a path `package.json` lists in
 * "files", or `package.json` itself) changed between the newest release tag
 * and HEAD. The pull request check and the release workflow both run this, so
 * they never disagree. With no release tag yet, every tracked file counts as
 * changed. The next version is the newest tag with its patch number raised.
 *
 * Prints `due=<true|false>`, `tag=<newest tag or empty>` and `next=<version>`
 * lines, and appends the same lines to the file named by GITHUB_OUTPUT.
 * Always exits 0 unless git fails.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

const TAG = /^v(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)$/;

const parse = (tag) => {
	const { major, minor, patch } = TAG.exec(tag)?.groups ?? {};
	return major === undefined ? undefined : [Number(major), Number(minor), Number(patch)];
};

export const newestTag = (tags) =>
	tags
		.filter((tag) => TAG.test(tag))
		.sort((a, b) => {
			const [x, y] = [parse(a), parse(b)];
			return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
		})
		.at(-1) ?? "";

export const nextVersion = (tag) => {
	const parts = parse(tag) ?? [0, 0, 0];
	return `${parts[0]}.${parts[1]}.${tag === "" ? 1 : parts[2] + 1}`;
};

// A listed folder holds every path under it; a listed file is itself.
export const runsForUsers = (file, listed) =>
	file === "package.json" ||
	listed.some((entry) => file === entry || file.startsWith(`${entry}/`));

export const releaseDue = (changed, listed) => changed.some((file) => runsForUsers(file, listed));

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).split("\n").filter(Boolean);

export const decide = () => {
	const listed = JSON.parse(fs.readFileSync("package.json", "utf8")).files;
	const tag = newestTag(git("tag", "--list", "v*"));
	const changed = tag === "" ? git("ls-files") : git("diff", "--name-only", `${tag}..HEAD`);
	return { due: releaseDue(changed, listed), tag, next: nextVersion(tag) };
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const { due, tag, next } = decide();
	const lines = `due=${due}\ntag=${tag}\nnext=${next}\n`;
	process.stdout.write(lines);
	if (process.env.GITHUB_OUTPUT) {
		fs.appendFileSync(process.env.GITHUB_OUTPUT, lines);
	}
}
