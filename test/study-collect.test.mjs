import { test } from 'node:test';
import assert from 'node:assert/strict';
import nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { collectStudy, createGh, shapeItem, normalizeUntil, parseCited, parseSources, shapePage } from '../lib/study-collect.mjs';
import { run as studyRun } from '../lib/commands/study.mjs';
import { main, USAGE, buildDeps } from '../bin/osstrich.mjs';
import { OsstrichError } from '../lib/errors.mjs';
import { createSink } from './helpers/fake-io.mjs';
import { DAY, FIXTURE_HAS_LATER, OTHER_REPO, REPO, createRecordedGh, fetchPages } from './helpers/study-project.mjs';

const UNTIL = normalizeUntil(DAY);
const sleep = () => Promise.resolve();
const tmp = () => nodeFs.mkdtempSync(path.join(tmpdir(), 'osstrich-study-'));
const readJson = (...parts) => JSON.parse(nodeFs.readFileSync(path.join(...parts), 'utf8'));
const tree = (dir) => nodeFs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.json')).sort();
const everything = (dir) => tree(dir).map((f) => nodeFs.readFileSync(path.join(dir, f), 'utf8')).join('\n');

function depsFor(recorded, fetch = fetchPages()) {
  return { fs: nodeFs, exec: recorded.exec, fetch, sleep, now: () => 0 };
}
const collect = (out, recorded, extra = {}) => collectStudy({ repo: REPO, until: UNTIL, out, deps: depsFor(recorded, extra.fetch), perPage: 3, ...extra });

const SOURCES = ['# roadmap pages', '', ...[
  'roadmap-post', 'late-post', 'undated', 'edited', 'gone', 'forum', 'badtime',
].map((name) => `https://example.org/${name}`)].join('\n');
const CITED = 'Learned from https://github.com/acme/widgets/issues/1, acme/widgets#5 and acme/gears#2 (see acme/widgets#9 and https://example.org/roadmap-post).';

test('the recorded project really holds things made after the day', () => {
  assert.equal(FIXTURE_HAS_LATER, true);
});

test('until: nothing made after the day reaches any saved file', async () => {
  const out = tmp();
  const manifest = await collect(out, createRecordedGh(), { sourcesText: SOURCES, citedText: CITED });
  const text = everything(out);
  assert.doesNotMatch(text, /LATER/);
  assert.deepEqual(tree(out).filter((f) => f.startsWith('items')), [
    'items/issue-1.json', 'items/issue-2.json', 'items/issue-3.json', 'items/issue-4.json', 'items/issue-6.json',
    'items/pull-5.json', 'items/pull-7.json', 'items/pull-8.json',
  ]);
  assert.equal(manifest.complete, true);
  assert.equal(manifest.until, UNTIL);
});

test('until: titles, bodies, labels, closings, links and comments are as of the day', async () => {
  const out = tmp();
  await collect(out, createRecordedGh());
  const six = readJson(out, 'items/issue-6.json');
  assert.equal(six.title, 'Title six');
  assert.deepEqual(six.titleEdits.map((e) => [e.from, e.to]), [['Title 6', 'Title six']]);
  assert.equal(six.body, null);
  assert.equal(six.bodyEditedLater, '2025-03-06T10:00:00Z');
  assert.deepEqual(six.bodyEdits, [{ at: '2025-02-19T10:00:00Z', by: { login: 'ghost', member: false } }]);
  assert.equal(six.bodyFirst, 'First body six');
  assert.deepEqual(six.labels, ['bug']);
  assert.deepEqual(six.comments.map((c) => [c.id, c.body, c.editedLater]), [[60, 'Kept comment', null], [61, null, '2025-03-06T09:00:00Z']]);
  assert.equal(six.comments[0].editedAt, '2025-02-19T12:00:00Z');
  assert.equal(six.comments[1].author.member, false);

  const four = readJson(out, 'items/issue-4.json');
  assert.equal(four.state, 'closed');
  assert.equal(four.closeReason, 'completed');
  assert.deepEqual(four.closedByPullRequest, { repo: REPO, number: 5 });
  assert.equal(four.links.length, 1);
  assert.equal(four.pinned, true);
  assert.deepEqual([four.labels, four.assignees, four.milestone], [['bug'], ['kim'], 'v1']);
  assert.equal(four.bodyEdits, 'unknown');
  assert.equal(four.bodyEditedLater, 'unknown');
  assert.equal(four.bodyFirst, null);
  assert.equal(readJson(out, 'items/pull-7.json').bodyFirst, null, 'a cut edit list gives no first text');
  assert.equal(four.body, null);
  assert.equal(four.author.member, false);

  const three = readJson(out, 'items/issue-3.json');
  assert.deepEqual([three.state, three.closedAt, three.closeReason, three.closedByPullRequest], ['open', null, null, null]);
  assert.deepEqual([three.assignees, three.milestone, three.labels], [[], null, []]);
  assert.equal(three.body, 'Body 3');

  const two = readJson(out, 'items/issue-2.json');
  assert.deepEqual([two.state, two.labels, two.author], ['open', [], { login: 'ghost', member: false }]);
  assert.deepEqual(two.events.map((e) => [e.type, e.by.login]), [['closed', 'ghost'], ['reopened', 'maya'], ['labeled', 'maya'], ['unlabeled', 'maya']]);
  assert.equal(readJson(out, 'items/issue-1.json').labels.length, 0);
});

