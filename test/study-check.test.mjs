import { test } from 'node:test';
import assert from 'node:assert/strict';
import nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { collectStudy, normalizeUntil } from '../lib/study-collect.mjs';
import { checkLearning, itemUrl, loadRecord, statesRule, writeLearning } from '../lib/study-learning.mjs';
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
// Two member sentences are put in whole into the recorded folder, so the stated lessons have something to quote.
const patch = (name, change) => {
  const file = path.join(folder, name);
  const value = JSON.parse(nodeFs.readFileSync(file, 'utf8'));
  change(value);
  nodeFs.writeFileSync(file, JSON.stringify(value));
};
patch('items/issue-6.json', (item) => {item.comments.find((c) => c.id === 60).body = 'We take issues that come with a clear report. Thanks.';});
patch('direction.json', (direction) => {
  direction.releases.find((r) => r.tag === 'v1.0').body = 'The next release will focus on stability and support.';
  direction.discussions.find((d) => d.number === 1).body = 'We plan to rework the editor next quarter.';
});
const RECORD = loadRecord(nodeFs, folder);
const TEXT = writeLearning(RECORD);

const fresh = () => structuredClone(RECORD);
const problemsOf = (text, record = RECORD) => checkLearning(text, record);
const swap = (text, from, to) => {
  assert.ok(text.includes(from), `fixture holds ${from}`);
  return text.replace(from, () => to);
};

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

const withReviews = (pull, reviews, reviewComments = []) => ({ ...pull, reviews, reviewComments });
const approval = (id, n) => ({ id, author: member, at: day(n), state: 'approved', body: 'Fine.' });
const LONG = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
const bareRejected = (n) => pullItem(n, { events: [decided('closed', n)], pull: { merged: false, mergedAt: null, size: { additions: 9, deletions: 9, changedFiles: 9 }, files: ['lib/z.js'], reviews: [], reviewComments: [] } });
// merged pull requests carry tests, approvals and a type prefix; closed ones do not; taken issues have long bodies, ignored ones short
const separating = () => synthetic([
  ...[11, 12, 13, 14].map((n) => pullItem(n, { title: `fix: thing ${n}`, pull: withReviews(pullItem(n).pull, [approval(n, n)]) })),
  ...[21, 22, 23].map((n) => bareRejected(n)),
  ...[1, 2, 3].map((n) => base('issue', n, { body: LONG, events: [decided('labeled', n), decided('closed', n, 'completed')] })),
  ...[4, 5, 6].map((n) => base('issue', n, { state: 'open' })),
]);
const SEPARATING = separating();
const SEPARATING_TEXT = writeLearning(SEPARATING);

test('a file written from the recorded project passes the check', () => {
  assert.deepEqual(problemsOf(TEXT), []);
  const lines = TEXT.trimEnd().split('\n');
  assert.ok(lines.length < 400);
  assert.match(TEXT, /^project: acme\/widgets$/m);
  assert.match(TEXT, /^day: 2025-03-01$/m);
  for (const n of [1, 2, 3, 4]) {assert.match(TEXT, new RegExp(String.raw`^## ${n}\. `, 'm'));}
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
  const changed = swap(TEXT, 'quote: "We take issues that come with a clear report."', 'quote: "We take issues that come with a clear report.s"');
  assert.match(problemsOf(changed).join('\n'), /the quote is not in the record word for word/);
  assert.match(problemsOf(swap(TEXT, 'quote: "We take issues that come with a clear report."', 'quote: not json')).join('\n'), /word for word/);
  assert.match(problemsOf(swap(TEXT, 'quote: "We take issues that come with a clear report."', 'quote: 5')).join('\n'), /word for word/);
});

