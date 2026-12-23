// `osstrich welcome` against one recorded project (synthetic data in the shape
// of the GitHub REST answers). Nothing here calls GitHub: `exec` serves the
// fixture page by page. The counter below is written separately from lib/ and
// counts the same raw data a different way; both must give the same numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readWelcome, median, occasionalOutsiders, closedNumbers, MAX_PAGES, PER_PAGE, ANSWER_BATCH, CAUTION } from '../lib/welcome.mjs';
import { main } from '../lib/cli-core.mjs';

const fixture = JSON.parse(fs.readFileSync(fileURLToPath(new URL('fixtures/welcome/sample.json', import.meta.url)), 'utf8'));
const NOW = () => Date.parse(fixture.now);
const DAY = 86_400_000;

const asAuthor = (user) => (user ? { login: user.login, type: user.type ?? 'User' } : null);
const asEvent = (event) => ({ author: asAuthor(event.user), authorAssociation: event.author_association, createdAt: event.created_at ?? event.submitted_at, submittedAt: event.submitted_at });

function graphqlNode(comments, number) {
  const list = (key) => (comments[key] ?? []).map((event) => asEvent(event));
  const inline = list(`pulls/${number}/comments`);
  return {
    comments: { nodes: list(`issues/${number}/comments`) },
    reviews: { nodes: list(`pulls/${number}/reviews`) },
    reviewThreads: { nodes: inline.length === 0 ? [] : [{ comments: { nodes: inline } }] },
  };
}

function serve({ pulls = fixture.pulls, issues = fixture.issues, comments = fixture.comments, failPage = null, failComments = false, badShape = false, remaining = () => 5000 } = {}) {
  const calls = [];
  const exec = async (_cmd, args) => {
    const [, url] = args;
    calls.push(url);
    if (url === 'rate_limit') {return { stdout: JSON.stringify({ resources: { core: { remaining: remaining(calls) } } }) };}
    if (url === 'graphql') {
      const query = args.find((arg) => arg.startsWith('query='));
      const numbers = query.matchAll(/p(?<n>\d+): pullRequest/g).map((m) => Number(m.groups.n)).toArray();
      if (failComments && numbers.includes(4)) {throw Object.assign(new Error('boom'), { exitCode: 1, stdout: '{"message":"Server Error"}' });}
      return { stdout: JSON.stringify({ data: { repository: Object.fromEntries(numbers.map((n) => [`p${n}`, graphqlNode(comments, n)])) } }) };
    }
    if (badShape) {return { stdout: '{"message":"x"}' };}
    const [pathPart, query = ''] = url.split('?', 2);
    const params = new URLSearchParams(query);
    const page = Number(params.get('page') ?? 1);
    const slice = (list) => JSON.stringify(list.slice((page - 1) * PER_PAGE, page * PER_PAGE));
    if (/\/pulls$/.test(pathPart)) {
      if (failPage === page) {throw Object.assign(new Error('boom'), { exitCode: 1, stdout: '{"message":"Server Error"}' });}
      return { stdout: slice(pulls) };
    }
    if (/\/issues$/.test(pathPart)) {
      assert.ok(params.get('since'), 'the issue list is cut at the window start');
      return { stdout: slice(issues) };
    }
    throw new Error(`unexpected call ${url}`);
  };
  return { exec, calls };
}