test('until: pull requests keep what was true that day, and withhold what a later push changed', async () => {
  const out = tmp();
  await collect(out, createRecordedGh());
  const seven = readJson(out, 'items/pull-7.json');
  assert.equal(seven.state, 'open');
  assert.equal(seven.pull.merged, false);
  assert.equal(seven.pull.mergedAt, null);
  assert.deepEqual([seven.pull.sizeWithheld, seven.pull.size, seven.pull.files], [true, null, null]);
  assert.deepEqual(seven.pull.pushes, [{ kind: 'commit', sha: 'aaa111', committedAt: '2025-02-20T09:00:00Z', pushedAt: 'unknown' }]);

  const five = readJson(out, 'items/pull-5.json');
  assert.equal(five.pull.merged, true);
  assert.deepEqual(five.pull.size, { additions: 20, deletions: 2, changedFiles: 2 });
  assert.deepEqual(five.pull.files, ['a.js', 'docs/x.md']);
  assert.equal(five.pull.reviews[0].state, 'approved');
  assert.equal(five.pull.reviews[0].author.member, true);

  const eight = readJson(out, 'items/pull-8.json');
  assert.deepEqual([eight.state, eight.pull.merged], ['closed', false]);
  assert.deepEqual(eight.pull.reviewComments.map((c) => [c.id, c.body]), [[800, 'Why this?'], [801, null], [803, 'Fixed typo']]);
  assert.equal(eight.pull.reviewComments[1].editedLater, '2025-03-09T10:00:00Z');
  assert.equal(eight.pull.reviewComments[2].editedAt, '2025-02-26T10:55:00Z');
  assert.equal(eight.author.member, false);
  assert.equal(eight.comments[0].author.login, 'ghost');
});

test('without until every item, event and time is kept, and a missing time reads unknown', async () => {
  const out = tmp();
  const manifest = await collect(out, createRecordedGh(), { until: null });
  assert.equal(manifest.until, null);
  assert.equal(tree(out).filter((f) => f.startsWith('items')).length, 9);
  assert.match(everything(out), /LATER/);
  assert.equal(readJson(out, 'items/issue-1.json').events[0].at, 'unknown');
  const seven = readJson(out, 'items/pull-7.json');
  assert.equal(seven.pull.merged, true);
  assert.equal(seven.pull.pushes.at(-1).kind, 'force-push');
  assert.equal(readJson(out, 'items/issue-4.json').bodyEditedLater, null);
  assert.equal(readJson(out, 'items/issue-6.json').title, 'Renamed LATER');
});

test('a token without the read:project scope skips the roadmap boards and collects the rest', async () => {
  const scope = createRecordedGh({ hooks: { before(call) { if (call === 'graphql projectsV2') { throw Object.assign(new Error('x'), { exitCode: 1, stdout: '', stderr: "gh: Your token has not been granted the required scopes ['read:project']" }); } } } });
  const manifest = await collect(tmp(), scope);
  assert.deepEqual(manifest.direction, { milestones: 2, releases: 1, boards: 0, discussions: 2 });
  const broken = createRecordedGh({ hooks: { before(call) { if (call === 'graphql projectsV2') { throw Object.assign(new Error('x'), { exitCode: 1, stdout: '', stderr: 'gh: Server Error (HTTP 500)' }); } } } });
  await assert.rejects(collect(tmp(), broken), /500/);
});

