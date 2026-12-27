import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { newestTag, nextVersion, releaseDue, runsForUsers } from '../scripts/release-due.mjs';

const script = path.resolve('scripts/release-due.mjs');
const LISTED = ['bin', 'lib', 'skill', 'README.md', 'LICENSE'];

test('a change in lib, bin or skill is due', () => {
  assert.equal(releaseDue(['test/a.test.mjs', 'lib/x.mjs'], LISTED), true);
  assert.equal(releaseDue(['bin/osstrich.mjs'], LISTED), true);
  assert.equal(releaseDue(['skill/references/a.md'], LISTED), true);
  assert.equal(releaseDue(['package.json'], LISTED), true);
});

test('words, tests and CI files alone are not due', () => {
  assert.equal(releaseDue(['CONTRIBUTING.md', 'CHANGELOG.md', 'test/a.test.mjs', '.github/workflows/ci.yml', 'scripts/run-tests.mjs'], LISTED), false);
  assert.equal(releaseDue([], LISTED), false);
  assert.equal(runsForUsers('library/x.mjs', LISTED), false);
});

test('newest tag is by number, not by text', () => {
  assert.equal(newestTag(['v0.0.2', 'v0.0.10', 'v0.0.9', 'junk']), 'v0.0.10');
  assert.equal(newestTag([]), '');
  assert.equal(nextVersion('v0.0.10'), '0.0.11');
  assert.equal(nextVersion(''), '0.0.1');
});

function run(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' });
}

function commit(dir, file, text) {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
  run(dir, 'add', '.');
  run(dir, 'commit', '-qm', `change ${file}`);
}

function decideIn(dir) {
  const out = execFileSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
  return Object.fromEntries(out.trim().split('\n').map((line) => line.split('=')));
}

test('in a repository: first release, repeated run, close merges, missed release', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'osstrich-release-due-'));
  try {
    run(dir, 'init', '-q');
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ files: LISTED }));
    commit(dir, 'lib/a.mjs', 'a');
    assert.deepEqual(decideIn(dir), { due: 'true', tag: '', next: '0.0.1' });

    run(dir, 'tag', 'v0.0.1');
    // A repeated run on the same commit: nothing is due, so no second release.
    assert.deepEqual(decideIn(dir), { due: 'false', tag: 'v0.0.1', next: '0.0.2' });

    commit(dir, 'CONTRIBUTING.md', 'words');
    commit(dir, 'test/a.test.mjs', 'test');
    assert.equal(decideIn(dir).due, 'false');

    // Two merges close together: the first run covers both, and the second
    // finds nothing new after the tag.
    commit(dir, 'lib/b.mjs', 'b');
    commit(dir, 'bin/c.mjs', 'c');
    assert.deepEqual(decideIn(dir), { due: 'true', tag: 'v0.0.1', next: '0.0.2' });
    run(dir, 'tag', 'v0.0.2');
    assert.equal(decideIn(dir).due, 'false');

    // A release missed earlier: a later words-only merge does not hide an
    // unreleased change that came before it.
    commit(dir, 'skill/x.md', 'x');
    commit(dir, 'README.md.bak', 'words');
    assert.deepEqual(decideIn(dir), { due: 'true', tag: 'v0.0.2', next: '0.0.3' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a release without the private word list stops, and the gap shows in the workflows', () => {
  const env = { ...process.env };
  delete env.OSSTRICH_PRIVATE_WORDS;
  const result = spawnSync(process.execPath, [path.resolve('bin/osstrich.mjs'), 'leak', 'tree'], { env, encoding: 'utf8' });
  assert.equal(result.status, 2);

  const release = readFileSync('.github/workflows/release.yml', 'utf8');
  assert.match(release, /if \[ -z "\$OSSTRICH_PRIVATE_WORDS" \]; then[\s\S]*exit 1/);
  assert.match(release, /report:[\s\S]*issues: write[\s\S]*Release failed/);
  assert.match(release, /gh release create/);
  assert.ok(release.indexOf('osstrich.mjs leak release') < release.lastIndexOf('gh release create'));

  const due = readFileSync('.github/workflows/release-due.yml', 'utf8');
  assert.match(due, /OSSTRICH_PRIVATE_WORDS: \$\{\{ secrets\.OSSTRICH_PRIVATE_WORDS \}\}/);
  assert.match(due, /::warning/);
});
