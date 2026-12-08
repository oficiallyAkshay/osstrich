import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const hook = join(root, '.githooks', 'pre-push');

test('npm install points git at the tracked hooks folder and never fails', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.prepare, 'git config core.hooksPath .githooks || true');
});

test('the pre-push hook is executable', () => {
  // eslint-disable-next-line no-bitwise -- the owner execute bit of a file mode
  assert.ok(statSync(hook).mode & 0o100);
});

// Git runs a hook from the top of the work tree, so each case runs the hook in
// a folder holding this repository's ESLint config and installed packages.
function runHook(source) {
  const dir = mkdtempSync(join(tmpdir(), 'osstrich-hook-'));
  try {
    copyFileSync(join(root, 'eslint.config.mjs'), join(dir, 'eslint.config.mjs'));
    symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
    writeFileSync(join(dir, 'sample.mjs'), source);
    return spawnSync('sh', [hook], { cwd: dir, encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the pre-push hook refuses a push with an ESLint error', () => {
  const result = runHook('const unused = 1;\n');
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /no-unused-vars/);
});

test('the pre-push hook lets a clean push through', () => {
  const result = runHook('export const ok = 1;\n');
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