test('direction sources: milestones, releases, public boards and member discussions, as of the day', async () => {
  const out = tmp();
  const manifest = await collect(out, createRecordedGh());
  const direction = readJson(out, 'direction.json');
  assert.deepEqual(direction.milestones.map((m) => [m.title, m.state, m.closedAt]), [['v1', 'open', null], ['v0', 'closed', '2025-01-20T10:00:00Z']]);
  assert.deepEqual(direction.releases.map((r) => r.tag), ['v1.0']);
  assert.equal(direction.releases[0].author.member, true);
  assert.deepEqual(direction.boards.map((b) => [b.title, b.items.map((i) => i.number), b.itemsTotal]), [['Roadmap', [4, null], 3]]);
  assert.deepEqual(direction.discussions.map((d) => [d.number, d.body, d.editedLater]), [[1, 'Discussion 1', null], [4, null, '2025-03-07T10:00:00Z']]);
  assert.deepEqual(manifest.direction, { milestones: 2, releases: 1, boards: 1, discussions: 2 });
  const all = await collect(tmp(), createRecordedGh(), { until: null });
  assert.equal(all.direction.discussions, 3);
  assert.equal(all.direction.releases, 2);
});

test('sources and cited pages: text, address, author, team, date; no provable date is left out under until', async () => {
  const out = tmp();
  const log = [];
  const manifest = await collect(out, createRecordedGh(), { sourcesText: SOURCES, citedText: CITED, fetch: fetchPages(log) });
  assert.equal(log.filter((a) => a.endsWith('roadmap-post')).length, 1);
  await collect(out, createRecordedGh(), { sourcesText: SOURCES, citedText: CITED, fetch: fetchPages(log) });
  assert.equal(log.filter((a) => a.endsWith('roadmap-post')).length, 1, 'a saved page is not read again');
  const files = nodeFs.readdirSync(path.join(out, 'pages'));
  const pages = files.map((f) => readJson(out, 'pages', f)).sort((a, b) => a.address.localeCompare(b.address));
  assert.deepEqual(pages.map((p) => p.address), ['https://example.org/edited', 'https://example.org/forum', 'https://example.org/roadmap-post']);
  const [edited, forum, post] = pages;
  assert.deepEqual([post.author, post.authorOnTeam, post.date], ['maya', true, '2025-02-14T10:00:00Z']);
  assert.equal(post.text, 'Plans & goals\nWe plan to take <small> steps.');
  assert.deepEqual([forum.author, forum.authorOnTeam, forum.date], [null, null, '2025-02-20T10:00:00Z']);
  assert.deepEqual([edited.authorOnTeam, edited.text, edited.editedLater], [null, null, '2025-03-09T10:00:00Z']);
  const reasons = Object.fromEntries(manifest.pages.filter((p) => !p.saved).map((p) => [p.address.split('/').pop(), p.reason]));
  assert.deepEqual(reasons, { 'late-post': 'made after the day', undated: 'no provable date', gone: 'HTTP 404', badtime: 'no provable date' });
  assert.equal(shapePage({ address: 'x', html: '<p>t</p>', until: null, people: { who: () => ({ member: null }) } }).date, null);
});

test('cited items are saved whatever the limit, but not when made after the day', async () => {
  const out = tmp();
  const manifest = await collect(out, createRecordedGh(), { limit: 1, citedText: CITED });
  assert.deepEqual(tree(out).filter((f) => f.startsWith('items')), ['items/issue-1.json', 'items/issue-6.json', 'items/pull-5.json', 'items/pull-8.json']);
  assert.equal(readJson(out, 'cited/acme__gears/issue-2.json').title, 'Gear issue');
  assert.deepEqual(manifest.cited.map((c) => [c.repo, c.number, c.saved, c.reason]), [
    [REPO, 1, true, undefined], [REPO, 5, true, undefined], [OTHER_REPO, 2, true, undefined], [REPO, 9, false, 'made after the day'],
  ]);
  assert.deepEqual(manifest.counts.read, { issues: { open: 2, closed: 0 }, pulls: { open: 0, merged: 1, rejected: 1 } });
});

test('counts: read and existing are stated, open apart from closed', async () => {
  const out = tmp();
  const manifest = await collect(out, createRecordedGh());
  assert.deepEqual(manifest.counts.read, { issues: { open: 4, closed: 1 }, pulls: { open: 1, merged: 1, rejected: 1 } });
  assert.deepEqual(manifest.counts.exist, {
    issues: { open: 3, closed: 2 }, pulls: { open: 0, merged: 2, rejected: 1 }, basis: 'items created by the day, state as GitHub holds it now',
  });
  const now = await collect(tmp(), createRecordedGh(), { until: null });
  assert.equal(now.counts.exist.basis, 'now');
  assert.deepEqual(now.counts.exist.issues, { open: 4, closed: 2 });
  assert.deepEqual(now.counts.read.issues, { open: 4, closed: 2 });
});

