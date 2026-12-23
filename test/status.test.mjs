import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readStatus, writeStatus, markPhase } from '../lib/status.mjs';
import { run as statusRun } from '../lib/commands/status.mjs';
import { createFakeFs } from './helpers/fake-fs.mjs';
import { createSink } from './helpers/fake-io.mjs';

test('readStatus returns null when the file does not exist', () => {
  const fs = createFakeFs();
  assert.equal(readStatus('/state/run-1', { fs }), null);
});

test('writeStatus writes atomically: no leftover temp file, final file readable', () => {
  const fs = createFakeFs();
  writeStatus('/state/run-1', { phases: [] }, { fs });
  assert.deepEqual(readStatus('/state/run-1', { fs }), { phases: [] });
  const isLeftoverTemp = fs._files.keys().some((key) => key.includes('.tmp-'));
  assert.equal(isLeftoverTemp, false);
});

test('markPhase inserts a new phase then updates it in place, leaving a SIBLING phase untouched', () => {
  const fs = createFakeFs();
  markPhase('/state/run-1', { stage: 'inventory', state: 'running', attempts: 0 }, { fs });
  markPhase('/state/run-1', { stage: 'inventory', state: 'done', attempts: 1 }, { fs });
  markPhase('/state/run-1', { stage: 'rank', state: 'pending', attempts: 0 }, { fs });
  // Update inventory again now that a SIBLING (rank) phase also exists —
  // the update's own `phases.map` must skip over rank unchanged (map's
  // "not the matching index" branch), not just update the sole phase.
  markPhase('/state/run-1', { stage: 'inventory', state: 'done', attempts: 2 }, { fs });

  const status = readStatus('/state/run-1', { fs });
  assert.equal(status.phases.length, 2);
  const inventory = status.phases.find((p) => p.stage === 'inventory');
  assert.equal(inventory.state, 'done');
  assert.equal(inventory.attempts, 2);
  const rank = status.phases.find((p) => p.stage === 'rank');
  assert.deepEqual(rank, { stage: 'rank', state: 'pending', attempts: 0 });
});

test('markPhase: an existing status.json with no .phases field at all (an older/foreign shape) is treated as having none', () => {
  const fs = createFakeFs({ '/state/run-2/status.json': JSON.stringify({ updatedAt: '2026-01-01T00:00:00.000Z' }) });
  markPhase('/state/run-2', { stage: 'inventory', state: 'running', attempts: 0 }, { fs });
  const status = readStatus('/state/run-2', { fs });
  assert.deepEqual(status.phases, [{ stage: 'inventory', state: 'running', attempts: 0 }]);
});

const repoRoot = '/repo';
const homedir = '/home/tester';
// The folder the caller names with --out.
const runs = '/repo-runs';
const OUT = ['--out', runs];

function baseDeps(overrides = {}) {
  return {
    fs: createFakeFs(),
    env: {},
    stdout: createSink(),
    stderr: createSink(),
    homedir,
    cwd: repoRoot,
    ...overrides,
  };
}

test('status exits 2 when no run exists at all', async () => {
  const stderr = createSink();
  const deps = baseDeps({ stderr });
  const code = await statusRun(OUT, deps);
  assert.equal(code, 2);
  assert.match(stderr.text, /no run exists/);
});

test('status defaults to the run that started last and prints one line per phase', async () => {
  const fs = createFakeFs({
    [`${runs}/2026-01-01-old/progress.json`]: JSON.stringify({ started_at: '2026-01-01T00:00:00.000Z' }),
    [`${runs}/2026-01-02-new/progress.json`]: JSON.stringify({ started_at: '2026-01-02T00:00:00.000Z' }),
  });
  writeStatus(
    `${runs}/2026-01-02-new`,
    { phases: [{ stage: 'inventory', state: 'failed', attempts: 2, error: 'boom' }] },
    { fs },
  );
  // The older run's status file changes last: a later stage inside an
  // older run never makes it the newest run.
  writeStatus(
    `${runs}/2026-01-01-old`,
    { phases: [{ stage: 'inventory', state: 'done', attempts: 1 }] },
    { fs },
  );

  const stdout = createSink();
  const deps = baseDeps({ fs, stdout });
  const code = await statusRun(OUT, deps);

  assert.equal(code, 0);
  assert.match(stdout.text, /inventory failed attempts=2 error=boom/);
});

