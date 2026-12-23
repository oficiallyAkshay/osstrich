import { test } from 'node:test';
import assert from 'node:assert/strict';
import nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { collectStudy, normalizeUntil } from '../lib/study-collect.mjs';
import { checkLearning, itemUrl, loadRecord, writeLearning } from '../lib/study-learning.mjs';
import { run as studyRun } from '../lib/commands/study.mjs';
import { main } from '../bin/osstrich.mjs';
import { createSink } from './helpers/fake-io.mjs';
import { DAY, REPO, createRecordedGh, fetchPages } from './helpers/study-project.mjs';

const tmp = () => nodeFs.mkdtempSync(path.join(tmpdir(), 'osstrich-learn-'));
const sleep = () => Promise.resolve();
const SOURCES = ['roadmap-post', 'forum'].map((name) => `https://example.org/${name}`).join('\n');

// One recorded project, collected once as of the day; every test reads it.
const deps = () => ({ fs: nodeFs, exec: createRecordedGh().exec, fetch: fetchPages(), sleep, now: () => 0 });
const folder = tmp();
await collectStudy({ repo: REPO, until: normalizeUntil(DAY), out: folder, sourcesText: SOURCES, citedText: 'See acme/gears#2 and acme/widgets#5.', deps: deps(), perPage: 3 });
const RECORD = loadRecord(nodeFs, folder);
const TEXT = writeLearning(RECORD);

const fresh = () => structuredClone(RECORD);
const problemsOf = (text, record = RECORD) => checkLearning(text, record);
const swap = (text, from, to) => {
  assert.ok(text.includes(from), `fixture holds ${from}`);
  return text.replace(from, () => to);
};

test('a file written from the recorded project passes the check', () => {
  assert.deepEqual(problemsOf(TEXT), []);
  const lines = TEXT.trimEnd().split('\n');
  assert.ok(lines.length < 400);
  assert.match(TEXT, /^project: acme\/widgets$/m);
  assert.match(TEXT, /^day: 2025-03-01$/m);
  for (const n of [1, 2, 3, 4]) {assert.match(TEXT, new RegExp(String.raw`^## ${n}\. `, 'm'));}
  assert.match(TEXT, /confidence: seen/);
  assert.match(TEXT, /confidence: stated/);
  assert.doesNotMatch(TEXT, /LATER/);
});