test('an interrupted run continues with no item missing or doubled, and the counts are stated', async () => {
  const whole = tmp();
  const wholeManifest = await collect(whole, createRecordedGh());

  const out = tmp();
  const calls = [];
  const dying = createRecordedGh({ calls, hooks: { before(endpoint) { if (endpoint.startsWith(`repos/${REPO}/issues/5/timeline`)) { throw Object.assign(new Error('disk gone'), { exitCode: 1, stdout: '{"message":"x"}', stderr: 'disk gone' }); } } } });
  await assert.rejects(collect(out, dying), (error) => error instanceof OsstrichError && error.code === 'GH');
  assert.deepEqual(tree(out), ['items/issue-6.json', 'items/pull-7.json', 'items/pull-8.json', 'manifest.json']);
  assert.equal(readJson(out, 'manifest.json').complete, false);

  const resumed = createRecordedGh({ calls });
  const manifest = await collect(out, resumed);
  assert.deepEqual(tree(out), tree(whole));
  const itemFiles = tree(whole).filter((f) => f.startsWith('items'));
  for (const file of itemFiles) {
    assert.deepEqual(readJson(out, file), readJson(whole, file));
  }
  assert.deepEqual(manifest.counts, wholeManifest.counts);
  for (const number of [6, 7, 8]) {
    assert.equal(calls.filter((c) => c.startsWith(`repos/${REPO}/issues/${number}/timeline`) && c.endsWith('page=1')).length, 1, `item ${number} read once`);
  }
  assert.equal(manifest.complete, true);
});

test('one item that answers 404 is left out, counted and not asked for again; a server failure still stops', async () => {
  const gone = (endpoint) => { if (endpoint.startsWith(`repos/${REPO}/issues/5/timeline`)) { throw Object.assign(new Error('x'), { exitCode: 1, stdout: '{"message":"Not Found","status":"404"}', stderr: 'gh: Not Found (HTTP 404)' }); } };
  const out = tmp();
  const manifest = await collect(out, createRecordedGh({ hooks: { before: gone } }));
  assert.equal(manifest.complete, true);
  assert.deepEqual(manifest.leftOut, [{ kind: 'pull', number: 5, reason: 'GitHub answered 404' }]);
  assert.deepEqual(tree(out).filter((f) => f.startsWith('items')), [
    'items/issue-1.json', 'items/issue-2.json', 'items/issue-3.json', 'items/issue-4.json', 'items/issue-6.json', 'items/pull-7.json', 'items/pull-8.json',
  ]);
  const calls = [];
  const again = await collect(out, createRecordedGh({ calls, hooks: { before: gone } }));
  assert.equal(again.leftOut.length, 1);
  assert.equal(calls.filter((c) => c.startsWith(`repos/${REPO}/issues/5/timeline`)).length, 0);

  const failing = createRecordedGh({ hooks: { before(endpoint) { if (endpoint.startsWith(`repos/${REPO}/issues/5/timeline`)) { throw Object.assign(new Error('x'), { exitCode: 1, stdout: '', stderr: 'gh: Server Error (HTTP 500)' }); } } } });
  await assert.rejects(collect(tmp(), failing), (error) => error.code === 'GH' && error.status === 500);

  const body = createRecordedGh({ hooks: { before(endpoint) { if (endpoint.startsWith(`repos/${REPO}/issues/5/timeline`)) { throw Object.assign(new Error('x'), { exitCode: 1, stdout: '{"status":"410"}', stderr: '' }); } } } });
  const bodyManifest = await collect(tmp(), body);
  assert.equal(bodyManifest.leftOut[0].reason, 'GitHub answered 410');
  const none = createRecordedGh({ hooks: { before(endpoint) { if (endpoint.startsWith(`repos/${REPO}/issues/5/timeline`)) { throw Object.assign(new Error('network down'), { exitCode: 1, stdout: '', stderr: '' }); } } } });
  await assert.rejects(collect(tmp(), none), (error) => error.code === 'GH' && error.status === null);
});

test('a folder holding another collection is refused', async () => {
  const out = tmp();
  await collect(out, createRecordedGh());
  await assert.rejects(collect(out, createRecordedGh(), { until: null }), (error) => error.code === 'STATE');
});

test('createGh waits out a primary rate limit until the bucket resets, then carries on', async () => {
  const slept = [];
  let isFirst = true;
  const exec = async (_c, args) => {
    if (args[1] === 'rate_limit') {return { stdout: JSON.stringify({ resources: { core: { remaining: 0, reset: 130 }, search: { remaining: 5, reset: 1 } } }) };}
    if (isFirst) {isFirst = false; throw Object.assign(new Error('x'), { exitCode: 403, stdout: '{"message":"API rate limit exceeded"}', stderr: '' });}
    return { stdout: '[1]' };
  };
  const gh = createGh({ exec, sleep: async (ms) => { slept.push(ms); }, now: () => 100_000 });
  assert.deepEqual(await gh.get('x'), [1]);
  assert.deepEqual(slept, [31_000]);
});

