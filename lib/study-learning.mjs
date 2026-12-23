/**
 * lib/study-learning.mjs — `osstrich study write` and `osstrich study check`:
 * turns a collected decision record into a learning file whose every lesson
 * has a source, and checks such a file against the record. Both are code,
 * never a model. Read only: they write nothing but the path the caller names.
 *
 * A lesson is one short sentence with a confidence:
 *   stated — a member said it; the quote is in the record word for word;
 *   seen   — at least 3 different cases where a member decided.
 * Someone who is no member makes no lesson. Counter-examples sit beside it.
 * A section the record cannot answer says so.
 */
import path from 'node:path';
import { OsstrichError } from './errors.mjs';

export const MAX_LINES = 400;
export const MAX_FIRST_LINES = 40;
const MAX_SENTENCE = 200;
const MAX_QUOTE = 120;
const MIN_CASES = 3;
const LISTED_CASES = 6;
const LISTED_COUNTERS = 3;
const LISTED_STATED = 3;
const DIRECTION_MONTHS = 6;

const TITLES = {
  full: ['What they pick', 'How they fix', 'What they reject, and the reason given', 'Where the product is going', 'How big a change they accept', 'How they talk, and what they expect that no guide says'],
  'issues-only': ['What they pick', 'Which outside issues they accept', 'What they reject, and the reason given', 'Where the product is going', 'How big an outside issue they accept', 'How they talk, and what they expect that no guide says'],
};
const DECIDES = new Set(['closed', 'merged', 'assigned', 'labeled', 'milestoned']);
const REVIEW_DECIDES = new Set(['approved', 'changes_requested']);

// ----- the record ----------------------------------------------------------

const itemKey = (repo, kind, number) => `${repo}/${kind}-${number}`;
const isMember = (author) => author?.member === true;
const isDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value);
const day10 = (value) => value.slice(0, 10);

export const itemUrl = (item) => `https://github.com/${item.repo}/${item.kind === 'pull' ? 'pull' : 'issues'}/${item.number}`;

const names = (fs, dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);
const jsonNames = (fs, dir) => names(fs, dir).filter((name) => name.endsWith('.json'));

/**
Reads the folder `study collect` wrote. Throws when it is missing, unfinished or holds no day.
*/
export function loadRecord(fs, dir) {
  const read = (...parts) => JSON.parse(fs.readFileSync(path.join(dir, ...parts), 'utf8'));
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) {
    throw new OsstrichError('STATE', `${dir} holds no collected record`, { hint: 'run osstrich study collect first' });
  }
  const manifest = read('manifest.json');
  if (manifest.complete !== true || manifest.until === null) {
    throw new OsstrichError('STATE', `${dir} holds a record that is unfinished or has no day`, { hint: 'collect again with --until <date>' });
  }
  const items = new Map();
  const addFrom = (...parts) => {
    for (const name of jsonNames(fs, path.join(dir, ...parts))) {
      const item = read(...parts, name);
      items.set(itemKey(item.repo, item.kind, item.number), item);
    }
  };
  addFrom('items');
  for (const name of names(fs, path.join(dir, 'cited'))) {addFrom('cited', name);}
  const pages = jsonNames(fs, path.join(dir, 'pages')).map((name) => read('pages', name));
  return { manifest, items, direction: read('direction.json'), pages };
}

function itemByUrl(record, address) {
  const found = /^https:\/\/github\.com\/(?<repo>[\w.-]+\/[\w.-]+)\/(?<type>issues|pull)\/(?<number>\d+)$/.exec(address);
  if (!found) {return null;}
  const { repo, type, number } = found.groups;
  return record.items.get(itemKey(repo, type === 'pull' ? 'pull' : 'issue', number)) ?? null;
}

function hasDecision(item) {
  return item.events.some((e) => e.by.member === true && DECIDES.has(e.type))
    || Boolean(item.pull?.reviews.some((r) => isMember(r.author) && REVIEW_DECIDES.has(r.state)));
}

/**
The newest moment the record shows for an item.
*/
function itemTime(item) {
  const times = [item.createdAt, ...item.events.map((e) => e.at), ...item.comments.map((c) => c.at), ...(item.pull?.reviews.map((r) => r.at) ?? []), ...(item.pull?.reviewComments.map((c) => c.at) ?? []), item.pull?.mergedAt];
  return times.filter((time) => isDate(time)).sort().at(-1);
}

