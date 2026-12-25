import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkLearning, statesRule, updateLearning, writeLearning } from '../lib/study-learning.mjs';
import { shapePage } from '../lib/study-collect.mjs';
import { REPO } from './helpers/study-project.mjs';

const member = { login: 'maya', member: true };
const outsider = { login: 'sam', member: false };
const at = (month, n) => new Date(Date.UTC(2025, month - 1, n, 10)).toISOString().replace('.000Z', 'Z');
const base = (kind, number, createdAt, extra) => ({ repo: REPO, kind, number, author: outsider, createdAt, title: `Item ${number}`, body: 'one two three', state: 'open', labels: [], milestone: null, events: [], comments: [], links: [], ...extra });
const recordOf = (items, direction = {}, pages = []) => ({
  manifest: { repo: REPO, until: '2025-03-01T00:00:00Z', complete: true },
  items: new Map(items.map((item) => [`${item.repo}/${item.kind}-${item.number}`, item])),
  direction: { milestones: [], releases: [], boards: [], discussions: [], ...direction },
  pages,
});
const section = (text, n) => text.split(/^## /m).find((block) => block.startsWith(`${n}. `));

test('a project-owned source states direction in wider words and a release body is not judged as one change', () => {
  assert.equal(statesRule('Real-time collaboration is now supported in the editor.', 4, true), false);
  assert.equal(statesRule('We are working on real-time collaboration for the editor.', 4, true), true);
  assert.equal(statesRule('Plugin support is coming soon to every plan.', 4, true), true);
  assert.equal(statesRule('Plugin support is coming soon to every plan.', 4), false);
  assert.equal(statesRule('The editor now supports plugins and we plan to open the registry.', 4, true), true);
  assert.equal(statesRule('The editor now supports plugins and we plan to open the registry.', 4), false);
  assert.equal(statesRule('Want to see your name here next time?', 4, true), false);
});

test('a release and a saved page answer section 4, and the check accepts them', () => {
  const releases = [{ tag: 'v2', author: member, publishedAt: at(2, 1), body: 'Plugins now supports themes and we plan to open the registry.' }];
  const pages = [{ address: 'https://example.org/roadmap', author: 'maya', authorOnTeam: true, date: at(2, 2), text: 'We are working on a faster renderer this quarter.' }];
  const record = recordOf([], { releases }, pages);
  const text = writeLearning(record);
  assert.match(section(text, 4), /open the registry/);
  assert.match(section(text, 4), /faster renderer/);
  assert.deepEqual(checkLearning(text, record), []);
});

test('three items a member put toward one milestone make a seen direction lesson, two do not', () => {
  const toward = (n, title) => base('issue', n, at(1, n), { milestone: title, events: [{ type: 'milestoned', at: at(1, n + 1), by: member, milestone: title }] });
  const record = recordOf([toward(1, 'v3'), toward(2, 'v3'), toward(3, 'v3'), toward(4, 'v4'), toward(5, 'v4')]);
  const text = writeLearning(record);
  assert.match(section(text, 4), /v3/);
  assert.match(section(text, 4), /claim: direction:milestone-v3/);
  assert.doesNotMatch(section(text, 4), /v4/);
  assert.deepEqual(checkLearning(text, record), []);
  const forged = text.replace('direction:milestone-v3', 'direction:milestone-v4');
  assert.ok(checkLearning(forged, record).length > 0);
  // the milestoning is older than 6 months before the day: no lesson
  const old = recordOf([1, 2, 3].map((n) => ({ ...toward(n, 'v3'), events: [{ type: 'milestoned', at: '2024-06-01T10:00:00Z', by: member, milestone: 'v3' }] })));
  assert.match(section(writeLearning(old), 4), /No evidence/);
  // a milestone whose name has no letters or digits names nothing: no lesson
  const blank = recordOf([1, 2, 3].map((n) => toward(n, '!!!')));
  assert.match(section(writeLearning(blank), 4), /No evidence/);
  const unnamed = recordOf([1, 2, 3].map((n) => base('issue', n, at(1, n), { events: [{ type: 'milestoned', at: at(1, n + 1), by: member }] })));
  assert.match(section(writeLearning(unnamed), 4), /No evidence/);
  // the item moved on to another milestone, so the milestoning no longer points at it
  const moved = recordOf([1, 2, 3].map((n) => ({ ...toward(n, 'v3'), milestone: 'v9' })));
  assert.match(section(writeLearning(moved), 4), /No evidence/);
  const labeled = recordOf([1, 2, 3].map((n) => base('issue', n, at(1, n), { events: [{ type: 'labeled', at: at(1, n + 1), by: member, label: 'area: editor' }, { type: 'labeled', at: at(1, n + 2), by: member }] })));
  assert.match(section(writeLearning(labeled), 4), /claim: direction:area-area-editor/);
});

test('three rejected pull requests that a member closed with one reason label make a seen lesson for section 3', () => {
  const rejected = (n, label) => base('pull', n, at(1, n), {
    state: 'closed',
    events: [{ type: 'labeled', at: at(1, n + 1), by: member, label }, { type: 'closed', at: at(1, n + 2), by: member }],
    pull: { merged: false, mergedAt: null, size: { additions: 5, deletions: 1, changedFiles: 1 }, files: [], reviews: [], reviewComments: [] },
  });
  const record = recordOf([rejected(1, 'out of scope'), rejected(2, 'out of scope'), rejected(3, 'out of scope'), rejected(4, 'bug'), rejected(5, 'bug')]);
  const text = writeLearning(record);
  assert.match(section(text, 3), /out of scope/);
  assert.match(section(text, 3), /claim: reject:label-out-of-scope/);
  assert.doesNotMatch(section(text, 3), /claim: reject:label-bug/);
  assert.deepEqual(checkLearning(text, record), []);
});

test('an update keeps a seen direction lesson while its cases still point at the milestone and drops it when they move on', async () => {
  const toward = (n, milestone) => base('issue', n, at(1, n), { milestone, events: [{ type: 'milestoned', at: at(1, n + 1), by: member, milestone: 'v3' }] });
  const later = (items) => ({ ...recordOf(items), manifest: { repo: REPO, until: '2025-03-01T00:00:00Z', complete: true } });
  const first = { ...recordOf([1, 2, 3].map((n) => toward(n, 'v3'))), manifest: { repo: REPO, until: '2025-02-01T00:00:00Z', complete: true } };
  const text = writeLearning(first);
  assert.match(section(await updateLearning(text, later([1, 2, 3].map((n) => toward(n, 'v3')))), 4), /claim: direction:milestone-v3/);
  assert.doesNotMatch(section(await updateLearning(text, later([1, 2, 3].map((n) => toward(n, 'v9')))), 4), /claim: direction:milestone-v3/);
});

test('three pull requests a member closed as not planned make a seen lesson for section 3', () => {
  const dropped = (n) => base('pull', n, at(1, n), {
    state: 'closed',
    events: [{ type: 'closed', at: at(1, n + 1), by: member, reason: 'not_planned' }],
    pull: { merged: false, mergedAt: null, size: { additions: 5, deletions: 1, changedFiles: 1 }, files: [], reviews: [], reviewComments: [] },
  });
  const record = recordOf([dropped(1), dropped(2), dropped(3)]);
  const text = writeLearning(record);
  assert.match(section(text, 3), /closed 3 of 3 rejected pull requests as not planned/);
  assert.deepEqual(checkLearning(text, record), []);
});

test('an area that recurs across member releases is a seen direction lesson, with word for word quotes', () => {
  const merged = (n, labels) => base('pull', n, at(1, n), { labels, state: 'closed', pull: { merged: true, mergedAt: at(1, n + 1), reviews: [], reviewComments: [], files: [], size: null }, events: [{ type: 'closed', at: at(1, n + 1), by: member }] });
  const items = [merged(1, ['editor']), merged(2, ['pages', 'bug'])];
  const release = (tag, day, body, author = member) => ({ tag, author, publishedAt: at(2, day), body });
  const releases = [
    release('v1.1', 1, 'Better editor selection for long notes.\nFixed a crash in the sidebar menu.'),
    release('v1.2', 2, 'The editor now keeps your cursor after undo.'),
    release('v1.3', 3, 'A faster editor for very large documents.'),
    release('v1.4', 4, 'Pages can be locked by their owner.'),
    release('v1.5', 5, 'Pages load faster on slow links.'),
    release('v1.6', 6, 'Nested pages can be moved by dragging.'),
  ];
  const record = recordOf(items, { releases });
  const text = writeLearning(record);
  assert.match(section(text, 4), /claim: shipped:area-editor/);
  assert.match(section(text, 4), /source: release v1\.3/);
  assert.match(section(text, 4), /claim: shipped:area-pages/);
  assert.deepEqual(checkLearning(text, record), []);
  // two releases are too few; a release older than 6 months does not count
  assert.match(section(writeLearning(recordOf(items, { releases: releases.slice(0, 2) })), 4), /No evidence/);
  const mixed = [releases[0], releases[1], { ...releases[2], publishedAt: '2024-01-01T10:00:00Z' }];
  assert.match(section(writeLearning(recordOf(items, { releases: mixed })), 4), /No evidence/);
  // a release is the project's own words even when its release bot published it
  const bot = { login: 'release-bot[bot]', member: false };
  const byBot = recordOf(items, { releases: releases.map((r) => ({ ...r, author: bot })) });
  const botText = writeLearning(byBot);
  assert.match(section(botText, 4), /claim: shipped:area-editor/);
  assert.deepEqual(checkLearning(botText, byBot), []);
  // a forged claim or a quote that is not in the release fails the check
  assert.ok(checkLearning(text.replace('shipped:area-editor', 'shipped:area-pages'), record).length > 0);
  assert.ok(checkLearning(text.replace('A faster editor', 'A slower editor'), record).length > 0);
});

test('a saved releases page whose releases are dated, cut at the day, gives a section 4 lesson', () => {
  const people = { who: () => ({ member: true }) };
  const html = '<h1>Releases</h1><ul><li><h2>v3 <time datetime="2025-02-20T00:00:00Z">Feb 20, 2025</time></h2><p>We are building a faster renderer</p></li><li><h2>v2 2025-01-10</h2><p>Plugins are coming soon to every plan.</p></li></ul>';
  const page = shapePage({ address: 'https://example.org/releases', html, until: '2025-02-01', people });
  assert.equal(page.date, '2025-01-10T00:00:00Z');
  const record = recordOf([], {}, [page]);
  const text = writeLearning(record);
  assert.match(section(text, 4), /coming soon/);
  assert.doesNotMatch(section(text, 4), /renderer/);
  assert.deepEqual(checkLearning(text, record), []);
});
