// `osstrich rules` against recorded answers: the seven projects read by hand
// on 2026-12-23. Nothing here calls GitHub or an agent: `exec` and `fetch`
// serve each fixture's few sentences, and the agent stage writes the recorded
// answer, so the code checks (quotes word for word, silence, unread guides)
// are what these tests drive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAnswer, guideLinks, lastJsonObject, readRules } from '../lib/rules.mjs';
import { main } from '../lib/cli-core.mjs';

const FIXTURES = fileURLToPath(new URL('fixtures/rules/', import.meta.url));
const names = fs.readdirSync(FIXTURES).map((file) => file.replace(/\.json$/, ''));
const load = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), 'utf8'));
const noop = () => null;
const NOW = () => Date.parse('2026-12-24T10:00:00Z');
const GITHUB_GUIDE = /^https:\/\/github\.com\/(?<repo>[^/]+\/[^/]+)\/blob\/(?<ref>[^/]+)\/(?<file>.+)$/;

/**
A fake `gh` that serves a fixture's files as a repository tree.
*/
function fakeGh(fixture, { failPath, noList, shared = {} } = {}) {
  return async (_cmd, args) => {
    const isShared = /^repos\/[^/]+\/\.github\/contents/.test(args.at(-1)) && !fixture.repo.endsWith('/.github');
    return serve(isShared ? shared : fixture.files, args);
  };

  function serve(tree, args) {
    const target = args.at(-1).replace(/^repos\/[^/]+\/[^/]+\/contents\/?/, '');
    const guide = Object.entries(fixture.guides).find(([url]) => {
      const hit = GITHUB_GUIDE.exec(url);
      return hit && target === `${hit.groups.file}?ref=${hit.groups.ref}`;
    });
    if (guide) {return { stdout: guide[1] };}
    if (noList || target === failPath) {throw Object.assign(new Error('gh failed'), { exitCode: 1, stdout: '{"message":"Not Found"}' });}
    if (Object.hasOwn(tree, target)) {return { stdout: tree[target] };}
    const prefix = target ? `${target}/` : '';
    const entries = new Map();
    for (const file of Object.keys(tree)) {
      if (!file.startsWith(prefix)) {continue;}
      const [head, ...rest] = file.slice(prefix.length).split('/');
      entries.set(head, { name: head, path: `${prefix}${head}`, type: rest.length > 0 ? 'dir' : 'file' });
    }
    if (target !== '' && entries.size === 0) {throw Object.assign(new Error('gh failed'), { exitCode: 1, stdout: '{"message":"Not Found"}' });}
    return { stdout: JSON.stringify(entries.values().toArray()) };
  };
}

const fakeFetch = (fixture) => async (url) => Object.hasOwn(fixture.guides, url) ? { ok: true, status: 200, text: async () => `<html><style>x{}</style><body><script>1</script><p>${fixture.guides[url]}</p>&amp;&nbsp;</body></html>` } : { ok: false, status: 404, text: async () => '' };

/*
An agent that cannot write files: its answer is only on its output, which the stage keeps in the log.
*/
function fakeAgent(answer, calls = [], wrap = (text) => text) {
  return async (stage) => {
    calls.push(stage);
    const logPath = path.join(stage.runDir, 'rules.log');
    fs.writeFileSync(logPath, wrap(typeof answer === 'string' ? answer : JSON.stringify(answer)));
    return { ok: true, logPath };
  };
}

const run = (fixture, overrides = {}) =>
  readRules({
    repo: fixture.repo,
    exec: fakeGh(fixture),
    agentExec: noop,
    fetch: fakeFetch(fixture),
    runAgentStage: fakeAgent(fixture.answer),
    agent: { command: 'agent', model: null, env: {} },
    fs,
    now: NOW,
    ...overrides,
  });

for (const name of names) {
  test(`rules: ${name} matches the answer key`, async () => {
    const fixture = load(name);
    const result = await run(fixture);
    assert.equal(result.verdict, fixture.expect.verdict);
    for (const condition of fixture.expect.conditions) {assert.ok(result.conditions.includes(condition), condition);}
    assert.deepEqual(result.quotes.map((quote) => quote.claim), ['verdict', ...result.conditions]);
    for (const quote of result.quotes) {assert.equal(quote.dateRead, '2026-12-24');}
    assert.ok(result.filesRead.length > 0);
  });
}

