/**
 * shared/osstrich-run.mjs — run-directory lifecycle for `osstrich`: open an
 * attempt directory, write each phase's partial as the pipeline goes, and
 * append the closing record line.
 *
 * WHY A DIRECTORY, NOT A DATABASE ROW
 * -------------------------------------
 * `osstrich discover` is a long chain (inventory → rank → infer → upstream)
 * that reads live GitHub state and can be interrupted or re-run mid-way
 * (`.claude/skills/osstrich/references/discover.md` "the gate" and Decision
 * 6 in the build plan). Plain JSON files on disk, one per phase, are
 * trivially resumable and trivially diffable across attempts — no schema,
 * no migration, and every partial survives a crash by construction (each
 * `writePartial` call is a single synchronous write, never buffered across
 * phases). A caller's own durable ledger row, if it has one (see
 * `onRunEnd` below), is layered on TOP of this for cross-run observability;
 * the directory itself is the source of truth for what a given run
 * actually produced.
 *
 * ATTEMPT NUMBERING
 * ------------------
 * `<runsDir>/<YYYY-MM-DD>-<slug>-attempt-<N>/`, N counted per (date, slug)
 * pair starting at 1 — a re-run of the same slug on the same day gets its
 * own numbered directory rather than overwriting the first attempt's
 * partials, so a bad run is never silently clobbered.
 *
 * RESUME
 * ------
 * `resume: true` skips the "make a new attempt" step and reuses the newest
 * existing attempt directory for `slug` (newest by the `started_at` in its
 * `progress.json`, see `newestRun` — a run resumed the day after it started
 * still finds it). A caller
 * (`scripts/osstrich.mjs`) tells which phases already have a partial by
 * reading each phase's own `<phase>.json` straight out of that directory,
 * never from this function's return value.
 *
 * INJECTABLE SEAMS
 * -----------------
 * `fs` defaults to real `node:fs` (synchronous calls throughout — every
 * write here is small); `now`
 * defaults to `Date.now`. Both are overridden by this package's own test
 * suite for this module.
 *
 * WHY `onRunEnd`, NOT A HARDCODED SIDE EFFECT
 * -----------------------------------------------
 * This module never names a database, a ledger, or any other consumer-repo
 * concept — its only durable output is `run-record.jsonl`. A caller that
 * wants a run's close to also do something else (write a row to its own
 * observability store, ping a webhook) hands `finishRun` an `onRunEnd`
 * callback; `.osstrich.json`'s `hooks.runEnd` is how the CLI resolves one.
 * The callback is awaited but never allowed to take the CLI down with it —
 * a throwing hook is caught and recorded as a `hook_error` gap line
 * alongside (never instead of) the run's own JSONL record, which is the
 * thing that must never be lost.
 */

import * as nodeFs from "node:fs";
import path from "node:path";

const ATTEMPT_DIR_RE = /^(?<date>\d{4}-\d{2}-\d{2})-(?<slug>.+)-attempt-(?<attempt>\d+)$/;
const PROGRESS_FILE = "progress.json";
const RECORD_FILE = "run-record.jsonl";

/** The session-supplied record fields (`finishRun`'s `record` argument) —
 * everything not in this list is filled from `progress.json`'s
 * `started_at` or the run directory's own name, never from `record`. */
const RECORD_FIELDS = [
	"projects_inventoried",
	"bottom_n",
	"candidates",
	"funded",
	"deferred",
	"give_back_only",
	"gate_migrated",
	"gate_upstream",
	"prs_opened",
	"review_rounds",
	"fork_patches_retired",
	"hand_patches_retired",
];

function isoDate(ms) {
	return new Date(ms).toISOString().slice(0, 10);
}

/** Every existing `<date>-<slug>-attempt-<N>` directory under `runsDir` for
 * this exact `slug`. An unreadable/missing `runsDir` reads as "none yet" —
 * the first `openRun` call for a brand-new runs root must not throw. */
function listAttempts(runsDir, slug, fs) {
	let entries;
	try {
		entries = fs.readdirSync(runsDir, { withFileTypes: true });
	} catch {
		return [];
	}
	const out = [];
	for (const entry of entries) {
		if (typeof entry.isDirectory === "function" && !entry.isDirectory()) {continue;}
		const m = entry.name.match(ATTEMPT_DIR_RE);
		if (!m || m.groups.slug !== slug) {continue;}
		out.push({ name: entry.name, date: m.groups.date, attempt: Number(m.groups.attempt) });
	}
	return out;
}

function readProgress(dir, fs) {
	try {
		return JSON.parse(fs.readFileSync(path.join(dir, PROGRESS_FILE), "utf8"));
	} catch {
		return { started_at: null };
	}
}

/**
 * The name of the newest run directory under `runsDir` that
 * `accept(name, dir)` keeps, or `null` when none does (or `runsDir` cannot
 * be listed). Newest is the latest `started_at` that `openRun` writes to
 * `progress.json` when it creates the run — never the directory name,
 * where attempt 10 sorts before attempt 2, nor a file's mtime, which a
 * later stage in an older run moves. A run with no readable `started_at`
 * sorts last. Each caller keeps its own filter: `openRun`'s resume (one
 * slug), `build` without a target (runs with a `verdict.json`) and
 * `status` (runs with a `status.json`).
 *
 * @param {{runsDir: string, fs?: typeof import("node:fs"), accept: (name: string, dir: string) => boolean}} args
 * @returns {string|null}
 */