/**
The separate counter: plain loops over the raw fixture, no shared code.
*/
function countByHand(data, days) {
  const since = Date.parse(data.now) - days * DAY;
  const window = data.pulls.filter((pr) => Date.parse(pr.closed_at) >= since);
  const perLogin = new Map();
  const insiderLogin = new Set();
  for (const pr of window) {
    perLogin.set(pr.user.login, (perLogin.get(pr.user.login) ?? 0) + 1);
    const bot = pr.user.type === 'Bot' || pr.user.login.endsWith('[bot]');
    if (bot || ['MEMBER', 'OWNER', 'COLLABORATOR'].includes(pr.author_association)) {insiderLogin.add(pr.user.login);}
  }
  let closed = 0;
  let merged = 0;
  const toMerge = [];
  const toAnswer = [];
  for (const pr of window) {
    if (insiderLogin.has(pr.user.login) || perLogin.get(pr.user.login) > 3) {continue;}
    closed += 1;
    const opened = Date.parse(pr.created_at);
    if (pr.merged_at) {
      merged += 1;
      toMerge.push((Date.parse(pr.merged_at) - opened) / DAY);
    }
    const times = [];
    for (const list of [`issues/${pr.number}/comments`, `pulls/${pr.number}/reviews`, `pulls/${pr.number}/comments`]) {
      for (const event of data.comments[list] ?? []) {
        if (event.user === null) {continue;}
        const isBot = event.user.type === 'Bot';
        const isMember = ['MEMBER', 'OWNER', 'COLLABORATOR'].includes(event.author_association);
        if (!isBot && isMember && event.user.login !== pr.user.login) {times.push(Date.parse(event.created_at ?? event.submitted_at));}
      }
    }
    if (times.length > 0) {toAnswer.push((Math.min(...times) - opened) / DAY);}
  }
  const middle = (list) => {
    if (list.length === 0) {return null;}
    list.sort((a, b) => a - b);
    const mid = Math.floor(list.length / 2);
    return Math.round((list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2) * 100) / 100;
  };
  const linked = new Set();
  for (const pr of window) {
    if (!pr.merged_at || insiderLogin.has(pr.user.login) || perLogin.get(pr.user.login) > 3) {continue;}
    const hit = /(?:closes|fixes|resolves)\s+(?:o\/r\s*)?#(?<number>\d+)/i.exec(pr.body ?? '');
    if (hit) {linked.add(Number(hit.groups.number));}
  }
  let fixedIssues = 0;
  for (const issue of data.issues) {
    if (!issue.pull_request && Date.parse(issue.closed_at) >= since && linked.has(issue.number)) {fixedIssues += 1;}
  }
  return { closed, merged, medianDaysToFirstAnswer: middle(toAnswer), medianDaysToMerge: middle(toMerge), issuesWithMergedFix: fixedIssues };
}

test('welcome: the command and the separate counter give the same numbers on the recorded project', async () => {
  const { exec } = serve();
  const result = await readWelcome({ repo: fixture.repo, exec, now: NOW });
  const hand = countByHand(fixture, 90);
  assert.deepEqual(
    { closed: result.closed, merged: result.merged, medianDaysToFirstAnswer: result.medianDaysToFirstAnswer, medianDaysToMerge: result.medianDaysToMerge, issuesWithMergedFix: result.issuesWithMergedFix },
    hand,
  );
  // The recorded numbers themselves: 8 closed, 4 merged, 3 issues fixed by those merges.
  assert.equal(result.closed, 8);
  assert.equal(result.merged, 4);
  assert.equal(result.mergedShare, 0.5);
  assert.equal(result.issuesWithMergedFix, 3);
  assert.equal(result.allClosed, 17);
  assert.equal(result.cutOff, false);
  assert.deepEqual(result.cutOffReasons, []);
  assert.equal(result.caution, CAUTION);
  assert.match(result.caution, /private member of an organisation/);
});

test('welcome: bots, members, collaborators and authors of more than three pull requests are left out', () => {
  const numbers = occasionalOutsiders(fixture.pulls.filter((pr) => pr.closed_at >= '2026-09-24')).map((pr) => pr.number).toSorted((a, b) => a - b);
  assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6, 15, 17]);
  for (const left of [7, 8, 9, 10, 11, 12, 13, 14, 18]) {assert.ok(!numbers.includes(left), `#${left}`);}
});

test('welcome: only a member answer counts, and the first one wins', async () => {
  const { exec } = serve();
  const result = await readWelcome({ repo: fixture.repo, exec, now: NOW });
  // #1: 0.25 days (collaborator review; the bot, the author and a plain contributor do not count),
  // #3: 2, #4: 2, #15: 0.75. Median of the four: 1.375.
  assert.equal(result.medianDaysToFirstAnswer, 1.38);
  assert.equal(result.medianDaysToMerge, 3);
});