const answer = (body, { status = '200 OK', limit = 5000, remaining, reset }) => `HTTP/2.0 ${status}\r\nX-Ratelimit-Limit: ${limit}\r\nX-Ratelimit-Remaining: ${remaining}\r\nX-Ratelimit-Reset: ${reset}\r\n\r\n${body}`;

test('createGh leaves half of an hourly limit: under half it waits for the reset, for that kind of call only', async () => {
  const slept = [];
  let time = 100_000;
  let remaining = 2501;
  const exec = async (_c, args) => {
    assert.equal(args.at(-1), '-i');
    remaining -= 1;
    return { stdout: answer(args[1] === 'graphql' ? '{"data":{"a":1}}' : '[1]', { remaining: args[1] === 'graphql' ? 4000 : remaining, reset: 130 }) };
  };
  const gh = createGh({ exec, sleep: async (ms) => { slept.push(ms); time += ms; }, now: () => time });
  assert.deepEqual(await gh.get('x'), [1]);
  assert.deepEqual(await gh.get('x'), [1]);
  assert.deepEqual(slept, []);
  assert.deepEqual(await gh.graphql('q', {}), { a: 1 });
  assert.deepEqual(slept, []);
  remaining = 5000;
  assert.deepEqual(await gh.get('x'), [1]);
  assert.deepEqual(await gh.get('x'), [1]);
  assert.deepEqual(slept, [31_000]);
});

test('createGh waits for the reset the refusal names, though rate_limit shows calls left', async () => {
  const slept = [];
  let isFirst = true;
  const exec = async (_c, args) => {
    assert.notEqual(args[1], 'rate_limit');
    if (isFirst) {isFirst = false; throw Object.assign(new Error('x'), { exitCode: 1, stdout: answer('{"message":"API rate limit exceeded"}', { status: '403 Forbidden', remaining: 0, reset: 130 }), stderr: '' });}
    return { stdout: '[1]' };
  };
  const gh = createGh({ exec, sleep: async (ms) => { slept.push(ms); }, now: () => 100_000 });
  assert.deepEqual(await gh.get('x'), [1]);
  assert.deepEqual(slept, [31_000]);
});

test('createGh waits a minute for a secondary limit or an unreadable limit, and gives up after five waits', async () => {
  const slept = [];
  const limited = (rateLimit) => async (_c, args) => {
    if (args[1] === 'rate_limit') {return rateLimit();}
    throw Object.assign(new Error('x'), { exitCode: 403, stdout: '{}', stderr: 'You have exceeded a secondary rate limit.\nmore' });
  };
  for (const rateLimit of [() => ({ stdout: JSON.stringify({ resources: { core: { remaining: 9, reset: 1 } } }) }), () => { throw Object.assign(new Error('no'), { exitCode: 1, stdout: 'x' }); }]) {
    const gh = createGh({ exec: limited(rateLimit), sleep: async (ms) => { slept.push(ms); }, now: () => 0 });
    await assert.rejects(gh.get('x'), (error) => error.code === 'GH' && error.message === 'gh api x failed: You have exceeded a secondary rate limit.');
  }
  assert.deepEqual(slept, Array.from({ length: 10 }, () => 60_000));
});

test('createGh turns any other failure into a GH error naming the first line', async () => {
  const gh = createGh({ exec: async () => { throw Object.assign(new Error('plain\nsecond'), { exitCode: 1, stdout: '{"m":1}' }); }, sleep, now: () => 0 });
  await assert.rejects(gh.get('x'), /gh api x failed: plain$/);
});

test('input parsers: until, sources and cited', () => {
  assert.equal(normalizeUntil(), null);
  assert.equal(normalizeUntil('2025-03-01'), '2025-03-01T23:59:59Z');
  assert.equal(normalizeUntil('2025-03-01T10:00:00.500Z'), '2025-03-01T10:00:00Z');
  assert.throws(() => normalizeUntil('someday'), (error) => error.code === 'CONFIG' && /not a date/.test(error.message));
  assert.throws(() => parseSources('ftp://x'), (error) => error.code === 'CONFIG');
  assert.deepEqual(parseSources('# c\n\n https://a.example/x \n'), ['https://a.example/x']);
  const cited = parseCited('see https://github.com/o/r/pull/3, o/r#3 and o/r#4; also (https://x.example/p). skip a/b/c#5');
  assert.deepEqual(cited.items, [{ repo: 'o/r', number: 3 }, { repo: 'o/r', number: 4 }]);
  assert.deepEqual(cited.pages, ['https://x.example/p']);
});

