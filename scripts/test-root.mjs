/**
 * scripts/test-root.mjs — one temp root folder for each test run.
 *
 * The runner (`run-tests.mjs`) makes `osstrich-run-<pid>` in the temp
 * folder, points TMPDIR at it so every `osstrich-` folder a test makes lands
 * inside, and removes it at the end. A run that is killed cannot remove its
 * root, so the next run removes the roots whose process is gone.
 */

import fs from "node:fs";
import path from "node:path";

export const ROOT_PREFIX = "osstrich-run-";

/**
 * True while a process with this id exists (signal 0 only probes).
 */
export function pidAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM: the process exists but belongs to someone else.
		return error.code === "EPERM";
	}
}

/**
 * Make this run's root inside `base` and return its path.
 */
export function createRoot(base, pid = process.pid) {
	const root = path.join(base, `${ROOT_PREFIX}${pid}`);
	fs.rmSync(root, { force: true, recursive: true });
	fs.mkdirSync(root, { recursive: true });
	return root;
}

/**
 * Remove every root in `base` whose process is gone; return their names.
 */
export function sweepDeadRoots(base, alive = pidAlive) {
	const removed = [];
	for (const name of fs.readdirSync(base)) {
		const match = new RegExp(String.raw`^${ROOT_PREFIX}(\d+)$`, "v").exec(name);
		if (!match || alive(Number(match[1]))) {
			continue;
		}
		fs.rmSync(path.join(base, name), { force: true, recursive: true });
		removed.push(name);
	}
	return removed;
}
