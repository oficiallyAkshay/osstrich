// The release and proposal leak check. A made-up word is planted in a source
// file, the packed release, a proposal's text and diff and a picture's
// metadata; each is caught and no output prints it. gitleaks is replaced by
// a stand-in that applies the generated rules to every file of the folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { main } from '../lib/cli-core.mjs';
import { readWordList, scanProposal } from '../lib/leak.mjs';
import { createSink } from './helpers/fake-io.mjs';

const run = promisify(execFile);
const WORD = ['zork', 'blat', 'quux'].join('');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'osstrich-leak-test-'));

function walk(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full, base) : [path.relative(base, full)];
  });
}

/**
Stand-in for the process runner: gitleaks applies the config's rules; git and tar run for real.
*/
async function exec(cmd, args, opts = {}) {
  if (!cmd.endsWith('gitleaks')) {return run(cmd, args, opts);}
  const config = fs.readFileSync(args[args.indexOf('--config') + 1], 'utf8');
  const rules = [];
  for (const m of config.matchAll(/id = "(?<id>[^"]+)"\ndescription = .*\nregex = '''(?<body>.*)'''/g)) {
    const { id, body } = m.groups;
    rules.push({ id, re: new RegExp(body.replace(/^\(\?i\)/, ''), body.startsWith('(?i)') ? 'i' : '') });
  }
  const source = args[args.indexOf('--source') + 1];
  const report = [];
  for (const file of walk(source)) {
    const lines = fs.readFileSync(path.join(source, file), 'utf8').split('\n');
    for (const [index, text] of lines.entries()) {
      for (const rule of rules) {
        const hit = rule.re.exec(text);
        if (hit) {report.push({ RuleID: rule.id, File: file, StartLine: index + 1, Match: hit[0] });}
      }
    }
  }
  fs.writeFileSync(args[args.indexOf('--report-path') + 1], JSON.stringify(report));
  return {};
}

const LIST = { OSSTRICH_PRIVATE_WORDS: `# words\n${WORD}\n` };

function world(env = LIST, cwd = temp()) {
  const stdout = createSink();
  const stderr = createSink();
  return { cwd, stdout, stderr, deps: { collectInventory: async () => ({}), fs, exec, stdout, stderr, cwd, env, tmpdir: os.tmpdir() } };
}

const output = (w) => w.stdout.text + w.stderr.text;

test('a release run with no word list stops and passes nothing', async () => {
  for (const env of [{}, { OSSTRICH_PRIVATE_WORDS: '# only a comment\n\n' }]) {
    const w = world(env);
    assert.equal(await main(['leak', 'tree'], w.deps), 2);
    assert.match(w.stderr.text, /private word list is not set/);
  }
  assert.throws(() => readWordList({}), /not set/);
});

test('a planted word in a tracked file is caught by file and line, and never printed', async () => {
  const w = world();
  await run('git', ['init', '-q'], { cwd: w.cwd });
  fs.mkdirSync(path.join(w.cwd, 'lib'));
  fs.writeFileSync(path.join(w.cwd, 'lib', 'a.mjs'), `// fine\nconst x = "${WORD}";\n`);
  fs.writeFileSync(path.join(w.cwd, 'untracked.txt'), WORD);
  await run('git', ['add', 'lib/a.mjs'], { cwd: w.cwd });
  assert.equal(await main(['leak', 'tree'], w.deps), 1);
  assert.match(w.stdout.text, /^lib\/a\.mjs:2 \(term-1\)$/m);
  assert.match(w.stdout.text, /1 finding\(s\) against 1 word\(s\)/);
  assert.ok(!output(w).includes(WORD));
  assert.ok(!output(w).includes('untracked'));
});

test('a clean tree passes', async () => {
  const w = world();
  await run('git', ['init', '-q'], { cwd: w.cwd });
  fs.writeFileSync(path.join(w.cwd, 'a.txt'), 'nothing here');
  await run('git', ['add', 'a.txt'], { cwd: w.cwd });
  assert.equal(await main(['leak', 'tree'], w.deps), 0);
  assert.match(w.stdout.text, /0 finding\(s\)/);
});

