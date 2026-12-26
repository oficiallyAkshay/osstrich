// osstrich keeps nothing between runs: every command runs with an empty home
// folder and an empty temporary folder, and both are empty afterwards, also
// after a failed run and after an interrupted one. Recorded answers only:
// no call reaches GitHub or an agent.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, defaultDeps } from '../lib/cli-core.mjs';
import { collectRuns, withRunsDir } from '../lib/workdir.mjs';
import { openRun, writePartial, finishRun } from '../lib/run.mjs';
import { createSink } from './helpers/fake-io.mjs';

const ROW = { name: 'alpha', repo: 'o/alpha', ruling: 'fund', item: 'https://example.test/i/1', need: 'n', evidence: ['patch'], gate: 'upstream', combinedRank: 1 };

function makeWorld(overrides = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'osstrich-stateless-home-'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osstrich-stateless-tmp-'));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'osstrich-stateless-repo-'));
  // eslint-disable-next-line unicorn/prefer-event-target -- the code under test takes a process-shaped `once`/`off` emitter
  const signals = new EventEmitter();
  const stdout = createSink();
  const stderr = createSink();
  const interrupted = [];
  const deps = {
    collectInventory: async () => ({ status: 'complete', projects: [{ name: 'alpha' }], gaps: [] }),
    rankProjects: () => ({ bottom: ['alpha'], gaps: [] }),
    renderRankMarkdown: () => '| rank |',
    inferNextSteps: async () => ({ byProject: {}, gaps: [] }),
    shortlistUpstream: async () => ({ byProject: { alpha: { matches: [{ item: 'x' }] } }, budget: { checked: 1 }, gaps: [] }),
    scrubText: async () => ({ ok: true, findings: [] }),
    scrubPaths: async () => ({ ok: true, findings: [] }),
    extractClaims: () => [],
    recheckClaims: async () => ({ fired: [], contradicted: [], unconfirmable: [], current: [] }),
    openRun,
    writePartial,
    finishRun,
    runAgentStage: async ({ stage, runDir }) => {
      if (stage === 'verdict') {fs.writeFileSync(path.join(runDir, 'verdict.json'), JSON.stringify({ rows: [ROW] }));}
      return { ok: true, exitCode: 0, logPath: path.join(runDir, `${stage}.log`) };
    },
    pickCandidates: undefined,
    fs,
    exec: async () => ({ stdout: '{}' }),
    fetch: async () => ({}),
    stdout,
    stderr,
    prompts: undefined,
    isTTY: false,
    tmpdir: tmp,
    signals,
    onInterrupt: (signal) => {
      interrupted.push(signal);
    },
    repoRoot: repo,
    cwd: repo,
    homedir: home,
    env: {},
    classificationPath: path.join(repo, 'none.md'),
    termsPath: path.join(repo, 'none.txt'),
    configPath: path.join(repo, '.osstrich.json'),
    onRunEnd: null,
    agentCommand: 'fake-agent',
    agentModel: null,
    skillDir: path.join(repo, 'skill'),
    ...overrides,
  };
  return { deps, home, tmp, repo, signals, stdout, stderr, interrupted };
}

function assertAllEmpty(world) {
  for (const dir of [world.home, world.tmp, world.repo]) {
    assert.deepEqual(fs.readdirSync(dir), [], `${dir} is not empty`);
  }
}

const COMMANDS = [
  ['discover --table', ['discover', '--table']],
  ['discover', ['discover']],
  ['discover --build --headless', ['discover', '--build', '--headless']],
  ['build with a target', ['build', 'acme/widget#1']],
  ['scrub', ['scrub', '--text', 'nothing']],
  ['recheck', ['recheck', 'none.md']],
];


for (const [label, argv] of COMMANDS) {
  test(`${label}: empty home and temporary folders stay empty`, async () => {
    const world = makeWorld();
    assert.equal(await main(argv, world.deps), 0);
    assertAllEmpty(world);
  });
}

test('discover with no --out prints its files as JSON on stdout and its progress lines on stderr', async () => {
  const world = makeWorld();
  assert.equal(await main(['discover', '--table'], world.deps), 0);
  const printed = JSON.parse(world.stdout.text);
  const [run] = Object.values(printed.runs);
  assert.deepEqual(Object.keys(run).sort(), ['inferred.json', 'inventory.json', 'progress.json', 'rank.json', 'rank.md', 'run-record.jsonl', 'shortlist.json', 'verdict-template.md'].sort());
  assert.equal(run['run-record.jsonl'].length, 1);
  assert.match(run['rank.md'], /rank/);
  assert.match(world.stderr.text, /osstrich inventory:/);
  assert.doesNotMatch(world.stdout.text, /osstrich inventory:/);
  assertAllEmpty(world);
});

for (const [label, argv] of [['discover --table', ['discover', '--table']], ['build with a target', ['build', 'acme/widget#1']]]) {
  test(`${label}: a failed run leaves both folders empty`, async () => {
    const world = makeWorld({ runAgentStage: async () => ({ ok: false, logPath: 'x.log' }), collectInventory: async () => { throw new Error('boom'); } });
    const code = await main(argv, world.deps);
    assert.equal(code, 2);
    assert.match(world.stderr.text, /FAILED/);
    assertAllEmpty(world);
  });
}

