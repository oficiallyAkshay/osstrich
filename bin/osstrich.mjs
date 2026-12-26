#!/usr/bin/env node
// Entry point: wires real fs/exec/prompts into whichever command was named,
// and maps every thrown OsstrichError (or anything unexpected) to the exit
// codes described in lib/errors.mjs.
import os from 'node:os';
import fs, { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import * as prompts from '@clack/prompts';
import { loadEnv } from '../lib/env.mjs';
import { formatFailure } from '../lib/errors.mjs';
import { dispatchCore } from '../lib/cli-dispatch.mjs';
import * as initCommand from '../lib/commands/init.mjs';
import * as configCommand from '../lib/commands/config.mjs';
import * as envCommand from '../lib/commands/env.mjs';
import * as statusCommand from '../lib/commands/status.mjs';
import * as studyCommand from '../lib/commands/study.mjs';

export const USAGE = `usage: osstrich <command> [options]

Commands:
  init [--yes]                     detect tooling and write .osstrich.json
  config get|set <key> [value]     read or write a dotted config key
  env list                         show which env vars osstrich reads (never values)
  env set <NAME> [value]           set one env var (via dotenvx when detected)
  status --out <path> [--run <id>] show the phases of a run in that folder
  study collect <owner/repo> --out <folder> [--until <date>] [--limit <n>] [--jobs <n>] [--cited <file>] [--sources <file>]
                                   save a project's decision record for study (read only)
  study write --from <folder> --out <file> [--issues-only]
                                   turn that record into a learning file; every lesson has a source
  study check <file> --from <folder>
                                   check a learning file against the record (exit 1 on a fault)
  study update <file> --from <folder> [--ours <file>] --out <file> [--model <name>]
                                   carry a learning file to a newer record; contradicted lessons retire
  study test <owner/repo> --file <file> --from <folder> --out <file> --knowledge-ends <date> [--model <name>]
                                   test a learning file on decisions it has not seen (exit 1 unless all three pass)
  discover [--out <path>] [--table|--build]
                                   judge upstream candidates; --build builds
  build [--out <path>] [<owner/repo#n|url>]
                                   run one contribution to a merged PR
  rules <owner/repo> [--out <file>] [--against <file>]  read a project's rules into one verdict
  welcome <owner/repo> [--days 90] [--out <file>]  count merged work from occasional outsiders
  products --targets <file> [--previous <file>]    order projects by rules and welcome
  lane check <folder>              check the four parts of a lane can be read
  propose <owner/repo> --issue <n>|--problem <file> --lane <folder> --out <folder>
                                   build a fix or design proposal; opens nothing
  scrub                            check a draft for personal/internal info
  leak                             check the tree, a release file or a proposal for private words
  recheck                          re-verify a previously tracked contribution
  record --dir <runDir> [counts]   append the counts a session knows to a run record
`;

const CORE_COMMANDS = new Set(['discover', 'build', 'rules', 'welcome', 'products', 'lane', 'propose', 'scrub', 'leak', 'recheck', 'record']);

export function buildDeps({ argv = process.argv, env = process.env } = {}) {
  const cwd = process.cwd();
  const homedir = os.homedir();
  const mergedEnv = loadEnv({ repoRoot: cwd, fs, env });
  return {
    fs,
    env: mergedEnv,
    stdout: process.stdout,
    stderr: process.stderr,
    exec: execa,
    prompts,
    homedir,
    cwd,
    argv,
    fetch,
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    now: Date.now,
  };
}



export async function main(argv, deps) {
  const [command, ...rest] = argv;

  if (!command) {
    deps.stderr.write(USAGE);
    return 2;
  }
  if (command === '--help' || command === '-h') {
    deps.stdout.write(USAGE);
    return 0;
  }

  try {
    if (command === 'init') {return await initCommand.run(rest, deps);}
    if (command === 'config') {return await configCommand.run(rest, deps);}
    if (command === 'env') {return await envCommand.run(rest, deps);}
    if (command === 'status') {return await statusCommand.run(rest, deps);}
    if (command === 'study') {return await studyCommand.run(rest, deps);}
    if (CORE_COMMANDS.has(command)) {return await dispatchCore(command, rest, deps);}

    deps.stderr.write(USAGE);
    return 2;
  } catch (error) {
    deps.stderr.write(formatFailure(command, error));
    return 2;
  }
}

/* c8 ignore start -- exercised via the bin, not unit tests */
function isMain() {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
}

if (isMain()) {
  const deps = buildDeps();
  process.exitCode = await main(process.argv.slice(2), deps);
}
/* c8 ignore stop */

export {formatFailure} from '../lib/errors.mjs';