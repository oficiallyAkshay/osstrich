// `osstrich lane check` and `osstrich propose` on the example lane. A stand-in
// agent writes a recorded answer; nothing here calls GitHub or a real agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../lib/cli-core.mjs';
import { resolveLanePath } from '../lib/lane.mjs';
import { createSink } from './helpers/fake-io.mjs';

const EXAMPLE = fileURLToPath(new URL('../examples/lane/', import.meta.url));
const ANSWER = {
  kind: 'fix',
  tier: 2,
  before: 'RangeError: bad port',
  after: 'The port 70000 is not between 1 and 65535. Give a whole number in that range.',
  title: 'Say which port value is wrong',
  text: 'The message for a port outside the range now names the value and the range.',
  diff: '--- a/parse.mjs\n+++ b/parse.mjs\n@@\n-bad port\n+port out of range\n',
  ran: [{ check: 'node --test project/', result: '2 passed, 0 failed' }],
  notVerified: ['other callers of the parser'],
};

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'osstrich-lane-test-'));

function world({ answer = ANSWER, env = {}, lanes = [], agentOk = true, agentCommand = 'agent' } = {}) {
  const cwd = temp();
  const stdout = createSink();
  const stderr = createSink();
  const calls = [];
  const deps = {
    collectInventory: async () => ({}),
    fs,
    exec: async () => ({}),
    stdout,
    stderr,
    cwd,
    env,
    lanes,
    tmpdir: os.tmpdir(),
    agentCommand,
    agentModel: null,
    runAgentStage: async (stage) => {
      calls.push(stage);
      if (answer !== null) {fs.writeFileSync(path.join(stage.cwd, 'proposal.json'), typeof answer === 'string' ? answer : JSON.stringify(answer));}
      return { ok: agentOk };
    },
  };
  return { deps, cwd, stdout, stderr, calls, out: path.join(cwd, 'out') };
}

const read = (out) => JSON.parse(fs.readFileSync(path.join(out, 'proposal.json'), 'utf8'));
const propose = (w, ...flags) => main(['propose', 'example/small-project', '--out', w.out, ...flags], w.deps);

function copyLane(dir = temp()) {
  for (const file of ['lane.json', 'taste.md', 'runbook.md', 'targets.json', 'scoring.md']) {fs.copyFileSync(path.join(EXAMPLE, file), path.join(dir, file));}
  return dir;
}

test('propose on the example lane writes a complete proposal.json', async () => {
  const w = world();
  const learning = path.join(w.cwd, 'learning.md');
  fs.writeFileSync(learning, 'Messages that name the value get merged.');
  assert.equal(await propose(w, '--issue', '12', '--lane', EXAMPLE, '--learning', learning), 0);
  const proposal = read(w.out);
  for (const field of ['kind', 'tier', 'before', 'after', 'title', 'text', 'diff', 'ran', 'notVerified']) {assert.ok(Object.hasOwn(proposal, field), field);}
  assert.equal(proposal.kind, 'fix');
  assert.equal(proposal.diff, ANSWER.diff);
  assert.deepEqual(proposal.source, { issue: 12 });
  assert.equal(proposal.sendable, false);
  assert.deepEqual(proposal.rules, { checked: false, verdict: null, conditions: [] });
  assert.ok(proposal.notVerified.includes('the project rules were not checked'));
  const [{ prompt, cwd }] = w.calls;
  assert.match(prompt, /Messages that name the value/);
  assert.match(prompt, /What good looks like/);
  assert.match(prompt, /node --test project/);
  assert.notEqual(cwd, w.out);
  assert.equal(fs.existsSync(cwd), false, 'the temporary copy is removed');
  assert.match(w.stdout.text, /fix proposal/);
});

test('the same proposal with another tier differs only in the tier field', async () => {
  const a = world();
  const b = world({ answer: { ...ANSWER, tier: 4 } });
  await propose(a, '--issue', '12', '--lane', EXAMPLE);
  await propose(b, '--issue', '12', '--lane', EXAMPLE);
  const first = read(a.out);
  const second = read(b.out);
  assert.equal(first.tier, 2);
  assert.equal(second.tier, 4);
  delete first.tier;
  delete second.tier;
  assert.deepEqual(first, second);
});

for (const part of ['taste', 'runbook', 'targets', 'scoring']) {
  test(`a lane with the ${part} part missing is refused by name`, async () => {
    const lane = copyLane();
    const spec = JSON.parse(fs.readFileSync(path.join(lane, 'lane.json'), 'utf8'));
    fs.rmSync(path.join(lane, spec[part]));
    for (const argv of [['lane', 'check', lane], ['propose', 'o/r', '--issue', '1', '--lane', lane, '--out', 'out']]) {
      const w = world();
      assert.equal(await main(argv, w.deps), 2);
      assert.match(w.stderr.text, new RegExp(`${part}: cannot be read`));
      assert.equal(w.calls.length, 0);
    }
  });
}

