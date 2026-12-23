// `osstrich study collect <owner/repo> [--until <date>] [--limit <n>]
// [--cited <file>] [--sources <file>] --out <folder>`: saves a project's
// decision record for study. Read only: it writes to the folder the caller
// names and prints the counts, nothing else.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { collectStudy, normalizeUntil } from '../study-collect.mjs';
import { OsstrichError } from '../errors.mjs';

export const STUDY_USAGE = `usage: osstrich study collect <owner/repo> [--until <date>] [--limit <n>] [--cited <learning file>] [--sources <file>] --out <folder>
`;

const OPTIONS = {
  until: { type: 'string' },
  limit: { type: 'string' },
  cited: { type: 'string' },
  sources: { type: 'string' },
  out: { type: 'string' },
};

function line(label, counts) {
  return `${label}: issues open ${counts.issues.open}, closed ${counts.issues.closed}; pull requests open ${counts.pulls.open}, merged ${counts.pulls.merged}, rejected ${counts.pulls.rejected}\n`;
}

export async function run(argv, deps) {
  const { fs, stdout, stderr, cwd } = deps;
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch {
    stderr.write(STUDY_USAGE);
    return 2;
  }
  const [sub, repo, ...extra] = parsed.positionals;
  const { until, limit, cited, sources, out } = parsed.values;
  if (!out || sub !== 'collect' || extra.length > 0 || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) {
    stderr.write(STUDY_USAGE);
    return 2;
  }
  if (limit !== undefined && !/^[1-9]\d*$/.test(limit)) {
    throw new OsstrichError('CONFIG', `--limit is not a positive number: ${limit}`);
  }
  const readText = (file) => (file === undefined ? null : fs.readFileSync(path.resolve(cwd, file), 'utf8'));
  const manifest = await collectStudy({
    repo,
    until: normalizeUntil(until),
    limit: limit === undefined ? null : Number(limit),
    out: path.resolve(cwd, out),
    citedText: readText(cited),
    sourcesText: readText(sources),
    deps,
  });
  stdout.write(line('read', manifest.counts.read));
  stdout.write(line(`exist (${manifest.counts.exist.basis})`, manifest.counts.exist));
  const saved = manifest.pages.filter((page) => page.saved).length;
  stdout.write(`pages saved ${saved} of ${manifest.pages.length}; cited items saved ${manifest.cited.filter((c) => c.saved).length} of ${manifest.cited.length}\n`);
  return 0;
}
