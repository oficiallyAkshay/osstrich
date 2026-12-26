// The send step's recheck: the rules are read again now and compared with an
// earlier verdict. Recorded answers only; nothing here calls GitHub or an agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { recheckRules, refusalReason } from '../lib/rules.mjs';
import { main } from '../lib/cli-core.mjs';

const NOW = () => Date.parse('2026-12-24T10:00:00Z');
const SENTENCE = 'Pull requests are welcome from anyone.';
const STRICT = 'We do not take pull requests from outside people.';

const answerFor = (verdict, conditions = [], sentence = SENTENCE) => ({
  verdict,
  conditions,
  quotes: ['verdict', ...conditions].map((claim) => ({ claim, sentence, address: 'a/b/CONTRIBUTING.md' })),
});

const earlierOpen = { repo: 'a/b', verdict: 'open', conditions: ['disclose-ai'], quotes: [] };

// A recorded project whose one rule file says `text`.
function project(text) {
  return async (_cmd, args) => {
    const target = args.at(-1).replace(/^repos\/a\/b\/contents\/?/, '');
    if (target === 'CONTRIBUTING.md') {return { stdout: text };}
    if (target === '') {return { stdout: JSON.stringify([{ name: 'CONTRIBUTING.md', path: 'CONTRIBUTING.md', type: 'file' }]) };}
    throw Object.assign(new Error('gh failed'), { exitCode: 1, stdout: '{}' });
  };
}

const agentSays = (answer) => async (stage) => {
  const logPath = `${stage.runDir}/rules.log`;
  fs.writeFileSync(logPath, JSON.stringify(answer));
  return { ok: true, logPath };
};

const recheck = (earlier, text, answer, overrides = {}) =>
  recheckRules({
    earlier,
    repo: 'a/b',
    exec: project(text),
    agentExec: () => null,
    fetch: async () => ({ ok: false, status: 404 }),
    runAgentStage: agentSays(answer),
    agent: { command: 'agent', model: null, env: {} },
    fs,
    now: NOW,
    ...overrides,
  });

const refused = (promise, pattern) => assert.rejects(promise, (error) => {
  assert.equal(error.code, 'STATE');
  assert.match(error.message, /send refused: /);
  assert.match(error.message, pattern);
  return true;
});

test('recheck: open to issues-only is refused, even for a verdict that was issues-only', async () => {
  await refused(recheck(earlierOpen, STRICT, answerFor('issues-only', [], STRICT)), /issues only, no pull requests/);
  await refused(recheck({ ...earlierOpen, verdict: 'issues-only' }, STRICT, answerFor('issues-only', [], STRICT)), /issues only/);
});

test('recheck: open to blocked is refused, and a project that was blocked and still is stays refused', async () => {
  await refused(recheck(earlierOpen, STRICT, answerFor('blocked', [], STRICT)), /now blocks AI-written work/);
  await refused(recheck({ ...earlierOpen, verdict: 'blocked' }, STRICT, answerFor('blocked', [], STRICT)), /now blocks AI-written work/);
});

test('recheck: a stricter verdict is refused', async () => {
  await refused(recheck(earlierOpen, SENTENCE, answerFor('review-each', [], SENTENCE)), /now review-each, stricter than open/);
});

test('recheck: a new condition is refused', async () => {
  await refused(recheck(earlierOpen, SENTENCE, answerFor('open', ['disclose-ai', 'sign-agreement'], SENTENCE)), /condition sign-agreement/);
});