/**
A source line to what it points at: the author, when, and the text. null when the record holds none.
*/
function resolveSource(record, spec) {
  const found = /^(?:(?<url>https:\/\/\S+) (?<part>body|comment \d+|review \d+|reviewComment \d+)|(?<kind>release|discussion|page) (?<arg>\S+))$/.exec(spec);
  if (!found) {return null;}
  const { url, part, kind, arg } = found.groups;
  if (url) {
    const item = itemByUrl(record, url);
    if (!item) {return null;}
    const [name, id] = part.split(' ', 2);
    const rows = { comment: item.comments, review: item.pull?.reviews, reviewComment: item.pull?.reviewComments };
    const row = name === 'body' ? { author: item.author, at: item.createdAt, body: item.body } : rows[name]?.find((r) => String(r.id) === id);
    return row ? { author: row.author, at: row.at, body: row.body } : null;
  }
  if (kind === 'release') {
    const row = record.direction.releases.find((r) => r.tag === arg);
    return row ? { author: row.author, at: row.publishedAt, body: row.body } : null;
  }
  if (kind === 'discussion') {
    const row = record.direction.discussions.find((d) => String(d.number) === arg);
    return row ? { author: row.author, at: row.createdAt, body: row.body } : null;
  }
  const page = record.pages.find((p) => p.address === arg);
  return page ? { author: { login: page.author, member: page.authorOnTeam }, at: page.date, body: page.text } : null;
}

// ----- measures: numbers a lesson states, recomputed from its cases ------------

const words = (text) => text.split(/\s+/).filter(Boolean).length;
const span = (numbers) => `${Math.min(...numbers)}-${Math.max(...numbers)}`;

const MEASURES = {
  size: (items) => (items.every((i) => i.pull?.size)
    ? `lines ${span(items.map((i) => i.pull.size.additions + i.pull.size.deletions))}; files ${span(items.map((i) => i.pull.size.changedFiles))}`
    : null),
  issueWords: (items) => (items.every((i) => i.body !== null) ? `words ${span(items.map((i) => words(i.body)))}` : null),
  titleWords: (items) => `words ${span(items.map((i) => words(i.title)))}`,
};

// ----- the writer ----------------------------------------------------------

const byNewest = (a, b) => itemTime(b).localeCompare(itemTime(a));
const first = (text) => text.split(/(?<=[.!?])\s|\n/, 1)[0].trim().slice(0, MAX_QUOTE).trim();

function inWindow(at, dayText) {
  const start = new Date(`${dayText}T00:00:00Z`);
  start.setUTCMonth(start.getUTCMonth() - DIRECTION_MONTHS);
  return isDate(at) && day10(at) >= start.toISOString().slice(0, 10) && day10(at) <= dayText;
}

/**
Quotes members wrote, each with the section it answers.
*/
function statedRows(record, form, dayText) {
  const rows = [];
  const add = (section, spec, row, label) => {
    const quote = typeof row.body === 'string' ? first(row.body) : '';
    if (quote !== '' && isMember(row.author) && isDate(row.at)) {rows.push({ section, spec, at: row.at, quote, label });}
  };
  for (const item of record.items.values()) {
    const where = `${item.kind === 'pull' ? 'pull request' : 'issue'} ${item.number}`;
    const url = itemUrl(item);
    const isRejected = item.kind === 'pull' && item.state === 'closed' && !item.pull.merged;
    for (const c of item.comments) {add(item.kind === 'issue' ? 1 : (isRejected ? 3 : 6), `${url} comment ${c.id}`, c, `on ${where}`);}
    if (form === 'issues-only' || item.kind !== 'pull') {
      continue;
    }
    for (const r of item.pull.reviews) {add({ approved: 2, changes_requested: 3 }[r.state] ?? 6, `${url} review ${r.id}`, r, `in a review of ${where}`);}
    for (const c of item.pull.reviewComments) {add(isRejected ? 3 : (item.pull.merged ? 2 : 6), `${url} reviewComment ${c.id}`, c, `in a review of ${where}`);}
  }
  for (const r of record.direction.releases) {add(4, `release ${r.tag}`, { author: r.author, at: r.publishedAt, body: r.body }, `in release ${r.tag}`);}
  for (const d of record.direction.discussions) {add(4, `discussion ${d.number}`, { author: d.author, at: d.createdAt, body: d.body }, `in discussion ${d.number}`);}
  for (const p of record.pages) {add(4, `page ${p.address}`, { author: { member: p.authorOnTeam }, at: p.date, body: p.text }, 'on a project page');}
  return rows.filter((row) => row.section !== 4 || inWindow(row.at, dayText));
}

