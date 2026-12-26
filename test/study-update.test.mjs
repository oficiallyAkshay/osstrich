import { test } from 'node:test';
import assert from 'node:assert/strict';
import nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkLearning, judgeWith, loadRecord, updateLearning, writeLearning } from '../lib/study-learning.mjs';
import { run as studyRun } from '../lib/commands/study.mjs';
import { main } from '../bin/osstrich.mjs';
import { OsstrichError } from '../lib/errors.mjs';
import { createSink } from './helpers/fake-io.mjs';
import { REPO, createRecordedGh } from './helpers/study-project.mjs';

const member = { login: 'maya', member: true };
const outsider = { login: 'sam', member: false };
const at = (month, n) => new Date(Date.UTC(2025, month - 1, n, 10)).toISOString().replace('.000Z', 'Z');
const base = (kind, number, createdAt, extra) => ({ repo: REPO, kind, number, author: outsider, createdAt, title: `Fix thing ${number}`, body: 'one two three', state: 'closed', events: [], comments: [], links: [], ...extra });
const decided = (type, when, reason) => ({ type, at: when, by: member, reason });
const issue = (n, when) => base('issue', n, when, { events: [decided('labeled', when), decided('closed', when, 'completed')] });
const pull = (n, when, extra = {}) => base('pull', n, when, {
  events: [decided('merged', when), decided('closed', when)],
  pull: { merged: true, mergedAt: when, size: { additions: n, deletions: 1, changedFiles: 2 }, files: ['lib/a.js'], reviews: [], reviewComments: [] },
  ...extra,
});
// Pull requests a member closed unmerged, with and without a test file, and issues nobody took up
const closedWith = (n, when, files, title) => pull(n, when, { title, events: [decided('closed', when)], pull: { merged: false, mergedAt: null, size: null, files, reviews: [], reviewComments: [] } });
const left = (n, when) => base('issue', n, when, { author: member, state: 'open' });
const say = (id, when, body) => ({ id, author: member, at: when, body });
const recordOf = (until, items) => ({
  manifest: { repo: REPO, until: `${until}T00:00:00Z`, complete: true },
  items: new Map(items.map((item) => [`${item.repo}/${item.kind}-${item.number}`, item])),
  direction: { milestones: [], releases: [], boards: [], discussions: [] },
  pages: [],
});

// The recorded history, in two halves. First half: three issues a member took up and three merged pull requests.
const firstHalf = () => [issue(1, at(1, 5)), issue(2, at(1, 6)), issue(3, at(1, 7)), left(7, at(1, 5)), left(8, at(1, 6)), left(9, at(1, 7)), pull(11, at(1, 10)), pull(12, at(1, 11)), pull(13, at(1, 12)), ...[31, 32, 33].map((n) => closedWith(n, at(1, n - 20), ['test/a.test.js'], `fix: thing ${n}`))];
// Second half: one more issue (strengthens), three pull requests a member closed unmerged (a new lesson), three
// newer merges that carry a test file (the cases now show the other habit, with no member saying so), and a later
// member answer on pull request 13 that turns against the lesson about plain titles.
const tested = (n, when) => pull(n, when, { pull: { ...pull(n, when).pull, files: ['lib/a.js', 'test/a.test.js'] } });
const bareClosed = (n, when) => closedWith(n, when, [], `Thing ${n}`);
const secondHalf = () => {
  const items = firstHalf();
  items[8] = pull(13, at(1, 12), { comments: [say(130, at(2, 12), 'We now want a type prefix on every title, please.')] });
  return [...items, issue(4, at(2, 3)), ...[21, 22, 23, 24, 25, 26].map((n) => bareClosed(n, at(2, n - 16))), ...[14, 15, 16, 17, 18, 19].map((n) => tested(n, at(2, n - 6)))];
};
const FIRST = recordOf('2025-02-01', firstHalf());
const SECOND = recordOf('2025-03-01', secondHalf());
const section = (text, n) => new RegExp(String.raw`## ${n}\. [^\n]*\n(?<body>[^]*?)(?=\n## |$)`).exec(text).groups.body;

