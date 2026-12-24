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