test('welcome: a window that is not read whole says so, for a failed page, a failed comment read and the page limit', async () => {
  const many = Array.from({ length: PER_PAGE * 2 + 5 }, (_, index) => ({ ...fixture.pulls[0], number: 1000 + index, user: { login: `user-${index}`, type: 'User' } }));
  const failed = await readWelcome({ repo: 'o/r', exec: serve({ pulls: many, failPage: 2 }).exec, now: NOW });
  assert.equal(failed.cutOff, true);
  assert.deepEqual(failed.cutOffReasons.filter((reason) => /pull request page 2/.test(reason)).length, 1);

  const comments = await readWelcome({ repo: fixture.repo, exec: serve({ failComments: true }).exec, now: NOW });
  assert.equal(comments.cutOff, true);
  assert.match(comments.cutOffReasons.join(','), /first answers of 8 pull requests could not be read/);

  const endless = Array.from({ length: PER_PAGE * MAX_PAGES + 1 }, (_, index) => ({ ...fixture.pulls[0], number: index, user: { login: `u${index}`, type: 'User' } }));
  const { exec, calls } = serve({ pulls: endless, issues: [], comments: {} });
  const limit = await readWelcome({ repo: 'o/r', exec, now: NOW });
  assert.equal(limit.cutOff, true);
  assert.match(limit.cutOffReasons.join(','), /pull request window not finished after 100 pages/);
  assert.equal(calls.filter((url) => /\/pulls\?/.test(url)).length, MAX_PAGES);
});

test('welcome: every page of the window is read, not the first 300 only', async () => {
  const many = Array.from({ length: 450 }, (_, index) => ({
    number: 5000 + index, user: { login: `user-${index}`, type: 'User' }, author_association: 'NONE',
    created_at: '2026-12-01T00:00:00Z', closed_at: '2026-12-02T00:00:00Z', updated_at: '2026-12-02T00:00:00Z', merged_at: index % 2 ? '2026-12-02T00:00:00Z' : null, body: '',
  }));
  const issues = Array.from({ length: 150 }, (_, index) => ({ number: 9000 + index, closed_at: '2026-12-02T00:00:00Z', updated_at: '2026-12-02T00:00:00Z' }));
  const { exec, calls } = serve({ pulls: many, issues, comments: {} });
  const result = await readWelcome({ repo: 'o/r', exec, now: NOW });
  assert.equal(calls.filter((url) => /\/issues\?/.test(url)).length, 2);
  assert.equal(result.closed, 450);
  assert.equal(result.merged, 225);
  assert.equal(calls.filter((url) => /\/pulls\?/.test(url)).length, 5);
  assert.equal(result.cutOff, false);
});

test('welcome: the window stops at the first page that is older than it, and an empty window has no share', async () => {
  const old = fixture.pulls.map((pr) => ({ ...pr, updated_at: '2026-01-01T00:00:00Z', closed_at: '2026-01-01T00:00:00Z' }));
  const full = Array.from({ length: PER_PAGE }, (_, index) => ({ ...old[0], number: index, user: { login: `o${index}`, type: 'User' } }));
  const { exec, calls } = serve({ pulls: [...full, ...full], issues: [] });
  const result = await readWelcome({ repo: 'o/r', exec, now: NOW });
  assert.equal(calls.filter((url) => /\/pulls\?/.test(url)).length, 1);
  assert.equal(result.closed, 0);
  assert.equal(result.mergedShare, null);
  assert.equal(result.medianDaysToMerge, null);
  assert.equal(result.medianDaysToFirstAnswer, null);
});

test('welcome: a first page that cannot be read, or is not a list, throws; the days default to 90', async () => {
  await assert.rejects(readWelcome({ repo: 'o/r', exec: serve({ badShape: true }).exec, now: NOW }), /not a list/);
  const result = await readWelcome({ repo: fixture.repo, exec: serve().exec });
  assert.equal(result.days, 90);
});

test('welcome: median and closing keywords', () => {
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2]), 1.5);
  const found = closedNumbers([
    { merged_at: 'x', body: 'Fixes #1, closes #2 and resolved #3' },
    { merged_at: 'x', body: null },
    { merged_at: null, body: 'Fixes #4' },
  ]);
  assert.deepEqual([...found].toSorted(), [1, 2, 3]);
  const foreign = closedNumbers([{ merged_at: 'x', body: 'Fixes other-org/lib#12, fixes O/R#13 and fixes #14' }], 'o/r');
  assert.deepEqual([...foreign].toSorted(), [13, 14]);
});

