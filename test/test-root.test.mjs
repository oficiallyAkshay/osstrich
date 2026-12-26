import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ROOT_PREFIX, createRoot, pidAlive, sweepDeadRoots } from '../scripts/test-root.mjs';

const runner = path.resolve('scripts/run-tests.mjs');

function makeBase() {
  return mkdtempSync(path.join(tmpdir(), 'osstrich-root-test-'));
}

function roots(base) {
  return readdirSync(base).filter((name) => name.startsWith(ROOT_PREFIX));
}

function deadPid() {
  const result = spawnSync(process.execPath, ['-e', '']);
  return result.pid;
}

test('pidAlive: true for this process, false for an ended one', () => {
  assert.equal(pidAlive(process.pid), true);
  assert.equal(pidAlive(deadPid()), false);
});

test('pidAlive: a process of another user still counts as alive', () => {
  const real = process.kill;
  process.kill = () => {
    throw Object.assign(new Error('x'), { code: 'EPERM' });
  };
  try {
    assert.equal(pidAlive(1), true);
  } finally {
    process.kill = real;
  }
});

test('sweepDeadRoots removes dead roots, keeps live and unrelated folders', () => {
  const base = makeBase();
  try {
    const dead = createRoot(base, deadPid());
    writeFileSync(path.join(dead, 'osstrich-left'), 'x');
    const live = createRoot(base, process.pid);
    mkdirSync(path.join(base, 'other'));
    const removed = sweepDeadRoots(base);
    assert.deepEqual(removed, [path.basename(dead)]);
    assert.equal(existsSync(dead), false);
    assert.equal(existsSync(live), true);
    assert.equal(existsSync(path.join(base, 'other')), true);
  } finally {
    rmSync(base, { force: true, recursive: true });
  }
});

test('the runner removes its root when the run ends', () => {
  const base = makeBase();
  try {
    const script = "require('node:fs').mkdtempSync(require('node:os').tmpdir() + '/osstrich-x-')";
    const result = spawnSync(process.execPath, [runner, '-e', script], {
      env: { ...process.env, TMPDIR: base },
    });
    assert.equal(result.status, 0);
    assert.deepEqual(readdirSync(base), []);
  } finally {
    rmSync(base, { force: true, recursive: true });
  }
});

test('the runner passes the exit code of the run', () => {
  const base = makeBase();
  try {
    const result = spawnSync(process.execPath, [runner, '-e', 'process.exit(3)'], {
      env: { ...process.env, TMPDIR: base },
    });
    assert.equal(result.status, 3);
    assert.deepEqual(readdirSync(base), []);
  } finally {
    rmSync(base, { force: true, recursive: true });
  }
});

test('a killed run leaves its root and the next run removes it', async () => {
  const base = makeBase();
  try {
    const script = "require('node:fs').mkdtempSync(require('node:os').tmpdir() + '/osstrich-x-');setTimeout(()=>{},2000)";
    const killed = spawn(process.execPath, [runner, '-e', script], {
      env: { ...process.env, TMPDIR: base },
      stdio: 'ignore',
    });
    const [first] = await new Promise((resolve) => {
      const timer = setInterval(() => {
        const found = roots(base);
        if (found.length === 0 || readdirSync(path.join(base, found[0])).length === 0) {
          return;
        }
        clearInterval(timer);
        resolve(found);
      }, 20);
    });
    killed.kill('SIGKILL');
    await new Promise((resolve) => {
      killed.on('close', resolve);
    });
    assert.deepEqual(roots(base), [first]);
    const next = spawnSync(process.execPath, [runner, '-e', ''], {
      env: { ...process.env, TMPDIR: base },
    });
    assert.equal(next.status, 0);
    assert.deepEqual(readdirSync(base), []);
  } finally {
    rmSync(base, { force: true, recursive: true });
  }
});

test('the runner stops its run on SIGTERM and removes the root', async () => {
  const base = makeBase();
  try {
    const run = spawn(process.execPath, [runner, '-e', 'setTimeout(()=>{},20000)'], {
      env: { ...process.env, TMPDIR: base },
      stdio: 'ignore',
    });
    await new Promise((resolve) => {
      const timer = setInterval(() => {
        if (roots(base).length === 0) {
          return;
        }
        clearInterval(timer);
        resolve();
      }, 20);
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
    run.kill('SIGTERM');
    await new Promise((resolve) => {
      run.on('close', resolve);
    });
    assert.deepEqual(readdirSync(base), []);
  } finally {
    rmSync(base, { force: true, recursive: true });
  }
});
