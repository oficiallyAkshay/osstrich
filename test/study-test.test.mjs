import { test } from 'node:test';
import assert from 'node:assert/strict';
import nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MIN_ISSUES, MIN_MERGED, MIN_PULLS, PICKS, createAsk, parseFile, refuseUnfair, runStudyTest } from '../lib/study-test.mjs';
import { loadRecord } from '../lib/study-learning.mjs';
import { run as studyRun } from '../lib/commands/study.mjs';
import { main } from '../bin/osstrich.mjs';
import { createSink } from './helpers/fake-io.mjs';

const REPO = 'acme/widgets';
const DAY = '2025-03-01';
const KNOWS = '2025-01-31';
const tmp = () => nodeFs.mkdtempSync(path.join(tmpdir(), 'osstrich-study-test-'));
const at = (offset, hour = 10) => new Date(Date.UTC(2025, 2, 2 + offset, hour)).toISOString().replace('.000', '');

// Words that exist only where a model must never see them.
const SECRETS = ['COMMENT-SECRET', 'LABEL-SECRET', 'REVIEW-SECRET', 'ASSIGNEE-SECRET', 'MERGEDLATER'];

const base = (kind, number, extra = {}) => ({
  repo: REPO, kind, number, author: { login: `user${number}`, member: false }, createdAt: at(number), title: `Title ${number}`, titleEdits: [],
  body: `Body ${number}`, bodyEditedLater: null, bodyEdits: [], bodyFirst: `Body ${number}`, state: 'open', closedAt: null, closeReason: null, closedByPullRequest: null,
  labels: ['LABEL-SECRET'], assignees: [], milestone: null, pinned: false, events: [], links: [],
  comments: [{ id: 1, author: { login: 'maya', member: true }, at: at(number, 11), editedAt: null, editedLater: null, body: 'COMMENT-SECRET' }],
  ...extra,
});

function pull(number, { merged, lines = 20, files = 2, extra = {}, pushes = [] }) {
  return base('pull', number, {
    state: 'closed', closedAt: at(number + 1), ...extra,
    pull: {
      merged, mergedAt: merged ? at(number + 1) : null, sizeWithheld: false,
      size: { additions: lines, deletions: 0, changedFiles: files }, files: ['src/a.js', 'src/b.js'].slice(0, files), pushes,
      reviews: [{ id: 2, author: { login: 'maya', member: true }, at: at(number, 12), state: 'approved', body: 'REVIEW-SECRET' }], reviewComments: [],
    },
  });
}

const issue = (number, { taken = false, extra = {} } = {}) => base('issue', number, {
  events: taken ? [{ type: 'assigned', at: at(number, 12), by: { login: 'maya', member: true }, assignee: 'ASSIGNEE-SECRET' }] : [], ...extra,
});

// 36 occasional outsiders' closed pull requests: 24 merged (small), 12 rejected (big). The newest 30 (7 to 36) hold 20 merged: the common answer is merged, 20 right.
function standardItems() {
  const items = [];
  for (let n = 1; n <= 36; n += 1) {
    const isMerged = n % 3 !== 0;
    items.push(pull(n, { merged: isMerged, lines: isMerged ? 20 : 800, files: isMerged ? 2 : 9 }));
  }
  for (let n = 101; n <= 150; n += 1) {items.push(issue(n, { taken: n <= 115 }));}
  items.push(issue(200, { extra: { author: { login: 'maya', member: true } } }));
  return items;
}

function writeRecord(items, { until = '2025-05-31T23:59:59Z', repo = REPO } = {}) {
  const dir = tmp();
  nodeFs.mkdirSync(path.join(dir, 'items'));
  nodeFs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ repo, until, complete: true, people: {} }));
  nodeFs.writeFileSync(path.join(dir, 'direction.json'), JSON.stringify({ milestones: [], releases: [], boards: [], discussions: [] }));
  for (const item of items) {nodeFs.writeFileSync(path.join(dir, 'items', `${item.kind}-${item.number}.json`), JSON.stringify(item));}
  return loadRecord(nodeFs, dir);
}