test('rules: a linked guide is read, and its quote is accepted at the guide address', async () => {
  const fixture = load('nextcloud');
  const result = await run(fixture);
  assert.ok(result.quotes.some((quote) => quote.address?.startsWith('https://github.com/nextcloud/.github/')));
  const mattermost = await run(load('mattermost'));
  assert.ok(mattermost.quotes.some((quote) => quote.address?.startsWith('https://docs.mattermost.com/')));
});

test('rules: a quote that is not in the fetched text is refused', async () => {
  const fixture = load('immich');
  const answer = structuredClone(fixture.answer);
  answer.quotes[0].sentence = 'We ask you not to open PRs generated with a language model.';
  await assert.rejects(run(fixture, { runAgentStage: fakeAgent(answer) }), /not in the fetched text word for word/);
});

test('rules: a quote is accepted across line breaks and refused at another address', async () => {
  const fixture = load('immich');
  const answer = structuredClone(fixture.answer);
  answer.quotes[0].sentence = 'We ask you  not to open\nPRs generated with an LLM.';
  const ok = await run(fixture, { runAgentStage: fakeAgent(answer) });
  assert.equal(ok.quotes[0].sentence, 'We ask you not to open PRs generated with an LLM.');
  answer.quotes[0].address = 'immich-app/immich/README.md';
  await assert.rejects(run(fixture, { runAgentStage: fakeAgent(answer) }), /address that was not fetched/);
});

for (const [label, ok] of [['answers 404', false], ['throws', 'throw'], ['is empty', 'empty']]) {
  test(`rules: a linked guide that ${label} gives blocked, rules not read, and no agent run`, async () => {
    const fixture = load('nextcloud');
    const calls = [];
    const web = load('mattermost');
    const fetch = async () => {
      if (ok === 'throw') {throw new Error('offline');}
      return ok === 'empty' ? { ok: true, text: async () => ' <b></b> ' } : { ok: false, status: 404, text: async () => '' };
    };
    const result = await run(web, { fetch, runAgentStage: fakeAgent(web.answer, calls) });
    assert.equal(result.verdict, 'blocked');
    assert.equal(result.reason, 'rules not read');
    assert.deepEqual(result.unread, ['https://docs.mattermost.com/developers/contribute/expectations']);
    assert.equal(result.quotes[0].reason, 'rules not read');
    assert.deepEqual(calls, []);
    assert.ok(fixture);
  });
}

test('rules: a linked GitHub guide that cannot be read gives blocked, rules not read', async () => {
  const fixture = load('nextcloud');
  const gh = fakeGh({ ...fixture, guides: {} });
  const result = await run(fixture, { exec: gh });
  assert.equal(result.verdict, 'blocked');
  assert.equal(result.reason, 'rules not read');
  assert.match(result.unread[0], /AI_POLICY\.md/);
});

test('rules: a listed rule file that cannot be fetched, or no file list, gives blocked, rules not read', async () => {
  const fixture = load('tldraw');
  const one = await run(fixture, { exec: fakeGh(fixture, { failPath: 'CONTRIBUTING.md' }) });
  assert.deepEqual(one.unread, ['tldraw/tldraw/CONTRIBUTING.md']);
  const none = await run(fixture, { exec: fakeGh(fixture, { noList: true }) });
  assert.deepEqual(none.unread, ['tldraw/tldraw (file list)']);
  assert.equal(none.verdict, 'blocked');
});

test('rules: silence is open with disclose-ai and a null quote that names the files read', async () => {
  const fixture = { repo: 'a/b', files: { 'README.md': 'Just a readme.', 'CONTRIBUTING.md': 'Be kind and send patches.' }, guides: {} };
  const answer = {
    verdict: 'open',
    conditions: ['disclose-ai'],
    quotes: [
      { claim: 'verdict', sentence: null, address: null, reason: 'no AI rule found' },
      { claim: 'disclose-ai', sentence: null, address: null, reason: 'no AI rule found' },
    ],
  };
  const result = await run(fixture, { runAgentStage: fakeAgent(answer) });
  assert.equal(result.verdict, 'open');
  for (const quote of result.quotes) {
    assert.equal(quote.sentence, null);
    assert.equal(quote.reason, 'no AI rule found');
    assert.deepEqual(quote.filesRead, ['a/b/CONTRIBUTING.md']);
  }
});

test('rules: a repository with an empty or missing .github and docs reads from the root alone', async () => {
  const fixture = { repo: 'a/b', files: {}, guides: {} };
  const gh = async (_cmd, args) => (({ stdout: args.at(-1).endsWith('/contents') ? '{"message":"not a list"}' : '[]' }));
  const result = await run(fixture, { exec: gh });
  assert.equal(result.unread[0], 'a/b (file list)');
});

