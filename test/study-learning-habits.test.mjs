import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkLearning, updateLearning, writeLearning } from '../lib/study-learning.mjs';
import { REPO } from './helpers/study-project.mjs';

const member = { login: 'maya', member: true };
const outsider = { login: 'sam', member: false };
const at = (month, n) => new Date(Date.UTC(2025, month - 1, n, 10)).toISOString().replace('.000Z', 'Z');
const base = (number, createdAt, extra) => ({ repo: REPO, kind: 'issue', number, author: outsider, createdAt, title: `Report ${number}`, body: 'one two three', state: 'closed', events: [], comments: [], links: [], ...extra });
const takenIssue = (n, when) => base(n, when, { events: [{ type: 'labeled', at: when, by: member }] });
const say = (id, when, body) => ({ id, author: member, at: when, body });
const recordOf = (until, items) => ({
  manifest: { repo: REPO, until: `${until}T00:00:00Z`, complete: true },
  items: new Map(items.map((item) => [`${item.repo}/${item.kind}-${item.number}`, item])),
  direction: { milestones: [], releases: [], boards: [], discussions: [] },
  pages: [],
});

test('a trait of the taken issues that the others lack gives a contrast lesson in either form, and a member sentence with no cue is no lesson', () => {
  const left = (n, when) => base(n, when, { author: member, state: 'open' });
  const items = [takenIssue(1, at(1, 5)), takenIssue(2, at(1, 6)), takenIssue(3, at(1, 7)), left(4, at(1, 8)), left(5, at(1, 9)), left(6, at(1, 10))];
  items[0].comments = [say(10, at(1, 9), 'Thanks for sending this along today.')];
  const record = recordOf('2025-02-01', items);
  for (const issuesOnly of [false, true]) {
    const text = writeLearning(record, { issuesOnly });
    assert.deepEqual(checkLearning(text, record), []);
    assert.match(text, /An issue that an outsider opened is taken up more often: 100 percent of 3 taken issues come from outsiders, against 0 percent of 3 issues left alone \(a gap of 20 points or more\)\./);
    assert.doesNotMatch(text, /Thanks for sending|mostly when a member|declined as not planned/);
  }
  // outsiders and members are taken at the same rate: the trait does not separate, so there is no lesson
  const even = recordOf('2025-02-01', [...items.slice(0, 3), left(4, at(1, 8)), left(5, at(1, 9)), left(6, at(1, 10)), ...[7, 8, 9].map((n) => ({ ...takenIssue(n, at(1, n)), author: member })), ...[11, 12, 13].map((n) => base(n, at(1, n), { state: 'open' }))]);
  assert.doesNotMatch(writeLearning(even), /pick-author/);
});

test('a newer member statement retires an older member sentence', async () => {
  const first = [takenIssue(1, at(1, 5)), takenIssue(2, at(1, 6)), takenIssue(3, at(1, 7))];
  first[0].comments = [say(10, at(1, 8), 'We expect a changelog line with every change.')];
  const old = writeLearning(recordOf('2025-02-01', first));
  assert.match(old, /We expect a changelog line with every change\./);
  const second = [...first, takenIssue(4, at(2, 3))];
  second[1].comments = [say(11, at(2, 5), 'We no longer expect a changelog line with every change.')];
  const record = recordOf('2025-03-01', second);
  const text = await updateLearning(old, record, { judge: async ({ lesson, statement }) => /changelog/.test(lesson) && /no longer/.test(statement) });
  assert.deepEqual(checkLearning(text, record), []);
  const { retired } = /## Retired lessons\n(?<retired>[^]*)$/.exec(text).groups;
  assert.match(retired, /- A member states an expectation \(on issue 1\): We expect a changelog line/);
  assert.match(retired, /quote: "We no longer expect a changelog line with every change\."/);
});

test('review words and review comments of a member count for the time of a pull request', () => {
  const pull = (n, when, extra) => base(n, when, {
    kind: 'pull', title: `Plain ${n}`, events: [{ type: 'closed', at: when, by: member }],
    pull: { merged: false, mergedAt: null, size: null, files: null, reviews: [], reviewComments: [] }, ...extra,
  });
  const words = (when) => ({ reviews: [{ author: outsider, state: 'commented', at: when }], reviewComments: [{ author: member, at: when }] });
  const merged = [1, 2, 3].map((n) => pull(n, at(1, n + 4), { title: `fix: ${n}`, events: [{ type: 'merged', at: at(1, n + 4), by: member }], pull: { merged: true, mergedAt: at(1, n + 4), size: null, files: [], ...words(at(1, n + 9)) } }));
  const closed = [11, 12, 13].map((n) => pull(n, at(1, n)));
  // a merge with no member decision is left out of the merged habits
  const undecided = pull(4, at(1, 20), { title: 'fix: 4', events: [], pull: { merged: true, mergedAt: at(1, 20), size: null, files: [], reviews: [{ author: member, state: 'commented', at: at(1, 21) }, ...words(at(1, 21)).reviews], reviewComments: [] } });
  const record = recordOf('2025-02-01', [...merged, ...closed, undecided]);
  const text = writeLearning(record);
  assert.deepEqual(checkLearning(text, record), []);
  assert.match(text, /claim: title-style:with\n {2}newest: 2025-01-12/);
  assert.match(text, /100 percent of 3 merged carry a prefix, against 0 percent of 3 closed unmerged/);
});

