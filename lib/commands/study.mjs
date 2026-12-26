// `osstrich study collect <owner/repo> [--until <date>] [--limit <n>] [--jobs <n>]
// [--cited <file>] [--sources <file>] --out <folder>`: saves a project's
// decision record for study. Read only: it writes to the folder the caller
// names and prints the counts, nothing else.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { collectStudy, normalizeUntil, parseCited } from '../study-collect.mjs';
import os from 'node:os';
import { loadConfig } from '../config.mjs';
import { createAsk, runStudyTest } from '../study-test.mjs';
import { checkLearning, judgeWith, loadRecord, updateLearning, writeLearning } from '../study-learning.mjs';
import { OsstrichError } from '../errors.mjs';

export const STUDY_USAGE = `usage: osstrich study collect <owner/repo> [--until <date>] [--limit <n>] [--jobs <n>] [--rejected <n>] [--spare <percent>] [--cited <learning file>] [--sources <file>] --out <folder>
       osstrich study write --from <folder> --out <file> [--issues-only]
       osstrich study check <file> --from <folder>
       osstrich study update <file> --from <folder> [--ours <file>] --out <file> [--model <name>]
       osstrich study test <owner/repo> --file <learning file> --from <folder> --out <file> --knowledge-ends <date> [--model <name>]
`;

const OPTIONS = {
  until: { type: 'string' },
  limit: { type: 'string' },
  jobs: { type: 'string' },
  rejected: { type: 'string' },
  spare: { type: 'string' },
  cited: { type: 'string' },
  sources: { type: 'string' },
  out: { type: 'string' },
  from: { type: 'string' },
  ours: { type: 'string' },
  'issues-only': { type: 'boolean' },
  file: { type: 'string' },
  model: { type: 'string' },
  'knowledge-ends': { type: 'string' },
};

function line(label, counts) {
  return `${label}: issues open ${counts.issues.open}, closed ${counts.issues.closed}; pull requests open ${counts.pulls.open}, merged ${counts.pulls.merged}, rejected ${counts.pulls.rejected}\n`;
}

const WRONG = {
  write: ({ file, out, ours }) => !out || file !== undefined || ours !== undefined,
  check: ({ file, out, ours, issuesOnly }) => !file || out !== undefined || ours !== undefined || issuesOnly,
  update: ({ file, out, issuesOnly }) => !file || !out || issuesOnly,
};

async function learning({ sub, file, extra, out, from, ours, issuesOnly, model: modelOption }, deps) {
  const { fs, stdout, stderr, cwd } = deps;
  const isWrite = sub === 'write';
  if (!from || extra.length > 0 || WRONG[sub]({ file, out, ours, issuesOnly })) {
    stderr.write(STUDY_USAGE);
    return 2;
  }
  const dir = path.resolve(cwd, from);
  let record = loadRecord(fs, dir);
  if (sub === 'update') {
    const read = (name) => fs.readFileSync(path.resolve(cwd, name), 'utf8');
    const target = path.resolve(cwd, out);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const oldText = read(file);
    const oursText = ours === undefined ? '' : read(ours);
    const oursItems = parseCited(oursText).items;
    // what the file cites and our own items are collected here when the record lacks them
    const collectMissing = async () => {
      await collectStudy({ repo: record.manifest.repo, until: record.manifest.until, out: dir, citedText: `${oldText}\n${oursText}`, deps });
      record = loadRecord(fs, dir);
    };
    if (oursItems.some(({ repo, number }) => !record.items.has(`${repo}/pull-${number}`) && !record.items.has(`${repo}/issue-${number}`))) {await collectMissing();}
    // the model is reached only when a pair needs judging
    const judge = judgeWith(async (text) => {
      const config = loadConfig({ repoRoot: cwd, fs, env: deps.env, homedir: deps.homedir });
      const model = modelOption ?? config.agent.model;
      if (!model) {throw new OsstrichError('CONFIG', 'osstrich study update: no model named to judge a pair of statements', { hint: 'pass --model or set agent.model' });}
      return await createAsk({ exec: deps.exec, command: config.agent.command ?? '', model, env: deps.env, cwd: os.tmpdir() })(text);
    });
    const attempt = async () => await updateLearning(oldText, record, { ours: oursItems, judge });
    let text;
    try {
      text = await attempt();
    } catch (error) {
      if (!Array.isArray(error.gaps)) {throw error;}
      await collectMissing();
      text = await attempt();
    }
    fs.writeFileSync(target, text);
    stdout.write(`wrote ${out}\n`);
    return 0;
  }
  if (isWrite) {
    const target = path.resolve(cwd, out);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, writeLearning(record, { issuesOnly }));
    stdout.write(`wrote ${out}\n`);
    return 0;
  }
  const problems = checkLearning(fs.readFileSync(path.resolve(cwd, file), 'utf8'), record);
  for (const problem of problems) {stdout.write(`${problem}\n`);}
  stdout.write(problems.length === 0 ? 'learning file ok\n' : `learning file has ${problems.length} fault${problems.length === 1 ? '' : 's'}\n`);
  return problems.length === 0 ? 0 : 1;
}