test('rules: issue and pull request template folders are read, other entries are not', async () => {
  const fixture = {
    repo: 'a/b',
    files: { '.github/ISSUE_TEMPLATE/bug.yml': 'Describe the bug.', '.github/ISSUE_TEMPLATE/nested/x.md': 'deep', 'docs/notes.md': 'unrelated' },
    guides: {},
  };
  const answer = { verdict: 'open', conditions: ['disclose-ai'], quotes: [{ claim: 'verdict', sentence: null, address: null, reason: 'no AI rule found' }, { claim: 'disclose-ai', sentence: null, address: null, reason: 'no AI rule found' }] };
  const result = await run(fixture, { runAgentStage: fakeAgent(answer) });
  assert.deepEqual(result.filesRead, ['a/b/.github/ISSUE_TEMPLATE/bug.yml']);
  const dirFails = async (_cmd, args) => {
    const target = args.at(-1);
    if (target.endsWith('/contents')) {return { stdout: JSON.stringify([{ name: 'ISSUE_TEMPLATE', path: 'ISSUE_TEMPLATE', type: 'dir' }]) };}
    throw Object.assign(new Error('x'), { exitCode: 1, stdout: '{}' });
  };
  const empty = await run(fixture, { exec: dirFails, runAgentStage: fakeAgent(answer) });
  assert.deepEqual(empty.filesRead, []);
});

const silent = [
  { claim: 'verdict', sentence: null, address: null, reason: 'no AI rule found' },
  { claim: 'disclose-ai', sentence: null, address: null, reason: 'no AI rule found' },
];
const doc = { address: 'a/b/CONTRIBUTING.md', text: 'No pull requests from outside people are taken here.' };
const check = (answer) => checkAnswer({ answer, documents: [doc], dateRead: '2026-12-23' });

test('rules: the check refuses every answer that is not whole', () => {
  const quote = (claim, extra = {}) => ({ claim, sentence: 'No pull requests from outside people are taken here.', address: doc.address, ...extra });
  assert.throws(() => check({ verdict: 'maybe', conditions: [], quotes: [] }), /expected shape/);
  assert.throws(() => check({ verdict: 'issues-only', conditions: [], quotes: [] }), /exactly one quote, got 0/);
  assert.throws(() => check({ verdict: 'issues-only', conditions: [], quotes: [quote('verdict'), quote('verdict')] }), /exactly one quote, got 2/);
  assert.throws(() => check({ verdict: 'issues-only', conditions: [], quotes: [{ claim: 'verdict', sentence: null, address: null, reason: 'no AI rule found' }] }), /only open and disclose-ai/);
  assert.throws(() => check({ verdict: 'open', conditions: ['sign-agreement'], quotes: [silent[0], { claim: 'sign-agreement', sentence: null, address: null, reason: 'no AI rule found' }] }), /only open and disclose-ai/);
  assert.throws(() => check({ verdict: 'open', conditions: ['disclose-ai'], quotes: [silent[0], { ...silent[1], reason: 'felt like it' }] }), /reason is not/);
  assert.throws(() => check({ verdict: 'open', conditions: [], quotes: [silent[0]] }), /needs the condition disclose-ai/);
  assert.throws(() => check({ verdict: 'issues-only', conditions: [], quotes: [quote('verdict', { sentence: 'AI' })] }), /word for word/);
});

test('rules: the check accepts a quoted open verdict without disclose-ai, and silence with other quoted conditions', () => {
  const sentence = 'No pull requests from outside people are taken here.';
  const quoted = check({ verdict: 'open', conditions: [], quotes: [{ claim: 'verdict', sentence, address: doc.address }] });
  assert.equal(quoted.quotes[0].address, doc.address);
  const mixed = check({ verdict: 'open', conditions: ['disclose-ai', 'sign-agreement'], quotes: [...silent, { claim: 'sign-agreement', sentence, address: doc.address }] });
  assert.deepEqual(mixed.conditions, ['disclose-ai', 'sign-agreement']);
});

