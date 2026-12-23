import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SKIP_DIRS, OsstrichConfigError, loadConfig, saveConfig, expandString } from '../lib/config.mjs';
import { OsstrichError } from '../lib/errors.mjs';
import { createFakeFs } from './helpers/fake-fs.mjs';

const repoRoot = '/repo';
const homedir = '/home/tester';

test('loadConfig applies every built-in default when no file exists', () => {
  const fs = createFakeFs();
  const config = loadConfig({ repoRoot, fs, env: {}, homedir });

  assert.equal(config.stateDir, undefined);
  assert.equal(config.runsDir, undefined);
  assert.equal(config.classification, null);
  assert.equal(config.scrubTerms, null);
  assert.equal(config.hosts, null);
  assert.deepEqual(config.ignore, []);
  assert.deepEqual(config.skipDirs, ['node_modules', '.git', 'coverage', 'dist', 'build']);
  assert.deepEqual(config.stopwords, []);
  assert.equal(config.maxFileBytes, 262_144);
  assert.deepEqual(config.hooks, { runEnd: null });
  assert.deepEqual(config.agent, { command: null, model: null });
});

test('a classification/scrubTerms default containing ~ expands against homedir, not repoRoot', () => {
  const fs = createFakeFs({
    '/repo/.osstrich.json': JSON.stringify({
      classification: '~/.osstrich/classification.md',
      scrubTerms: '${OSSTRICH_SCRUB_DIR:-~/.osstrich}/scrub-terms.txt',
    }),
    '/home/tester/.osstrich/classification.md': '# classification',
    '/home/tester/.osstrich/scrub-terms.txt': 'term\n',
  });
  const config = loadConfig({ repoRoot, fs, env: {}, homedir });
  assert.equal(config.classification, '/home/tester/.osstrich/classification.md');
  assert.equal(config.scrubTerms, '/home/tester/.osstrich/scrub-terms.txt');
});

test('OSSTRICH_AGENT and OSSTRICH_MODEL win over configured agent values', () => {
  const fs = createFakeFs({
    '/repo/.osstrich.json': JSON.stringify({ agent: { command: 'aider', model: 'file-model' } }),
  });
  const config = loadConfig({
    repoRoot,
    fs,
    env: { OSSTRICH_AGENT: 'codex exec', OSSTRICH_MODEL: 'env-model' },
    homedir,
  });
  assert.equal(config.agent.command, 'codex exec');
  assert.equal(config.agent.model, 'env-model');
});

test('expandString expands a leading ~ against homedir', () => {
  assert.equal(expandString('~', { env: {}, homedir }), homedir);
  assert.equal(expandString('~/.osstrich', { env: {}, homedir }), '/home/tester/.osstrich');
});

test('expandString expands ${VAR} and ${VAR:-default}', () => {
  const env = { FOO: 'bar' };
  assert.equal(expandString('${FOO}/x', { env, homedir }), 'bar/x');
  assert.equal(expandString('${MISSING:-fallback}', { env, homedir }), 'fallback');
  assert.equal(expandString('${MISSING}', { env, homedir }), '');
});

// Substitution must run BEFORE tilde expansion: a `${VAR:-default}` whose
// default itself starts with `~` only produces a leading `~` once the var
// substitutes to its default — expanding tilde first (on the raw string,
// which doesn't start with `~`) would leave that `~` untouched and it would
// survive as a literal character instead of the homedir.
test('expandString expands a leading ~ that only appears after ${VAR:-default} substitution', () => {
  assert.equal(
    expandString('${OPENCLAW_STATE_DIR:-~/.openclaw}/osstrich', { env: {}, homedir }),
    '/home/tester/.openclaw/osstrich',
  );
  assert.equal(
    expandString('${OPENCLAW_STATE_DIR:-~/.openclaw}/osstrich', { env: { OPENCLAW_STATE_DIR: '/abs/state' }, homedir }),
    '/abs/state/osstrich',
  );
});

test('a relative default file path resolves to null when the file is absent, and to a path when present', () => {
  const fsMissing = createFakeFs();
  const missing = loadConfig({ repoRoot, fs: fsMissing, env: {}, homedir });
  assert.equal(missing.classification, null);

  const fsPresent = createFakeFs({
    '/repo/.osstrich/classification.md': '# classification',
  });
  const present = loadConfig({ repoRoot, fs: fsPresent, env: {}, homedir });
  assert.equal(present.classification, '/repo/.osstrich/classification.md');
});

test('a configured relative path for classification/scrubTerms/hosts resolves against repoRoot', () => {
  const fs = createFakeFs({
    '/repo/custom/scrub.txt': 'term\n',
  });
  const config = loadConfig({
    repoRoot,
    fs,
    env: {},
    homedir,
    
  });
  const withPatch = loadConfig({
    repoRoot,
    fs: createFakeFs({
      '/repo/.osstrich.json': JSON.stringify({ scrubTerms: 'custom/scrub.txt' }),
      '/repo/custom/scrub.txt': 'term\n',
    }),
    env: {},
    homedir,
  });
  assert.equal(withPatch.scrubTerms, '/repo/custom/scrub.txt');
  assert.equal(config.scrubTerms, null); // sanity: default path, file absent here
});

