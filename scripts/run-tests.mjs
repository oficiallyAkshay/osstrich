/**
 * scripts/run-tests.mjs — run `node <args>` with one temp root.
 *
 * Removes the roots of dead runs, makes this run's root, runs node with
 * TMPDIR set to it, and removes the root when node ends or this process is
 * told to stop. Its exit code is node's.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import process from "node:process";
import { createRoot, sweepDeadRoots } from "./test-root.mjs";

const base = os.tmpdir();
sweepDeadRoots(base);
const root = createRoot(base);

const child = spawn(process.execPath, process.argv.slice(2), {
	env: { ...process.env, TMPDIR: root },
	stdio: "inherit",
});

const remove = () => {
	fs.rmSync(root, { force: true, recursive: true });
};

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
	process.on(signal, () => {
		child.kill(signal);
	});
}

child.on("close", (code, signal) => {
	remove();
	process.exitCode = signal ? 1 : code;
});