function commandDeps(extra = {}) {
  const cwd = tmp();
  nodeFs.writeFileSync(path.join(cwd, 'sources.txt'), SOURCES);
  nodeFs.writeFileSync(path.join(cwd, 'learning.md'), CITED);
  const recorded = createRecordedGh();
  return { cwd, deps: { ...depsFor(recorded), stdout: createSink(), stderr: createSink(), cwd, ...extra } };
}

test('osstrich study collect writes the folder and prints the counts read and the counts that exist', async () => {
  const { cwd, deps } = commandDeps();
  const code = await main(['study', 'collect', REPO, '--until', DAY, '--limit', '5', '--jobs', '2', '--cited', 'learning.md', '--sources', 'sources.txt', '--out', 'study'], deps);
  assert.equal(code, 0, deps.stderr.text);
  assert.match(deps.stdout.text, /^read: issues open 4, closed 1; pull requests open 1, merged 1, rejected 1$/m);
  assert.match(deps.stdout.text, /^exist \(items created by the day.*\): issues open 3, closed 2; pull requests open 0, merged 2, rejected 1$/m);
  assert.match(deps.stdout.text, /pages saved 3 of 7; cited items saved 3 of 4; items left out 0/);
  assert.equal(readJson(cwd, 'study/manifest.json').limit, 5);
});

test('osstrich study collect: bad usage prints the usage, a bad flag value fails', async () => {
  for (const argv of [['collect'], ['collect', '--out', 'x'], ['collect', 'nope', '--out', 'x'], ['collect', REPO], ['collect', REPO, 'extra', '--out', 'x'], ['list', REPO, '--out', 'x'], ['collect', REPO, '--bogus']]) {
    const { deps } = commandDeps();
    assert.equal(await studyRun(argv, deps), 2, argv.join(' '));
    assert.match(deps.stderr.text, /^usage: osstrich study collect/);
  }
  const { deps } = commandDeps();
  assert.equal(await main(['study', 'collect', REPO, '--out', 'x', '--limit', '0'], deps), 2);
  assert.match(deps.stderr.text, /study: FAILED — --limit is not a positive number: 0/);
  const bad = commandDeps();
  assert.equal(await main(['study', 'collect', REPO, '--out', 'x', '--jobs', '0'], bad.deps), 2);
  assert.match(bad.deps.stderr.text, /study: FAILED — --jobs is not a positive number: 0/);
  assert.match(USAGE, /^ {2}study collect /m);
});

test('buildDeps wires the study collector its fetch, sleep and clock', async () => {
  const deps = buildDeps();
  assert.equal(typeof deps.fetch, 'function');
  assert.equal(typeof deps.now(), 'number');
  assert.equal(await deps.sleep(1), undefined);
});

test('osstrich study collect with no optional flag reads everything, and a day before the project holds nothing', async () => {
  const { cwd, deps } = commandDeps();
  assert.equal(await studyRun(['collect', REPO, '--out', 'all'], deps), 0, deps.stderr.text);
  assert.equal(tree(path.join(cwd, 'all')).filter((f) => f.startsWith('items')).length, 9);
  assert.match(deps.stdout.text, /exist \(now\)/);
  assert.match(deps.stdout.text, /pages saved 0 of 0; cited items saved 0 of 0; items left out 0/);
  const early = commandDeps();
  assert.equal(await studyRun(['collect', REPO, '--until', '2000-01-01', '--out', 'early'], early.deps), 0);
  assert.match(early.deps.stdout.text, /^read: issues open 0, closed 0; pull requests open 0, merged 0, rejected 0$/m);
});

test('the first text is the oldest edit, the body itself when never edited, and unreadable when GitHub gave no text', () => {
  const people = { note: () => 0, who: (login) => ({ login, member: false }) };
  const row = { number: 1, user: { login: 'zed' }, author_association: 'NONE', created_at: '2025-02-01T10:00:00Z', updated_at: '2025-02-02T10:00:00Z', title: 'T', body: 'Now' };
  const shape = (edits) => shapeItem({ repo: REPO, row, timeline: [], edits, pull: null, files: null, reviewComments: null, until: UNTIL, people }).bodyFirst;
  assert.equal(shape([{ editedAt: '2025-02-02T10:00:00Z', diff: 'Second' }, { editedAt: '2025-02-01T11:00:00Z', diff: 'First' }]), 'First');
  assert.equal(shape([{ editedAt: '2025-02-01T11:00:00Z', diff: 'First' }, { editedAt: '2025-02-02T10:00:00Z', diff: 'Second' }]), 'First');
  assert.equal(shape([]), 'Now');
  assert.equal(shape(null), null);
  assert.equal(shape([{ editedAt: '2025-02-01T11:00:00Z', diff: null }]), null);
});

