// `osstrich products` on recorded results of the rules and welcome checks
// (synthetic projects). Nothing here calls GitHub or an agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildProducts, changesSince, orderProjects, parsePrevious, parseTargets } from '../lib/products.mjs';
import { main } from '../lib/cli-core.mjs';

const recorded = JSON.parse(fs.readFileSync(fileURLToPath(new URL('fixtures/products/recorded.json', import.meta.url)), 'utf8'));
const replay = (table) => async (repo) => {
  const value = table[repo];
  if (typeof value === 'string') {throw new TypeError(value);}
  return value;
};
const run = (previous = null, targets = recorded.targets) =>
  buildProducts({ targets, previous, readRules: replay(recorded.rules), readWelcome: replay(recorded.welcome) });

test('products: blocked last, issues-only before them, the rest by merged share then fixed issues', async () => {
  const { projects, changes } = await run();
  assert.deepEqual(projects.map((project) => project.repo), [
    'org-c/open-tie', // 0.6 share, 7 fixed
    'org-a/open-high', // 0.6 share, 5 fixed
    'org-b/open-low', // 0.2
    'org-h/no-outsiders', // no share, 0 fixed
    'org-g/welcome-failed', // welcome failed: no share, no fixed count
    'org-d/issues', // issues-only, though its share is 1
    'org-e/blocked', // blocked, though its share is 1 (targets-file order among the blocked)
    'org-f/rules-failed', // rules failed read as blocked
  ]);
  assert.equal(changes, null);
});

test('products: a failed check is recorded on the entry, never hidden', async () => {
  const { projects } = await run();
  const byRepo = Object.fromEntries(projects.map((project) => [project.repo, project]));
  assert.match(byRepo['org-f/rules-failed'].rulesReason, /rules failed: answer refused/);
  assert.equal(byRepo['org-g/welcome-failed'].welcomeError, 'gh failed');
  assert.equal(byRepo['org-g/welcome-failed'].cutOff, true);
  assert.equal(byRepo['org-e/blocked'].rulesReason, 'rules not read');
  assert.equal(byRepo['org-a/open-high'].rulesReason, null);
  assert.equal(byRepo['org-c/open-tie'].cutOff, true);
  assert.deepEqual(byRepo['org-a/open-high'].conditions, ['disclose-ai']);
});

test('products: the targets order breaks a full tie', () => {
  const same = (repo) => ({ repo, verdict: 'open', mergedShare: 0.5, issuesWithMergedFix: 2 });
  assert.deepEqual(orderProjects([same('o/z'), same('o/a')]).map((entry) => entry.repo), ['o/z', 'o/a']);
  const unknown = { repo: 'o/u', verdict: 'open', mergedShare: 0.5, issuesWithMergedFix: null };
  assert.deepEqual(orderProjects([unknown, same('o/a')]).map((entry) => entry.repo), ['o/a', 'o/u']);
  assert.deepEqual(orderProjects([same('o/a'), unknown]).map((entry) => entry.repo), ['o/a', 'o/u']);
});

test('products: the list of changes since the previous output', async () => {
  const first = await run();
  // The earlier output: a was ahead of c, b was blocked, d had no share change, x was listed and is gone, g was not listed.
  const previous = structuredClone(first.projects)
    .filter((project) => project.repo !== 'org-g/welcome-failed')
    .map((project) => ({ ...project }));
  const byRepo = Object.fromEntries(previous.map((project) => [project.repo, project]));
  previous.splice(0, 2, previous[1], previous[0]);
  byRepo['org-b/open-low'].verdict = 'blocked';
  byRepo['org-a/open-high'].mergedShare = 0.5;
  byRepo['org-a/open-high'].issuesWithMergedFix = 4;
  previous.push({ repo: 'org-x/gone', verdict: 'open', mergedShare: 0.1, issuesWithMergedFix: 0 });

  const { changes } = await run(previous);
  assert.deepEqual(changes, [
    { repo: 'org-c/open-tie', change: 'position', from: 2, to: 1 },
    { repo: 'org-a/open-high', change: 'mergedShare', from: 0.5, to: 0.6 },
    { repo: 'org-a/open-high', change: 'issuesWithMergedFix', from: 4, to: 5 },
    { repo: 'org-a/open-high', change: 'position', from: 1, to: 2 },
    { repo: 'org-b/open-low', change: 'verdict', from: 'blocked', to: 'review-each' },
    { repo: 'org-g/welcome-failed', change: 'added', position: 5 },
    { repo: 'org-d/issues', change: 'position', from: 5, to: 6 },
    { repo: 'org-e/blocked', change: 'position', from: 6, to: 7 },
    { repo: 'org-f/rules-failed', change: 'position', from: 7, to: 8 },
    { repo: 'org-x/gone', change: 'removed', position: 8 },
  ]);
  assert.deepEqual(changesSince(first.projects, first.projects), []);
});