function seenLesson(section, sentence, pool, counterPool, measure) {
  if (pool.length < MIN_CASES) {return null;}
  const cases = pool.toSorted(byNewest).slice(0, LISTED_CASES);
  const range = measure === null ? null : MEASURES[measure](cases);
  return { section, sentence, confidence: 'seen', cases, counters: counterPool.toSorted(byNewest).slice(0, LISTED_COUNTERS), measure, range, sources: [] };
}

const wasTaken = (item) => item.events.some((e) => e.by.member === true && (e.type === 'assigned' || e.type === 'labeled' || (e.type === 'closed' && e.reason === 'completed')));

const outside = (list) => list.filter((i) => !isMember(i.author));

function seenLessons(items, form) {
  const issues = items.filter((i) => i.kind === 'issue');
  const pulls = items.filter((i) => i.kind === 'pull');
  const merged = pulls.filter((p) => p.pull.merged && hasDecision(p));
  const takenOutside = outside(issues).filter((i) => wasTaken(i));
  const found = [
    seenLesson(1, 'Issues a member labels, assigns or closes as done are the ones taken up.', issues.filter((i) => wasTaken(i)), issues.filter((i) => !hasDecision(i) && i.state === 'open'), null),
    seenLesson(3, 'Pull requests a member closes without merging are the ones rejected.', pulls.filter((p) => p.state === 'closed' && !p.pull.merged && p.events.some((e) => e.type === 'closed' && e.by.member === true)), pulls.filter((p) => p.state === 'closed' && !p.pull.merged && p.events.every((e) => !(e.type === 'closed' && e.by.member === true))), null),
    seenLesson(6, 'A merged pull request has a short title.', merged, [], 'titleWords'),
  ];
  if (form === 'full') {
    found.push(
      seenLesson(2, 'A merged fix changes a test file too.', merged.filter((p) => p.pull.files?.some((f) => /test|spec/i.test(f))), merged.filter((p) => !p.pull.files?.some((f) => /test|spec/i.test(f))), null),
      seenLesson(5, 'Merged outside work is small.', outside(merged).filter((p) => p.pull.size !== null), outside(pulls).filter((p) => p.state === 'closed' && !p.pull.merged && p.pull.size !== null), 'size'),
    );
  } else {
    found.push(
      seenLesson(2, 'An outside issue is accepted once a member labels, assigns or closes it as done.', takenOutside, outside(issues).filter((i) => i.events.some((e) => e.by.member === true && e.type === 'closed' && e.reason === 'not_planned')), null),
      seenLesson(5, 'An accepted outside issue is short.', takenOutside.filter((i) => i.body !== null), [], 'issueWords'),
    );
  }
  return found.filter(Boolean);
}

function newestOf(record, lesson) {
  const dates = [...lesson.cases.map((c) => itemTime(c)), ...lesson.sources.map((s) => s.at)];
  return day10(dates.sort().at(-1));
}

function renderLesson(lesson, record) {
  const lines = [`- ${lesson.sentence}`, `  confidence: ${lesson.confidence}`, `  newest: ${newestOf(record, lesson)}`];
  if (lesson.measure) {lines.push(`  measure: ${lesson.measure}`, `  range: ${lesson.range}`);}
  for (const c of lesson.cases) {lines.push(`  case: ${itemUrl(c)}`);}
  for (const s of lesson.sources) {lines.push(`  source: ${s.spec}`, `  quote: ${JSON.stringify(s.quote)}`);}
  for (const c of lesson.counters) {lines.push(`  counter: ${itemUrl(c)}`);}
  return lines;
}