test('recheck: rules that cannot be read are refused, whether a file, the list or the agent fails', async () => {
  const failing = async () => { throw Object.assign(new Error('gh failed'), { exitCode: 1, stdout: '{}' }); };
  await refused(recheck(earlierOpen, SENTENCE, answerFor('open'), { exec: failing }), /cannot be read now/);
  await refused(recheck(earlierOpen, SENTENCE, answerFor('open'), { runAgentStage: async () => ({ ok: false }) }), /cannot be read now \(.*agent stage failed/);
});

test('recheck: a verdict file that is not a verdict is refused', async () => {
  await refused(recheck({ verdict: 'maybe' }, SENTENCE, answerFor('open', ['disclose-ai'])), /not a verdict/);
});

test('recheck: the same rules, looser rules, and a quote that is gone are allowed', async () => {
  const same = await recheck(earlierOpen, SENTENCE, answerFor('open', ['disclose-ai']));
  assert.equal(same.verdict, 'open');
  const stricterBefore = { repo: 'a/b', verdict: 'review-each', conditions: ['disclose-ai', 'human-tests-it'], quotes: [] };
  const looser = await recheck(stricterBefore, SENTENCE, answerFor('open', ['human-tests-it'], SENTENCE));
  assert.deepEqual(looser.conditions, ['human-tests-it']);
  const quoteGone = { ...earlierOpen, quotes: [{ claim: 'verdict', sentence: 'Old words that are no longer in the file.', address: 'a/b/CONTRIBUTING.md' }] };
  const kept = await recheck(quoteGone, SENTENCE, answerFor('open', ['disclose-ai']));
  assert.equal(kept.verdict, 'open');
});

test('recheck: refusalReason compares the verdict and conditions alone', () => {
  assert.equal(refusalReason({ earlier: earlierOpen, current: { verdict: 'open', conditions: [] } }), null);
  assert.equal(refusalReason({ earlier: earlierOpen, current: { verdict: 'blocked', reason: 'rules not read', conditions: [] } }), 'the rules cannot be read now');
});

function cliDeps(overrides = {}) {
  const out = [];
  const err = [];
  return {
    deps: {
      collectInventory: () => null,
      fs: { ...fs, readFileSync: (file, enc) => (file === 'earlier.json' ? JSON.stringify(earlierOpen) : fs.readFileSync(file, enc)) },
      exec: project(SENTENCE),
      fetch: async () => ({ ok: false, status: 404 }),
      stdout: { write: (s) => { out.push(s); } },
      stderr: { write: (s) => { err.push(s); } },
      env: {},
      agentCommand: 'agent',
      agentModel: null,
      runAgentStage: agentSays(answerFor('open', ['disclose-ai'])),
      now: NOW,
      ...overrides,
    },
    out,
    err,
  };
}

test('recheck: the command with --against prints on a pass, and exits 2 with the reason on a refusal', async () => {
  const pass = cliDeps();
  const code = await main(['rules', 'a/b', '--against', 'earlier.json'], pass.deps);
  assert.equal(code, 0, pass.err.join(''));
  assert.equal(JSON.parse(pass.out.join('')).verdict, 'open');

  const stop = cliDeps({ runAgentStage: agentSays(answerFor('issues-only', [], SENTENCE)) });
  assert.equal(await main(['rules', 'a/b', '--against', 'earlier.json'], stop.deps), 2);
  assert.match(stop.err.join(''), /FAILED — osstrich rules: send refused: .*issues only/);
  assert.equal(stop.out.join(''), '');

  const missing = cliDeps();
  assert.equal(await main(['rules', 'a/b', '--against', 'nowhere.json'], missing.deps), 2);
  assert.match(missing.err.join(''), /earlier verdict file cannot be read/);
});

const sha = (text) => createHash('sha256').update(text).digest('hex');
const hashed = (text) => ({ ...earlierOpen, fileHashes: [{ address: 'a/b/CONTRIBUTING.md', hash: sha(text) }] });
const noAgent = async () => { throw new Error('the agent must not run'); };

test('recheck: text with the same hashes passes without the agent, even when a fresh judgment would add a condition', async () => {
  const result = await recheck(hashed(SENTENCE), SENTENCE, answerFor('open', ['disclose-ai', 'sign-agreement']), { runAgentStage: noAgent });
  assert.deepEqual(result.conditions, ['disclose-ai']);
});

test('recheck: a changed text is judged again and compared as before', async () => {
  await refused(recheck(hashed(SENTENCE), STRICT, answerFor('issues-only', [], STRICT)), /issues only/);
  const looser = await recheck(hashed('Old words.'), SENTENCE, answerFor('open', ['disclose-ai']));
  assert.equal(looser.verdict, 'open');
});

test('recheck: a file that disappeared or a new file is judged again, and an unreadable file still refuses', async () => {
  const gone = { ...hashed(SENTENCE), fileHashes: [...hashed(SENTENCE).fileHashes, { address: 'a/b/docs/AGENTS.md', hash: sha('x') }] };
  await refused(recheck(gone, SENTENCE, answerFor('review-each', [], SENTENCE)), /now review-each/);
  await refused(recheck({ ...earlierOpen, fileHashes: [] }, SENTENCE, answerFor('review-each', [], SENTENCE)), /now review-each/);
  const failing = async () => { throw Object.assign(new Error('gh failed'), { exitCode: 1, stdout: '{}' }); };
  await refused(recheck(hashed(SENTENCE), SENTENCE, answerFor('open'), { exec: failing, runAgentStage: noAgent }), /cannot be read now/);
});

test('rules: the verdict file holds each fetched file address and the hash of its text', async () => {
  const result = await recheck({ verdict: 'open', conditions: ['disclose-ai'], quotes: [] }, SENTENCE, answerFor('open', ['disclose-ai']));
  assert.deepEqual(result.fileHashes, [{ address: 'a/b/CONTRIBUTING.md', hash: sha(SENTENCE) }]);
});