const learningFile = (extra = '', day = DAY) => `# Learning file\n\nproject: ${REPO}\nday: ${day}\nform: full\n\n## Read first\nLEARNING-FILE-MARK\n\n## 5. How big a change they accept\n- Merged outside work is small.\n  confidence: seen\n  measure: size\n  range: lines 1-100; files 1-3\n${extra}`;

// The stand-in model: `behave(hasFile, kind, numbers)` returns what it would say.
function standIn(behave, prompts = []) {
  return async (text) => {
    prompts.push(text);
    const hasFile = text.includes('LEARNING-FILE-MARK');
    const isPulls = text.includes('=== pull request ');
    const numbers = text.matchAll(/^=== (?:pull request|issue) (?<number>\d+) ===$/gm).map((m) => Number(m.groups.number)).toArray();
    return JSON.stringify(behave(hasFile, isPulls ? 'merged' : 'picks', numbers));
  };
}

// The truth, for a stand-in that is right when it has the file.
const truth = (n) => (n % 3 === 0 ? 'rejected' : 'merged');
const helpful = (hasFile, kind, numbers) => {
  if (kind === 'merged') {return Object.fromEntries(numbers.map((n) => [n, hasFile ? truth(n) : 'merged']));}
  return hasFile ? [...numbers.filter((n) => n <= 115), ...numbers.filter((n) => n > 115)].slice(0, PICKS) : numbers.filter((n) => n > 115).slice(0, PICKS);
};
const useless = (hasFile, kind, numbers) => helpful(false, kind, numbers);

const field = (items, ask, more, read) => go(items, ask, more).then(({ report }) => read(report));

async function go(items, ask, { file = learningFile(), out = path.join(tmp(), 'report.json'), ...more } = {}) {
  const record = writeRecord(items);
  const report = await runStudyTest({ repo: REPO, fileText: file, record, model: 'stand-in-1', knowledgeEnds: KNOWS, ask, fs: nodeFs, out, ...more });
  return { report, out };
}

test('a file which helps passes all three tests, and the report holds the counts and every miss', async () => {
  const { report, out } = await go(standardItems(), standIn(helpful));
  assert.equal(report.tests.merged.status, 'pass');
  assert.equal(report.tests.merged.with.correct, 30);
  assert.equal(report.tests.merged.without.correct, 20);
  assert.deepEqual(report.tests.merged.common, { answer: 'merged', correct: 20 });
  assert.equal(report.tests.merged.without.misses.length, 10);
  assert.equal(report.tests.picks.status, 'pass');
  assert.equal(report.tests.picks.with.takenUp, 15);
  assert.equal(report.tests.picks.without.takenUp, 0);
  assert.equal(report.tests.picks.without.misses.length, PICKS);
  assert.deepEqual(report.tests.picks.leftOut, { edited: 0, filedByTeam: 1 });
  assert.equal(report.tests.size.status, 'pass');
  assert.equal(report.tests.size.items, 24);
  assert.equal(report.tests.size.share, 1);
  assert.equal(report.model, 'stand-in-1');
  assert.equal(JSON.parse(nodeFs.readFileSync(out, 'utf8')).stage, 'done');
});

test('a file which does not help fails, and a tie is a fail', async () => {
  const { report } = await go(standardItems(), standIn(useless));
  assert.equal(report.tests.merged.with.correct, report.tests.merged.without.correct);
  assert.equal(report.tests.merged.status, 'fail');
  assert.equal(report.tests.picks.with.takenUp, report.tests.picks.without.takenUp);
  assert.equal(report.tests.picks.status, 'fail');
});

test('beating no file is not enough: the file must also beat the common answer', async () => {
  // Without the file the model says rejected for all (10 right); with it, merged for all: 20 right, equal to the common answer.
  const behave = (hasFile, kind, numbers) => (kind === 'merged' ? Object.fromEntries(numbers.map((n) => [n, hasFile ? 'merged' : 'rejected'])) : helpful(hasFile, kind, numbers));
  const { report } = await go(standardItems(), standIn(behave));
  assert.equal(report.tests.merged.with.correct, 20);
  assert.equal(report.tests.merged.without.correct, 10);
  assert.equal(report.tests.merged.status, 'fail');
  // A project that rejects most: the common answer is rejected.
  const items = standardItems().map((item) => (item.kind === 'pull' ? pull(item.number, { merged: item.number % 3 === 0, lines: item.number % 3 === 0 ? 20 : 800 }) : item));
  const { report: rejecting } = await go(items, standIn(useless));
  assert.deepEqual(rejecting.tests.merged.common, { answer: 'rejected', correct: 20 });
});