test('welcome: first answers come in batches of one query, and a low rate limit stops the reads and says so', async () => {
  const many = Array.from({ length: ANSWER_BATCH + 5 }, (_, index) => ({
    number: 7000 + index, user: { login: `user-${index}`, type: 'User' }, author_association: 'NONE',
    created_at: '2026-12-01T00:00:00Z', closed_at: '2026-12-02T00:00:00Z', updated_at: '2026-12-02T00:00:00Z', merged_at: null, body: '',
  }));
  const ok = serve({ pulls: many, issues: [], comments: {} });
  const result = await readWelcome({ repo: 'o/r', exec: ok.exec, now: NOW });
  assert.equal(ok.calls.filter((url) => url === 'graphql').length, 2);
  assert.equal(ok.calls.filter((url) => /comments|reviews/.test(url)).length, 0);
  assert.equal(result.cutOff, false);

  const low = serve({ pulls: many, issues: [], comments: {}, remaining: () => 10 });
  const cut = await readWelcome({ repo: 'o/r', exec: low.exec, now: NOW });
  assert.equal(low.calls.filter((url) => url === 'graphql').length, 0);
  assert.equal(cut.cutOff, true);
  assert.match(cut.cutOffReasons.join(','), /rate limit is low: the first answers of 30 pull requests was not read/);
});

test('welcome: a low rate limit before the second page of pull requests stops the page reads and says so', async () => {
  const many = Array.from({ length: PER_PAGE + 5 }, (_, index) => ({ ...fixture.pulls[0], number: 2000 + index, user: { login: `user-${index}`, type: 'User' } }));
  const { exec, calls } = serve({ pulls: many, issues: [], comments: {}, remaining: () => 10 });
  const result = await readWelcome({ repo: 'o/r', exec, now: NOW });
  assert.equal(result.cutOff, true);
  assert.match(result.cutOffReasons.join(','), /rate limit is low: pull request page 2 was not read/);
  assert.equal(calls.filter((url) => /\/pulls\?/.test(url)).length, 1);
});

function cliDeps(overrides = {}) {
  const out = [];
  const err = [];
  const files = {};
  return {
    deps: {
      collectInventory: () => null,
      fs: { ...fs, writeFileSync: (file, text) => { files[file] = text; } },
      exec: serve().exec,
      stdout: { write: (s) => { out.push(s); } },
      stderr: { write: (s) => { err.push(s); } },
      env: {},
      now: NOW,
      ...overrides,
    },
    out,
    err,
    files,
  };
}

test('welcome: the command prints the JSON, or writes it only to --out; --days sets the window', async () => {
  const printed = cliDeps();
  assert.equal(await main(['welcome', fixture.repo], printed.deps), 0);
  assert.equal(JSON.parse(printed.out.join('')).closed, 8);

  const written = cliDeps();
  assert.equal(await main(['welcome', fixture.repo, '--days', '30', '--out', 'w.json'], written.deps), 0);
  assert.equal(JSON.parse(written.files['w.json']).days, 30);
  assert.match(written.out.join(''), /whole window → w.json/);

  const failing = cliDeps({ exec: serve({ failComments: true }).exec });
  assert.equal(await main(['welcome', fixture.repo, '--out', 'w.json'], failing.deps), 0);
  assert.match(failing.out.join(''), /cut off → w.json/);
});

test('welcome: usage errors exit 2', async () => {
  for (const argv of [['welcome'], ['welcome', 'nope'], ['welcome', 'a/b', 'c/d'], ['welcome', 'a/b', '--days', '0'], ['welcome', 'a/b', '--days', 'x'], ['welcome', '--help'], ['welcome', 'a/b', '--bogus']]) {
    const { deps, out } = cliDeps();
    assert.equal(await main(argv, deps), 2, argv.join(' '));
    assert.match(out.join(''), /usage: osstrich/);
  }
});