const TEST_LABELS = { merged: 'merged or rejected', picks: 'what they pick', size: 'size' };

async function testFile({ repo, extra, values }, deps) {
  const { fs, stdout, stderr, cwd } = deps;
  const { file, from, out } = values;
  if (!file || !from || !out || extra.length > 0 || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) {
    stderr.write(STUDY_USAGE);
    return 2;
  }
  const config = loadConfig({ repoRoot: cwd, fs, env: deps.env, homedir: deps.homedir });
  const model = values.model ?? config.agent.model;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'osstrich-study-test-'));
  try {
    const report = await runStudyTest({
      repo,
      fileText: fs.readFileSync(path.resolve(cwd, file), 'utf8'),
      record: loadRecord(fs, path.resolve(cwd, from)),
      model,
      knowledgeEnds: values['knowledge-ends'],
      ask: createAsk({ exec: deps.exec, command: config.agent.command ?? '', model, env: deps.env, cwd: scratch }),
      fs,
      out: path.resolve(cwd, out),
    });
    stdout.write(`hidden items sealed with hash ${report.hash}; model ${model}\n`);
    for (const [name, result] of Object.entries(report.tests)) {
      const missed = (result.misses ?? result.with?.misses ?? []).length;
      stdout.write(`${TEST_LABELS[name]}: ${result.status} (${result.items} items, left out ${JSON.stringify(result.leftOut)}, ${missed} misses)\n`);
    }
    stdout.write(`wrote ${out}\n`);
    return Object.values(report.tests).every((result) => result.status === 'pass') ? 0 : 1;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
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
  const { until, limit, jobs, cited, sources, out, from, ours } = parsed.values;
  if (sub === 'test') {return await testFile({ repo, extra, values: parsed.values }, deps);}
  if (['write', 'check', 'update'].includes(sub)) {return await learning({ sub, file: repo, extra, out, from, ours, issuesOnly: parsed.values['issues-only'] === true, model: parsed.values.model }, deps);}
  if (!out || sub !== 'collect' || extra.length > 0 || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) {
    stderr.write(STUDY_USAGE);
    return 2;
  }
  if (limit !== undefined && !/^[1-9]\d*$/.test(limit)) {
    throw new OsstrichError('CONFIG', `--limit is not a positive number: ${limit}`);
  }
  if (jobs !== undefined && !/^[1-9]\d*$/.test(jobs)) {
    throw new OsstrichError('CONFIG', `--jobs is not a positive number: ${jobs}`);
  }
  if (parsed.values.rejected !== undefined && !/^[1-9]\d*$/.test(parsed.values.rejected)) {
    throw new OsstrichError('CONFIG', `--rejected is not a positive number: ${parsed.values.rejected}`);
  }
  const { spare } = parsed.values;
  if (spare !== undefined && !(/^\d{1,2}$/.test(spare) && Number(spare) <= 90)) {
    throw new OsstrichError('CONFIG', `--spare is not a percent from 0 to 90: ${spare}`);
  }
  const readText = (file) => (file === undefined ? null : fs.readFileSync(path.resolve(cwd, file), 'utf8'));
  const manifest = await collectStudy({
    repo,
    until: normalizeUntil(until),
    limit: limit === undefined ? null : Number(limit),
    out: path.resolve(cwd, out),
    citedText: readText(cited),
    sourcesText: readText(sources),
    jobs: jobs === undefined ? 4 : Number(jobs),
    rejected: parsed.values.rejected === undefined ? null : Number(parsed.values.rejected),
    spare: spare === undefined ? undefined : Number(spare) / 100,
    deps: { ...deps, onWait: (message) => stderr.write(`osstrich study collect: ${message}\n`) },
  });
  stdout.write(line('read', manifest.counts.read));
  stdout.write(line(`exist (${manifest.counts.exist.basis})`, manifest.counts.exist));
  const saved = manifest.pages.filter((page) => page.saved).length;
  stdout.write(`pages saved ${saved} of ${manifest.pages.length}; cited items saved ${manifest.cited.filter((c) => c.saved).length} of ${manifest.cited.length}; items left out ${manifest.leftOut.length}\n`);
  return 0;
}
