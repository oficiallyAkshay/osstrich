// `osstrich status [--run <id>]` — one line per phase of a run: name,
// state, attempts, and the last error if the phase failed. Defaults to the
// run that started last among the runs holding a status.json under the
// current repository's runs folder in the state dir; exits 2 when none exists.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.mjs';
import { readStatus, statusFilePath } from '../status.mjs';
import { newestRun } from '../run.mjs';

export async function run(argv, deps) {
  const { fs, env, stdout, stderr, cwd, homedir } = deps;
  let requestedRun;
  try {
    ({ run: requestedRun } = parseArgs({ args: argv, options: { run: { type: 'string' } }, strict: true }).values);
  } catch {
    // --help, -h, an unknown flag or a stray word: usage, never a run read.
    stderr.write('usage: osstrich status [--run <id>]\n');
    return 2;
  }
  const config = loadConfig({ repoRoot: cwd, fs, env, homedir });

  const runId = requestedRun ?? newestRun({ runsDir: config.runsDir, fs, accept: (_name, dir) => fs.existsSync(statusFilePath(dir)) });
  if (!runId) {
    stderr.write('no run exists\n');
    return 2;
  }

  const runDir = path.join(config.runsDir, runId);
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