test('products: a changed value that was missing before reads as null', () => {
  const old = [{ repo: 'o/a', verdict: 'open' }];
  const now = [{ repo: 'o/a', verdict: 'open', mergedShare: 0.5, issuesWithMergedFix: 1 }];
  assert.deepEqual(changesSince(old, now).map((change) => [change.change, change.from, change.to]), [['mergedShare', null, 0.5], ['issuesWithMergedFix', null, 1]]);
  const gone = [{ repo: 'o/a', verdict: 'open', mergedShare: 0.5 }];
  assert.deepEqual(changesSince(gone, [{ repo: 'o/a', verdict: 'open' }]).map((change) => [change.from, change.to]), [[0.5, null]]);
});

test('products: the targets file must be a JSON list of owner/repo names, each once; nothing else is read', () => {
  assert.deepEqual(parseTargets('["penpot/penpot"]'), ['penpot/penpot']);
  for (const bad of ['', 'not json', '{}', '[]', '"a/b"', '[1]', '["nope"]', '["a/b","a/b"]', '["a/b/c"]', '[["a/b"]]', '{"targets":["a/b"]}', '[null]']) {
    assert.throws(() => parseTargets(bad), /JSON list of owner\/repo names/, bad);
  }
});

test('products: the previous file must be an output of this command', () => {
  assert.deepEqual(parsePrevious('{"projects":[{"repo":"a/b"}],"changes":null}'), [{ repo: 'a/b' }]);
  for (const bad of ['', 'nope', '[]', '{}', '{"projects":{}}', '{"projects":[1]}', '{"projects":[{"repo":1}]}']) {
    assert.throws(() => parsePrevious(bad), /not an output of this command/, bad);
  }
});

function cliDeps(files, overrides = {}) {
  const out = [];
  const err = [];
  const written = {};
  return {
    deps: {
      collectInventory: () => null,
      fs: { ...fs, readFileSync: (file, ...rest) => (Object.hasOwn(files, file) ? files[file] : fs.readFileSync(file, ...rest)), writeFileSync: (file, text) => { written[file] = text; } },
      exec: async () => ({ stdout: '[]' }),
      fetch: async () => ({ ok: false, status: 404, text: async () => '' }),
      stdout: { write: (s) => { out.push(s); } },
      stderr: { write: (s) => { err.push(s); } },
      env: {},
      agentCommand: 'agent',
      agentModel: null,
      runAgentStage: async () => ({ ok: true }),
      now: () => Date.parse('2026-12-24T10:00:00Z'),
      ...overrides,
    },
    out,
    err,
    written,
  };
}

test('products: the command runs both checks for each target, prints, or writes only to --out', async () => {
  // An empty repository: no rule files (silence needs a recorded answer), no pull requests.
  const answer = { verdict: 'open', conditions: ['disclose-ai'], quotes: [{ claim: 'verdict', sentence: null, address: null, reason: 'no AI rule found' }, { claim: 'disclose-ai', sentence: null, address: null, reason: 'no AI rule found' }] };
  const agent = async (stage) => { fs.writeFileSync(`${stage.cwd}/rules.json`, JSON.stringify(answer)); return { ok: true }; };
  const files = { 't.json': '["org-a/open-high"]' };
  const printed = cliDeps(files, { runAgentStage: agent });
  assert.equal(await main(['products', '--targets', 't.json'], printed.deps), 0);
  const result = JSON.parse(printed.out.join(''));
  assert.equal(result.projects[0].verdict, 'open');
  assert.equal(result.projects[0].mergedShare, null);
  assert.equal(result.changes, null);

  const written = cliDeps({ ...files, 'p.json': JSON.stringify({ projects: [{ repo: 'org-x/gone' }] }) }, { runAgentStage: agent });
  assert.equal(await main(['products', '--targets', 't.json', '--previous', 'p.json', '--out', 'o.json'], written.deps), 0);
  assert.deepEqual(JSON.parse(written.written['o.json']).changes.map((change) => change.change), ['added', 'removed']);
  assert.match(written.out.join(''), /1 projects → o.json/);
});

test('products: usage errors, a bad targets file, a bad previous file and a missing agent exit 2', async () => {
  for (const argv of [['products'], ['products', '--previous', 'p.json'], ['products', '--targets', 't.json', 'extra'], ['products', '--help'], ['products', '--bogus']]) {
    const { deps, out } = cliDeps({ 't.json': '["a/b"]' });
    assert.equal(await main(argv, deps), 2, argv.join(' '));
    assert.match(out.join(''), /usage: osstrich/);
  }
  const bad = cliDeps({ 't.json': '{"a":1}' });
  assert.equal(await main(['products', '--targets', 't.json'], bad.deps), 2);
  assert.match(bad.err.join(''), /osstrich products: FAILED/);
  const badPrevious = cliDeps({ 't.json': '["a/b"]', 'p.json': '[]' });
  assert.equal(await main(['products', '--targets', 't.json', '--previous', 'p.json'], badPrevious.deps), 2);
  assert.match(badPrevious.err.join(''), /not an output of this command/);
  const noAgent = cliDeps({ 't.json': '["a/b"]' }, { agentCommand: null });
  assert.equal(await main(['products', '--targets', 't.json'], noAgent.deps), 2);
  assert.match(noAgent.err.join(''), /no agent command configured/);
});
