/**
 * lib/lane.mjs — a lane is a folder with `lane.json` that names four parts:
 * `taste` (what good looks like), `runbook` (how to do the work), `targets`
 * (a JSON list of `owner/repo` names, in the wanted order) and `scoring`
 * (how to judge a result). A part is a path relative to the folder, an
 * absolute path, or one that starts with `${NAME}`. osstrich knows nothing
 * else about a kind of work: the folder is the only place that does.
 * The contract is on one page: skill/references/lanes.md.
 */
import path from 'node:path';
import { z } from 'zod';
import { OsstrichError } from './errors.mjs';

export const PARTS = ['taste', 'runbook', 'targets', 'scoring'];

const VARIABLE_RE = /^\$\{(?<name>[A-Za-z_]\w*)\}(?<rest>.*)$/;
const TargetsSchema = z.array(z.string().regex(/^[\w.-]+\/[\w.-]+$/));

/** The file a path value names, resolved against `base`; or the name of the
 * environment variable it starts with when that one is not set. */
export function resolveLanePath(value, base, env) {
  const hit = VARIABLE_RE.exec(value);
  if (!hit) {return { file: path.resolve(base, value) };}
  const set = env[hit.groups.name];
  return set === undefined || set === '' ? { unset: hit.groups.name } : { file: path.resolve(base, path.join(set, hit.groups.rest)) };
}

function readPart({ part, value, dir, env, fs }) {
  if (typeof value !== 'string' || value === '') {return { problem: `${part}: lane.json does not name it` };}
  const { file, unset } = resolveLanePath(value, dir, env);
  if (unset) {return { problem: `${part}: the variable ${unset} is not set` };}
  try {
    return { text: fs.readFileSync(file, 'utf8') };
  } catch {
    return { problem: `${part}: cannot be read` };
  }
}

/**
 * Read a lane. Returns `{ problems, lane }`: `lane` is null when any part is
 * missing, unset or unreadable, and `problems` names each one.
 */
export function readLane({ folder, fs, env, cwd }) {
  const dir = path.resolve(cwd, folder);
  let spec;
  try {
    spec = JSON.parse(fs.readFileSync(path.join(dir, 'lane.json'), 'utf8'));
  } catch {
    return { problems: ['lane.json: cannot be read as JSON'], lane: null };
  }
  const problems = [];
  const texts = {};
  for (const part of PARTS) {
    const read = readPart({ part, value: spec?.[part], dir, env, fs });
    if (read.problem) {problems.push(read.problem);} else {texts[part] = read.text;}
  }
  if (texts.targets !== undefined) {
    try {
      texts.targets = TargetsSchema.parse(JSON.parse(texts.targets));
    } catch {
      problems.push('targets: not a JSON list of owner/repo names');
    }
  }
  return { problems, lane: problems.length > 0 ? null : texts };
}

/**
 * `readLane`, or a refusal that names every problem.
 */
export function requireLane(options) {
  const { problems, lane } = readLane(options);
  if (lane) {return lane;}
  throw new OsstrichError('CONFIG', `lane refused: ${problems.join('; ')}`, { hint: 'see skill/references/lanes.md' });
}