const OUR_ITEM = base('pull', 51, at(2, 9), { author: member, state: 'open', pull: { merged: false, mergedAt: null, size: null, files: null, reviews: [], reviewComments: [] }, comments: [{ id: 510, author: member, at: at(2, 20), body: 'Thanks, please split this up.' }] });
const WITH_OURS = recordOf('2025-03-01', [...secondHalf(), OUR_ITEM]);
const OLD = writeLearning(FIRST);
const NEW = await updateLearning(OLD, SECOND);

test('the first half gives the habits the second half then changes', async () => {
  assert.deepEqual(checkLearning(OLD, FIRST), []);
  assert.match(section(OLD, 1), /An issue that an outsider opened is taken up more often: 100 percent of 3 taken issues come from outsiders, against 0 percent of 3 issues left alone/);
  assert.match(section(OLD, 2), /A pull request that carries no test file is merged more often: 100 percent of 3 merged carry none, against 0 percent of 3 closed unmerged/);
  assert.match(section(OLD, 6), /A pull request that has a plain title with no type prefix is merged more often: 100 percent of 3 merged carry none, against 0 percent of 3 closed unmerged/);
  assert.match(section(OLD, 3), /No evidence/);
});

test('the second half adds a lesson, strengthens one, and retires one on newer cases that flip its claim', async () => {
  assert.deepEqual(checkLearning(NEW, SECOND), []);
  assert.match(section(NEW, 1), /100 percent of 4 taken issues[^]*case: .*issues\/4/);
  assert.match(section(NEW, 1), /used: 1/);
  // newer cases show the other habit: the old claim is retired with the newest case that ended it, and no member said "no longer"
  assert.match(section(NEW, 2), /A pull request that carries a test file is merged more often: 67 percent of 9 merged carry one, against 33 percent of 9 closed unmerged[^\n]*\n {2}confidence: seen\n {2}claim: fix-tests:with/);
  assert.doesNotMatch(section(NEW, 2), /carries no test file/);
  const { retired } = /## Retired lessons\n(?<retired>[^]*)$/.exec(NEW).groups;
  assert.match(retired, /- A pull request that carries no test file is merged more often: 100 percent of 3 merged carry none[^\n]*\n {2}retired: 2025-03-01\n {2}claim: fix-tests:without\n {2}case: https:\/\/github\.com\/acme\/widgets\/pull\/19\n/);
  assert.doesNotMatch(retired.split('- A pull request that has a plain title', 1)[0], /no longer|any ?more|quote:/i);
  // a counted lesson is retired only when newer cases flip its claim: a member's statement never ends it, judge or none
  assert.match(section(NEW, 6), /A pull request that has a plain title with no type prefix is merged more often: 100 percent of 9 merged carry none, against 67 percent of 9 closed unmerged/);
  assert.doesNotMatch(retired, /title-style/);
  assert.match(section(NEW, 6), /A member states an expectation \(on pull request 13\): We now want a type prefix on every title, please\./);
  const yes = await updateLearning(OLD, SECOND, { judge: async () => true });
  assert.doesNotMatch(yes, /retired: .*\n {2}claim: title-style/);
  assert.deepEqual(checkLearning(yes, SECOND), []);
});

