import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GH_RATE_LIMIT_FLOOR, checkGithubBudget, execGh, classifySkipDirs, lineOf, stripPnpmPatchVersion } from '../lib/fs.mjs';

test('execGh: a spawn-level failure (no captured exit) is retried once, then succeeds', async () => {
  let calls = 0;
  const exec = async () => {
    calls += 1;
    if (calls === 1) {
      const error = new Error('spawn gh ENOENT');
      error.code = 'ENOENT';
      throw error;
    }
    return { stdout: '{"ok":true}' };
  };

  const result = await execGh(exec, ['api', 'repos/acme/widget']);

  assert.equal(calls, 2);
  assert.deepEqual(result, { stdout: '{"ok":true}' });
});

test('execGh: a non-zero exit with empty stdout is retried once, then succeeds', async () => {
  let calls = 0;
  const exec = async () => {
    calls += 1;
    if (calls === 1) {
      const error = new Error('gh exited 1');
      error.code = 1;
      error.stdout = '';
      throw error;
    }
    return { stdout: '{"ok":true}' };
  };

  const result = await execGh(exec, ['api', 'repos/acme/widget']);

  assert.equal(calls, 2);
  assert.deepEqual(result, { stdout: '{"ok":true}' });
});

test('execGh: a 404 body is never retried', async () => {
  let calls = 0;
  const exec = async () => {
    calls += 1;
    const error = new Error('gh exited 1');
    error.code = 1;
    error.stdout = '{"message":"Not Found"}';
    throw error;
  };

  await assert.rejects(execGh(exec, ['api', 'repos/acme/missing']), /gh exited 1/);
  assert.equal(calls, 1);
});

test('execGh: a repeated transient failure still gives up after the one retry', async () => {
  let calls = 0;
  const exec = async () => {
    calls += 1;
    const error = new Error('gh exited 1');
    error.code = 1;
    error.stdout = '';
    throw error;
  };

  await assert.rejects(execGh(exec, ['api', 'repos/acme/widget']), /gh exited 1/);
  assert.equal(calls, 2);
});

test('execGh: passes the package standard timeout/buffer options through to exec', async () => {
  let receivedOpts;
  const exec = async (file, args, opts) => {
    receivedOpts = opts;
    return { stdout: 'ok' };
  };

  await execGh(exec, ['api', 'rate_limit']);

  assert.equal(receivedOpts.encoding, 'utf8');
  assert.equal(receivedOpts.timeout, 15_000);
  assert.equal(receivedOpts.maxBuffer, 10 * 1024 * 1024);
});

test('classifySkipDirs: a nullish skipDirs falls back to an empty list; a non-string/empty entry is skipped', () => {
  assert.deepEqual(classifySkipDirs(), { names: new Set(), prefixes: [] });
  assert.deepEqual(classifySkipDirs(null), { names: new Set(), prefixes: [] });
  const config = classifySkipDirs(['node_modules', '', 42, null, 'packages/legacy/']);
  assert.deepEqual(config.names, new Set(['node_modules']));
  assert.deepEqual(config.prefixes, ['packages/legacy']);
});

test('lineOf: a needle that never appears in text returns null', () => {
  assert.equal(lineOf('one\ntwo\nthree', 'four'), null);
  assert.equal(lineOf('one\ntwo\nthree', 'two'), 2);
});

test('stripPnpmPatchVersion: a key with no "@" at all, or a leading "@" only (a scoped name with no version), passes through unchanged', () => {
  assert.equal(stripPnpmPatchVersion('lodash'), 'lodash');
  assert.equal(stripPnpmPatchVersion('@babel/core'), '@babel/core');
  assert.equal(stripPnpmPatchVersion('lodash@4.17.21'), 'lodash');
  assert.equal(stripPnpmPatchVersion('@babel/core@7.10.0'), '@babel/core');
});

test('checkGithubBudget: inventory, upstream and recheck share one floor and stop alike on an unknown budget', async () => {
  const { collectInventory } = await import('../lib/inventory.mjs');
  const { shortlistUpstream } = await import('../lib/upstream.mjs');
  const { recheckClaims } = await import('../lib/recheck.mjs');
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');

  const repoRoot = mkdtempSync(path.join(tmpdir(), 'osstrich-budget-'));
  try {
    mkdirSync(path.join(repoRoot, '.github/workflows'), { recursive: true });
    writeFileSync(path.join(repoRoot, '.github/workflows/ci.yml'), '      - uses: acme/tool@1234567890abcdef1234567890abcdef12345678  # v1.0.0\n');
    const fs = { readFileSync, readdirSync, statSync };
    const fetch = async () => { throw new Error('no fetch expected'); };

    for (const [label, rateLimitStdout] of [['unknown', ''], ['below the floor', JSON.stringify({ resources: { core: { remaining: GH_RATE_LIMIT_FLOOR - 1 } } })]]) {
      let otherCalls = 0;
      const exec = async (_cmd, args) => {
        if (args[1] === 'rate_limit') {return { stdout: rateLimitStdout };}
        otherCalls += 1;
        return { stdout: '[]' };
      };
      const inventory = await collectInventory({ repoRoot, fs, exec, fetch, now: () => 0 });
      const upstream = await shortlistUpstream({ projects: [{ name: 'tool', repo: 'acme/tool' }], inferred: {}, exec });
      const recheck = await recheckClaims({ claims: [{ url: 'https://github.com/acme/tool/issues/1', line: 1 }], exec });
      assert.equal(otherCalls, 0, `${label}: no module spends a call past the budget check`);
      assert.ok(inventory.gaps.some((g) => g.source === 'github-metadata'), `${label}: inventory stops its GitHub queue`);
      assert.equal(upstream.budget.stopped, true, `${label}: upstream stops`);
      assert.equal(recheck.unconfirmable.length, 1, `${label}: recheck stops`);
    }
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }

  const at = (remaining) => async () => ({ stdout: JSON.stringify({ resources: { core: { remaining } } }) });
  const atFloor = await checkGithubBudget(at(GH_RATE_LIMIT_FLOOR));
  const underFloor = await checkGithubBudget(at(GH_RATE_LIMIT_FLOOR - 1));
  const unknown = await checkGithubBudget(async () => ({ stdout: '' }));
  assert.equal(atFloor.ok, true);
  assert.equal(underFloor.ok, false);
  assert.equal(unknown.ok, false);
});