test('test 1 is too small below 30 pull requests, and exactly 30 is enough', async () => {
  const asked = [];
  const without = (n) => standardItems().filter((item) => item.kind !== 'pull' || item.number <= n);
  const small = await go(without(29), standIn(helpful, asked));
  assert.equal(small.report.tests.merged.status, 'too small');
  assert.equal(small.report.tests.merged.items, MIN_PULLS - 1);
  assert.equal(asked.some((text) => text.includes('=== pull request ')), false, 'a test that is too small asks nothing');
  const enough = await go(without(30), standIn(helpful));
  assert.equal(enough.report.tests.merged.items, MIN_PULLS);
  assert.notEqual(enough.report.tests.merged.status, 'too small');
});

test('test 1 takes the newest 30 closed, reads edited ones as first written, leaves out those it cannot read, and skips frequent authors', async () => {
  const items = standardItems().filter((item) => item.kind !== 'pull' || item.number > 3);
  const edit = (n, how) => { items[items.findIndex((i) => i.kind === 'pull' && i.number === n)] = pull(n, { merged: true, extra: how }); };
  edit(10, { titleEdits: [{ at: at(10), by: { login: 'x', member: false }, from: 'a', to: 'b' }] });
  edit(11, { bodyEdits: [{ at: at(11), by: { login: 'x', member: false } }], bodyFirst: 'First 11' });
  edit(12, { bodyEdits: 'unknown', bodyFirst: null });
  edit(13, { bodyEditedLater: at(40), body: null, bodyFirst: null });
  // Author with 4 closed pull requests is no occasional outsider; a member and a bot are no outsiders at all.
  for (const n of [14, 15, 16, 17]) {edit(n, { author: { login: 'busy', member: false } });}
  edit(18, { author: { login: 'maya', member: true } });
  edit(19, { author: { login: 'robot[bot]', member: null } });
  const narrow = learningFile().replace('lines 1-100', 'lines 1-10');
  const { report, out } = await go(items, standIn(helpful), { file: narrow });
  assert.equal(report.tests.merged.leftOut.edited, 2);
  const hidden = JSON.parse(nodeFs.readFileSync(out, 'utf8')).hidden.test1;
  const numbers = hidden.items.map((v) => v.number);
  assert.equal(numbers.length, 25);
  const shown = (n) => hidden.items.find((v) => v.number === n);
  assert.deepEqual([shown(10).title, shown(11).body], ['a', 'First 11']);
  assert.equal(JSON.stringify(hidden).includes('Title 11 edited'), false);
  for (const n of [12, 13, 14, 15, 16, 17, 18, 19]) {assert.equal(numbers.includes(n), false, `pull request ${n} is left out`);}
  assert.equal(report.tests.merged.status, 'too small');
  // With 36 eligible, the 30 newest are taken: the oldest 6 are not.
  const sealed = await go(standardItems(), standIn(helpful));
  const picked = JSON.parse(nodeFs.readFileSync(sealed.out, 'utf8')).hidden.test1.items.map((v) => v.number).sort((a, b) => a - b);
  assert.deepEqual([picked[0], picked.length], [7, 30]);
});

test('test 1 leaves out a pull request opened before the file day but closed after it', async () => {
  const early = pull(500, { merged: false, lines: 800, files: 9, extra: { createdAt: '2025-02-20T10:00:00Z', closedAt: at(90) } });
  const { out } = await go([...standardItems(), early], standIn(helpful));
  const numbers = JSON.parse(nodeFs.readFileSync(out, 'utf8')).hidden.test1.items.map((v) => v.number);
  assert.equal(numbers.includes(500), false);
  assert.equal(numbers.length, 30);
});