test('a planted word in the packed release is caught, and an unpackable file fails', async () => {
  const w = world();
  const pack = path.join(w.cwd, 'package');
  fs.mkdirSync(pack);
  fs.writeFileSync(path.join(pack, 'index.js'), `ok\nok\nthe ${WORD} word`);
  await run('tar', ['-czf', 'release.tgz', 'package'], { cwd: w.cwd });
  assert.equal(await main(['leak', 'release', 'release.tgz'], w.deps), 1);
  assert.match(w.stdout.text, /^package\/index\.js:3 \(term-1\)$/m);
  assert.ok(!output(w).includes(WORD));
  assert.equal(await main(['leak', 'release', 'missing.tgz'], world().deps), 2);
});

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0, 1, 2]);

function proposalWorld(parts) {
  const w = world();
  const file = path.join(w.cwd, 'proposal.json');
  fs.writeFileSync(path.join(w.cwd, 'shot.png'), Buffer.concat([PNG_HEAD, Buffer.from(`tEXtComment\0${parts.picture ?? 'plain'}`)]));
  fs.writeFileSync(file, JSON.stringify({ title: 'T', text: 'text', diff: '', before: 'shot.png', after: 'words only', ...parts.proposal }));
  return { w, file };
}

test('a planted word in a proposal title, text, diff, commit name or picture is caught and never printed', async () => {
  const cases = [
    [{ proposal: { title: WORD } }, [], 'proposal title'],
    [{ proposal: { text: `a\n${WORD}` } }, [], 'proposal text:2'],
    [{ proposal: { diff: `+${WORD}` } }, [], 'proposal diff'],
    [{ proposal: { commits: [WORD] } }, [], 'commit names'],
    [{ proposal: {} }, ['--commit', WORD], 'commit names'],
    [{ picture: WORD }, [], 'picture before metadata'],
  ];
  for (const [parts, flags, label] of cases) {
    const { w, file } = proposalWorld(parts);
    assert.equal(await main(['leak', 'proposal', file, ...flags], w.deps), 1, label);
    assert.ok(w.stdout.text.includes(label), `${label} in ${w.stdout.text}`);
    assert.ok(!output(w).includes(WORD), label);
  }
  const { w, file } = proposalWorld({});
  assert.equal(await main(['leak', 'proposal', file], w.deps), 0);
});

test('a proposal missing, unreadable or with missing fields is handled', async () => {
  const w = world();
  assert.equal(await main(['leak', 'proposal', 'nowhere.json'], w.deps), 2);
  assert.match(w.stderr.text, /proposal cannot be read/);
  const found = await scanProposal({ proposal: {}, outDir: w.cwd, termsText: WORD, exec, fs });
  assert.equal(found.ok, true);
  const gone = await scanProposal({ proposal: { before: 'gone.png' }, outDir: w.cwd, termsText: WORD, exec, fs });
  assert.equal(gone.ok, true);
});

test('a failing scan exits 2 and wrong arguments print the usage', async () => {
  const w = world();
  await run('git', ['init', '-q'], { cwd: w.cwd });
  w.deps.exec = async (cmd, args, opts) => {
    if (cmd.endsWith('gitleaks')) {throw Object.assign(new Error('gone'), { code: 'ENOENT' });}
    return exec(cmd, args, opts);
  };
  assert.equal(await main(['leak', 'tree'], w.deps), 2);
  assert.match(w.stderr.text, /FAILED — .*gitleaks not found/);
  for (const argv of [['leak'], ['leak', 'other'], ['leak', 'release'], ['leak', 'tree', 'x'], ['leak', 'release', 'a', 'b'], ['leak', '--nope']]) {
    const v = world();
    assert.equal(await main(argv, v.deps), 2, argv.join(' '));
    assert.match(v.stdout.text, /leak tree \| release/);
  }
});
