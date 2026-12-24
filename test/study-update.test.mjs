import { test } from 'node:test';
import assert from 'node:assert/strict';
import nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkLearning, loadRecord, updateLearning, writeLearning } from '../lib/study-learning.mjs';
import { run as studyRun } from '../lib/commands/study.mjs';
import { main } from '../bin/osstrich.mjs';
import { OsstrichError } from '../lib/errors.mjs';
import { createSink } from './helpers/fake-io.mjs';
import { REPO } from './helpers/study-project.mjs';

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
const rejected = (n, when) => pull(n, when, { events: [decided('closed', when)], pull: { merged: false, mergedAt: null, size: null, files: null, reviews: [], reviewComments: [] } });
const say = (id, when, body) => ({ id, author: member, at: when, body });
const recordOf = (until, items) => ({
  manifest: { repo: REPO, until: `${until}T00:00:00Z`, complete: true },
  items: new Map(items.map((item) => [`${item.repo}/${item.kind}-${item.number}`, item])),
  direction: { milestones: [], releases: [], boards: [], discussions: [] },
  pages: [],
});

// The recorded history, in two halves. First half: three issues a member took up and three merged pull requests.
const firstHalf = () => [issue(1, at(1, 5)), issue(2, at(1, 6)), issue(3, at(1, 7)), pull(11, at(1, 10)), pull(12, at(1, 11)), pull(13, at(1, 12))];
// Second half: one more issue (strengthens), three pull requests a member closed unmerged (a new lesson), three
// newer merges that carry a test file (the cases now show the other habit, with no member saying so), and a later
// member answer on pull request 13 that turns against the lesson about plain titles.
const tested = (n, when) => pull(n, when, { pull: { ...pull(n, when).pull, files: ['lib/a.js', 'test/a.test.js'] } });
const secondHalf = () => {
  const items = firstHalf();
  items[5] = pull(13, at(1, 12), { comments: [say(130, at(2, 12), 'We now want a type prefix on every title, please.')] });
  return [...items, issue(4, at(2, 3)), rejected(21, at(2, 5)), rejected(22, at(2, 6)), rejected(23, at(2, 7)), tested(14, at(2, 8)), tested(15, at(2, 9)), tested(16, at(2, 10))];
};
const FIRST = recordOf('2025-02-01', firstHalf());
const SECOND = recordOf('2025-03-01', secondHalf());
const section = (text, n) => new RegExp(String.raw`## ${n}\. [^\n]*\n(?<body>[^]*?)(?=\n## |$)`).exec(text).groups.body;

const OUR_ITEM = base('pull', 51, at(2, 9), { author: member, state: 'open', pull: { merged: false, mergedAt: null, size: null, files: null, reviews: [], reviewComments: [] }, comments: [{ id: 510, author: member, at: at(2, 20), body: 'Thanks, please split this up.' }] });
const WITH_OURS = recordOf('2025-03-01', [...secondHalf(), OUR_ITEM]);
const OLD = writeLearning(FIRST);
const NEW = updateLearning(OLD, SECOND);

test('the first half gives the habits the second half then changes', () => {
  assert.deepEqual(checkLearning(OLD, FIRST), []);
  assert.match(section(OLD, 1), /Issues are taken up mostly when a member labels it: 3 of 3 taken issues/);
  assert.match(section(OLD, 2), /A merged pull request comes with no test file: 3 of 3 merged\./);
  assert.match(section(OLD, 6), /Merged titles are plain sentences with no type prefix: 3 of 3 merged\./);
  assert.match(section(OLD, 3), /No evidence/);
});

test('the second half adds a lesson, strengthens one, and retires one on newer cases and one on a newer member statement', () => {
  assert.deepEqual(checkLearning(NEW, SECOND), []);
  assert.match(section(NEW, 3), /A pull request a member closes unmerged is closed with no word from a member: 3 of 3 closed\./);
  assert.match(section(NEW, 1), /4 taken issues[^]*case: .*issues\/4/);
  assert.match(section(NEW, 1), /used: 1/);
  // newer cases show the other habit: the old claim is retired with the newest case that ended it, and no member said "no longer"
  assert.match(section(NEW, 2), /A merged pull request carries a test file: 3 of 6 merged\.\n {2}confidence: seen\n {2}claim: fix-tests:with/);
  assert.doesNotMatch(section(NEW, 2), /comes with no test file/);
  const { retired } = /## Retired lessons\n(?<retired>[^]*)$/.exec(NEW).groups;
  assert.match(retired, /- A merged pull request comes with no test file: 3 of 3 merged\.\n {2}retired: 2025-03-01\n {2}claim: fix-tests:without\n {2}case: https:\/\/github\.com\/acme\/widgets\/pull\/16\n/);
  assert.doesNotMatch(retired.split('- Merged titles', 1)[0], /no longer|any ?more|quote:/i);
  // a newer member statement that touches a lesson ends it, with the words that ended it
  assert.match(section(NEW, 6), /No evidence/);
  assert.match(retired, /- Merged titles are plain sentences with no type prefix: 3 of 3 merged\.\n {2}retired: 2025-03-01\n {2}claim: title-style:plain\n {2}source: https:\/\/github\.com\/acme\/widgets\/pull\/13 comment 130\n {2}quote: "We now want a type prefix on every title, please\."/);
  assert.doesNotMatch(NEW, /A member states an expectation \(on pull request 13\)/);
});