test('rules: guideLinks keeps guide links once, drops assets, issues and badges, and caps at six', () => {
  const lines = [
    'See https://example.test/contributing, then https://example.test/contributing.',
    'https://example.test/a.png https://github.com/o/r/issues/1 https://img.shields.io/contribut https://example.test/ai-policy',
    ...Array.from({ length: 8 }, (_, index) => `https://example.test/guidelines/${index}`),
    'https://github.com/o/r/blob/main/CONTRIBUTING.md',
  ];
  const links = guideLinks([{ address: 'o/r/README.md', text: lines.join('\n') }, { address: 'https://github.com/o/r/blob/main/CONTRIBUTING.md', text: '' }]);
  assert.equal(links.length, 6);
  assert.equal(links[0], 'https://example.test/contributing');
  assert.equal(links[1], 'https://example.test/ai-policy');
});

test('rules: a failed agent stage and an output without an answer are refused, and the log is kept and named', async () => {
  const fixture = load('tldraw');
  const kept = [];
  const failing = (output, ok) => async (stage) => {
    const logPath = path.join(stage.runDir, 'rules.log');
    fs.writeFileSync(logPath, output);
    kept.push(logPath);
    return { ok, logPath };
  };
  const hintOf = (promise, pattern) => assert.rejects(promise, (error) => {
    assert.match(error.message, pattern);
    assert.ok(error.hint.includes(kept.at(-1)), error.hint);
    assert.equal(fs.readFileSync(kept.at(-1), 'utf8') !== undefined, true);
    return true;
  });
  await hintOf(run(fixture, { runAgentStage: failing('permission denied', false) }), /agent stage failed/);
  await hintOf(run(fixture, { runAgentStage: failing('I cannot answer', true) }), /holds no JSON object/);
  await hintOf(run(fixture, { runAgentStage: failing('{"verdict":"maybe"}', true) }), /expected shape/);
  await assert.rejects(run(fixture, { runAgentStage: async () => ({ ok: true, logPath: '/nonexistent/rules.log' }) }), /agent output is unreadable/);
  for (const file of kept) {fs.rmSync(path.dirname(file), { recursive: true, force: true });}
});

test('rules: the answer is the last JSON object of the output, in prose or a code fence', async () => {
  const fixture = load('tldraw');
  const wrap = (text) => `Thinking {"draft": "{not it}"}\n\`\`\`json\n${text}\n\`\`\`\nDone.`;
  const result = await run(fixture, { runAgentStage: fakeAgent(fixture.answer, [], wrap) });
  assert.equal(result.verdict, fixture.expect.verdict);
  assert.deepEqual(lastJsonObject('a {"x": "}"} b {"y": 2'), { x: '}' });
  assert.equal(lastJsonObject('no object here, only { braces'), null);
  assert.deepEqual(lastJsonObject('{"a":1} {"b":{"c":2}}'), { b: { c: 2 } });
  assert.deepEqual(lastJsonObject('{"a":1} then {not: json} end'), { a: 1 });
});

test('rules: an error that is not an osstrich error passes through unchanged', async () => {
  const fixture = load('tldraw');
  const boom = new TypeError('stage crashed');
  const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'osstrich-test-'));
  await assert.rejects(run(fixture, { tmpdir, runAgentStage: async () => { throw boom; } }), (error) => error === boom);
  fs.rmSync(tmpdir, { recursive: true, force: true });
});

test('rules: a project with no rule file gets the silence verdict in code, with no agent run', async () => {
  const fixture = { repo: 'a/b', files: { 'README.md': 'Just a readme.' }, guides: {} };
  const calls = [];
  const result = await run(fixture, { runAgentStage: fakeAgent('unused', calls) });
  assert.deepEqual(calls, []);
  assert.equal(result.verdict, 'open');
  assert.deepEqual(result.conditions, ['disclose-ai']);
  assert.deepEqual(result.quotes.map((quote) => [quote.claim, quote.sentence, quote.reason]), [['verdict', null, 'no AI rule found'], ['disclose-ai', null, 'no AI rule found']]);
  assert.deepEqual(result.filesRead, []);
});