test('a failed agent stage leaves both folders empty', async () => {
  const world = makeWorld({ runAgentStage: async () => ({ ok: false, logPath: 'x.log' }) });
  assert.equal(await main(['discover'], world.deps), 2);
  assertAllEmpty(world);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`an interrupted run (${signal}) removes its temporary folder at once and exits through onInterrupt`, async () => {
    const world = makeWorld();
    let emptyAtInterrupt = null;
    world.deps.onInterrupt = (name) => {
      world.interrupted.push(name);
      emptyAtInterrupt = fs.readdirSync(world.tmp).length === 0;
    };
    world.deps.runAgentStage = async ({ runDir }) => {
      assert.ok(fs.existsSync(runDir));
      world.signals.emit(signal);
      return { ok: false, logPath: 'x.log' };
    };
    const code = await main(['discover'], world.deps);
    assert.equal(code, 2);
    assert.deepEqual(world.interrupted, [signal]);
    assert.equal(emptyAtInterrupt, true);
    assert.equal(world.signals.listenerCount('SIGINT') + world.signals.listenerCount('SIGTERM'), 0);
    assertAllEmpty(world);
  });
}

test('--out keeps the run in the folder the caller names, and nothing else is written', async () => {
  const world = makeWorld();
  const out = path.join(world.repo, '..', `${path.basename(world.repo)}-kept`);
  assert.equal(await main(['discover', '--table', '--out', out], world.deps), 0);
  assert.equal(world.stdout.text.includes('"runs"'), false);
  assert.match(world.stdout.text, /osstrich inventory:/);
  const [runName] = fs.readdirSync(out);
  assert.ok(fs.existsSync(path.join(out, runName, 'inventory.json')));
  for (const dir of [world.home, world.tmp, world.repo]) {assert.deepEqual(fs.readdirSync(dir), []);}
  fs.rmSync(out, { recursive: true });
});

test('--resume and a target-less build work only from a folder the caller names', async () => {
  const world = makeWorld();
  assert.equal(await main(['discover', '--resume'], world.deps), 2);
  assert.match(world.stdout.text, /usage: osstrich/);
  const build = makeWorld();
  assert.equal(await main(['build'], build.deps), 2);
  assert.match(build.stderr.text, /with no target, --out <path> must name the folder of an earlier discover run/);
  assert.match(build.stderr.text, /osstrich discover --out <path>/);
  assertAllEmpty(world);
  assertAllEmpty(build);
});

test('collectRuns reads JSON, JSON lines and text, and skips what is not a folder or a file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osstrich-collect-'));
  fs.mkdirSync(path.join(dir, 'run-1', 'nested'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'stray.txt'), 'x');
  fs.writeFileSync(path.join(dir, 'run-1', 'a.json'), '{"a":1}');
  fs.writeFileSync(path.join(dir, 'run-1', 'b.jsonl'), '{"b":1}\n{"b":2}\n');
  fs.writeFileSync(path.join(dir, 'run-1', 'broken.json'), '{ nope');
  fs.writeFileSync(path.join(dir, 'run-1', 'c.md'), '# c');
  assert.deepEqual(collectRuns(fs, dir), { 'run-1': { 'a.json': { a: 1 }, 'b.jsonl': [{ b: 1 }, { b: 2 }], 'broken.json': '{ nope', 'c.md': '# c' } });
  fs.rmSync(dir, { recursive: true });
});

test('withRunsDir with a non-zero exit code prints nothing and still removes the folder', async () => {
  const world = makeWorld();
  const code = await withRunsDir(world.deps, undefined, async (runsDir) => {
    fs.writeFileSync(path.join(runsDir, 'x'), 'x');
    return 2;
  });
  assert.equal(code, 2);
  assert.equal(world.stdout.text, '');
  assertAllEmpty(world);
});

// No code or document names the old state folder as a place osstrich writes
// to, and nothing reads the old variable.
test('no file of the package names the old state folder, its variable or its config key', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const skip = new Set(['node_modules', '.git', 'coverage', 'test']);
  const hits = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) {continue;}
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {walk(full); continue;}
      if (/\.(?:png|svg|jpg|ico)$/.test(entry.name)) {continue;}
      const text = fs.readFileSync(full, 'utf8');
      const name = path.relative(root, full);
      // The changelog and the README may name the removed key and variable to
      // tell a reader how to migrate; the config loader names the key to refuse it.
      const migration = { 'CHANGELOG.md': ['OSSTRICH_STATE_DIR', 'stateDir'], 'README.md': ['stateDir'], 'lib/config.mjs': ['stateDir'] }[name] ?? [];
      for (const needle of ['~/.osstrich', 'OSSTRICH_STATE_DIR', 'state dir', 'stateDir']) {
        if (text.includes(needle) && !migration.includes(needle)) {hits.push(`${name}: ${needle}`);}
      }
    }
  };
  walk(root);
  assert.deepEqual(hits, []);
});

test('the default onInterrupt raises the same signal again, so the process ends as the signal would end it', async () => {
  const world = makeWorld();
  const deps = await defaultDeps({ cwd: world.repo, fs, env: {}, homedir: world.home, exec: async () => ({ stdout: '{}' }) });
  const kill = mock.method(process, 'kill', () => true);
  deps.onInterrupt('SIGTERM');
  assert.deepEqual(kill.mock.calls[0].arguments, [process.pid, 'SIGTERM']);
  kill.mock.restore();
  assert.equal(deps.tmpdir, os.tmpdir());
  assertAllEmpty(world);
});