test('jobs: items are read in parallel and the saved folder matches a one-at-a-time run', async () => {
  const single = tmp();
  const many = tmp();
  await collect(single, createRecordedGh(), { jobs: 1 });
  const recorded = createRecordedGh();
  let active = 0;
  let peak = 0;
  const exec = async (...args) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => { setImmediate(resolve); });
    try { return await recorded.exec(...args); } finally { active -= 1; }
  };
  await collect(many, { exec }, { jobs: 4 });
  assert.ok(peak > 1, `calls overlapped (peak ${peak})`);
  assert.deepEqual(tree(many), tree(single));
  for (const file of tree(single)) {
    assert.deepEqual(readJson(many, file), readJson(single, file));
  }
});

test('rejected: pull requests closed unmerged are read first, outside the limit, and a rerun doubles nothing', async () => {
  const out = tmp();
  const recorded = createRecordedGh();
  const manifest = await collect(out, recorded, { limit: 1, rejected: 5 });
  assert.ok(recorded.calls.some((c) => c.startsWith('search/issues') && c.includes('per_page=3')), 'the search was read');
  assert.equal(manifest.counts.read.pulls.rejected, manifest.counts.exist.pulls.rejected);
  assert.ok(manifest.counts.read.pulls.rejected >= 1);
  const again = await collect(out, createRecordedGh(), { limit: 1, rejected: 5 });
  assert.deepEqual(again.counts.read, manifest.counts.read);
  const plain = await collect(tmp(), createRecordedGh(), { limit: 1 });
  assert.ok(manifest.counts.read.pulls.rejected >= plain.counts.read.pulls.rejected);
});

test('osstrich study collect: --rejected must be a positive number', async () => {
  const { deps } = commandDeps();
  assert.equal(await main(['study', 'collect', REPO, '--out', 'x', '--rejected', '0'], deps), 2);
  assert.match(deps.stderr.text, /study: FAILED — --rejected is not a positive number: 0/);
});

test('rejected: a rejected pull request that answered 404 is left out and not asked for again', async () => {
  const gone = (endpoint) => { if (endpoint.startsWith(`repos/${REPO}/issues/8/timeline`)) { throw Object.assign(new Error('x'), { exitCode: 1, stdout: '{"message":"Not Found","status":"404"}', stderr: 'gh: Not Found (HTTP 404)' }); } };
  const out = tmp();
  const first = await collect(out, createRecordedGh({ hooks: { before: gone } }), { limit: 1, rejected: 20 });
  assert.deepEqual(first.leftOut, [{ kind: 'pull', number: 8, reason: 'GitHub answered 404' }]);
  const calls = [];
  await collect(out, createRecordedGh({ calls, hooks: { before: gone } }), { limit: 1, rejected: 20 });
  assert.equal(calls.filter((c) => c.startsWith(`repos/${REPO}/issues/8/timeline`)).length, 0);
});

test('osstrich study collect: --rejected is passed to the collection as a number', async () => {
  const { deps } = commandDeps();
  assert.equal(await main(['study', 'collect', REPO, '--out', 'x', '--rejected', '2'], deps), 0);
});