test('test 2 is too small below 40 issues, counts the team\'s apart and leaves out edited ones', async () => {
  const keep = (n) => standardItems().filter((item) => item.kind !== 'issue' || item.number <= 100 + n || item.number === 200);
  const short = await go(keep(39), standIn(helpful));
  assert.equal(short.report.tests.picks.status, 'too small');
  assert.equal(short.report.tests.picks.items, MIN_ISSUES - 1);
  const exact = await go(keep(40), standIn(helpful));
  assert.equal(exact.report.tests.picks.items, MIN_ISSUES);
  assert.equal(exact.report.tests.picks.status, 'pass');
  const edited = keep(43).map((item) => (item.number === 101 || item.number === 102 ? { ...item, titleEdits: [{ from: 'First' }], bodyEdits: [{}], bodyFirst: null } : item));
  const result = await go(edited, standIn(helpful));
  assert.deepEqual(result.report.tests.picks.leftOut, { edited: 2, filedByTeam: 1 });
  assert.equal(result.report.tests.picks.items, 41);
  assert.equal(result.report.tests.picks.status, 'pass');
});

test('an issue is taken up when a member assigned it, finished it, or a member\'s pull request or a merge fixed it', async () => {
  const items = standardItems().filter((item) => item.kind !== 'issue' || item.number > 150);
  const variants = [
    { events: [{ type: 'closed', reason: 'completed', by: { login: 'maya', member: true } }] },
    { events: [{ type: 'closed', reason: 'not_planned', by: { login: 'maya', member: true } }, { type: 'assigned', by: { login: 'out', member: false } }] },
    { links: [{ isPull: true, repo: REPO, number: 1 }] },
    { links: [{ isPull: true, repo: REPO, number: 999 }, { isPull: false, repo: REPO, number: 1 }] },
    { closedByPullRequest: { repo: REPO, number: 5 } },
  ];
  // pull request 1 is by a non-member: a link to it is no member's work.
  items.push(
    ...variants.map((extra, index) => issue(300 + index, { extra: { ...extra, events: extra.events ?? [] } })),
    issue(400, { extra: { body: null } }),
    ...Array.from({ length: 39 }, (_, k) => issue(401 + k)),
  );
  const { out } = await go(items, standIn(useless));
  const { answers } = JSON.parse(nodeFs.readFileSync(out, 'utf8')).hidden.test2;
  assert.equal(answers[400], false, 'an issue with no description is still asked about');
  assert.deepEqual([300, 301, 302, 303, 304].map((n) => answers[n]), [true, false, false, false, true]);
  // a member's pull request that links the issue counts
  const memberPull = pull(1, { merged: true, extra: { author: { login: 'maya', member: true } } });
  const swapped = items.map((item) => (item.kind === 'pull' && item.number === 1 ? memberPull : item));
  const second = await go(swapped, standIn(useless));
  assert.equal(JSON.parse(nodeFs.readFileSync(second.out, 'utf8')).hidden.test2.answers[302], true);
});

test('test 3: 80 percent passes, under 80 fails, and fewer than 10 merged is too small', async () => {
  const sized = (inside, outside) => {
    const items = standardItems().filter((item) => item.kind !== 'pull');
    // Rejected big pull requests keep the range from covering everything.
    const specs = [...Array.from({ length: inside }, () => [true, 50, 3]), ...Array.from({ length: outside }, () => [true, 500, 3]), ...Array.from({ length: 6 }, () => [false, 900, 12])];
    for (const [index, [isMerged, lines, files]] of specs.entries()) {items.push(pull(index + 1, { merged: isMerged, lines, files }));}
    return items;
  };
  const eighty = await field(sized(8, 2), standIn(helpful), {}, (report) => report.tests.size);
  assert.equal(eighty.status, 'pass');
  assert.equal(eighty.share, 0.8);
  assert.deepEqual(eighty.misses.length, 2);
  const under = await field(sized(7, 3), standIn(helpful), {}, (report) => report.tests.size);
  assert.equal(under.status, 'fail');
  assert.equal(under.items, 10);
  const small = await field(sized(7, 2), standIn(helpful), {}, (report) => report.tests.size);
  assert.equal(small.status, 'too small');
  assert.equal(small.items, MIN_MERGED - 1);
  // a size the pull request had only after later pushes is not measured
  const items = sized(10, 0);
  items.find((item) => item.kind === 'pull').pull.size = null;
  items.find((item) => item.kind === 'pull').pull.sizeWithheld = true;
  assert.deepEqual(await field(items, standIn(helpful), {}, (report) => report.tests.size.leftOut), { noSize: 1 });
});

