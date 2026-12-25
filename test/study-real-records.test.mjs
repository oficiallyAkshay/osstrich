import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkLearning, writeLearning } from '../lib/study-learning.mjs';

// Cut from records that `study collect --until 2026-12-23 --limit 300 --rejected 60` read from the two public projects.
const load = (name) => {
  const cut = JSON.parse(readFileSync(new URL(`./fixtures/study/${name}.json`, import.meta.url), 'utf8'));
  return { ...cut, items: new Map(cut.items.map((item) => [`${item.repo}/${item.kind}-${item.number}`, item])) };
};
const section = (text, n) => text.split(/^## /m).find((part) => part.startsWith(`${n}. `));

test('the cut tldraw record gives a lesson in section 1 (what they pick) and in section 3 (what they reject)', () => {
  const record = load('tldraw');
  const text = writeLearning(record);
  assert.deepEqual(checkLearning(text, record), []);
  assert.match(section(text, 1), /An issue that a member opened is taken up more often: 100 percent of 6 taken issues/);
  assert.match(section(text, 3), /Reject a rectangle click, allow the next operation, then just move the mouse\./);
});

test('the cut plane record gives lessons in section 3, and section 1 says it has no evidence because members took up 3 of 300 issues', () => {
  const record = load('plane');
  const text = writeLearning(record);
  assert.deepEqual(checkLearning(text, record), []);
  assert.match(section(text, 3), /Closing this in favour of #10863\./);
  assert.match(section(text, 3), /Please reject invalid input before creating the history row/);
  assert.match(section(text, 1), /No evidence/);
});