test('a second run with the same record changes nothing, and so does a run on the file it wrote', async () => {
  assert.equal(await updateLearning(NEW, SECOND), NEW);
  assert.equal(await updateLearning(NEW, SECOND, { ours: [{ repo: REPO, number: 99 }] }), NEW);
  assert.equal(await updateLearning(OLD, FIRST), OLD);
  // the retired lesson stays retired when the next record still holds its three cases
  const later = recordOf('2025-04-01', [...secondHalf(), issue(5, at(3, 20))]);
  const third = await updateLearning(NEW, later);
  assert.deepEqual(checkLearning(third, later), []);
  assert.match(section(third, 6), /plain title/);
  assert.match(third, /## Retired lessons\n[^]*- A pull request that carries no test file/);
  assert.match(section(third, 1), /used: 2/);
  assert.doesNotMatch(section(third, 2), /carries no test file/);
});

test('an answer to one of our own items reaches the file, marked as ours', async () => {
  const withOurs = WITH_OURS;
  const plain = await updateLearning(OLD, withOurs);
  assert.match(plain, /A member sets a limit on size \(on pull request 51\): Thanks, please split this up\./);
  assert.doesNotMatch(plain, /ours: yes/);
  const marked = await updateLearning(OLD, withOurs, { ours: [{ repo: REPO, number: 51 }] });
  assert.deepEqual(checkLearning(marked, withOurs), []);
  assert.match(marked, /- A member sets a limit on size \(on our pull request 51\): Thanks, please split this up\.\n {2}confidence: stated\n {2}newest: 2025-02-20\n {2}ours: yes\n/);
  assert.equal(await updateLearning(marked, withOurs, { ours: [{ repo: REPO, number: 51 }] }), marked);
  // a statement that touches no lesson stays an active lesson
  const quiet = recordOf('2025-03-01', [...secondHalf(), { ...OUR_ITEM, comments: [say(511, at(2, 21), 'We do not want that label, please drop it.')] }]);
  assert.match(await updateLearning(OLD, quiet), /^- A member states an expectation \(on pull request 51\): We do not want that label, please drop it\.$/m);
});

test('a full file drops its least used and oldest lessons first and still passes the check', async () => {
  const crowd = base('issue', 60, at(1, 1), { comments: Array.from({ length: 90 }, (_, i) => say(i + 1, at(1, 1 + i), `Please keep thought ${i + 1} short.`)) });
  const empty = recordOf('2025-01-01', []);
  const lines = Array.from({ length: 85 }, (_, i) => {
    const n = i + 1;
    return [`- A member states an expectation (on issue 60): Please keep thought ${n} short.`, '  confidence: stated', `  newest: ${at(1, n).slice(0, 10)}`, ...(n <= 2 ? ['  used: 5'] : []), `  source: https://github.com/${REPO}/issues/60 comment ${n}`, `  quote: "Please keep thought ${n} short."`].join('\n');
  });
  const old = writeLearning(empty).replace(/- No evidence[^\n]*\n(?=\n## 2\.)/, () => `${lines.join('\n')}\n`);
  assert.ok(old.split('\n').length > 400);
  const record = recordOf('2025-06-01', [crowd]);
  const result = await updateLearning(old, record);
  assert.ok(result.split('\n').length - 1 <= 400);
  assert.deepEqual(checkLearning(result, record), []);
  assert.match(result, /thought 1 short\./);
  assert.match(result, /thought 2 short\./);
  assert.doesNotMatch(result, /thought 3 short\.\n/);
  assert.match(result, /thought 90 short\./);
});

test('it refuses, and names the gaps, when the record lacks a source the file cites', async () => {
  const without = recordOf('2025-03-01', secondHalf().filter((item) => item.number !== 2));
  await assert.rejects(() => updateLearning(OLD, without), (error) => error instanceof OsstrichError && /lacks what the file cites: .*issues\/2/.test(error.message) && /--cited/.test(error.hint));
  const sourceless = recordOf('2025-04-01', secondHalf().filter((item) => item.number !== 13));
  await assert.rejects(() => updateLearning(NEW, sourceless), /pull\/13 comment 130/);
  await assert.rejects(() => updateLearning(OLD, recordOf('2025-03-01', [])), /issues\/1/);
});

test('a quote with no source in the old file is ignored', async () => {
  const odd = OLD.replace('  confidence: seen\n  claim: pick-author:with\n  newest: 2025-01-07', () => '  confidence: seen\n  quote: "orphan"\n  claim: pick-author:with\n  newest: 2025-01-07');
  assert.notEqual(odd, OLD);
  assert.equal(await updateLearning(odd, SECOND), NEW);
});

test('it refuses a file of another project, a file with no form, and a record older than the file', async () => {
  const other = { ...SECOND, manifest: { ...SECOND.manifest, repo: 'acme/other' } };
  await assert.rejects(() => updateLearning(OLD, other), /not a learning file of acme\/other/);
  await assert.rejects(() => updateLearning(OLD.replace('form: full', 'form: odd'), SECOND), /not a learning file/);
  await assert.rejects(() => updateLearning(OLD.replace(/^day: .*\n/m, ''), SECOND), /not a learning file/);
  await assert.rejects(() => updateLearning(NEW, FIRST), /older than the file of 2025-03-01/);
});

const WORDS = [issue(1, at(1, 5)), issue(2, at(1, 6)), issue(3, at(1, 7))];
const rule = (id, when, body, author = member) => ({ id, author, at: when, body });
const withWords = (until, comments) => recordOf(until, [...WORDS.slice(0, 2), { ...WORDS[2], comments }]);
const BEFORE = withWords('2025-02-01', [rule(300, at(1, 8), 'Please always add a changelog entry to every change.')]);
const AFTER = withWords('2025-03-01', [rule(300, at(1, 8), 'Please always add a changelog entry to every change.'), rule(301, at(2, 20), 'We no longer need a changelog entry for any change.')]);
const OLD_WORDS = writeLearning(BEFORE);

test('a quoted lesson is retired only when the judge says the newer statement is the opposite, and the pair is given', async () => {
  assert.match(OLD_WORDS, /Please always add a changelog entry to every change\./);
  const pairs = [];
  const retiredNow = await updateLearning(OLD_WORDS, AFTER, { judge: async (pair) => { pairs.push(pair); return true; } });
  assert.deepEqual(pairs.map((p) => Object.keys(p).sort()), [['lesson', 'statement']]);
  assert.match(pairs[0].lesson, /Please always add a changelog entry/);
  assert.match(pairs[0].statement, /We no longer need a changelog entry/);
  assert.match(retiredNow, /## Retired lessons\n- A member states an expectation[^\n]*always add a changelog[^]*retired: 2025-03-01\n {2}source: [^\n]*comment 301\n {2}quote: "We no longer need a changelog entry for any change\."/);
  assert.deepEqual(checkLearning(retiredNow, AFTER), []);
  // the judge says no, or there is none: the old lesson stays and the new words are a lesson beside it
  for (const options of [{ judge: async () => false }, {}]) {
    const kept = await updateLearning(OLD_WORDS, AFTER, options);
    assert.doesNotMatch(kept, /Retired lessons/);
    assert.match(kept, /always add a changelog entry to every change/);
    assert.match(kept, /We no longer need a changelog entry for any change\./);
  }
});

test('the judge reads one pair and counts only the one word OPPOSITE', async () => {
  const asked = [];
  const answer = (reply) => judgeWith(async (text) => { asked.push(text); return reply; });
  assert.equal(await answer(' Opposite.\n')({ lesson: 'First thing.', statement: 'Second thing.' }), true);
  assert.match(asked[0], /First: First thing\.\nSecond: Second thing\./);
  assert.equal(await answer('SAME')({ lesson: 'a', statement: 'b' }), false);
  assert.equal(await answer('It is not OPPOSITE at all')({ lesson: 'a', statement: 'b' }), false);
});

test('a direction lesson older than 6 months on the update day is dropped, one inside the window stays', async () => {
  const page = (address, date, text) => ({ address, author: 'maya', authorOnTeam: true, date, text });
  const first = { ...recordOf('2025-06-01', firstHalf()), pages: [page('https://acme.test/old', '2025-04-01', 'We plan to rewrite the importer next.'), page('https://acme.test/new', '2025-05-20', 'We plan to support dark themes next.')] };
  const old = writeLearning(first);
  assert.match(old, /rewrite the importer/);
  assert.match(old, /support dark themes/);
  const later = { ...first, manifest: { ...first.manifest, until: '2025-11-01T00:00:00Z' } };
  const result = await updateLearning(old, later);
  assert.doesNotMatch(result, /rewrite the importer/);
  assert.doesNotMatch(result, /Retired lessons[^]*rewrite the importer/);
  assert.match(result, /support dark themes/);
  assert.deepEqual(checkLearning(result, later), []);
  const check = await updateLearning(old, { ...first, manifest: { ...first.manifest, until: '2025-12-15T00:00:00Z' } });
  assert.doesNotMatch(check, /support dark themes/);
  assert.match(section(check, 4), /No evidence/);
});

test('a maintainer answer on an item of ours can retire a quoted lesson, and is marked ours', async () => {
  const ours = [{ repo: REPO, number: 3 }];
  const result = await updateLearning(OLD_WORDS, AFTER, { ours, judge: async () => true });
  assert.match(result, /Retired lessons/);
  assert.deepEqual(checkLearning(result, AFTER), []);
  const marked = await updateLearning(OLD_WORDS, AFTER, { ours, judge: async () => false });
  assert.match(marked, /\(on our issue 3\): We no longer need a changelog entry for any change\.\n[^]*ours: yes/);
});

// ----- the command ---------------------------------------------------------

function folderOf(record) {
  const dir = nodeFs.mkdtempSync(path.join(tmpdir(), 'osstrich-update-'));
  const put = (name, value) => {
    nodeFs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    nodeFs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  };
  put('manifest.json', record.manifest);
  put('direction.json', record.direction);
  for (const item of record.items.values()) {put(`items/${item.kind}-${item.number}.json`, item);}
  nodeFs.mkdirSync(path.join(dir, 'pages'));
  return dir;
}

const setup = () => {
  const cwd = folderOf(WITH_OURS);
  nodeFs.writeFileSync(path.join(cwd, 'old.md'), OLD);
  nodeFs.writeFileSync(path.join(cwd, 'ours.txt'), `Our items: https://github.com/${REPO}/pull/51\n`);
  return { cwd, deps: { fs: nodeFs, stdout: createSink(), stderr: createSink(), cwd } };
};

test('osstrich study update writes the new file, which passes study check, and a second run changes nothing', async () => {
  const { cwd, deps } = setup();
  assert.equal(await main(['study', 'update', 'old.md', '--from', '.', '--ours', 'ours.txt', '--out', 'out/new.md'], deps), 0, deps.stderr.text);
  assert.match(deps.stdout.text, /wrote out\/new\.md/);
  const text = nodeFs.readFileSync(path.join(cwd, 'out/new.md'), 'utf8');
  assert.match(text, /\(on our pull request 51\): Thanks, please split this up\.\n {2}confidence: stated\n {2}newest: 2025-02-20\n {2}ours: yes/);
  assert.equal(await studyRun(['check', 'out/new.md', '--from', '.'], deps), 0, deps.stdout.text);
  assert.equal(await studyRun(['update', 'out/new.md', '--from', '.', '--ours', 'ours.txt', '--out', 'again.md'], deps), 0);
  assert.equal(nodeFs.readFileSync(path.join(cwd, 'again.md'), 'utf8'), text);
  assert.equal(loadRecord(nodeFs, cwd).manifest.until.slice(0, 10), '2025-03-01');
});

test('osstrich study update with no ours file exits 0 and writes a file that passes the check', async () => {
  const { cwd, deps } = setup();
  assert.equal(await studyRun(['update', 'old.md', '--from', '.', '--out', 'new.md'], deps), 0);
  assert.deepEqual(checkLearning(nodeFs.readFileSync(path.join(cwd, 'new.md'), 'utf8'), WITH_OURS), []);
});

test('osstrich study update collects the items the file cites when the record lacks them, and then goes on', async () => {
  const recorded = createRecordedGh();
  const dir = nodeFs.mkdtempSync(path.join(tmpdir(), 'osstrich-update-collect-'));
  const deps = { fs: nodeFs, exec: recorded.exec, fetch: async () => ({ ok: false, status: 404, text: async () => '' }), sleep: () => Promise.resolve(), now: () => 0, stdout: createSink(), stderr: createSink(), cwd: dir };
  assert.equal(await studyRun(['collect', REPO, '--until', '2025-03-01', '--out', 'study'], deps), 0, deps.stderr.text);
  const record = loadRecord(nodeFs, path.join(dir, 'study'));
  const habit = ['- An issue that an outsider opened is taken up more often: 100 percent of 3 taken issues come from outsiders, against 0 percent of 3 issues left alone (a gap of 20 points or more).', '  confidence: seen', '  claim: pick-author:with', '  newest: 2025-02-18', ...[2, 3, 4, 6].map((n) => `  case: https://github.com/${REPO}/issues/${n}`), '  counter: https://github.com/acme/gears/issues/2'].join('\n');
  const old = writeLearning(record).replace('day: 2025-03-01', 'day: 2025-02-01').replace(/(?<=## 1\. What they pick\n)- No evidence[^\n]*/, () => habit);
  assert.match(old, /gears\/issues\/2/);
  nodeFs.writeFileSync(path.join(dir, 'old.md'), old);
  assert.equal(record.items.has('acme/gears/issue-2'), false);
  const before = recorded.calls.length;
  assert.equal(await studyRun(['update', 'old.md', '--from', 'study', '--out', 'new.md'], deps), 0, deps.stderr.text);
  assert.ok(recorded.calls.length > before);
  assert.equal(loadRecord(nodeFs, path.join(dir, 'study')).items.has('acme/gears/issue-2'), true);
  assert.equal(await studyRun(['check', 'new.md', '--from', 'study'], deps), 0, deps.stdout.text);
});

test('update, write and check refuse the wrong arguments with the usage', async () => {
  for (const argv of [['update'], ['update', 'old.md', '--from', '.'], ['update', '--from', '.', '--out', 'x'], ['update', 'old.md', '--from', '.', '--out', 'x', '--issues-only'], ['update', 'old.md', 'more.md', '--from', '.', '--out', 'x'], ['write', '--from', '.', '--out', 'x', '--ours', 'ours.txt'], ['check', 'old.md', '--from', '.', '--ours', 'ours.txt']]) {
    const { deps } = setup();
    assert.equal(await studyRun(argv, deps), 2, argv.join(' '));
    assert.match(deps.stderr.text, /osstrich study update <file> --from <folder>/);
  }
});

test('osstrich study update reaches the model for a pair, and refuses with no model named', async () => {
  const run = async (agent) => {
    const cwd = folderOf(AFTER);
    nodeFs.writeFileSync(path.join(cwd, '.osstrich.json'), JSON.stringify({ agent }));
    nodeFs.writeFileSync(path.join(cwd, 'old.md'), OLD_WORDS);
    const asked = [];
    const exec = async (file, argv, options) => { asked.push({ file, argv, input: options.input }); return { stdout: 'OPPOSITE\n' }; };
    const deps = { fs: nodeFs, stdout: createSink(), stderr: createSink(), cwd, env: {}, homedir: cwd, exec };
    return { code: await studyRun(['update', 'old.md', '--from', '.', '--out', 'new.md'], deps), asked, cwd };
  };
  const done = await run({ command: 'claude -p', model: 'stand-in-1' });
  assert.equal(done.code, 0);
  assert.equal(done.asked.length, 1);
  assert.equal(done.asked[0].file, 'claude');
  assert.match(done.asked[0].input, /We no longer need a changelog entry/);
  assert.match(nodeFs.readFileSync(path.join(done.cwd, 'new.md'), 'utf8'), /Retired lessons/);
  await assert.rejects(run({ command: 'claude -p' }), /no model named to judge a pair/);
});

test('study update takes the model from --model with none set', async () => {
  const cwd = folderOf(AFTER);
  nodeFs.writeFileSync(path.join(cwd, '.osstrich.json'), JSON.stringify({ agent: { command: 'claude -p' } }));
  nodeFs.writeFileSync(path.join(cwd, 'old.md'), OLD_WORDS);
  const asked = [];
  const exec = async (file, argv) => { asked.push(argv); return { stdout: 'OPPOSITE\n' }; };
  const deps = { fs: nodeFs, stdout: createSink(), stderr: createSink(), cwd, env: {}, homedir: cwd, exec };
  assert.equal(await studyRun(['update', 'old.md', '--from', '.', '--out', 'new.md', '--model', 'flag-model'], deps), 0);
  assert.deepEqual(asked[0].slice(0, 3), ['-p', '--model', 'flag-model']);
});

test('the check refuses a retired quote whose case is not in the record or is not a member quote', async () => {
  const retired = await updateLearning(OLD_WORDS, AFTER, { judge: async () => true });
  assert.deepEqual(checkLearning(retired, AFTER), []);
  const other = retired.replace(/(?<head>retired:[^\n]*\n {2}source: )[^\n]*/, '$<head>https://github.com/acme/widgets/issues/999 comment 1');
  assert.notEqual(other, retired);
  assert.match(checkLearning(other, AFTER).join('\n'), /case that ended it is not in the record/);
  const wrong = retired.replace(/quote: "[^\n]*"/, 'quote: "Something nobody said."');
  assert.match(checkLearning(wrong, AFTER).join('\n'), /not a quote by a member, word for word/);
});

test('the check names a retired lesson with a bad day, no case, or no quote of a member, word for word', async () => {
  const retired = await updateLearning(OLD_WORDS, AFTER, { judge: async () => true });
  const without = (key) => retired.replace(new RegExp(String.raw`\n {2}${key}: [^\n]*`), '');
  assert.match(checkLearning(retired.replace(/ {2}retired: [^\n]*/, '  retired: 2099-01-01'), AFTER).join('\n'), /missing or after the day/);
  assert.match(checkLearning(without('retired'), AFTER).join('\n'), /missing or after the day/);
  assert.match(checkLearning(without('source'), AFTER).join('\n'), /case that ended it is not in the record/);
  assert.match(checkLearning(without('quote'), AFTER).join('\n'), /not a quote by a member/);
  assert.match(checkLearning(retired.replace(/quote: "(?<q>[^\n]*)"/, 'quote: $<q>'), AFTER).join('\n'), /not a quote by a member/);
});

test('a file that already retired lessons keeps them when it is updated again, and an unquoted quote of the old file is not trusted', async () => {
  const retired = await updateLearning(OLD_WORDS, AFTER, { judge: async () => true });
  const later = { ...AFTER, manifest: { ...AFTER.manifest, until: '2025-04-01T00:00:00Z' } };
  const again = await updateLearning(retired, later, { judge: async () => false });
  assert.match(again, /Retired lessons[^]*retired: 2025-03-01\n {2}source: [^\n]*comment 301\n {2}quote: "We no longer/);
  assert.deepEqual(checkLearning(again, later), []);
  const laterSecond = { ...SECOND, manifest: { ...SECOND.manifest, until: '2025-04-01T00:00:00Z' } };
  const counted = await updateLearning(NEW, laterSecond);
  assert.match(counted, /Retired lessons/);
  assert.deepEqual(checkLearning(counted, laterSecond), []);
  const loose = retired.replace(/quote: "(?<q>[^\n]*)"(?![^]*quote: ")/, "quote: $<q>");
  const result = await updateLearning(loose, later, { judge: async () => false });
  assert.match(result, /Retired lessons/);
});

test('study update takes a judge with a model but no agent command as a failure, and collects an item of ours the record lacks', async () => {
  const cwd = folderOf(AFTER);
  nodeFs.writeFileSync(path.join(cwd, '.osstrich.json'), JSON.stringify({ agent: { model: 'stand-in-1' } }));
  nodeFs.writeFileSync(path.join(cwd, 'old.md'), OLD_WORDS);
  const deps = { fs: nodeFs, stdout: createSink(), stderr: createSink(), cwd, env: {}, homedir: cwd, exec: async () => ({ stdout: 'OPPOSITE' }) };
  await assert.rejects(studyRun(['update', 'old.md', '--from', '.', '--out', 'new.md'], deps), /must be `claude -p`/);
  nodeFs.writeFileSync(path.join(cwd, 'ours.txt'), `Our items: https://github.com/${REPO}/issues/3\n`);
  await assert.rejects(studyRun(['update', 'old.md', '--from', '.', '--ours', 'ours.txt', '--out', 'new.md'], deps), /must be `claude -p`/);
});

test('a lesson retired in the old file stays out until newer cases show its claim again', async () => {
  const plain = [41, 42, 43, 44, 45, 46, 47].map((n) => pull(n, at(3, n - 30)));
  const closedTested = [51, 52, 53, 54, 55, 56].map((n) => closedWith(n, at(3, n - 40), ['test/a.test.js'], `Thing ${n}`));
  const later = recordOf('2025-04-01', [...secondHalf(), ...plain, ...closedTested]);
  const result = await updateLearning(NEW, later);
  assert.deepEqual(checkLearning(result, later), []);
  assert.match(section(result, 2), /carries no test file/);
  const same = await updateLearning(NEW, recordOf('2025-04-01', secondHalf()));
  assert.doesNotMatch(section(same, 2), /carries no test file/);
});

test('a newer sentence on another subject never reaches the judge, so it cannot retire a lesson', async () => {
  const before = withWords('2025-02-01', [rule(300, at(1, 8), 'Please always add a changelog entry to every change.')]);
  const after = withWords('2025-03-01', [rule(300, at(1, 8), 'Please always add a changelog entry to every change.'), rule(302, at(2, 20), 'Please always run the formatter before review.')]);
  const pairs = [];
  const result = await updateLearning(writeLearning(before), after, { judge: async (pair) => { pairs.push(pair); return true; } });
  assert.deepEqual(pairs, []);
  assert.doesNotMatch(result, /Retired lessons/);
});