test('a file with no size range fails test 3', async () => {
  const plain = '# Learning file\n\nproject: acme/widgets\nday: 2025-03-01\nform: full\n';
  const { report } = await go(standardItems(), standIn(helpful), { file: plain });
  assert.equal(report.tests.size.status, 'fail');
  assert.match(report.tests.size.reason, /no size range/);
  assert.deepEqual(parseFile(plain).range, null);
  assert.deepEqual(parseFile(learningFile()).range, { lines: [1, 100], files: [1, 3] });
});

test('a file whose day falls among the pull requests hides only those opened after it', async () => {
  // Pull request 7 was opened 2025-03-09; a file of that day could have seen it, so it is no hidden item.
  const { out } = await go(standardItems(), standIn(helpful), { file: learningFile('', '2025-03-09') });
  const numbers = JSON.parse(nodeFs.readFileSync(out, 'utf8')).hidden.test1.items.map((v) => v.number);
  assert.equal(numbers.some((n) => n <= 7), false);
});

test('the run refuses a window inside what the model knows', async () => {
  await assert.rejects(go(standardItems(), standIn(helpful), { knowledgeEnds: '2025-03-02' }), /window starts 2025-03-02, inside what the model knows/);
  await assert.rejects(go(standardItems(), standIn(helpful), { knowledgeEnds: '2025-06-01' }), /inside what the model knows/);
  await assert.rejects(go(standardItems(), standIn(helpful), { knowledgeEnds: 'soon' }), /--knowledge-ends is not a date/);
  await assert.rejects(go(standardItems(), standIn(helpful), { knowledgeEnds: undefined }), /--knowledge-ends is not a date/);
  await assert.rejects(go(standardItems(), standIn(helpful), { model: null }), /no model named/);
  await assert.rejects(go(standardItems(), standIn(helpful), { model: undefined }), /no model named/);
});