test('a releases page with no date of its own is dated by the newest release it lists', () => {
  const people = { who: () => ({ member: true }) };
  const html = '<h1>Releases</h1><p>v5.7.0 <time datetime="2026-12-02T09:00:00Z">Dec 2</time></p><p>v5.6.0 on 2026-11-10 and Oct 3, 2026 and 1 September 2026</p>';
  assert.equal(shapePage({ address: 'x', html, until: null, people }).date, '2026-12-02T09:00:00Z');
  const written = '<h2>Release notes</h2><p>Released 21 December 2026</p><p>Released Nov 4, 2026</p>';
  assert.equal(shapePage({ address: 'x', html: written, until: null, people }).date, '2026-12-21T00:00:00Z');
  const odd = '<h2>Release notes</h2><time datetime="soon">soon</time><time datetime="2026-12-09T00:00:00Z">9 Dec</time> and 2026-12-01';
  assert.equal(shapePage({ address: 'x', html: odd, until: null, people }).date, '2026-12-09T00:00:00Z');
  assert.equal(shapePage({ address: 'x', html: '<h2>Release notes</h2><p>none yet</p>', until: null, people }).date, null);
  // under a cut, the page is dated by the newest release the cut leaves in, and entries listed after the cut are taken out
  const cut = shapePage({ address: 'x', html: '<h1>Releases</h1><p>v5.7.0 Dec 2, 2026 We are building the editor.</p><p>v5.6.0 2026-11-10 We are working on sync.</p>', until: '2026-11-30', people });
  assert.equal(cut.date, '2026-11-10T00:00:00Z');
  assert.equal(cut.text.includes('editor'), false);
  assert.equal(cut.text.includes('sync'), true);
  assert.equal(shapePage({ address: 'x', html: '<h1>Releases</h1><p>v5.7.0 Dec 2, 2026</p>', until: '2026-11-30', people }).left, true);
  const oldestFirst = shapePage({ address: 'x', html: '<h1>Releases</h1><p>Intro.</p><p>2026-11-10 We are working on sync.</p><p>2026-12-02 We are building the editor.</p>', until: '2026-11-30', people });
  assert.deepEqual([oldestFirst.text.includes('sync'), oldestFirst.text.includes('editor'), oldestFirst.text.includes('Intro')], [true, false, true]);
  // a page that lists two days is a listing whatever it is called; no page with one day and no such word is
  const two = shapePage({ address: 'x', html: '<h1>Updates</h1><p>Jan 5, 2026 a</p><p>Feb 6, 2026 b</p>', until: null, people });
  assert.equal(two.date, '2026-02-06T00:00:00Z');
  // a later day that only a <time> tag shows cannot be cut out of the text
  assert.equal(shapePage({ address: 'x', html: '<h1>Releases</h1><time datetime="2026-12-05T00:00:00Z">new</time><p>2026-11-10 old</p>', until: '2026-11-30', people }).text, null);
  assert.equal(shapePage({ address: 'x', html: '<p>Posted 2026-12-02</p>', until: null, people }).date, null);
  // GitHub dates a release with <relative-time datetime>, which counts like <time>
  const gh = '<h1>Releases</h1><relative-time class="no-wrap" prefix="" datetime="2026-12-02T13:52:33Z">Dec 2</relative-time><p>v5.7.0 We are building the editor.</p>';
  assert.equal(shapePage({ address: 'x', html: gh, until: null, people }).date, '2026-12-02T13:52:33Z');
  assert.equal(shapePage({ address: 'x', html: gh, until: '2026-11-30', people }).left, true);
});

test('createGh keeps the share --spare names, and says so before it waits', async () => {
  const slept = [];
  const said = [];
  let time = 100_000;
  const exec = async () => ({ stdout: answer('[1]', { remaining: 1000, reset: 130 }) });
  const gh = createGh({ exec, sleep: async (ms) => { slept.push(ms); time += ms; }, now: () => time, spare: 0.1, onWait: (m) => { said.push(m); } });
  await gh.get('x');
  await gh.get('x');
  assert.deepEqual(slept, []);
  const strict = createGh({ exec, sleep: async (ms) => { slept.push(ms); time += ms; }, now: () => time, onWait: (m) => { said.push(m); } });
  await strict.get('x');
  await strict.get('x');
  assert.deepEqual(slept, [31_000]);
  assert.match(said[0], /waiting 1 min for the rest limit to reset.*50%/);
});

test('study collect rejects a --spare that is not a percent from 0 to 90', async () => {
  for (const bad of ['95', 'x', '1.5']) {
    await assert.rejects(studyRun(['collect', REPO, '--spare', bad, '--out', tmp()], { ...depsFor(createRecordedGh()), stdout: createSink(), stderr: createSink(), cwd: process.cwd() }), /--spare/);
  }
});

test('createGh waits after a refusal with no one listening, and the command says so on stderr', async () => {
  const refuse = () => Object.assign(new Error('x'), { exitCode: 1, stdout: answer('{"message":"API rate limit exceeded"}', { status: '403 Forbidden', remaining: 0, reset: 130 }), stderr: '' });
  const slept = [];
  let isFirst = true;
  const exec = async () => {
    if (isFirst) {isFirst = false; throw refuse();}
    return { stdout: '[1]' };
  };
  const quiet = createGh({ exec, sleep: async (ms) => { slept.push(ms); }, now: () => 100_000 });
  assert.deepEqual(await quiet.get('x'), [1]);
  assert.deepEqual(slept, [31_000]);

  const { deps } = commandDeps();
  let hasRefused = false;
  const inner = deps.exec;
  deps.exec = async (command, args, ...rest) => {
    if (!hasRefused) {hasRefused = true; throw refuse();}
    return inner(command, args, ...rest);
  };
  deps.sleep = async () => 0;
  deps.now = () => 100_000;
  const code = await main(['study', 'collect', REPO, '--until', DAY, '--spare', '20', '--out', 'study'], deps);
  assert.equal(code, 0, deps.stderr.text);
  assert.match(deps.stderr.text, /^osstrich study collect: GitHub refused the call; waiting 1 min$/m);
});