test('a part lane.json does not name, an unset variable and bad targets are each named', async () => {
  const lane = copyLane();
  fs.writeFileSync(path.join(lane, 'lane.json'), JSON.stringify({ taste: '${LANE_TASTE_DIR}/taste.md', runbook: '', targets: 'targets.json' }));
  fs.writeFileSync(path.join(lane, 'targets.json'), '{"a": 1}');
  const w = world();
  assert.equal(await main(['lane', 'check', lane], w.deps), 2);
  assert.match(w.stderr.text, /taste: the variable LANE_TASTE_DIR is not set/);
  assert.match(w.stderr.text, /runbook: lane.json does not name it/);
  assert.match(w.stderr.text, /targets: not a JSON list of owner\/repo names/);
  assert.match(w.stderr.text, /scoring: lane.json does not name it/);
});

test('a lane.json that is not JSON, or not an object, is refused', async () => {
  const lane = copyLane();
  fs.writeFileSync(path.join(lane, 'lane.json'), '{');
  const w = world();
  assert.equal(await main(['lane', 'check', lane], w.deps), 2);
  assert.match(w.stderr.text, /lane.json: cannot be read as JSON/);
  fs.writeFileSync(path.join(lane, 'lane.json'), 'null');
  assert.equal(await main(['lane', 'check', lane], w.deps), 2);
  assert.match(w.stderr.text, /taste: lane.json does not name it/);
});

test('a variable that is set, an absolute path and a relative lane folder pass the check', async () => {
  const lane = copyLane();
  const spec = { taste: '${LANE_HOME}/taste.md', runbook: path.join(lane, 'runbook.md'), targets: 'targets.json', scoring: 'scoring.md' };
  fs.writeFileSync(path.join(lane, 'lane.json'), JSON.stringify(spec));
  const w = world({ env: { LANE_HOME: lane } });
  assert.equal(await main(['lane', 'check', path.relative(w.cwd, lane)], w.deps), 0);
  assert.match(w.stdout.text, /all four parts can be read/);
  assert.deepEqual(resolveLanePath('${LANE_HOME}', '/base', { LANE_HOME: '' }), { unset: 'LANE_HOME' });
});

test('lane check with the wrong arguments prints the usage', async () => {
  for (const argv of [['lane'], ['lane', 'list', 'x'], ['lane', 'check'], ['lane', 'check', 'a', 'b'], ['lane', '--bad']]) {
    const w = world();
    assert.equal(await main(argv, w.deps), 2);
    assert.match(w.stdout.text, /usage: osstrich/);
  }
});

test('propose refuses a proposal with no text, an empty text or no notVerified field', async () => {
  const without = (field) => Object.fromEntries(Object.entries(ANSWER).filter(([key]) => key !== field));
  const noText = without('text');
  const noNotVerified = without('notVerified');
  for (const answer of [noText, { ...ANSWER, text: '' }, noNotVerified]) {
    const w = world({ answer });
    assert.equal(await propose(w, '--issue', '1', '--lane', EXAMPLE), 2);
    assert.match(w.stderr.text, /answer refused/);
    assert.equal(fs.existsSync(path.join(w.out, 'proposal.json')), false);
  }
});

test('propose refuses a failed stage, an unreadable answer and a picture that is not there', async () => {
  const cases = [
    [{ agentOk: false }, /agent stage failed/],
    [{ answer: null }, /proposal.json unreadable/],
    [{ answer: '{' }, /proposal.json unreadable/],
    [{ answer: { ...ANSWER, before: 'before.png' } }, /picture before.png is not in the output folder/],
  ];
  for (const [options, message] of cases) {
    const w = world(options);
    assert.equal(await propose(w, '--issue', '1', '--lane', EXAMPLE), 2);
    assert.match(w.stderr.text, message);
  }
});

test('a picture the agent put in the output folder is accepted', async () => {
  const w = world({ answer: { ...ANSWER, before: 'before.png', after: 'after.svg' } });
  fs.mkdirSync(w.out);
  fs.writeFileSync(path.join(w.out, 'before.png'), 'x');
  fs.writeFileSync(path.join(w.out, 'after.svg'), 'x');
  assert.equal(await propose(w, '--issue', '1', '--lane', EXAMPLE), 0);
  assert.equal(read(w.out).before, 'before.png');
});

function rulesFile(w, content) {
  const file = path.join(w.cwd, 'rules.json');
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}

test('propose copies the verdict and conditions of an open project and may be sent', async () => {
  const w = world();
  const file = rulesFile(w, { verdict: 'review-each', conditions: ['disclose-ai'], quotes: [] });
  assert.equal(await propose(w, '--issue', '1', '--lane', EXAMPLE, '--rules', file), 0);
  const proposal = read(w.out);
  assert.deepEqual(proposal.rules, { checked: true, verdict: 'review-each', conditions: ['disclose-ai'] });
  assert.equal(proposal.sendable, true);
  assert.equal(proposal.diff, ANSWER.diff);
  assert.equal(proposal.notVerified.includes('the project rules were not checked'), false);
});