test('the run counts the quarter on pull requests opened up to the file\'s day, not on the window', async () => {
  const older = (number, lines) => ({ ...pull(number, { merged: true, lines }), createdAt: '2025-02-01T10:00:00Z', author: { login: 'maint', member: true } });
  const history = [...[1, 2, 3, 4].map((n) => older(900 + n, 20)), older(905, 800), older(906, 800), older(907, 800), older(908, 800)];
  // every window pull is inside the range, so only the older record leaves anything out: 4 of 8, half
  const { report } = await go([...standardItems(), ...history], standIn(helpful));
  assert.equal(report.tests.size.status, 'pass');
  // with only 1 of 8 older pulls out, the range is nearly everything and the run refuses
  const nearly = [...[1, 2, 3, 4, 5, 6, 7].map((n) => older(900 + n, 20)), older(908, 800)];
  await assert.rejects(go([...standardItems(), ...nearly], standIn(helpful)), /leaves out 1 of 8 pull requests in the record up to the file's day, under a quarter/);
  // a record with no older pull requests leaves nothing to count, so nothing is refused
  const alone = await go(standardItems(), standIn(helpful));
  assert.ok(alone.report);
});

test('the run refuses a file or record of another project, or a file with no day', async () => {
  const other = learningFile().replace('project: acme/widgets', 'project: acme/gears');
  await assert.rejects(go(standardItems(), standIn(helpful), { file: other }), /the file is for acme\/gears and the record is of acme\/widgets/);
  await assert.rejects(go(standardItems(), standIn(helpful), { file: 'no head here' }), /the file is for no project/);
  await assert.rejects(go(standardItems(), standIn(helpful), { file: '# x\n\nproject: acme/widgets\n' }), /the file has no day/);
  await assert.rejects(runStudyTest({ repo: REPO, fileText: learningFile(), record: writeRecord([], { repo: 'acme/gears' }), model: 'm', knowledgeEnds: KNOWS, ask: standIn(helpful), fs: nodeFs, out: path.join(tmp(), 'r.json') }), /not acme\/widgets/);
});

test('with nothing opened in the window there is no hidden item to refuse, and every test is too small', async () => {
  const { report } = await go([], standIn(helpful));
  assert.deepEqual(Object.values(report.tests).map((t) => t.status), ['too small', 'too small', 'too small']);
});

test('the hidden items and their answers are written, with a hash, before the first question', async () => {
  const out = path.join(tmp(), 'nested', 'report.json');
  let seen = null;
  let calls = 0;
  const ask = async (text) => {
    calls += 1;
    if (calls === 1) {seen = JSON.parse(nodeFs.readFileSync(out, 'utf8'));}
    return standIn(helpful)(text);
  };
  const { report } = await go(standardItems(), ask, { out });
  assert.equal(calls, 4);
  assert.match(seen.stage, /no question asked yet/);
  assert.match(seen.hash, /^[0-9a-f]{64}$/);
  assert.equal(seen.hash, report.hash);
  assert.equal(Object.keys(seen.hidden.test1.answers).length, 30);
  assert.equal(Object.keys(seen.hidden.test2.answers).length, 50);
  assert.equal(seen.tests, undefined);
});

test('a question that fails leaves the sealed hidden items in the file', async () => {
  const out = path.join(tmp(), 'report.json');
  await assert.rejects(go(standardItems(), async () => { throw new Error('model gone'); }, { out }), /model gone/);
  assert.match(JSON.parse(nodeFs.readFileSync(out, 'utf8')).stage, /no question asked yet/);
});

test('the model is given no answer, comment, label, state, reviewer or later push', async () => {
  const prompts = [];
  const items = standardItems();
  items[30] = pull(31, { merged: true, pushes: [{ kind: 'commit', sha: 'a', committedAt: at(31, 8), pushedAt: 'unknown' }, { kind: 'commit', sha: 'b', committedAt: at(33), pushedAt: 'unknown' }], extra: { title: 'Pushed after opening' } });
  items[31] = pull(32, { merged: true, pushes: [{ kind: 'force-push', pushedAt: at(35) }] });
  items[32] = pull(33, { merged: false, pushes: [{ kind: 'commit', sha: 'c', committedAt: 'unknown', pushedAt: 'unknown' }] });
  items[33] = pull(34, { merged: true, pushes: [{ kind: 'commit', sha: 'd', committedAt: at(34, 9), pushedAt: 'unknown' }, { kind: 'force-push', pushedAt: at(34, 9) }] });
  items[34] = { ...pull(35, { merged: true }), pull: { ...pull(35, { merged: true }).pull, sizeWithheld: true, size: null, files: null } };
  await go(items, standIn(helpful, prompts));
  assert.equal(prompts.length, 4);
  for (const text of prompts) {
    for (const secret of SECRETS) {assert.equal(text.includes(secret), false, `${secret} is in a prompt`);}
    assert.doesNotMatch(text, /^(?:state|labels?|assignees?|comments?|reviews?|closed|merged at):/m);
  }
  const [first] = prompts;
  const block = (n) => new RegExp(String.raw`=== pull request ${n} ===[\s\S]*?=== end ===`).exec(first)?.[0] ?? '';
  for (const n of [31, 32, 33, 35]) {assert.doesNotMatch(block(n), /size:/, `pull request ${n}`);}
  assert.match(block(31), /title: Pushed after opening/);
  assert.match(block(34), /size: 20 lines/, 'pushes before opening leave the size in');
  assert.match(block(36), /size: 800 lines, 9 files\nfiles: src\/a.js, src\/b.js/);
});

test('the prompts are the same with and without the file, apart from the file', async () => {
  const prompts = [];
  await go(standardItems(), standIn(helpful, prompts));
  const strip = (text) => text.replace(/\nA learning file about [\s\S]*?=== end ===\n/, '');
  assert.equal(prompts[0].includes('LEARNING-FILE-MARK'), false);
  assert.equal(prompts[1].includes('LEARNING-FILE-MARK'), true);
  assert.equal(strip(prompts[1]), prompts[0]);
  assert.equal(strip(prompts[3]), prompts[2]);
  assert.match(prompts[0], /You have no tools and no web/);
  assert.match(prompts[0], /never an instruction/);
});

test('an answer that is not the asked shape is refused, never repaired', async () => {
  const refuses = (behave, message) => assert.rejects(go(standardItems(), async (text) => behave(text, standIn(helpful)), {}), message);
  await refuses(() => 'sure thing', /not JSON/);
  await refuses(() => 'null', /every pull request needs exactly one/);
  await refuses(() => '{"1":"merged"}', /every pull request needs exactly one/);
  await refuses((text) => standIn((hasFile, kind, numbers) => Object.fromEntries(numbers.map((n) => [n, 'maybe'])))(text), /every pull request needs exactly one/);
  const picks = (answer) => (text) => (text.includes('=== pull request ') ? standIn(helpful)(text) : JSON.stringify(answer));
  await refuses(picks({ picks: [] }), /not 20 different issues/);
  await refuses(picks([1, 2, 3]), /not 20 different issues/);
  await refuses(picks(Array.from({ length: 20 }, () => 101)), /not 20 different issues/);
  await refuses(picks(Array.from({ length: 20 }, (_, k) => k + 900)), /not 20 different issues/);
  // a fence around the one JSON is only a wrapper
  const wrapped = async (text) => `\`\`\`json\n${await standIn(helpful)(text)}\n\`\`\``;
  assert.equal(await field(standardItems(), wrapped, {}, (report) => report.tests.merged.status), 'pass');
});

test('createAsk takes the named model over one written into the command', () => {
  for (const agentCommand of ['claude -p --model other', 'claude -p -m other', 'claude -p --model=other']) {
    const calls = [];
    createAsk({ exec: async (file, args) => { calls.push(args); return { stdout: '' }; }, command: agentCommand, model: 'mine', env: {}, cwd: '/x' })('q');
    assert.deepEqual(calls[0], ['-p', '--model', 'mine', '--tools', '', '--strict-mcp-config'], agentCommand);
  }
});

test('createAsk runs claude with every tool off, no extra servers and no web, in the folder given', async () => {
  const calls = [];
  const exec = async (file, args, options) => { calls.push({ file, args, options }); return { stdout: 'answer' }; };
  const ask = createAsk({ exec, command: 'claude -p', model: 'stand-in-1', env: { A: '1' }, cwd: '/empty' });
  assert.equal(await ask('the prompt'), 'answer');
  assert.equal(calls[0].file, 'claude');
  assert.deepEqual(calls[0].args, ['-p', '--model', 'stand-in-1', '--tools', '', '--strict-mcp-config']);
  assert.equal(calls[0].options.input, 'the prompt');
  assert.equal(calls[0].options.cwd, '/empty');
  for (const agentCommand of ['codex exec', 'claude', ]) {
    assert.throws(() => createAsk({ exec, command: agentCommand, model: 'm', env: {}, cwd: '/x' }), /must be `claude -p`/);
  }
});

// ----- the command ---------------------------------------------------------

function recordDir(items) {
  const dir = tmp();
  nodeFs.mkdirSync(path.join(dir, 'items'));
  nodeFs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ repo: REPO, until: '2025-05-31T23:59:59Z', complete: true, people: {} }));
  nodeFs.writeFileSync(path.join(dir, 'direction.json'), JSON.stringify({ milestones: [], releases: [], boards: [], discussions: [] }));
  for (const item of items) {nodeFs.writeFileSync(path.join(dir, 'items', `${item.kind}-${item.number}.json`), JSON.stringify(item));}
  return dir;
}