test('the check refuses a link the record does not hold', () => {
  const missing = swap(SEPARATING_TEXT, 'case: https://github.com/acme/widgets/pull/11', 'case: https://github.com/acme/widgets/pull/600');
  assert.match(problemsOf(missing, SEPARATING).join('\n'), /the link is not in the record: .*pull\/600/);
  assert.match(problemsOf(swap(SEPARATING_TEXT, 'case: https://github.com/acme/widgets/pull/11', 'case: elsewhere'), SEPARATING).join('\n'), /the link is not in the record: elsewhere/);
  const source = swap(TEXT, 'issues/6 comment 60', 'issues/600 comment 60');
  assert.match(problemsOf(source).join('\n'), /the source is not in the record/);
});

test('the check refuses a seen lesson with 2 cases, or a case where no member decided', () => {
  const [block] = /(?: {2}case: [^\n]*\n)+/.exec(SEPARATING_TEXT);
  const caseLines = block.trimEnd().split('\n');
  assert.equal(caseLines.length, 3);
  const twoOnly = swap(SEPARATING_TEXT, block, `${caseLines.slice(0, 2).join('\n')}\n`);
  assert.match(problemsOf(twoOnly, SEPARATING).join('\n'), /a seen lesson needs 3 different cases, this one has 2/);
  const same = swap(SEPARATING_TEXT, block, `${[caseLines[0], caseLines[0], caseLines[0]].join('\n')}\n`);
  assert.match(problemsOf(same, SEPARATING).join('\n'), /this one has 1/);
  const undecided = structuredClone(SEPARATING);
  undecided.items.get('acme/widgets/issue-1').events = [];
  assert.match(problemsOf(SEPARATING_TEXT, undecided).join('\n'), /no member decided in the case: .*issues\/1/);
});