test('a second run with the same record changes nothing, and so does a run on the file it wrote', () => {
  assert.equal(updateLearning(NEW, SECOND), NEW);
  assert.equal(updateLearning(NEW, SECOND, { ours: [{ repo: REPO, number: 99 }] }), NEW);
  assert.equal(updateLearning(OLD, FIRST), OLD);
  // the retired lesson stays retired when the next record still holds its three cases
  const later = recordOf('2025-04-01', [...secondHalf(), issue(5, at(3, 20))]);
  const third = updateLearning(NEW, later);
  assert.deepEqual(checkLearning(third, later), []);
  assert.doesNotMatch(section(third, 6), /plain sentences/);
  assert.match(third, /## Retired lessons\n[^]*- A merged pull request comes with no test file/);
  assert.match(section(third, 1), /used: 2/);
  assert.doesNotMatch(section(third, 2), /no test file/);
});

test('an answer to one of our own items reaches the file, marked as ours', () => {
  const withOurs = WITH_OURS;
  const plain = updateLearning(OLD, withOurs);
  assert.match(plain, /A member sets a limit on size \(on pull request 51\): Thanks, please split this up\./);
  assert.doesNotMatch(plain, /ours: yes/);
  const marked = updateLearning(OLD, withOurs, { ours: [{ repo: REPO, number: 51 }] });
  assert.deepEqual(checkLearning(marked, withOurs), []);
  assert.match(marked, /- A member sets a limit on size \(on our pull request 51\): Thanks, please split this up\.\n {2}confidence: stated\n {2}newest: 2025-02-20\n {2}ours: yes\n/);
  assert.equal(updateLearning(marked, withOurs, { ours: [{ repo: REPO, number: 51 }] }), marked);
  // a statement that touches no lesson stays an active lesson
  const quiet = recordOf('2025-03-01', [...secondHalf(), { ...OUR_ITEM, comments: [say(511, at(2, 21), 'We do not want that label, please drop it.')] }]);
  assert.match(updateLearning(OLD, quiet), /^- A member states an expectation \(on pull request 51\): We do not want that label, please drop it\.$/m);
});

test('a full file drops its least used and oldest lessons first and still passes the check', () => {
  const crowd = base('issue', 60, at(1, 1), { comments: Array.from({ length: 90 }, (_, i) => say(i + 1, at(1, 1 + i), `Please keep thought ${i + 1} short.`)) });
  const empty = recordOf('2025-01-01', []);
  const lines = Array.from({ length: 85 }, (_, i) => {
    const n = i + 1;
    return [`- A member states an expectation (on issue 60): Please keep thought ${n} short.`, '  confidence: stated', `  newest: ${at(1, n).slice(0, 10)}`, ...(n <= 2 ? ['  used: 5'] : []), `  source: https://github.com/${REPO}/issues/60 comment ${n}`, `  quote: "Please keep thought ${n} short."`].join('\n');
  });
  const old = writeLearning(empty).replace(/- No evidence[^\n]*\n(?=\n## 2\.)/, () => `${lines.join('\n')}\n`);
  assert.ok(old.split('\n').length > 400);
  const record = recordOf('2025-06-01', [crowd]);
  const result = updateLearning(old, record);
  assert.ok(result.split('\n').length - 1 <= 400);
  assert.deepEqual(checkLearning(result, record), []);
  assert.match(result, /thought 1 short\./);
  assert.match(result, /thought 2 short\./);
  assert.doesNotMatch(result, /thought 3 short\.\n/);
  assert.match(result, /thought 90 short\./);
});

test('it refuses, and names the gaps, when the record lacks a source the file cites', () => {
  const without = recordOf('2025-03-01', secondHalf().filter((item) => item.number !== 2));
  assert.throws(() => updateLearning(OLD, without), (error) => error instanceof OsstrichError && /lacks what the file cites: .*issues\/2/.test(error.message) && /--cited/.test(error.hint));
  const sourceless = recordOf('2025-04-01', secondHalf().filter((item) => item.number !== 13));
  assert.throws(() => updateLearning(NEW, sourceless), /pull\/13 comment 130/);
  assert.throws(() => updateLearning(OLD, recordOf('2025-03-01', [])), /issues\/1/);
});

test('a quote with no source in the old file is ignored', () => {
  const odd = OLD.replace('  confidence: seen\n  claim: pick-route:labeled\n  newest: 2025-01-07', () => '  confidence: seen\n  quote: "orphan"\n  claim: pick-route:labeled\n  newest: 2025-01-07');
  assert.notEqual(odd, OLD);
  assert.equal(updateLearning(odd, SECOND), NEW);
  const unquoted = NEW.replace('quote: "We now want a type prefix on every title, please."', () => 'quote: nonsense');
  const later = recordOf('2025-04-01', secondHalf());
  assert.match(updateLearning(unquoted, later), /^ {2}quote: ""$/m);
});

test('it refuses a file of another project, a file with no form, and a record older than the file', () => {
  const other = { ...SECOND, manifest: { ...SECOND.manifest, repo: 'acme/other' } };
  assert.throws(() => updateLearning(OLD, other), /not a learning file of acme\/other/);
  assert.throws(() => updateLearning(OLD.replace('form: full', 'form: odd'), SECOND), /not a learning file/);
  assert.throws(() => updateLearning(OLD.replace(/^day: .*\n/m, ''), SECOND), /not a learning file/);
  assert.throws(() => updateLearning(NEW, FIRST), /older than the file of 2025-03-01/);
});

test('the check refuses a retired lesson without the words that ended it', () => {
  const quoted = 'quote: "We now want a type prefix on every title, please."';
  assert.match(checkLearning(NEW.replace(quoted, 'quote: "We mind"'), SECOND).join('\n'), /retired, .*not a quote by a member, word for word/);
  assert.match(checkLearning(NEW.replace(quoted, 'quote: nonsense'), SECOND).join('\n'), /word for word/);
  assert.match(checkLearning(NEW.replace(/ {2}quote: .*\n/, ''), SECOND).join('\n'), /word for word/);
  assert.match(checkLearning(NEW.replace(/ {2}source: .*pull\/13 comment 130\n/, ''), SECOND).join('\n'), /the case that ended it is not in the record/);
  // a lesson ended by newer cases names a case in which a member decided
  const undecided = structuredClone(SECOND);
  undecided.items.get(`${REPO}/pull-16`).events = [];
  assert.match(checkLearning(NEW, undecided).join('\n'), /retired, .*no member decided in it/);
  assert.match(checkLearning(NEW.replace('claim: fix-tests:without\n  case: https://github.com/acme/widgets/pull/16', 'claim: fix-tests:without\n  case: https://github.com/acme/widgets/pull/99'), SECOND).join('\n'), /not in the record, or no member decided/);
  assert.match(checkLearning(NEW.replace('comment 130', 'comment 999'), SECOND).join('\n'), /the case that ended it is not in the record/);
  assert.match(checkLearning(NEW.replace('retired: 2025-03-01', 'retired: 2025-04-01'), SECOND).join('\n'), /the day it was retired/);
  const noMember = structuredClone(SECOND);
  noMember.items.get(`${REPO}/pull-13`).comments[0].author.member = false;
  assert.match(checkLearning(NEW, noMember).join('\n'), /retired, .*word for word/);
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

test('osstrich study update with no ours file, and a refused record, exit as described', async () => {
  const { cwd, deps } = setup();
  assert.equal(await studyRun(['update', 'old.md', '--from', '.', '--out', 'new.md'], deps), 0);
  assert.deepEqual(checkLearning(nodeFs.readFileSync(path.join(cwd, 'new.md'), 'utf8'), WITH_OURS), []);
  nodeFs.rmSync(path.join(cwd, 'items/issue-2.json'));
  assert.equal(await main(['study', 'update', 'old.md', '--from', '.', '--out', 'x.md'], deps), 2);
  assert.match(deps.stderr.text, /lacks what the file cites/);
});

test('update, write and check refuse the wrong arguments with the usage', async () => {
  for (const argv of [['update'], ['update', 'old.md', '--from', '.'], ['update', '--from', '.', '--out', 'x'], ['update', 'old.md', '--from', '.', '--out', 'x', '--issues-only'], ['update', 'old.md', 'more.md', '--from', '.', '--out', 'x'], ['write', '--from', '.', '--out', 'x', '--ours', 'ours.txt'], ['check', 'old.md', '--from', '.', '--ours', 'ours.txt']]) {
    const { deps } = setup();
    assert.equal(await studyRun(argv, deps), 2, argv.join(' '));
    assert.match(deps.stderr.text, /osstrich study update <file> --from <folder>/);
  }
});