/**
The learning file for a record: one lesson per line group, six sections, a block to read first.
*/
export function writeLearning(record, { issuesOnly = false } = {}) {
  const form = issuesOnly ? 'issues-only' : 'full';
  const dayText = day10(record.manifest.until);
  const items = record.items.values().filter((item) => item.repo === record.manifest.repo).toArray();
  const lessons = seenLessons(items, form);
  const rows = statedRows(record, form, dayText).sort((a, b) => b.at.localeCompare(a.at));
  for (let section = 1; section <= TITLES[form].length; section += 1) {
    for (const row of rows.filter((r) => r.section === section).slice(0, LISTED_STATED)) {
      lessons.push({ section, sentence: `A member wrote ${row.label}: ${row.quote}`, confidence: 'stated', cases: [], counters: [], measure: null, range: null, sources: [{ spec: row.spec, quote: row.quote, at: row.at }] });
    }
  }
  const body = [];
  const summary = [];
  for (const [index, title] of TITLES[form].entries()) {
    const mine = lessons.filter((l) => l.section === index + 1);
    body.push('', `## ${index + 1}. ${title}`);
    if (mine.length === 0) {body.push(`- No evidence: the record as of ${dayText} holds no member's words and no 3 cases for this section.`);}
    for (const lesson of mine) {body.push(...renderLesson(lesson, record));}
    summary.push(`${index + 1}. ${title}: ${mine.length === 0 ? 'no evidence' : `${mine.length} lesson${mine.length === 1 ? '' : 's'}`}.`);
  }
  const newest = lessons.map((l) => newestOf(record, l)).sort().at(-1) ?? 'none';
  const head = [
    '# Learning file', '', `project: ${record.manifest.repo}`, `day: ${dayText}`, `form: ${form}`, '',
    '## Read first',
    `This file is valid for ${record.manifest.repo} as of ${dayText}. Newest evidence: ${newest}.`,
    'Every lesson is one sentence with a confidence, its sources and the date of the newest.',
    'stated: a member said it, and the quote is in the record word for word.',
    `seen: at least ${MIN_CASES} different cases where a member decided.`,
    "An opinion from someone who is no member is no lesson.",
    'A section the record cannot answer says so.',
    ...summary,
  ];
  return `${[...head, ...body].join('\n')}\n`;
}

// ----- the checker ---------------------------------------------------------

function parse(text) {
  const head = {};
  const blocks = [];
  let block = null;
  let lesson = null;
  for (const line of text.split('\n')) {
    const heading = /^## (?<title>.+)$/.exec(line);
    const field = /^(?<key>project|day|form): (?<value>.+)$/.exec(line);
    const detail = /^ {2}(?<key>\w+): (?<value>.+)$/.exec(line);
    if (heading) {
      block = { title: heading.groups.title, lines: [], lessons: [], none: false };
      blocks.push(block);
      lesson = null;
    } else if (block === null && field) {
      head[field.groups.key] = field.groups.value;
    } else if (block !== null) {
      block.lines.push(line);
      if (line.startsWith('- No evidence: ')) {block.none = true;}
      else if (line.startsWith('- ')) {
        lesson = { sentence: line.slice(2), fields: [] };
        block.lessons.push(lesson);
      } else if (detail && lesson) {lesson.fields.push([detail.groups.key, detail.groups.value]);}
    }
  }
  return { head, blocks };
}

function parseQuote(value) {
  try {
    const quote = JSON.parse(value);
    return typeof quote === 'string' ? quote : null;
  } catch {
    return null;
  }
}