test('the check refuses a direction lesson from an outsider and one that is 7 months old', () => {
  assert.match(TEXT, /## 4\. [^]*in release v1\.0\): The next release will focus/);
  const outsider = fresh();
  for (const d of outsider.direction.discussions) {d.author.member = false;}
  for (const r of outsider.direction.releases) {r.author.member = false;}
  for (const p of outsider.pages) {p.authorOnTeam = false;}
  const result = problemsOf(TEXT, outsider).join('\n');
  assert.match(result, /by someone the record does not mark as a member: discussion 1/);
  assert.match(result, /by someone the record does not mark as a member: page https:\/\/example\.org\/roadmap-post/);
  assert.match(result, /section 4, .*needs a member's words from the 6 months/);
  // a release counts as the project's own words, even from a bot
  assert.doesNotMatch(result, /member: release v1\.0/);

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
  const unquoted = swap(TEXT, '  quote: "We take issues that come with a clear report."\n', '');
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
  assert.match(problemsOf(swap(TEXT, 'A member says what gets picked up (on issue 6)', `A member says ${'x'.repeat(220)}`)).join('\n'), /longer than 200/);
  assert.match(problemsOf(swap(TEXT, 'confidence: stated', 'confidence: sure')).join('\n'), /neither stated nor seen/);
  const [, newest] = /^ {2}newest: (?<date>.*)$/m.exec(TEXT);
  assert.match(problemsOf(swap(TEXT, `  newest: ${newest}`, '  newest: 2025-02-28')).join('\n'), new RegExp(`the newest date is 2025-02-28, the record's newest is ${newest}`));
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


test('a trait that separates merged from closed pull requests is a lesson with both rates, and one that does not is none', () => {
  assert.deepEqual(problemsOf(SEPARATING_TEXT, SEPARATING), []);
  assert.match(SEPARATING_TEXT, /- A pull request that carries a test file is merged more often: 100 percent of 4 merged carry one, against 0 percent of 3 closed unmerged \(a gap of 20 points or more\)\.\n {2}confidence: seen\n {2}claim: fix-tests:with[^]*counter: .*pull\/21/);
  assert.match(SEPARATING_TEXT, /- A pull request that has a recorded member approval is merged more often: 100 percent of 4 merged have one, against 0 percent of 3 closed unmerged/);
  assert.match(SEPARATING_TEXT, /- A pull request that has a title that starts with a type and a colon is merged more often: 100 percent of 4 merged carry a prefix, against 0 percent of 3 closed unmerged/);
  assert.match(SEPARATING_TEXT, /- An issue that has a body of 50 words or more is taken up more often: 100 percent of 3 taken issues run 50 words or more, against 0 percent of 3 issues left alone/);
  // the same share of the trait in both groups: nothing separates them, so no lesson
  const same = synthetic([
    ...[11, 12, 13, 14].map((n) => pullItem(n, { title: `Plain ${n}` })),
    ...[21, 22, 23, 24].map((n) => pullItem(n, { merged: undefined, events: [decided('closed', n)], pull: { merged: false, mergedAt: null, size: null, files: ['test/a.test.js'], reviews: [], reviewComments: [] } })),
  ]);
  const text = writeLearning(same);
  assert.doesNotMatch(text, /fix-tests|fix-review|title-style/);
  assert.deepEqual(problemsOf(text, same), []);
  // a trait that is rarer among merged pull requests is written as its absence
  const flipped = synthetic([
    ...[11, 12, 13].map((n) => pullItem(n, { pull: { ...pullItem(n).pull, files: ['lib/a.js'] } })),
    ...[21, 22, 23].map((n) => pullItem(n, { events: [decided('closed', n)], pull: { merged: false, mergedAt: null, size: null, files: ['test/a.test.js'], reviews: [], reviewComments: [] } })),
  ]);
  assert.match(writeLearning(flipped), /- A pull request that carries no test file is merged more often: 100 percent of 3 merged carry none, against 0 percent of 3 closed unmerged \(a gap/);
  // fewer than 3 closed pull requests: too few to compare
  const few = synthetic([...[11, 12, 13].map((n) => pullItem(n)), ...[21, 22].map((n) => bareRejected(n))]);
  assert.doesNotMatch(writeLearning(few), /fix-tests/);
});

test('seen lessons state a habit of this team, with counters and checked numbers', () => {
  const merged = [11, 12, 13, 14].map((n) => pullItem(n, { title: `fix: thing ${n}`, pull: withReviews(pullItem(n).pull, [approval(n, n)]) }));
  const noTest = pullItem(15, { pull: { ...pullItem(15).pull, files: ['lib/b.js'] } });
  const rejected = [16, 17, 18].map((n) => pullItem(n, { events: [decided('closed', n)], pull: { merged: false, mergedAt: null, size: { additions: 9, deletions: 9, changedFiles: 9 }, files: [], reviews: [], reviewComments: [] } }));
  const walkaway = pullItem(19, { events: [], pull: { merged: false, mergedAt: null, size: null, files: null, reviews: [], reviewComments: [] } });
  const waiting = base('issue', 20, { state: 'open' });
  const record = synthetic([...merged, noTest, ...rejected, walkaway, waiting]);
  const text = writeLearning(record);
  assert.deepEqual(problemsOf(text, record), []);
  assert.match(text, /measure: size\n {2}range: lines 12-15; files 2-2\n {2}share: 4 of 5/);
  assert.match(text, /measure: titleWords\n {2}range: words 3-3/);
  assert.match(text, /- A pull request that carries a test file is merged more often: 80 percent of 5 merged carry one, against 0 percent of 3 closed unmerged[^]*claim: fix-tests:with[^]*counter: .*pull\/16/);
  assert.match(text, /- A pull request that has a recorded member approval is merged more often: 80 percent of 5 merged have one, against 0 percent of 3 closed unmerged/);
  assert.match(text, /- A pull request that has a title that starts with a type and a colon is merged more often: 80 percent of 5 merged carry a prefix, against 0 percent of 3 closed unmerged/);
  assert.match(text, /- Merged outside pull requests mostly stay within lines 12-15; files 2-2: 4 of 5 sit inside, the widest band that leaves out a quarter of the record's pull requests\.[^]*counter: .*pull\/16/);
  const wrong = swap(text, 'range: lines 12-15; files 2-2', 'range: lines 1-2; files 2-2');
  assert.match(problemsOf(wrong, record).join('\n'), /the numbers do not match the cases: lines 1-2/);
  assert.match(problemsOf(swap(text, 'measure: size', 'measure: mystery'), record).join('\n'), /the numbers do not match/);
  assert.match(problemsOf(text.replace(/ {2}range: lines.*\n/, ''), record).join('\n'), /the numbers do not match the cases: missing/);
  assert.match(problemsOf(swap(text, 'share: 4 of 5', 'share: 5 of 5'), record).join('\n'), /the share does not match the record: 5 of 5/);
  const unsized = structuredClone(record);
  unsized.items.get(`${REPO}/pull-11`).pull.size = null;
  assert.match(problemsOf(text, unsized).join('\n'), /the numbers do not match/);
  // no merged outside pull request has a size left: there is no band, so neither the range nor the share can match
  const nothingSized = structuredClone(record);
  for (const item of nothingSized.items.values()) {if (item.pull) {item.pull.size = null;}}
  const emptyBand = problemsOf(text, nothingSized).join('\n');
  assert.match(emptyBand, /the numbers do not match the cases: lines 12-15; files 2-2/);
  assert.match(emptyBand, /the share does not match the record: 4 of 5/);
  // a seen lesson names no habit: the check refuses it
  assert.match(problemsOf(text.replace(/ {2}claim: .*\n/, ''), record).join('\n'), /states no claim/);
});

test('the size range is the band of 80 percent of merged outside pull requests, narrowest, with its share', () => {
  const lines = [3, 5, 6, 7, 8, 9, 10, 11, 12, 1000];
  const items = lines.map((l, i) => pullItem(11 + i, { pull: { ...pullItem(11 + i).pull, size: { additions: l, deletions: 0, changedFiles: i === 9 ? 40 : 2 } } }));
  const record = synthetic(items);
  const text = writeLearning(record);
  // 80 percent (8 in a row) would leave out only 2 of 10, under a quarter, so 7 in a row with the least spread, 5..11, are stated
  assert.match(text, /range: lines 5-11; files 2-2\n {2}share: 7 of 10/);
  assert.deepEqual(problemsOf(text, record), []);
  assert.match(problemsOf(swap(text, 'range: lines 5-11', 'range: lines 3-1000'), record).join('\n'), /the numbers do not match/);
});

test('the size range takes the lowest narrowest run when two runs spread the same, never one centred on the median', () => {
  const items = [10, 11, 12, 13, 14, 15, 16, 17, 18, 100].map((l, i) => pullItem(11 + i, { pull: { ...pullItem(11 + i).pull, size: { additions: l, deletions: 0, changedFiles: 2 } } }));
  const record = synthetic(items);
  const text = writeLearning(record);
  assert.match(text, /range: lines 10-16; files 2-2\n {2}share: 7 of 10/);
  assert.deepEqual(problemsOf(text, record), []);
});

test('two projects with different decision habits get different lessons in sections 1, 2, 5 and 6', () => {
  const sizes = (n, lines, files) => ({ ...pullItem(n).pull, size: { additions: lines, deletions: 0, changedFiles: files } });
  const closedWith = (n, files, size) => pullItem(n, { events: [decided('closed', n)], pull: { merged: false, mergedAt: null, size, files, reviews: [], reviewComments: [] } });
  // project A: takes issues with long bodies, merges with tests and approvals, prefixed titles, small outside work
  const a = synthetic([
    ...[1, 2, 3].map((n) => base('issue', n, { body: LONG, events: [decided('labeled', n), decided('closed', n, 'completed')] })),
    ...[4, 5, 6].map((n) => base('issue', n, { state: 'open' })),
    ...[11, 12, 13].map((n) => pullItem(n, { title: `fix: item ${n}`, pull: withReviews(sizes(n, 5, 1), [approval(n, n)]) })),
    ...[21, 22, 23].map((n) => closedWith(n, ['lib/a.js'], { additions: 300, deletions: 0, changedFiles: 8 })),
  ]);
  // project B: takes issues with short bodies, merges with no tests and no approvals, plain titles, big outside work
  const b = synthetic([
    ...[1, 2, 3].map((n) => base('issue', n, { events: [decided('assigned', n)] })),
    ...[4, 5, 6].map((n) => base('issue', n, { body: LONG, state: 'open' })),
    ...[11, 12, 13].map((n) => pullItem(n, { title: `Make the whole editor feel much faster ${n}`, pull: { ...sizes(n, 400, 9), files: ['lib/a.js'] } })),
    ...[21, 22, 23].map((n) => { const closed = closedWith(n, ['test/a.test.js'], { additions: 5, deletions: 0, changedFiles: 1 }); return { ...closed, title: `fix: item ${n}`, pull: { ...closed.pull, reviews: [approval(n, n)] } }; }),
  ]);
  const [textA, textB] = [writeLearning(a), writeLearning(b)];
  assert.deepEqual(problemsOf(textA, a), []);
  assert.deepEqual(problemsOf(textB, b), []);
  const lessons = (text, n) => new RegExp(String.raw`## ${n}\. [^\n]*\n(?<body>[^]*?)(?=\n## |$)`).exec(text).groups.body.split('\n').filter((l) => l.startsWith('- '));
  for (const n of [1, 2, 5, 6]) {
    const [one, two] = [lessons(textA, n), lessons(textB, n)];
    assert.ok(one.length > 0 && two.length > 0, `section ${n} has lessons in both`);
    assert.notDeepEqual(one, two, `section ${n} differs`);
  }
  assert.match(textA, /An issue that has a body of 50 words or more is taken up more often/);
  assert.match(textB, /An issue that has a body of fewer than 50 words is taken up more often/);
  assert.match(textA, /A pull request that carries a test file is merged more often/);
  assert.match(textB, /A pull request that carries no test file is merged more often/);
  assert.match(textA, /range: lines 5-5; files 1-1/);
  assert.match(textB, /range: lines 400-400; files 9-9/);
  assert.match(textA, /has a title that starts with a type and a colon is merged more often/);
  assert.match(textB, /has a plain title with no type prefix is merged more often/);
  assert.doesNotMatch(textA + textB, /short title|A member wrote on|mostly when a member/);
});

test('with --issues-only sections 2 and 5 describe accepted outside issues, and the check accepts that form', () => {
  const taken = [31, 32, 33].map((n) => base('issue', n, { events: [decided('labeled', n), decided('closed', n, 'completed')] }));
  const declined = base('issue', 34, { events: [decided('closed', 34, 'not_planned')] });
  const noBody = base('issue', 35, { body: null, events: [decided('assigned', 35)] });
  const reviewed = pullItem(36, { pull: withReviews(pullItem(36).pull, [{ id: 1, author: member, at: day(36), state: 'approved', body: 'A fix must come with a test.' }]) });
  const ours = [91, 92, 93].map((n) => base('issue', n, { author: member, state: 'open' }));
  const record = synthetic([...taken, declined, noBody, reviewed, ...ours]);
  const text = writeLearning(record, { issuesOnly: true });
  assert.deepEqual(problemsOf(text, record), []);
  assert.match(text, /^form: issues-only$/m);
  assert.match(text, /## 2\. Which outside issues they accept\n- An issue that an outsider opened is taken up more often: 100 percent of 4 taken issues come from outsiders, against 25 percent of 4 issues left alone \(a gap/);
  assert.match(text, /## 5\. How big an outside issue they accept\n- Accepted outside issues run words 3-3\.[^]*range: words 3-3/);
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

test('stated lessons are whole member sentences, routed by what the member said, never by the kind of item', () => {
  const issue = base('issue', 41, { comments: [{ id: 1, author: member, at: day(41), body: 'We take small fixes with a test. Not big ones.' }, { id: 2, author: member, at: 'unknown', body: 'No time for this right now.' }, { id: 3, author: member, at: day(41), body: null }, { id: 4, author: outsiderOf('sam'), at: day(41), body: 'Please add this to the list.' }, { id: 5, author: member, at: day(41), body: 'Hey!' }] });
  const rejected = pullItem(42, { state: 'closed', pull: { ...pullItem(42).pull, merged: false, reviewComments: [{ id: 5, author: member, at: day(42), body: 'This is too big, please split it up.' }] }, comments: [{ id: 6, author: member, at: day(42), body: 'Thanks for the report.' }, { id: 7, author: member, at: day(42), body: 'We will not take this change as it is out of scope.' }] });
  const open = pullItem(43, { state: 'open', events: [], comments: [{ id: 10, author: member, at: day(44), body: 'Please rebase on main and squash the commits.' }], pull: { ...pullItem(43).pull, merged: false, reviewComments: [{ id: 7, author: member, at: day(43), body: '/review' }], reviews: [{ id: 8, author: member, at: day(43), state: 'commented', body: 'Every fix needs a regression test.' }] } });
  const record = synthetic([issue, rejected, open]);
  const text = writeLearning(record);
  assert.deepEqual(problemsOf(text, record), []);
  assert.match(text, /## 5\. [^]*too big, please split it up\./);
  assert.match(text, /## 3\. [^]*out of scope\./);
  assert.match(text, /## 6\. [^]*Please rebase on main and squash the commits\./);
  assert.match(text, /## 2\. [^]*Every fix needs a regression test\./);
  assert.match(text, /## 1\. [^]*A member says what gets picked up \(on issue 41\): We take small fixes with a test\./);
  assert.doesNotMatch(text, /No time|Please add|Hey!|Thanks for the report|\/review|Not big ones/);
  const crowded = synthetic([1, 2, 3, 4, 5].map((id) => base('issue', 50 + id, { comments: [{ id, author: member, at: day(10 + id), body: `We take thought number ${id} first.` }] })));
  assert.equal((writeLearning(crowded).match(/\(on issue 5\d\)/g) ?? []).length, 3);
  // one lesson for an item and a section, however many sentences a member wrote there
  const talkative = synthetic([base('issue', 60, { comments: [1, 2, 3].map((id) => ({ id, author: member, at: day(10 + id), body: `We take thought number ${id} first.` })) })]);
  assert.equal((writeLearning(talkative).match(/\(on issue 60\)/g) ?? []).length, 1);
});

test('the check refuses a cut quote, a lesson that is only its quote, a template sentence and an old statement in section 4', () => {
  const quote = 'We take issues that come with a clear report.';
  const cut = swap(TEXT, `quote: "${quote}"`, 'quote: "We take issues that come with a clear rep"');
  const result = problemsOf(cut).join('\n');
  assert.match(result, /the quote is not in the record word for word|the quote is not a whole sentence/);
  // a cut at a word boundary still is not a whole sentence
  const half = swap(swap(TEXT, `quote: "${quote}"`, 'quote: "We take issues that come with"'), `): ${quote}`, '): We take issues that come with');
  assert.match(problemsOf(half).join('\n'), /the quote is not a whole sentence of the source, it is cut: .*issues\/6 comment 60/);
  const only = swap(TEXT, `A member says what gets picked up (on issue 6): ${quote}`, quote);
  assert.match(problemsOf(only).join('\n'), /a stated lesson is only its quote/);
  const template = swap(TEXT, 'A member says what gets picked up (on issue 6):', 'A member wrote on issue 6:');
  assert.match(problemsOf(template).join('\n'), /a stated lesson is only its quote/);
  // a page from the project's own site gives a section 4 lesson inside 6 months, and the same page 7 months old is refused
  assert.match(TEXT, /## 4\. [^]*source: page https:\/\/example\.org\/roadmap-post/);
  const old = fresh();
  for (const p of old.pages) {p.date = '2024-07-15T10:00:00Z';}
  assert.match(problemsOf(TEXT, old).join('\n'), /section 4, "A member states where the project goes \(on a project page\)[^"]*": a lesson in section 4 needs a member's words from the 6 months before 2025-03-01/);
  // one old source among new ones is enough to refuse
  const mixed = fresh();
  mixed.pages.find((p) => p.address.endsWith('roadmap-post')).date = '2024-07-15T10:00:00Z';
  assert.match(problemsOf(TEXT, mixed).join('\n'), /6 months before/);
});

test('a project page of the team counts as member words for section 4 when the page names no author or a member', () => {
  const record = synthetic([]);
  record.pages = [
    { address: 'https://example.org/roadmap', author: null, authorOnTeam: null, date: `${DAY}T00:00:00Z`.replace(DAY, '2025-02-10'), editedLater: null, text: 'Our roadmap puts the new editor first. Cookies are tasty.' },
    { address: 'https://example.org/guest', author: 'zed', authorOnTeam: false, date: '2025-02-10T10:00:00Z', editedLater: null, text: 'Our roadmap is whatever a guest says it is.' },
    { address: 'https://example.org/stale', author: 'maya', authorOnTeam: true, date: '2024-06-10T10:00:00Z', editedLater: null, text: 'Our roadmap from long ago was something else.' },
  ];
  const text = writeLearning(record);
  assert.deepEqual(problemsOf(text, record), []);
  assert.match(text, /## 4\. [^\n]*\n- A member states where the project goes \(on a project page\): Our roadmap puts the new editor first\.\n[^]*newest: 2025-02-10/);
  assert.equal((text.match(/source: page /g) ?? []).length, 1);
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
  nodeFs.writeFileSync(path.join(ok.cwd, 'f.md'), swap(TEXT, 'quote: "We take issues that come with a clear report."', 'quote: "We take issues that come with a clear report.s"'));
  const bad = ok.deps;
  bad.stdout = createSink();
  assert.equal(await studyRun(['check', 'f.md', '--from', 'study'], bad), 1);
  assert.match(bad.stdout.text, /word for word[^]*learning file has 2 faults\n/);
  nodeFs.writeFileSync(path.join(ok.cwd, 'f.md'), swap(TEXT, 'day: 2025-03-01', 'day: 2025-03-02'));
  bad.stdout = createSink();
  assert.equal(await studyRun(['check', 'f.md', '--from', 'study'], bad), 1);
  assert.match(bad.stdout.text, /the day is 2025-03-02[^]*learning file has 1 fault\n/);
  nodeFs.writeFileSync(path.join(ok.cwd, 'f.md'), swap(swap(TEXT, 'quote: "We take issues that come with a clear report."', 'quote: "We take issues that come with a clear report.s"'), 'day: 2025-03-01', 'day: 2025-03-02'));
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

test('a quoted lesson must state a rule about its section: code, procedure, questions and one change never do', () => {
  const no = [
    ['Want to see your name here next time?', 4],
    ['Penpot Enterprise is the plan that unlocks this.', 4],
    ['(u/reject-not-valid p/rejected :export "Export returned an empty or invalid image")))))))))', 3],
    ['**To reproduce**, open a draft and run this in the console:', 2],
    ['A number of any length is now limited to 100 instead of being dropped', 3],
    ['We will not list every line item here.', 4],
    ['The focused tests and full frontend CI pass.', 5],
    ['Review was read-only; no tests were run.', 2],
    ['Leaving this out of scope.', 3],
    ['To apply a quick action to an entire block, open its block menu and select Rewrite.', 4],
  ];
  for (const [sentence, section] of no) {assert.equal(statesRule(sentence, section), false, sentence);}
  assert.equal(statesRule('We will not take this change as it is out of scope.', 3), true);
  assert.equal(statesRule('We plan to rewrite the editor next year.', 4), true);
  assert.equal(statesRule('We will not build a mobile app this year.', 4), true);
  assert.equal(statesRule('Please split this into smaller pull requests.', 5), true);
  assert.equal(statesRule('A fix should include a regression test.', 2), true);
  // the check refuses a stated quote that states no rule, even when it is whole and by a member
  const record = synthetic([base('issue', 70, { comments: [{ id: 1, author: member, at: day(10), body: 'Want to see your name here next time?' }] })]);
  const text = writeLearning(record);
  assert.doesNotMatch(text, /name here/);
  const forged = swap(TEXT, 'quote: "We take issues that come with a clear report."', 'quote: "We take issues that come with a clear report?"');
  assert.ok(problemsOf(forged).length > 0);
});

test('no size range is stated when no band leaves out a quarter of the record', () => {
  const items = [5, 5, 5, 5].map((l, i) => pullItem(11 + i, { pull: { ...pullItem(11 + i).pull, size: { additions: l, deletions: 0, changedFiles: 2 } } }));
  const record = synthetic(items);
  const text = writeLearning(record);
  assert.doesNotMatch(text, /measure: size/);
  assert.deepEqual(problemsOf(text, record), []);
});

test('the size range is fitted to the older pull requests and must hold 8 of 10 of the newest', () => {
  const build = (newest) => Array.from({ length: 20 }, (_, i) => pullItem(11 + i, { pull: { ...pullItem(11 + i).pull, size: { additions: i < 14 ? 10 + i : newest(i), deletions: 0, changedFiles: 2 } } }));
  const drifted = synthetic(build(() => 500));
  assert.doesNotMatch(writeLearning(drifted), /measure: size/);
  const steady = synthetic(build((i) => 12 + (i % 3)));
  const text = writeLearning(steady);
  assert.match(text, /measure: size/);
  assert.deepEqual(problemsOf(text, steady), []);
});

test('the size range takes the next narrowest run that holds the newest pull requests when sizes are heavy-tailed', () => {
  const sizes = [1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 20, 30, 20, 25, 30, 30, 28, 22];
  const merged = sizes.map((l, i) => pullItem(11 + i, { pull: { ...pullItem(11 + i).pull, size: { additions: l, deletions: 0, changedFiles: 2 } } }));
  const record = synthetic([...merged, ...[31, 32, 33, 34, 35, 36, 37].map((n) => bareRejected(n))]);
  const text = writeLearning(record);
  assert.match(text, /measure: size\n {2}range: lines 1-30; files 2-2/);
  assert.deepEqual(problemsOf(text, record), []);
});

test('the file says when the record has too few rejected pull requests to learn signals', () => {
  const record = synthetic([pullItem(11), pullItem(12), bareRejected(13)]);
  const text = writeLearning(record);
  assert.match(text, /Too few to learn signals that separate merged from rejected pull requests: the record holds 1 that/);
  assert.deepEqual(problemsOf(text, record), []);
});

test('the check refuses a stated quote that is a whole sentence of a member comment but states no rule', () => {
  const record = synthetic([base('issue', 71, { comments: [{ id: 2, author: member, at: day(10), body: 'We decline requests that duplicate another one. Thanks.' }] })]);
  const text = writeLearning(record);
  const quote = 'We decline requests that duplicate another one.';
  assert.ok(text.includes(quote), 'a stated lesson is written');
  const forged = text.split(quote).join('Thanks.');
  assert.match(problemsOf(forged, record).join('\n'), /states no rule about the question of section/);
});