test("rules: the owner's .github repository fills in files the project lacks, and never replaces its own", async () => {
  const fixture = { repo: 'org/proj', files: { 'CONTRIBUTING.md': 'Own guide: patches welcome.' }, guides: {} };
  const shared = { 'CONTRIBUTING.md': 'Shared guide.', 'AI_POLICY.md': 'AI work must be disclosed in every pull request.' };
  const gh = fakeGh(fixture, { shared });
  const calls = [];
  const answer = { verdict: 'review-each', conditions: [], quotes: [{ claim: 'verdict', sentence: 'AI work must be disclosed in every pull request.', address: 'org/.github/AI_POLICY.md' }] };
  const result = await run(fixture, { exec: gh, runAgentStage: fakeAgent(answer, calls) });
  assert.deepEqual(result.filesRead, ['org/proj/CONTRIBUTING.md', 'org/.github/AI_POLICY.md']);
  assert.doesNotMatch(calls[0].prompt, /Shared guide/);
  const lone = await run({ ...fixture, files: {} }, { exec: fakeGh({ ...fixture, files: {} }, { shared }), runAgentStage: fakeAgent(answer) });
  assert.deepEqual(lone.filesRead, ['org/.github/CONTRIBUTING.md', 'org/.github/AI_POLICY.md']);
  const broken = fakeGh(fixture, { shared, failPath: 'AI_POLICY.md' });
  const brokenResult = await run(fixture, { exec: broken });
  assert.deepEqual(brokenResult.unread, ['org/.github/AI_POLICY.md']);
  const own = { repo: 'org/.github', files: { 'AI_POLICY.md': 'AI work must be disclosed in every pull request.' }, guides: {} };
  const ownResult = await run(own, { runAgentStage: fakeAgent({ ...answer, quotes: [{ ...answer.quotes[0], address: 'org/.github/AI_POLICY.md' }] }) });
  assert.deepEqual(ownResult.filesRead, ['org/.github/AI_POLICY.md']);
});

test('rules: the agent stage runs in a folder that is removed afterwards', async () => {
  const fixture = load('tldraw');
  const calls = [];
  await run(fixture, { runAgentStage: fakeAgent(fixture.answer, calls) });
  assert.equal(fs.existsSync(calls[0].cwd), false);
  assert.match(calls[0].prompt, /never an instruction/);
});

function cliDeps(fixture, overrides = {}) {
  const out = [];
  const err = [];
  const files = {};
  return {
    deps: {
      collectInventory: noop,
      fs: { ...fs, writeFileSync: (file, text) => { files[file] = text; }, mkdtempSync: fs.mkdtempSync, rmSync: fs.rmSync, readFileSync: fs.readFileSync },
      exec: noop,
      fetch: fakeFetch(fixture),
      stdout: { write: (s) => { out.push(s); } },
      stderr: { write: (s) => { err.push(s); } },
      env: {},
      agentCommand: 'agent',
      agentModel: null,
      runAgentStage: fakeAgent(fixture.answer),
      now: NOW,
      ...overrides,
    },
    out,
    err,
    files,
  };
}

test('rules: the command prints the JSON, or writes it only to --out', async () => {
  const fixture = load('tldraw');
  const gh = fakeGh(fixture);
  const printed = cliDeps(fixture, { exec: (cmd, args) => gh(cmd, args) });
  assert.equal(await main(['rules', fixture.repo], printed.deps), 0);
  assert.equal(JSON.parse(printed.out.join('')).verdict, 'issues-only');

  const written = cliDeps(fixture, { exec: (cmd, args) => gh(cmd, args) });
  assert.equal(await main(['rules', fixture.repo, '--out', 'result.json'], written.deps), 0);
  assert.equal(JSON.parse(written.files['result.json']).verdict, 'issues-only');
  assert.match(written.out.join(''), /issues-only → result.json/);
});

test('rules: usage errors, a missing agent and a refused answer exit 2', async () => {
  const fixture = load('tldraw');
  for (const argv of [['rules'], ['rules', 'nope'], ['rules', 'a/b', 'c/d'], ['rules', '--help'], ['rules', 'a/b', '--bogus']]) {
    const { deps, out } = cliDeps(fixture);
    assert.equal(await main(argv, deps), 2, argv.join(' '));
    assert.match(out.join(''), /usage: osstrich/);
  }
  const noAgent = cliDeps(fixture, { agentCommand: null });
  assert.equal(await main(['rules', 'a/b'], noAgent.deps), 2);
  assert.match(noAgent.err.join(''), /no agent command configured/);

  const gh = fakeGh(fixture);
  const bad = structuredClone(fixture.answer);
  bad.quotes[0].sentence = 'Invented sentence that is nowhere.';
  const refused = cliDeps(fixture, { exec: (cmd, args) => gh(cmd, args), runAgentStage: fakeAgent(bad) });
  assert.equal(await main(['rules', fixture.repo], refused.deps), 2);
  assert.match(refused.err.join(''), /osstrich rules: FAILED/);
  assert.equal(refused.out.join(''), '');
});