test('status: a run listed after the newest, with an earlier started_at, never replaces it', async () => {
  // A directory listing order that DISAGREES with start order, as on a
  // real filesystem where readdir order and start order are unrelated.
  const statusJson = { phases: [{ stage: 'inventory', state: 'done', attempts: 1 }] };
  const oldStatusJson = { phases: [{ stage: 'inventory', state: 'failed', attempts: 2, error: 'boom' }] };
  const startedAt = { '2026-02-02-new': '2026-02-02T00:00:00.000Z', '2026-02-01-old': '2026-02-01T00:00:00.000Z' };
  const fs = {
    existsSync: () => true,
    readdirSync: () => ['2026-02-02-new', '2026-02-01-old'],
    readFileSync: (p) => {
      const run = path.basename(path.dirname(p));
      if (path.basename(p) === 'progress.json') {return JSON.stringify({ started_at: startedAt[run] });}
      return JSON.stringify(run === '2026-02-01-old' ? oldStatusJson : statusJson);
    },
  };

  const stdout = createSink();
  const deps = baseDeps({ fs, stdout });
  const code = await statusRun(OUT, deps);

  assert.equal(code, 0);
  assert.match(stdout.text, /inventory done attempts=1/);
});

test('status --run <id> reads that specific run, even if not newest', async () => {
  const fs = createFakeFs();
  writeStatus(
    `${runs}/2026-01-01-old`,
    { phases: [{ stage: 'inventory', state: 'done', attempts: 1 }] },
    { fs },
  );
  writeStatus(
    `${runs}/2026-01-02-new`,
    { phases: [{ stage: 'inventory', state: 'failed', attempts: 2, error: 'boom' }] },
    { fs },
  );

  const stdout = createSink();
  const deps = baseDeps({ fs, stdout });
  const code = await statusRun([...OUT, '--run', '2026-01-01-old'], deps);

  assert.equal(code, 0);
  assert.match(stdout.text, /inventory done attempts=1/);
  assert.doesNotMatch(stdout.text, /boom/);
});

test('status --run <id> exits 2 when that run does not exist', async () => {
  const stderr = createSink();
  const deps = baseDeps({ stderr });
  const code = await statusRun([...OUT, '--run', 'nope'], deps);
  assert.equal(code, 2);
  assert.match(stderr.text, /no run exists/);
});

for (const flag of ['--bogus', '--help', '-h']) {
  test(`status ${flag} prints the usage text and exits 2 instead of reading a run`, async () => {
    const fs = createFakeFs({ [`${runs}/run-1/status.json`]: JSON.stringify({ phases: [{ stage: 'inventory', state: 'done', attempts: 1 }] }) });
    const stdout = createSink();
    const stderr = createSink();
    const code = await statusRun([flag], baseDeps({ fs, stdout, stderr }));
    assert.equal(code, 2);
    assert.match(stderr.text, /usage: osstrich status --out <path> \[--run <id>\]/);
    assert.equal(stdout.text, '');
  });
}

test('status: a status.json with no .phases field at all prints nothing, never throws', async () => {
  const fs = createFakeFs({ [`${runs}/run-1/status.json`]: JSON.stringify({ updatedAt: '2026-01-01T00:00:00.000Z' }) });
  const stdout = createSink();
  const deps = baseDeps({ fs, stdout });
  const code = await statusRun([...OUT, '--run', 'run-1'], deps);
  assert.equal(code, 0);
  assert.equal(stdout.text, '');
});

test('status with no --out names no folder, reads nothing and exits 2 with the usage', async () => {
  const fs = createFakeFs({ [`${runs}/run-1/status.json`]: JSON.stringify({ phases: [{ stage: 'inventory', state: 'done', attempts: 1 }] }) });
  const stdout = createSink();
  const stderr = createSink();
  const code = await statusRun([], baseDeps({ fs, stdout, stderr }));
  assert.equal(code, 2);
  assert.match(stderr.text, /usage: osstrich status --out <path>/);
  assert.equal(stdout.text, '');
});

test('status resolves a relative --out against the current folder', async () => {
  const fs = createFakeFs({ '/repo/runs/run-1/status.json': JSON.stringify({ phases: [{ stage: 'rank', state: 'done', attempts: 1 }] }) });
  const stdout = createSink();
  const code = await statusRun(['--out', 'runs', '--run', 'run-1'], baseDeps({ fs, stdout }));
  assert.equal(code, 0);
  assert.match(stdout.text, /rank done attempts=1/);
});