test('malformed JSON throws a CONFIG error naming the file', () => {
  const fs = createFakeFs({ '/repo/.osstrich.json': '{ not json' });
  assert.throws(
    () => loadConfig({ repoRoot, fs, env: {}, homedir }),
    (err) => {
      assert.ok(err instanceof OsstrichError);
      assert.ok(err instanceof OsstrichConfigError);
      assert.equal(err.code, 'CONFIG');
      assert.match(err.message, /\/repo\/\.osstrich\.json/);
      return true;
    },
  );
});

test('DEFAULT_SKIP_DIRS is exported and matches loadConfig\'s own built-in default', () => {
  assert.deepEqual(DEFAULT_SKIP_DIRS, ['node_modules', '.git', 'coverage', 'dist', 'build']);
  const fs = createFakeFs();
  const config = loadConfig({ repoRoot, fs, env: {}, homedir });
  assert.deepEqual(config.skipDirs, DEFAULT_SKIP_DIRS);
});

// An old config that sets stateDir gets one clear message that names the
// replacement; the value is never used, whatever it holds.
for (const value of ['/elsewhere/state', 'relative', '', '${VAR:-~/x}']) {
  test(`a config that sets stateDir (${JSON.stringify(value)}) throws one message naming --out`, () => {
    const fs = createFakeFs({ '/repo/.osstrich.json': JSON.stringify({ stateDir: value }) });
    assert.throws(
      () => loadConfig({ repoRoot, fs, env: {}, homedir }),
      (err) => {
        assert.ok(err instanceof OsstrichConfigError);
        assert.match(err.message, /sets stateDir, which osstrich no longer reads/);
        assert.match(err.hint, /Remove stateDir from \/repo\/\.osstrich\.json/);
        assert.match(err.hint, /--out <path>/);
        return true;
      },
    );
  });
}

test('OSSTRICH_STATE_DIR in the environment is ignored: nothing reads it any more', () => {
  const config = loadConfig({ repoRoot, fs: createFakeFs(), env: { OSSTRICH_STATE_DIR: '/from-env' }, homedir });
  assert.equal(config.stateDir, undefined);
});

test('saveConfig refuses to write a stateDir key', () => {
  const fs = createFakeFs();
  assert.throws(() => saveConfig({ repoRoot, fs, patch: { stateDir: '/x' } }), OsstrichConfigError);
  assert.equal(fs.existsSync('/repo/.osstrich.json'), false);
});

test('a config file holding a bare JSON array reaches the schema check, not the stateDir message', () => {
  const fs = createFakeFs({ '/repo/.osstrich.json': '[]' });
  assert.throws(() => loadConfig({ repoRoot, fs, env: {}, homedir }), /Invalid config/);
});

test('a wrong-typed value throws a named CONFIG error', () => {
  const fs = createFakeFs({
    '/repo/.osstrich.json': JSON.stringify({ maxFileBytes: 'not-a-number' }),
  });
  assert.throws(
    () => loadConfig({ repoRoot, fs, env: {}, homedir }),
    (err) => {
      assert.ok(err instanceof OsstrichError);
      assert.equal(err.code, 'CONFIG');
      return true;
    },
  );
});

test('saveConfig creates the file when absent and deep-merges into it when present', () => {
  const fs = createFakeFs();
  const first = saveConfig({ repoRoot, fs, patch: { agent: { command: 'claude -p' } } });
  assert.deepEqual(first, { agent: { command: 'claude -p' } });

  const second = saveConfig({ repoRoot, fs, patch: { agent: { model: 'sonnet' } } });
  assert.deepEqual(second, { agent: { command: 'claude -p', model: 'sonnet' } });

  const onDisk = JSON.parse(fs.readFileSync('/repo/.osstrich.json', 'utf8'));
  assert.deepEqual(onDisk, { agent: { command: 'claude -p', model: 'sonnet' } });
});

test('saveConfig raises the same named error on malformed existing JSON', () => {
  const fs = createFakeFs({ '/repo/.osstrich.json': 'not json at all' });
  assert.throws(
    () => saveConfig({ repoRoot, fs, patch: { agent: { model: 'x' } } }),
    (err) => {
      assert.ok(err instanceof OsstrichError);
      assert.equal(err.code, 'CONFIG');
      return true;
    },
  );
});

test('loadConfig reads workaroundNotes, and defaults it to an empty list', () => {
  assert.deepEqual(loadConfig({ repoRoot, fs: createFakeFs(), env: {}, homedir }).workaroundNotes, []);
  const fs = createFakeFs({ '/repo/.osstrich.json': JSON.stringify({ workaroundNotes: ['notes/QUIRKS_*.md'] }) });
  assert.deepEqual(loadConfig({ repoRoot, fs, env: {}, homedir }).workaroundNotes, ['notes/QUIRKS_*.md']);
});