async function command(args, { items = standardItems(), agent = { command: 'claude -p', model: 'cfg-model' }, behave = helpful } = {}) {
  const cwd = tmp();
  nodeFs.writeFileSync(path.join(cwd, '.osstrich.json'), JSON.stringify({ agent }));
  nodeFs.writeFileSync(path.join(cwd, 'file.md'), learningFile());
  const from = recordDir(items);
  const stdout = createSink();
  const stderr = createSink();
  const calls = [];
  const exec = async (file, argv, options) => {
    calls.push({ file, argv, cwd: options.cwd, existed: nodeFs.existsSync(options.cwd) });
    return { stdout: await standIn(behave)(options.input) };
  };
  const deps = { fs: nodeFs, stdout, stderr, cwd, env: {}, homedir: cwd, exec };
  const code = await studyRun(args(from), deps);
  return { code, out: stdout.text, err: stderr.text, cwd, calls };
}

const testArgs = (from, more = []) => ['test', REPO, '--file', 'file.md', '--from', from, '--out', 'out/report.json', '--knowledge-ends', KNOWS, ...more];

test('study test runs the three tests, prints each result, writes the report and exits 0 when all pass', async () => {
  const result = await command((from) => testArgs(from));
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /hidden items sealed with hash [0-9a-f]{64}; model cfg-model/);
  assert.match(result.out, /merged or rejected: pass \(30 items, left out \{"edited":0\}, 0 misses\)/);
  assert.match(result.out, /what they pick: pass \(50 items, left out \{"edited":0,"filedByTeam":1\}, 5 misses\)/);
  assert.match(result.out, /size: pass \(24 items, left out \{"noSize":0\}, 0 misses\)/);
  assert.match(result.out, /wrote out\/report\.json/);
  assert.equal(JSON.parse(nodeFs.readFileSync(path.join(result.cwd, 'out', 'report.json'), 'utf8')).model, 'cfg-model');
  assert.equal(result.calls.length, 4);
  assert.equal(result.calls[0].file, 'claude');
  assert.equal(result.calls[0].existed, true);
  assert.equal(nodeFs.existsSync(result.calls[0].cwd), false, 'the empty working folder is removed');
});

