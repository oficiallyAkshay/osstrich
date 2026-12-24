import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkLearning, updateLearning, writeLearning } from '../lib/study-learning.mjs';
import { REPO } from './helpers/study-project.mjs';

const member = { login: 'maya', member: true };
const outsider = { login: 'sam', member: false };
const at = (month, n) => new Date(Date.UTC(2025, month - 1, n, 10)).toISOString().replace('.000Z', 'Z');
const base = (number, createdAt, extra) => ({ repo: REPO, kind: 'issue', number, author: outsider, createdAt, title: `Report ${number}`, body: 'one two three', state: 'closed', events: [], comments: [], links: [], ...extra });
const declinedIssue = (n, when) => base(n, when, { events: [{ type: 'closed', at: when, by: member, reason: 'not_planned' }] });
const takenIssue = (n, when) => base(n, when, { events: [{ type: 'labeled', at: when, by: member }] });
const say = (id, when, body) => ({ id, author: member, at: when, body });
const recordOf = (until, items) => ({
  manifest: { repo: REPO, until: `${until}T00:00:00Z`, complete: true },
  items: new Map(items.map((item) => [`${item.repo}/${item.kind}-${item.number}`, item])),
  direction: { milestones: [], releases: [], boards: [], discussions: [] },
  pages: [],
});

test('outside issues the team mostly declines give a decline lesson in either form, and a member sentence with no cue is no lesson', () => {
  const items = [declinedIssue(1, at(1, 5)), declinedIssue(2, at(1, 6)), declinedIssue(3, at(1, 7)), takenIssue(4, at(1, 8))];
  items[0].comments = [say(10, at(1, 9), 'Thanks for sending this along today.')];
  const record = recordOf('2025-02-01', items);
  for (const issuesOnly of [false, true]) {
    const text = writeLearning(record, { issuesOnly });
    assert.deepEqual(checkLearning(text, record), []);
    assert.match(text, /more often declined as not planned: 1 taken, 3 declined/);
    assert.doesNotMatch(text, /Thanks for sending/);
  }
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

test('review words and review comments of a member count for the time of a pull request and for a rejection with words', () => {
  const pull = (n, when, extra) => base(n, when, {
    kind: 'pull', events: [{ type: 'closed', at: when, by: member }],
    pull: { merged: false, mergedAt: null, size: null, files: null, reviews: [], reviewComments: [] }, ...extra,
  });
  const words = (when) => ({ reviews: [{ author: outsider, state: 'commented', at: when }], reviewComments: [{ author: member, at: when }] });
  const items = [1, 2, 3].map((n) => pull(n, at(1, n + 4), { pull: { merged: false, mergedAt: null, size: null, files: null, ...words(at(1, n + 9)) } }));
  // a merge with no member decision is left out of the merged habits
  items.push(pull(4, at(1, 20), { events: [], pull: { merged: true, mergedAt: at(1, 20), size: null, files: [], reviews: [{ author: member, state: 'commented', at: at(1, 21) }, ...words(at(1, 21)).reviews], reviewComments: [] } }));
  const record = recordOf('2025-02-01', items);
  const text = writeLearning(record);
  assert.deepEqual(checkLearning(text, record), []);
  assert.match(text, /first gets words from a member: 3 of 3 closed/);
  assert.match(text, /newest: 2025-01-12/);
});
