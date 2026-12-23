// The rules read happens twice in a build: once before any code, once right
// before the push. Nothing runs these steps but the skill text and the build
// prompt, so this test fails when either command is dropped from them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from '../lib/prompts.mjs';

const read = (file) => fs.readFileSync(new URL(`../skill/${file}`, import.meta.url), 'utf8');
const FIRST = /osstrich rules <owner\/repo> --out <runDir>\/rules\.json/;
const AGAIN = /osstrich rules <owner\/repo> --against <runDir>\/rules\.json/;

test('investigate.md names the first rules read with --out', () => {
  assert.match(read('references/investigate.md'), FIRST);
});

test('pr-etiquette.md names the --against recheck and that exit 2 stops the push', () => {
  const text = read('references/pr-etiquette.md');
  assert.match(text, AGAIN);
  assert.match(text, /--against[^\n]*exit 2[^\n]*stops the push/);
});

test('SKILL.md and how-it-thinks.md name both steps', () => {
  for (const file of ['SKILL.md', 'references/how-it-thinks.md']) {
    assert.match(read(file), FIRST, file);
    assert.match(read(file), AGAIN, file);
  }
});

test('the build prompt names both commands with the run directory', () => {
  const prompt = build({ runDir: '/tmp/run-x', skillDir: '/tmp/skill', target: 'acme/widget#1' });
  assert.match(prompt, /osstrich rules <owner\/repo> --out \/tmp\/run-x\/rules\.json/);
  assert.match(prompt, /osstrich rules <owner\/repo> --against \/tmp\/run-x\/rules\.json/);
});