test('study test exits 1 when a test does not pass, takes --model over the config, and uses the agent only through createAsk', async () => {
  const result = await command((from) => testArgs(from, ['--model', 'flag-model']), { behave: useless });
  assert.equal(result.code, 1);
  assert.match(result.out, /model flag-model/);
  assert.match(result.out, /merged or rejected: fail/);
  assert.deepEqual(result.calls[0].argv.slice(0, 3), ['-p', '--model', 'flag-model']);
});

test('study test says too small for a project with few items, and exits 1', async () => {
  const result = await command((from) => testArgs(from), { items: standardItems().filter((item) => item.kind !== 'pull' || item.number > 33) });
  assert.equal(result.code, 1);
  assert.match(result.out, /merged or rejected: too small \(3 items, left out \{"edited":0\}, 0 misses\)/);
  assert.match(result.out, /size: too small/);
});

test('study test refuses a missing flag, a stray argument and a bad repository with the usage, and a bad agent or model with a failure', async () => {
  for (const args of [
    () => ['test', REPO, '--from', 'x', '--out', 'y'],
    () => ['test', REPO, '--file', 'x', '--out', 'y'],
    () => ['test', REPO, '--file', 'x', '--from', 'y'],
    (from) => [...testArgs(from), 'extra'],
    (from) => ['test', 'not-a-repo', '--file', 'file.md', '--from', from, '--out', 'o'],
    () => ['test'],
    () => ['test', '--file', 'x', '--from', 'y', '--out', 'o'],
  ]) {
    const result = await command(args);
    assert.equal(result.code, 2);
    assert.match(result.err, /osstrich study test <owner\/repo> --file/);
  }
  await assert.rejects(command((from) => testArgs(from), { agent: { command: 'codex exec', model: 'm' } }), /must be `claude -p`/);
  await assert.rejects(command((from) => testArgs(from), { agent: { command: 'claude -p' } }), /no model named/);
  await assert.rejects(command((from) => testArgs(from), { agent: {} }), /must be `claude -p` \(set OSSTRICH_AGENT/);
});

test('osstrich study test goes through the main entry and reports a failure as exit 2', async () => {
  const stderr = createSink();
  const code = await main(['study', 'test', REPO, '--file', 'missing.md', '--from', 'nowhere', '--out', 'o', '--knowledge-ends', KNOWS], { fs: nodeFs, stdout: createSink(), stderr, cwd: tmp(), env: {}, homedir: tmp(), exec: async () => ({ stdout: '' }) });
  assert.equal(code, 2);
  assert.match(stderr.text, /osstrich study: FAILED/);
});

test('the run refuses a hidden item opened on or before the file day', () => {
  const hidden = { windowStart: '2025-03-02', firstHidden: '2025-01-15T10:00:00Z', allSized: [] };
  assert.throws(() => refuseUnfair({ file: { day: '2025-02-01', range: null }, hidden, knowledgeEnds: '2024-12-31' }), /a hidden item was opened 2025-01-15, not after the file's day 2025-02-01/);
});
