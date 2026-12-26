// `osstrich status --out <path> [--run <id>]` — one line per phase of a run:
// name, state, attempts, and the last error if the phase failed. osstrich
// keeps nothing between runs, so it reads only the folder the caller names:
// the run named by --run, else the run that started last among the runs
// holding a status.json there; exits 2 when none exists.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readStatus, statusFilePath } from '../status.mjs';
import { newestRun } from '../run.mjs';

export async function run(argv, deps) {
  const { fs, stdout, stderr, cwd } = deps;
  let requestedRun;
  let out;
  try {
    ({ run: requestedRun, out } = parseArgs({ args: argv, options: { run: { type: 'string' }, out: { type: 'string' } }, strict: true }).values);
  } catch {
    // --help, -h, an unknown flag or a stray word: usage, never a run read.
    stderr.write('usage: osstrich status --out <path> [--run <id>]\n');
    return 2;
  }
  if (out === undefined) {
    stderr.write('usage: osstrich status --out <path> [--run <id>]\n');
    return 2;
  }
  const runsDir = path.resolve(cwd, out);

  const runId = requestedRun ?? newestRun({ runsDir, fs, accept: (_name, dir) => fs.existsSync(statusFilePath(dir)) });
  if (!runId) {
    stderr.write('no run exists\n');
    return 2;
  }

  const runDir = path.join(runsDir, runId);
  const status = readStatus(runDir, { fs });
  if (!status) {
    stderr.write(`no run exists: ${runId}\n`);
    return 2;
  }

  for (const phase of status.phases ?? []) {
    const errorPart = phase.error ? ` error=${phase.error}` : '';
    stdout.write(`${phase.stage} ${phase.state} attempts=${phase.attempts}${errorPart}\n`);
  }
  return 0;
}
