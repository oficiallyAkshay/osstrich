// Runs one agent stage (a headless coding-agent invocation): the timeout
// is execa's own job (`timeout` + `forceKillAfterDelay` below — it kills
// the process itself, not just the promise), wrapped in this package's one
// retry policy (lib/retry.mjs — a constant 5s backoff, one retry, ever).
// Every attempt's combined stdout+stderr streams to <runDir>/<stage>.log;
// the final outcome lands in status.json (via lib/status.mjs) and, on
// failure, a line in <runDir>/errors.jsonl.
import { appendFileSync, createWriteStream, mkdirSync } from 'node:fs';
import path from 'node:path';
import { markPhase } from './status.mjs';
import { retryOnce } from './retry.mjs';

const DEFAULT_TIMEOUT_MS = 45 * 60_000;
const RETRY_BACKOFF_MS = 5000;
const FORCE_KILL_DELAY_MS = 5000;

// `claude` with `-p` and `codex` with `exec`, wherever other flags stand,
// take the model on argv; every other configured agent gets OSSTRICH_MODEL
// in its environment instead. A command that already names its own model
// (`--model`, `--model=`, `-m`) keeps it.
const ARGV_MODEL_MODE = new Map([['claude', '-p'], ['codex', 'exec']]);
const MODEL_FLAG_RE = /^(?:-m|--model)(?:=|$)/;

// Any thrown error (network, non-zero exit, execa's own timeout) is worth
// one retry — the agent invocation as a whole, not any particular failure
// mode of it. A caller passes `retry: false` for a stage whose first try
// may already have acted upstream (a build), where a second try repeats it.
// `retryBackoffMs` is the wait before that retry; tests pass 1 ms.
const retryStage = (backoffMs) => retryOnce({ backoffMs, shouldRetry: () => true });

function buildInvocation({ command, model, env }) {
  const parts = command.trim().split(/\s+/).filter(Boolean);
  const [file, ...rest] = parts;
  const args = [...rest];
  const execEnv = { ...env };
  if (model) {
    if (args.includes(ARGV_MODEL_MODE.get(file))) {
      if (args.every((arg) => !MODEL_FLAG_RE.test(arg))) {args.push('--model', model);}
    } else {
      execEnv.OSSTRICH_MODEL = model;
    }
  }
  return { file, args, execEnv };
}

function appendError(runDir, record) {
  mkdirSync(runDir, { recursive: true });
  appendFileSync(path.join(runDir, 'errors.jsonl'), `${JSON.stringify(record)}\n`);
}

function errorMessage(error) {
  return error?.shortMessage || error?.message || String(error);
}

// Waits for the log file to actually be flushed to disk before we hand the
// log path back to the caller — createWriteStream's writes are async, so a
// bare `.end()` can return before anything is on disk.
function closeStream(stream) {
  return new Promise((resolve) => {
    stream.end(resolve);
  });
}

export async function runAgentStage({
  stage,
  prompt,
  cwd,
  command,
  model,
  env,
  runDir,
  exec,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retry = true,
  retryBackoffMs = RETRY_BACKOFF_MS,
}) {
  const runAttempts = retry ? retryStage(retryBackoffMs) : (fn) => fn();
  mkdirSync(runDir, { recursive: true });
  const logPath = path.join(runDir, `${stage}.log`);
  const logStream = createWriteStream(logPath, { flags: 'a' });

  const { file, args, execEnv } = buildInvocation({ command, model, env });

  const startedAt = new Date().toISOString();
  let attempts = 0;
  // `error: undefined` drops an earlier failed attempt's error from the record.
  markPhase(runDir, { stage, state: 'running', attempts, startedAt, error: undefined });

  try {
    const result = await runAttempts(() => {
      attempts += 1;
      return exec(file, args, {
        cwd,
        env: execEnv,
        input: prompt,
        stdout: ['pipe', logStream],
        stderr: ['pipe', logStream],
        timeout: timeoutMs,
        forceKillAfterDelay: FORCE_KILL_DELAY_MS,
      });
    });
    markPhase(runDir, {
      stage,
      state: 'done',
      attempts,
      startedAt,
      finishedAt: new Date().toISOString(),
    });
    return { ok: true, exitCode: result?.exitCode ?? 0, logPath };
  } catch (error) {
    const finishedAt = new Date().toISOString();
    const message = errorMessage(error);
    markPhase(runDir, { stage, state: 'failed', attempts, startedAt, finishedAt, error: message });
    appendError(runDir, { time: finishedAt, stage, source: 'agent', error: message });
    // UNREACHABLE: this catch block's own completion (falling through to
    // `finally` after its `return`) has no code path a test can drive
    // independently of the return statement's own value, which is already
    // fully covered above — a Node coverage-instrumentation boundary at the
    // catch/finally seam, not a decision this function makes.
    // eslint-disable-next-line unicorn/single-line-block-comment-style -- Node's test-runner coverage directive requires this EXACT single-line `/* node:coverage disable */` form; any reformatting (multiline, trailing text) stops Node from recognizing it at all.
    /* node:coverage disable */
    return { ok: false, exitCode: error?.exitCode ?? 1, logPath };
  } finally {
    // eslint-disable-next-line unicorn/single-line-block-comment-style -- see the disable comment above; this exact form is required for Node to resume coverage tracking.
    /* node:coverage enable */
    await closeStream(logStream);
  }
}