export function newestRun({ runsDir, fs = nodeFs, accept }) {
	let names;
	try {
		names = fs.readdirSync(runsDir);
	} catch {
		return null;
	}
	let newest = null;
	let newestMs = -Infinity;
	for (const name of names) {
		const dir = path.join(runsDir, name);
		if (!accept(name, dir)) {continue;}
		const ms = Date.parse(readProgress(dir, fs).started_at) || -Infinity;
		if (newest !== null && ms <= newestMs) {continue;}
		newest = name;
		newestMs = ms;
	}
	return newest;
}

/**
 * @param {object} args
 * @param {string} args.runsDir
 * @param {string} args.slug
 * @param {() => number} [args.now]
 * @param {typeof import("node:fs")} [args.fs]
 * @param {boolean} [args.resume] — reuse the newest existing attempt for
 *   `slug` instead of creating a new one; falls back to creating a fresh
 *   attempt when none exists yet.
 * @returns {{dir: string}}
 */
export function openRun({ runsDir, slug, now = Date.now, fs = nodeFs, resume = false }) {
	const attempts = listAttempts(runsDir, slug, fs);

	if (resume && attempts.length > 0) {
		const names = new Set(attempts.map((a) => a.name));
		return { dir: path.join(runsDir, newestRun({ runsDir, fs, accept: (name) => names.has(name) })) };
	}

	const date = isoDate(now());
	let attempt = attempts.filter((a) => a.date === date).length + 1;
	// The parent (`runsDir`) creation stays idempotent (`recursive: true`,
	// never throws if it already exists) — only the per-attempt leaf
	// directory needs the exists-check below, since that's the thing two
	// racing callers must never both "successfully" claim.
	fs.mkdirSync(runsDir, { recursive: true });
	let dir = path.join(runsDir, `${date}-${slug}-attempt-${attempt}`);
	// `mkdirSync` WITHOUT `recursive` throws EEXIST when the directory is
	// already there — that's what lets a second racing caller notice another
	// process just claimed this attempt number and advance instead of
	// silently overwriting its partials (see module doc's ATTEMPT NUMBERING).
	for (;;) {
		try {
			fs.mkdirSync(dir, { recursive: false });
			break;
		} catch (error) {
			if (error.code !== "EEXIST") {throw error;}
			attempt += 1;
			dir = path.join(runsDir, `${date}-${slug}-attempt-${attempt}`);
		}
	}
	const progress = { started_at: new Date(now()).toISOString() };
	fs.writeFileSync(path.join(dir, PROGRESS_FILE), `${JSON.stringify(progress, null, 2)}\n`);
	return { dir };
}

/**
 * Write `<dir>/<phase>.json`, plus `<dir>/<phase>.md` when `data.markdown`
 * is a string (the rank phase's rendered table — anything with a
 * human-readable rendering alongside its JSON). `--resume` finds a phase's
 * partial by reading `<phase>.json` itself; the agent stages' phase record
 * is `status.json` (lib/status.mjs).
 *
 * @param {string} dir
 * @param {string} phase
 * @param {object} data
 * @param {{fs?: typeof import("node:fs")}} [opts]
 * @returns {{jsonPath: string, mdPath: string|null}}
 */
export function writePartial(dir, phase, data, { fs = nodeFs } = {}) {
	const jsonPath = path.join(dir, `${phase}.json`);
	fs.writeFileSync(jsonPath, `${JSON.stringify(data, null, 2)}\n`);

	let mdPath = null;
	if (data && typeof data.markdown === "string") {
		mdPath = path.join(dir, `${phase}.md`);
		fs.writeFileSync(mdPath, data.markdown);
	}

	return { jsonPath, mdPath };
}

/**
 * Append one line to `<dir>/run-record.jsonl`. Called more than once across
 * a run's lifetime is BY DESIGN: `discover` calls it once with the four
 * counts it knows at close, and the session's later `osstrich record`
 * invocation calls it again on the same directory once the funded/deferred
 * verdict is decided — each call is one more line, a running log of what
 * was known when, never a read-modify-write of a single row.
 *
 * `onRunEnd(record, {dir})`, when supplied, is awaited AFTER the JSONL line
 * is already durably written — see module doc's "WHY onRunEnd" section. A
 * throwing (or rejecting) hook never propagates out of `finishRun`, and
 * never risks the line that already landed: it is caught and recorded as
 * one more `run-record.jsonl` line (`{run_id, gap: "hook_error: ..."}`)
 * rather than losing the failure silently.
 *
 * @param {string} dir
 * @param {object} record — the session-supplied counts; see RECORD_FIELDS.
 * @param {object} [opts]
 * @param {typeof import("node:fs")} [opts.fs]
 * @param {() => number} [opts.now]
 * @param {(record: object, ctx: {dir: string}) => (void|Promise<void>)} [opts.onRunEnd]
 * @returns {Promise<string>} the path written to
 */
export async function finishRun(dir, record, { fs = nodeFs, now = Date.now, onRunEnd = null } = {}) {
	const progress = readProgress(dir, fs);
	const runId = path.basename(dir);
	const nowIso = new Date(now()).toISOString();

	const line = { run_id: runId, started_at: progress.started_at || null, finished_at: nowIso };
	// A count the caller did not give is null: "not known" is a different
	// fact than "zero of these."
	for (const field of RECORD_FIELDS) {
		line[field] = record?.[field] ?? null;
	}

	const recordPath = path.join(dir, RECORD_FILE);
	fs.appendFileSync(recordPath, `${JSON.stringify(line)}\n`);

	if (onRunEnd) {
		try {
			await onRunEnd(line, { dir });
		} catch (error) {
			fs.appendFileSync(recordPath, `${JSON.stringify({ run_id: runId, gap: `hook_error: onRunEnd failed: ${error?.message || error}` })}\n`);
		}
	}

	return recordPath;
}