function checkLesson(lesson, section, record, dayText) {
  const problems = [];
  const fields = (key) => lesson.fields.filter(([k]) => k === key).map(([, v]) => v);
  const [confidence] = fields('confidence');
  if (lesson.sentence.length > MAX_SENTENCE) {problems.push(`the sentence is longer than ${MAX_SENTENCE} characters`);}
  if (confidence !== 'stated' && confidence !== 'seen') {problems.push('the confidence is neither stated nor seen');}

  // sources: each `source:` line, with the `quote:` line that follows it
  const sources = [];
  for (const [key, value] of lesson.fields) {
    if (key === 'source') {sources.push({ spec: value, quote: null });}
    else if (key === 'quote') {
      if (sources.length === 0) {problems.push('a quote has no source');}
      else {sources.at(-1).quote = parseQuote(value) ?? `\u{0}${value}`;}
    }
  }
  const dates = [];
  const members = [];
  for (const source of sources) {
    const found = resolveSource(record, source.spec);
    if (found === null) {
      problems.push(`the source is not in the record: ${source.spec}`);
      continue;
    }
    if (isDate(found.at)) {dates.push(found.at);}
    if (source.quote === null) {continue;}
    if (source.quote.startsWith('\u{0}') || typeof found.body !== 'string' || !found.body.includes(source.quote)) {
      problems.push(`the quote is not in the record word for word: ${source.spec}`);
    } else if (isMember(found.author)) {
      members.push(found);
    } else {
      problems.push(`the quote is by someone the record does not mark as a member: ${source.spec}`);
    }
  }
  if (confidence === 'stated' && members.length === 0) {problems.push('a stated lesson needs a quote by a member');}
  if (section === 4 && members.every((found) => !inWindow(found.at, dayText))) {
    problems.push(`a lesson in section 4 needs a member's words from the ${DIRECTION_MONTHS} months before ${dayText}`);
  }

  // cases and counters: each link exists in the record
  const cases = [];
  for (const [key, address] of [...fields('case').map((v) => ['case', v]), ...fields('counter').map((v) => ['counter', v])]) {
    const item = itemByUrl(record, address);
    if (item === null) {problems.push(`the link is not in the record: ${address}`);}
    else if (key === 'case') {cases.push(item);}
  }
  const distinct = new Set(cases.map((item) => itemUrl(item)));
  if (confidence === 'seen') {
    if (distinct.size < MIN_CASES) {problems.push(`a seen lesson needs ${MIN_CASES} different cases, this one has ${distinct.size}`);}
    for (const item of cases) {
      if (!hasDecision(item)) {problems.push(`no member decided in the case: ${itemUrl(item)}`);}
    }
  }
  const [newest] = fields('newest');
  dates.push(...cases.map((item) => itemTime(item)));
  if (dates.length === 0) {problems.push('the lesson has no source');}
  else if (newest !== day10(dates.sort().at(-1))) {problems.push(`the newest date is ${newest ?? 'missing'}, the record's newest is ${day10(dates.sort().at(-1))}`);}

  const [measure] = fields('measure');
  if (measure !== undefined) {
    const [range] = fields('range');
    if (!Object.hasOwn(MEASURES, measure) || MEASURES[measure](cases) !== range) {problems.push(`the numbers do not match the cases: ${range ?? 'missing'}`);}
  }
  return problems;
}

/**
Checks a learning file against its record. Returns one line per fault; none is a pass.
*/
export function checkLearning(text, record) {
  const problems = [];
  const lineCount = text.replace(/\n$/, '').split('\n').length;
  if (lineCount > MAX_LINES) {problems.push(`the file has ${lineCount} lines, the most is ${MAX_LINES}`);}
  const { head, blocks } = parse(text);
  const dayText = day10(record.manifest.until);
  if (head.project !== record.manifest.repo) {problems.push(`the project is ${head.project ?? 'missing'}, the record is of ${record.manifest.repo}`);}
  if (head.day !== dayText) {problems.push(`the day is ${head.day ?? 'missing'}, the record is as of ${dayText}`);}
  const titles = TITLES[head.form];
  if (titles === undefined) {
    problems.push(`the form is ${head.form ?? 'missing'}, it is full or issues-only`);
    return problems;
  }
  const [intro, ...sections] = blocks;
  const firstLines = (intro?.title === 'Read first' ? intro.lines : []).join('\n').trimEnd().split('\n');
  if (intro?.title !== 'Read first') {problems.push('the block to read first is missing');}
  else if (firstLines.length > MAX_FIRST_LINES) {problems.push(`the block to read first has ${firstLines.length} lines, the most is ${MAX_FIRST_LINES}`);}
  const wanted = titles.map((title, index) => `${index + 1}. ${title}`);
  if (sections.map((s) => s.title).join('|') !== wanted.join('|')) {problems.push(`the sections are not the six of the ${head.form} form, in order`);}
  for (const [index, block] of sections.entries()) {
    if (block.lessons.length === 0 && !block.none) {problems.push(`section ${index + 1} has no lesson and does not say the record has no evidence`);}
    if (block.lessons.length > 0 && block.none) {problems.push(`section ${index + 1} has lessons and also says it has no evidence`);}
    for (const lesson of block.lessons) {
      for (const problem of checkLesson(lesson, index + 1, record, dayText)) {problems.push(`section ${index + 1}, "${lesson.sentence.slice(0, 60)}": ${problem}`);}
    }
  }
  return problems;
}