test('an issues-only project gets an empty diff and says the code is not offered', async () => {
  const w = world();
  const file = rulesFile(w, { verdict: 'issues-only', conditions: [], quotes: [] });
  const problem = path.join(w.cwd, 'problem.md');
  fs.writeFileSync(problem, 'a problem text');
  assert.equal(await propose(w, '--problem', problem, '--lane', EXAMPLE, '--rules', file), 0);
  const proposal = read(w.out);
  assert.equal(proposal.diff, '');
  assert.ok(proposal.notVerified.includes('the code is not offered'));
  assert.deepEqual(proposal.source, { problem: true });
  assert.match(w.calls[0].prompt, /a problem text/);
});

test('a design proposal has an empty diff and says the code is not offered once', async () => {
  const w = world({ answer: { ...ANSWER, kind: 'design', notVerified: ['the code is not offered'] } });
  assert.equal(await propose(w, '--issue', '1', '--lane', EXAMPLE), 0);
  const proposal = read(w.out);
  assert.equal(proposal.diff, '');
  assert.deepEqual(proposal.notVerified.filter((line) => line === 'the code is not offered'), ['the code is not offered']);
});

test('a blocked project, an unknown or missing verdict and an unreadable file are refused', async () => {
  const cases = [
    [{ verdict: 'blocked', conditions: [], quotes: [] }, /blocks AI-written work/],
    [{ verdict: 'maybe', conditions: [], quotes: [] }, /no known verdict/],
    [{ conditions: [], quotes: [] }, /no known verdict/],
    ['{', /rules file cannot be read/],
  ];
  for (const [content, message] of cases) {
    const w = world();
    assert.equal(await propose(w, '--issue', '1', '--lane', EXAMPLE, '--rules', rulesFile(w, content)), 2);
    assert.match(w.stderr.text, message);
    assert.equal(w.calls.length, 0);
  }
  const w = world();
  assert.equal(await propose(w, '--issue', '1', '--lane', EXAMPLE, '--rules', 'nowhere.json'), 2);
  assert.match(w.stderr.text, /rules file cannot be read/);
});

test('propose with wrong arguments prints the usage', async () => {
  const w0 = world();
  const base = ['propose', 'o/r', '--out', w0.out];
  const bad = [
    ['propose', 'o/r', '--issue', '1'],
    [...base],
    [...base, '--issue', '1', '--problem', 'p'],
    [...base, '--issue', 'x'],
    [...base, '--issue', '0'],
    ['propose', 'nope', '--out', 'o', '--issue', '1'],
    [...base, '--issue', '1', 'extra'],
    [...base, '--issue', '1', '--bad'],
  ];
  for (const argv of bad) {
    const w = world();
    assert.equal(await main(argv, w.deps), 2, argv.join(' '));
    assert.match(w.stdout.text, /usage: osstrich/);
  }
});

test('propose needs an agent, and a problem or learning file it can read', async () => {
  const w = world({ agentCommand: null });
  assert.equal(await propose(w, '--issue', '1', '--lane', EXAMPLE), 2);
  assert.match(w.stderr.text, /no agent command configured/);
  for (const flags of [['--problem', 'nowhere.md'], ['--issue', '1', '--learning', 'nowhere.md']]) {
    const v = world();
    assert.equal(await propose(v, '--lane', EXAMPLE, ...flags), 2);
    assert.match(v.stderr.text, /cannot be read/);
  }
});

test('with no --lane, the one lane listed in the config is used', async () => {
  const w = world({ lanes: [EXAMPLE] });
  assert.equal(await propose(w, '--issue', '1'), 0);
  const v = world({ lanes: ['${LANES_DIR}/lane'], env: { LANES_DIR: path.dirname(EXAMPLE.replace(/\/$/, '')) } });
  fs.mkdirSync(path.join(v.cwd, 'lane'));
  copyLane(path.join(v.cwd, 'lane'));
  v.deps.env.LANES_DIR = v.cwd;
  assert.equal(await propose(v, '--issue', '1'), 0);
});

test('no --lane with no or several listed lanes, or an unset variable, is refused', async () => {
  for (const [lanes, message] of [[[], /0 lanes are listed/], [['a', 'b'], /2 lanes are listed/], [['${NO_SUCH_DIR}/x'], /variable NO_SUCH_DIR is not set/]]) {
    const w = world({ lanes });
    assert.equal(await propose(w, '--issue', '1'), 2);
    assert.match(w.stderr.text, message);
  }
  const w = world();
  delete w.deps.lanes;
  assert.equal(await propose(w, '--issue', '1'), 2);
  assert.match(w.stderr.text, /0 lanes are listed/);
});
