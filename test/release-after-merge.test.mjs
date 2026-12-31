import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const dir = path.resolve('.github/workflows');
const read = (name) => readFileSync(path.join(dir, name), 'utf8');

test('the Dependabot workflow starts release.yml on main after the merge', () => {
  const text = read('dependabot-auto-merge.yml');
  assert.match(text, /^\s+actions: write$/m);
  assert.match(text, /gh workflow run release\.yml --ref main/);
  assert.match(text, /MERGED/);
  assert.match(text, /needs: auto-merge/);
});

test('release.yml accepts a start by hand', () => {
  assert.match(read('release.yml'), /^\s*workflow_dispatch:/m);
});

test('no workflow with a schedule trigger starts or holds a release', () => {
  const names = readdirSync(dir).filter((n) => n.endsWith('.yml'));
  for (const name of names) {
    const text = read(name);
    const code = text.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
    if (name === 'release.yml') {
      assert.doesNotMatch(code, /schedule:/, name);
    } else if (/^\s*schedule:/m.test(code)) {
      assert.doesNotMatch(code, /release\.yml|gh release|workflow run/, name);
    }
  }
});