test('a section the record cannot answer says so, and a section with lessons never does', () => {
  assert.match(TEXT, /## 5\. .*\n- No evidence: /);
  const without = swap(TEXT, /- No evidence: [^\n]*\n/.exec(TEXT)[0], '');
  assert.match(problemsOf(without).join('\n'), /has no lesson and does not say the record has no evidence/);
  const both = swap(TEXT, '## 1. What they pick\n', '## 1. What they pick\n- No evidence: none.\n');
  assert.match(problemsOf(both).join('\n'), /section 1 has lessons and also says it has no evidence/);
});

test('the check refuses a changed quote', () => {
  const changed = swap(TEXT, 'quote: "Kept comment"', 'quote: "Kept comments"');
  assert.match(problemsOf(changed).join('\n'), /the quote is not in the record word for word/);
  assert.match(problemsOf(swap(TEXT, 'quote: "Kept comment"', 'quote: not json')).join('\n'), /word for word/);
  assert.match(problemsOf(swap(TEXT, 'quote: "Kept comment"', 'quote: 5')).join('\n'), /word for word/);
});

test('the check refuses a link the record does not hold', () => {
  const missing = swap(TEXT, 'case: https://github.com/acme/widgets/issues/6', 'case: https://github.com/acme/widgets/issues/600');
  assert.match(problemsOf(missing).join('\n'), /the link is not in the record: .*issues\/600/);
  assert.match(problemsOf(swap(TEXT, 'case: https://github.com/acme/widgets/issues/6', 'case: elsewhere')).join('\n'), /the link is not in the record: elsewhere/);
  const source = swap(TEXT, 'issues/6 comment 60', 'issues/600 comment 60');
  assert.match(problemsOf(source).join('\n'), /the source is not in the record/);
});

test('the check refuses a seen lesson with 2 cases, or a case where no member decided', () => {
  const [block] = /(?: {2}case: [^\n]*\n)+/.exec(TEXT);
  const caseLines = block.trimEnd().split('\n');
  assert.equal(caseLines.length, 4);
  const twoOnly = swap(TEXT, block, `${caseLines.slice(0, 2).join('\n')}\n`);
  assert.match(problemsOf(twoOnly).join('\n'), /a seen lesson needs 3 different cases, this one has 2/);
  const same = swap(TEXT, block, `${[caseLines[0], caseLines[0], caseLines[0]].join('\n')}\n`);
  assert.match(problemsOf(same).join('\n'), /this one has 1/);
  const undecided = fresh();
  const six = undecided.items.get('acme/widgets/issue-6');
  six.events = [];
  assert.match(problemsOf(TEXT, undecided).join('\n'), /no member decided in the case: .*issues\/6/);
});

test('the check refuses a direction lesson from an outsider and one that is 7 months old', () => {
  assert.match(TEXT, /## 4\. [^]*A member wrote in release v1\.0/);
  const outsider = fresh();
  for (const d of outsider.direction.discussions) {d.author.member = false;}
  for (const r of outsider.direction.releases) {r.author.member = false;}
  for (const p of outsider.pages) {p.authorOnTeam = false;}
  const result = problemsOf(TEXT, outsider).join('\n');
  assert.match(result, /by someone the record does not mark as a member: release v1\.0/);
  assert.match(result, /section 4, .*needs a member's words from the 6 months/);

  const old = fresh();
  for (const r of old.direction.releases) {r.publishedAt = '2024-07-15T10:00:00Z';}
  for (const d of old.direction.discussions) {d.createdAt = '2024-07-15T10:00:00Z';}
  for (const p of old.pages) {p.date = '2024-07-15T10:00:00Z';}
  assert.match(problemsOf(TEXT, old).join('\n'), /section 4, .*needs a member's words from the 6 months before 2025-03-01/);
  const justIn = fresh();
  for (const r of justIn.direction.releases) {r.publishedAt = '2024-09-01T10:00:00Z';}
  for (const d of justIn.direction.discussions) {d.createdAt = '2024-09-01T10:00:00Z';}
  for (const p of justIn.pages) {p.date = '2024-09-01T10:00:00Z';}
  assert.doesNotMatch(problemsOf(TEXT, justIn).join('\n'), /6 months/);
});

test('an outsider writes no lesson, and a stated lesson needs a member quote', () => {
  const outsider = fresh();
  outsider.items.get('acme/widgets/issue-6').comments[0].author.member = false;
  const result = problemsOf(TEXT, outsider).join('\n');
  assert.match(result, /quote is by someone the record does not mark as a member/);
  assert.match(result, /a stated lesson needs a quote by a member/);
  const unquoted = swap(TEXT, '  quote: "Kept comment"\n', '');
  assert.match(problemsOf(unquoted).join('\n'), /a stated lesson needs a quote by a member/);
});

test('the check refuses a wrong header, wrong sections, a long sentence and a bad confidence', () => {
  assert.match(problemsOf(swap(TEXT, 'project: acme/widgets', 'project: acme/other')).join('\n'), /the project is acme\/other/);
  assert.match(problemsOf(swap(TEXT, 'day: 2025-03-01', 'day: 2025-04-01')).join('\n'), /the day is 2025-04-01/);
  assert.match(problemsOf(TEXT.replace(/^project: .*\n/m, '').replace(/^day: .*\n/m, '')).join('\n'), /the project is missing.*\n.*the day is missing/);
  assert.match(problemsOf(swap(TEXT, 'form: full', 'form: odd')).join('\n'), /the form is odd/);
  assert.match(problemsOf(TEXT.replace(/^form: .*\n/m, '')).join('\n'), /the form is missing/);
  assert.match(problemsOf(swap(TEXT, 'form: full', 'form: issues-only')).join('\n'), /not the six of the issues-only form/);
  assert.match(problemsOf(swap(TEXT, '## 3. ', '## 9. ')).join('\n'), /not the six/);
  assert.match(problemsOf(swap(TEXT, '## Read first', '## First')).join('\n'), /the block to read first is missing/);
  assert.match(problemsOf(swap(TEXT, 'A member wrote on issue 6', `A member wrote ${'x'.repeat(220)}`)).join('\n'), /longer than 200/);
  assert.match(problemsOf(swap(TEXT, 'confidence: stated', 'confidence: sure')).join('\n'), /neither stated nor seen/);
  assert.match(problemsOf(swap(TEXT, '  newest: 2025-02-19', '  newest: 2025-02-20')).join('\n'), /the newest date is 2025-02-20, the record's newest is 2025-02-19/);
  assert.match(problemsOf(TEXT.replace(/^ {2}newest: .*\n/m, '')).join('\n'), /the newest date is missing/);
});

test('the check refuses a lesson with no source, a quote with no source, and every source it cannot find', () => {
  const bare = swap(TEXT, '## 6. How they talk, and what they expect that no guide says\n- No evidence: the record as of 2025-03-01 holds no member\'s words and no 3 cases for this section.\n', '## 6. How they talk, and what they expect that no guide says\n- Bare.\n  confidence: seen\n  quote: "orphan"\n');
  const result = problemsOf(bare).join('\n');
  assert.match(result, /a quote has no source/);
  assert.match(result, /the lesson has no source/);
  const stated = (spec) => swap(TEXT, 'issues/6 comment 60', spec);
  for (const spec of ['issues/6 comment 99', 'issues/6 review 1', 'issues/6 reviewComment 1']) {
    assert.match(problemsOf(stated(spec)).join('\n'), /the source is not in the record/, spec);
  }
  assert.match(problemsOf(stated('issues/6 body')).join('\n'), /word for word/);
  const lines = TEXT.split('\n').map((l) => (l.includes('release v1.0') && l.startsWith('  source') ? '  source: release v9' : l));
  assert.match(problemsOf(lines.join('\n')).join('\n'), /the source is not in the record: release v9/);
  for (const spec of ['discussion 99', 'page https://example.org/none', 'nonsense']) {
    const edited = TEXT.split('\n').map((l) => (l.startsWith('  source: discussion') ? `  source: ${spec}` : l)).join('\n');
    assert.match(problemsOf(edited).join('\n'), /the source is not in the record/, spec);
  }
});

test('the check refuses a file longer than 400 lines and a block to read first longer than 40', () => {
  const long = `${TEXT}${'filler\n'.repeat(400)}`;
  assert.match(problemsOf(long).join('\n'), /the file has \d+ lines, the most is 400/);
  const wordy = swap(TEXT, '## Read first\n', `## Read first\n${'note\n'.repeat(45)}`);
  assert.match(problemsOf(wordy).join('\n'), /the block to read first has \d+ lines, the most is 40/);
});

// ----- a synthetic project with the cases the recorded one is too small for ----

const member = { login: 'maya', member: true };
const outsiderOf = (name) => ({ login: name, member: false });
const day = (n) => new Date(Date.UTC(2025, 0, n, 10)).toISOString().replace('.000Z', 'Z');
const base = (kind, number, extra) => ({ repo: REPO, kind, number, author: outsiderOf('sam'), createdAt: day(number), title: `Fix thing ${number}`, body: 'one two three', state: 'closed', events: [], comments: [], links: [], ...extra });
const decided = (type, n, reason) => ({ type, at: day(n), by: member, reason });
const pullItem = (number, extra = {}) => base('pull', number, {
  events: [decided('merged', number), decided('closed', number)],
  pull: { merged: true, mergedAt: day(number), size: { additions: number, deletions: 1, changedFiles: 2 }, files: ['lib/a.js', 'test/a.test.js'], reviews: [], reviewComments: [] },
  ...extra,
});
const synthetic = (items) => {
  const record = fresh();
  record.items = new Map(items.map((item) => [`${item.repo}/${item.kind}-${item.number}`, item]));
  record.direction = { milestones: [], releases: [], boards: [], discussions: [] };
  record.pages = [];
  return record;
};

test('seen lessons from merged, rejected and accepted work carry counters and checked numbers', () => {
  const merged = [11, 12, 13, 14].map((n) => pullItem(n));
  const byReview = pullItem(21, { events: [], pull: { ...pullItem(21).pull, reviews: [{ id: 1, author: member, at: day(21), state: 'approved', body: 'Ok.' }], reviewComments: [{ id: 2, author: member, at: day(21), body: 'Fine.' }] } });
  const noTest = pullItem(15, { pull: { ...pullItem(15).pull, files: ['lib/b.js'] } });
  const rejected = [16, 17, 18].map((n) => pullItem(n, { events: [decided('closed', n)], pull: { merged: false, mergedAt: null, size: { additions: 9, deletions: 9, changedFiles: 9 }, files: [], reviews: [], reviewComments: [] } }));
  const walkaway = pullItem(19, { events: [], pull: { merged: false, mergedAt: null, size: null, files: null, reviews: [], reviewComments: [] } });
  const waiting = base('issue', 20, { state: 'open' });
  const record = synthetic([...merged, byReview, noTest, ...rejected, walkaway, waiting]);
  const text = writeLearning(record);
  assert.deepEqual(problemsOf(text, record), []);
  assert.match(text, /measure: size\n {2}range: lines 12-22; files 2-2/);
  assert.match(text, /measure: titleWords\n {2}range: words 3-3/);
  assert.match(text, /A merged fix changes a test file too\.[^]*counter: .*pull\/15/);
  assert.match(text, /rejected\.[^]*counter: .*pull\/19/);
  const wrong = swap(text, 'range: lines 12-22; files 2-2', 'range: lines 1-2; files 2-2');
  assert.match(problemsOf(wrong, record).join('\n'), /the numbers do not match the cases: lines 1-2/);
  assert.match(problemsOf(swap(text, 'measure: size', 'measure: mystery'), record).join('\n'), /the numbers do not match/);
  assert.match(problemsOf(text.replace(/ {2}range: lines.*\n/, ''), record).join('\n'), /the numbers do not match the cases: missing/);
  const unsized = structuredClone(record);
  unsized.items.get(`${REPO}/pull-11`).pull.size = null;
  assert.match(problemsOf(text, unsized).join('\n'), /the numbers do not match/);
});

test('with --issues-only sections 2 and 5 describe accepted outside issues, and the check accepts that form', () => {
  const taken = [31, 32, 33].map((n) => base('issue', n, { events: [decided('labeled', n), decided('closed', n, 'completed')] }));
  const declined = base('issue', 34, { events: [decided('closed', 34, 'not_planned')] });
  const noBody = base('issue', 35, { body: null, events: [decided('assigned', 35)] });
  const reviewed = pullItem(36, { pull: { ...pullItem(36).pull, reviews: [{ id: 1, author: member, at: day(36), state: 'approved', body: 'Fine.' }] } });
  const record = synthetic([...taken, declined, noBody, reviewed]);
  const text = writeLearning(record, { issuesOnly: true });
  assert.deepEqual(problemsOf(text, record), []);
  assert.match(text, /^form: issues-only$/m);
  assert.match(text, /## 2\. Which outside issues they accept\n- An outside issue is accepted/);
  assert.match(text, /## 5\. How big an outside issue they accept\n- An accepted outside issue is short\.[^]*range: words 3-3/);
  assert.match(text, /counter: .*issues\/34/);
  assert.doesNotMatch(text, /review of pull request 36/);
  assert.match(writeLearning(record), /review of pull request 36/);
  assert.match(problemsOf(text.replace('form: issues-only', 'form: full'), record).join('\n'), /not the six of the full form/);
  const noBodyNow = structuredClone(record);
  noBodyNow.items.get(`${REPO}/issue-31`).body = null;
  assert.match(problemsOf(text, noBodyNow).join('\n'), /the numbers do not match the cases: words 3-3/);
  const bodyless = synthetic([...taken.slice(0, 2), noBody]);
  assert.match(writeLearning(bodyless, { issuesOnly: true }), /## 5\. [^\n]*\n- No evidence/);
});

test('stated lessons route by what the member wrote on, and stay within what a member said', () => {
  const issue = base('issue', 41, { comments: [{ id: 1, author: member, at: day(41), body: 'We take small steps. Not big ones.' }, { id: 2, author: member, at: 'unknown', body: 'No time.' }, { id: 3, author: member, at: day(41), body: null }, { id: 4, author: outsiderOf('sam'), at: day(41), body: 'Please add this.' }] });
  const rejected = pullItem(42, { state: 'closed', pull: { ...pullItem(42).pull, merged: false, reviewComments: [{ id: 5, author: member, at: day(42), body: 'Too big.' }] }, comments: [{ id: 6, author: member, at: day(42), body: 'Closing.' }] });
  const open = pullItem(43, { state: 'open', events: [], comments: [{ id: 10, author: member, at: day(44), body: 'Noted.' }], pull: { ...pullItem(43).pull, merged: false, reviewComments: [{ id: 7, author: member, at: day(43), body: 'Thanks.' }], reviews: [{ id: 8, author: member, at: day(43), state: 'commented', body: 'Looks fine.' }] } });
  const accepted = pullItem(44, { pull: { ...pullItem(44).pull, reviewComments: [{ id: 9, author: member, at: day(44), body: 'Nice test.' }] } });
  const record = synthetic([issue, rejected, open, accepted]);
  const text = writeLearning(record);
  assert.deepEqual(problemsOf(text, record), []);
  assert.match(text, /## 1\. [^]*A member wrote on issue 41: We take small steps\.\n/);
  assert.doesNotMatch(text, /No time|Please add/);
  assert.match(text, /## 3\. [^]*Closing\.[^]*Too big\./);
  assert.match(text, /## 6\. [^]*Noted\.[^]*Looks fine\.[^]*Thanks\./);
  assert.match(text, /## 2\. [^]*Nice test\./);
  const crowded = synthetic([base('issue', 50, { comments: [1, 2, 3, 4, 5].map((id) => ({ id, author: member, at: day(10 + id), body: `Thought ${id}.` })) })]);
  assert.equal((writeLearning(crowded).match(/A member wrote on issue 50/g) ?? []).length, 3);
});

// ----- the command ---------------------------------------------------------

function commandDeps() {
  const cwd = tmp();
  for (const name of nodeFs.readdirSync(folder, { recursive: true })) {
    const source = path.join(folder, name);
    const target = path.join(cwd, 'study', name);
    if (nodeFs.statSync(source).isDirectory()) {nodeFs.mkdirSync(target, { recursive: true });}
    else {nodeFs.copyFileSync(source, target);}
  }
  return { cwd, deps: { fs: nodeFs, stdout: createSink(), stderr: createSink(), cwd } };
}

test('osstrich study write then check: exit 0, then exit 1 on a changed quote, with the fault printed', async () => {
  const { cwd, deps: io } = commandDeps();
  assert.equal(await main(['study', 'write', '--from', 'study', '--out', 'out/learning.md'], io), 0, io.stderr.text);
  assert.match(io.stdout.text, /wrote out\/learning\.md/);
  const file = path.join(cwd, 'out/learning.md');
  assert.equal(nodeFs.readFileSync(file, 'utf8'), TEXT);
  const ok = commandDeps();
  nodeFs.writeFileSync(path.join(ok.cwd, 'f.md'), TEXT);
  assert.equal(await studyRun(['check', 'f.md', '--from', 'study'], ok.deps), 0);
  assert.match(ok.deps.stdout.text, /learning file ok/);
  nodeFs.writeFileSync(path.join(ok.cwd, 'f.md'), swap(TEXT, 'quote: "Kept comment"', 'quote: "Kept"'.replace('Kept"', 'Kept comments"')));
  const bad = ok.deps;
  bad.stdout = createSink();
  assert.equal(await studyRun(['check', 'f.md', '--from', 'study'], bad), 1);
  assert.match(bad.stdout.text, /word for word[^]*learning file has 2 faults\n/);
  nodeFs.writeFileSync(path.join(ok.cwd, 'f.md'), swap(TEXT, 'day: 2025-03-01', 'day: 2025-03-02'));
  bad.stdout = createSink();
  assert.equal(await studyRun(['check', 'f.md', '--from', 'study'], bad), 1);
  assert.match(bad.stdout.text, /the day is 2025-03-02[^]*learning file has 1 fault\n/);
  nodeFs.writeFileSync(path.join(ok.cwd, 'f.md'), swap(swap(TEXT, 'quote: "Kept comment"', 'quote: "Kept comments"'), 'day: 2025-03-01', 'day: 2025-03-02'));
  bad.stdout = createSink();
  assert.equal(await studyRun(['check', 'f.md', '--from', 'study'], bad), 1);
  assert.match(bad.stdout.text, /learning file has 3 faults/);
});

test('osstrich study write --issues-only writes the issues form', async () => {
  const { cwd, deps: io } = commandDeps();
  assert.equal(await studyRun(['write', '--from', 'study', '--out', 'issues.md', '--issues-only'], io), 0);
  assert.match(nodeFs.readFileSync(path.join(cwd, 'issues.md'), 'utf8'), /^form: issues-only$/m);
});

test('write and check: bad usage prints the usage, a missing or unfinished record fails', async () => {
  for (const argv of [['write'], ['write', '--from', 'study'], ['write', '--out', 'x'], ['write', 'extra', '--from', 'study', '--out', 'x'], ['check'], ['check', 'f.md'], ['check', 'f.md', '--from', 'study', '--out', 'x'], ['check', 'f.md', 'g.md', '--from', 'study'], ['check', 'f.md', '--from', 'study', '--issues-only']]) {
    const { deps: io } = commandDeps();
    assert.equal(await studyRun(argv, io), 2, argv.join(' '));
    assert.match(io.stderr.text, /osstrich study write --from <folder> --out <file>/);
  }
  const missing = commandDeps();
  assert.equal(await main(['study', 'write', '--from', 'nowhere', '--out', 'x'], missing.deps), 2);
  assert.match(missing.deps.stderr.text, /holds no collected record/);
  const unfinished = commandDeps();
  const manifest = path.join(unfinished.cwd, 'study/manifest.json');
  nodeFs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(nodeFs.readFileSync(manifest, 'utf8')), complete: false }));
  assert.equal(await main(['study', 'write', '--from', 'study', '--out', 'x'], unfinished.deps), 2);
  assert.match(unfinished.deps.stderr.text, /unfinished or has no day/);
});

test('a record collected with no day, no sources and nothing cited still loads when it has a day', async () => {
  const out = tmp();
  await collectStudy({ repo: REPO, until: normalizeUntil(DAY), out, deps: deps(), perPage: 3 });
  const record = loadRecord(nodeFs, out);
  assert.equal(record.pages.length, 0);
  assert.deepEqual(problemsOf(writeLearning(record), record), []);
  assert.equal(itemUrl(record.items.get('acme/widgets/pull-5')), 'https://github.com/acme/widgets/pull/5');
});

test('a record with no items still gives a file that passes: every section says it has no evidence', () => {
  const record = synthetic([]);
  const text = writeLearning(record);
  assert.deepEqual(problemsOf(text, record), []);
  assert.match(text, /Newest evidence: none\./);
  assert.equal((text.match(/^- No evidence: /gm) ?? []).length, 6);
});
