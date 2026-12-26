// Where a command's run directory lives. osstrich keeps nothing between
// runs: with `--out <path>` the caller names the folder and it stays; with
// none the files go in one temporary folder, which is removed when the work
// ends, fails or is interrupted, and the files it held are printed as one
// JSON object on stdout (the progress lines move to stderr, so stdout is
// that JSON alone).
import path from 'node:path';

const SIGNALS = ['SIGINT', 'SIGTERM'];

function readFile(fs, filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  try {
    return filePath.endsWith('.jsonl')
      ? text.split('\n').filter(Boolean).map((line) => JSON.parse(line))
      : JSON.parse(text);
  } catch {
    return text;
  }
}

/** Every file of every run folder under `runsDir`, as
 * `{ <run folder>: { <file name>: <parsed JSON, or the text> } }`. */
export function collectRuns(fs, runsDir) {
  const runs = {};
  for (const entry of fs.readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {continue;}
    const runDir = path.join(runsDir, entry.name);
    runs[entry.name] = Object.fromEntries(
      fs.readdirSync(runDir, { withFileTypes: true })
        .filter((file) => file.isFile())
        .map((file) => [file.name, readFile(fs, path.join(runDir, file.name))]),
    );
  }
  return runs;
}

/**
 * Runs `work(runsDir, runDeps)` and returns its exit code.
 *
 * With `out`, `runsDir` is that path (relative to `deps.cwd`) and nothing is
 * removed. Without it, `runsDir` is a fresh temporary folder under
 * `deps.tmpdir`; it is removed in every ending — a return, a throw, or
 * SIGINT / SIGTERM, which also calls `deps.onInterrupt(signal)` — and a clean
 * run (exit 0) prints its files as JSON on stdout. `runDeps` is `deps`, with
 * stdout pointed at stderr in the temporary case.
 */
export async function withRunsDir(deps, out, work) {
  if (out !== undefined) {
    return work(path.resolve(deps.cwd, out), deps);
  }
  const runsDir = deps.fs.mkdtempSync(path.join(deps.tmpdir, 'osstrich-'));
  const remove = () => deps.fs.rmSync(runsDir, { recursive: true, force: true });
  const handlers = SIGNALS.map((signal) => [signal, () => {
    remove();
    deps.onInterrupt(signal);
  }]);
  for (const [signal, handler] of handlers) {deps.signals.once(signal, handler);}
  try {
    const code = await work(runsDir, { ...deps, stdout: deps.stderr });
    if (code === 0) {
      deps.stdout.write(`${JSON.stringify({ runs: collectRuns(deps.fs, runsDir) }, null, 2)}\n`);
    }
    return code;
  } finally {
    for (const [signal, handler] of handlers) {deps.signals.off(signal, handler);}
    remove();
  }
}