test('with no member-opened signal and no quotable reason, labels and who is rejected still fill sections 1 and 3', () => {
  const issueOf = (n, when, extra) => base(n, when, { author: outsider, labels: [], assignees: [], ...extra });
  // like a record where outsiders open every issue: taken ones carry "bug", the ones left alone carry "question"
  const taken = [1, 2, 3, 4].map((n) => issueOf(n, at(1, n), { labels: ['bug'], assignees: ['maya'], events: [{ type: 'assigned', at: at(1, n), by: member, assignee: 'maya' }] }));
  const left = [5, 6, 7, 8].map((n) => issueOf(n, at(1, n), { state: 'open', labels: ['question'] }));
  const pull = (n, when, extra) => base(n, when, { kind: 'pull', title: `Plain ${n}`, pull: { merged: false, mergedAt: null, size: null, files: [], reviews: [], reviewComments: [] }, ...extra });
  // closed unmerged by a member with a label that is no reason word; merged ones by members
  const rejected = [11, 12, 13, 14].map((n) => pull(n, at(1, n), { events: [{ type: 'labeled', at: at(1, n), by: member, label: 'More Info Needed' }, { type: 'closed', at: at(1, n), by: member }] }));
  const merged = [21, 22, 23, 24].map((n) => pull(n, at(1, n), { author: member, state: 'closed', events: [{ type: 'merged', at: at(1, n), by: member }], pull: { merged: true, mergedAt: at(1, n), size: null, files: [], reviews: [], reviewComments: [] } }));
  const record = recordOf('2025-02-01', [...taken, ...left, ...rejected, ...merged]);
  const text = writeLearning(record);
  assert.deepEqual(checkLearning(text, record), []);
  assert.match(text, /## 1\. What they pick\n- An issue that carries the label "bug" is taken up more often: 100 percent of 4 taken issues carry it, against 0 percent of 4 issues left alone/);
  assert.match(text, /A pull request that carries the label "More Info Needed" is closed unmerged more often: 100 percent of 4 closed unmerged carry it, against 0 percent of 4 merged/);
  assert.match(text, /claim: reject-label-more-info-needed:with/);
  assert.match(text, /A pull request that an outsider opened is closed unmerged more often: 100 percent of 4 closed unmerged come from outsiders, against 0 percent of 4 merged/);
  assert.doesNotMatch(text, /## 3\. [^\n]*\n- No evidence/);
  // labels shared by both groups do not separate them: no lesson
  const even = recordOf('2025-02-01', [...taken, ...left.map((i) => ({ ...i, labels: ['bug'] })), ...rejected, ...merged]);
  assert.doesNotMatch(writeLearning(even), /pick-label/);
});

test('a member comment beside the closing of a rejected pull request is its reason even when it states no rule', () => {
  const pull = (n, extra) => base(n, at(1, n), { kind: 'pull', pull: { merged: false, mergedAt: null, size: null, files: [], reviews: [], reviewComments: [] }, ...extra });
  const closedBy = (n) => ({ type: 'closed', at: at(1, n), by: member });
  const one = pull(31, { events: [closedBy(31)], comments: [say(70, at(1, 31), 'Thanks for the effort, we are closing this one today.')] });
  const far = pull(32, { events: [closedBy(32)], comments: [say(71, at(3, 20), 'A comment written months after the closing happened.')] });
  const code = pull(33, { events: [closedBy(33)], comments: [say(72, at(1, 33), 'Run `npm test` and send the output here.')] });
  const record = recordOf('2025-02-01', [one, far, code]);
  const text = writeLearning(record);
  assert.deepEqual(checkLearning(text, record), []);
  assert.match(text, /on pull request 31\): Thanks for the effort, we are closing this one today\./);
  assert.doesNotMatch(text, /months after|npm test/);
});

test('a member comment beside the closing of an issue as not planned is its reason, marked ours when it is ours, and a closing with no usable date gives none', async () => {
  const closedAs = (n, reason, when) => ({ type: 'closed', at: when, reason, by: member });
  const planned = base(41, at(1, 11), { events: [closedAs(41, 'not_planned', at(1, 12))], comments: [say(80, at(1, 12), 'Thanks for the idea, we are closing this one today.')] });
  const done = base(42, at(1, 13), { events: [closedAs(42, 'completed', at(1, 14))], comments: [say(81, at(1, 14), 'Fixed in the next release, thanks again.')] });
  const undated = base(43, at(1, 15), { events: [closedAs(43, 'not_planned', 'unknown')], comments: [say(82, at(1, 15), 'We are closing this one without a date.')] });
  const record = recordOf('2025-02-01', [planned, done, undated]);
  const plain = writeLearning(record);
  assert.deepEqual(checkLearning(plain, record), []);
  assert.match(plain, /on issue 41\): Thanks for the idea, we are closing this one today\./);
  const marked = await updateLearning(writeLearning(recordOf('2025-01-20', [done])), record, { ours: [{ repo: REPO, number: 41 }] });
  assert.match(marked, /on our issue 41\): Thanks for the idea/);
});

test('several labels that separate the taken issues are all kept, the most carried first and equal ones by name', () => {
  const issueOf = (n, extra) => base(n, at(1, n), { labels: [], events: [], ...extra });
  const taken = [1, 2, 3, 4].map((n) => issueOf(n, { labels: n < 4 ? ['bug', 'triage', 'docs'] : ['bug', 'triage'], events: [{ type: 'assigned', at: at(1, n), by: member, assignee: 'maya' }] }));
  const left = [5, 6, 7, 8].map((n) => issueOf(n, { state: 'open' }));
  const record = recordOf('2025-02-01', [...taken, ...left]);
  const text = writeLearning(record);
  assert.deepEqual(checkLearning(text, record), []);
  const order = ['bug', 'triage', 'docs'].map((label) => text.indexOf(`carries the label "${label}"`));
  assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2]);
});
