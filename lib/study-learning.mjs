/**
 * lib/study-learning.mjs — `osstrich study write` and `osstrich study check`:
 * turns a collected decision record into a learning file whose every lesson
 * has a source, and checks such a file against the record. Both are code,
 * never a model. Read only: they write nothing but the path the caller names.
 *
 * A lesson is one short claim about how this team decides, with a confidence:
 *   stated — a member said it; the quote is a whole sentence of the record;
 *   seen   — at least 3 different cases where a member decided, with a claim
 *            key that names the habit the cases show.
 * Someone who is no member makes no lesson. Counter-examples sit beside it.
 * A section the record cannot answer says so.
 */
import path from 'node:path';
import { OsstrichError } from './errors.mjs';

export const MAX_LINES = 400;
export const MAX_FIRST_LINES = 40;
const MAX_SENTENCE = 200;
const MAX_QUOTE = 100;
const MIN_QUOTE_WORDS = 5;
const MIN_LEAD_WORDS = 3;
const MIN_CASES = 3;
const LISTED_CASES = 6;
const LISTED_COUNTERS = 3;
const LISTED_STATED = 3;
const DIRECTION_MONTHS = 6;
// A trait separates two groups only when its rate in one differs from its rate in the other by at least this many points.
const MIN_GAP = 20;

const TITLES = {
  full: ['What they pick', 'How they fix', 'What they reject, and the reason given', 'Where the product is going', 'How big a change they accept', 'How they talk, and what they expect that no guide says'],
  'issues-only': ['What they pick', 'Which outside issues they accept', 'What they reject, and the reason given', 'Where the product is going', 'How big an outside issue they accept', 'How they talk, and what they expect that no guide says'],
};
const RETIRED = 'Retired lessons';
const LISTED_RETIRED = 10;
const DECIDES = new Set(['closed', 'merged', 'assigned', 'labeled', 'milestoned']);
const REVIEW_DECIDES = new Set(['approved', 'changes_requested']);

// ----- the record ----------------------------------------------------------

const itemKey = (repo, kind, number) => `${repo}/${kind}-${number}`;
const isMember = (author) => author?.member === true;
// A release is published by the project itself, whether a member or its release bot pressed the button.
const ownRelease = (author) => ({ ...author, member: true });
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
    return row ? { author: ownRelease(row.author), at: row.publishedAt, body: row.body } : null;
  }
  if (kind === 'discussion') {
    const row = record.direction.discussions.find((d) => String(d.number) === arg);
    return row ? { author: row.author, at: row.createdAt, body: row.body } : null;
  }
  const page = record.pages.find((p) => p.address === arg);
  return page ? { author: { login: page.author, member: page.authorOnTeam !== false }, at: page.date, body: page.text } : null;
}

// ----- measures: numbers a lesson states, recomputed from its cases ------------

const words = (text) => text.split(/\s+/).filter(Boolean).length;
const span = (numbers) => `${Math.min(...numbers)}-${Math.max(...numbers)}`;

const BAND = 0.8;
const HOLD_MIN = 20;
const FEW_REJECTED = 40;
const linesOf = (i) => i.pull.size.additions + i.pull.size.deletions;

/**
The narrowest band that holds 80 percent of a list of merged outside pull requests: the run of pull requests, ordered by
lines, with the least spread in lines (the lowest first on a tie), with the lines and files they span. The share is how
many of the whole list sit inside both spans.
*/
function sizeBand(pool, universe = pool) {
  if (pool.length === 0 || pool.some((i) => !i.pull?.size)) {return null;}
  // with 20 pull requests or more, the band is fitted to the older 70 percent and must hold 8 of 10 of the newest 30 percent
  const byAge = pool.toSorted((a, b) => itemTime(a).localeCompare(itemTime(b)) || a.number - b.number);
  const heldBack = pool.length >= HOLD_MIN ? byAge.slice(Math.ceil(pool.length * 0.7)) : [];
  const fitted = pool.length >= HOLD_MIN ? byAge.slice(0, pool.length - heldBack.length) : pool;
  const ordered = fitted.toSorted((a, b) => linesOf(a) - linesOf(b) || a.number - b.number);
  // the widest band (down to half of the list) that still leaves out a quarter of every sized pull request in the record,
  // so a test can tell a pull request that isInsideBand from one that does not
  for (let count = Math.ceil(fitted.length * BAND); count >= Math.ceil(fitted.length / 2) && count > 0; count--) {
    // every run of this many pull requests, narrowest first (the lowest first on a tie): with heavy-tailed sizes the narrowest
    // run can sit in the dense low end and miss the newer pull requests, so the next narrowest run that holds them is taken
    const starts = Array.from({ length: ordered.length - count + 1 }, (_, at) => at)
      .sort((x, y) => (linesOf(ordered[x + count - 1]) - linesOf(ordered[x])) - (linesOf(ordered[y + count - 1]) - linesOf(ordered[y])) || x - y);
    for (const start of starts) {
      const inside = ordered.slice(start, start + count);
      const lineSpan = [Math.min(...inside.map((i) => linesOf(i))), Math.max(...inside.map((i) => linesOf(i)))];
      const fileSpan = [Math.min(...inside.map((i) => i.pull.size.changedFiles)), Math.max(...inside.map((i) => i.pull.size.changedFiles))];
      const isInsideBand = (i) => linesOf(i) >= lineSpan[0] && linesOf(i) <= lineSpan[1] && i.pull.size.changedFiles >= fileSpan[0] && i.pull.size.changedFiles <= fileSpan[1];
      const left = universe.filter((i) => i.pull?.size && !isInsideBand(i)).length;
      const heldInside = heldBack.filter((i) => isInsideBand(i)).length;
      if (left * 4 >= universe.length && heldInside * 10 >= heldBack.length * 8) {
        const held = pool.filter((i) => isInsideBand(i));
        return { range: `lines ${lineSpan.join('-')}; files ${fileSpan.join('-')}`, share: `${held.length} of ${pool.length}` };
      }
    }
  }
  return null;
}

const MEASURES = {
  size: (_cases, pool, universe) => sizeBand(pool, universe)?.range ?? null,
  issueWords: (items) => (items.every((i) => i.body !== null) ? `words ${span(items.map((i) => words(i.body)))}` : null),
  titleWords: (items) => `words ${span(items.map((i) => words(i.title)))}`,
};

const sizedOutside = (items) => items.filter((p) => p.kind === 'pull' && p.pull.merged && hasDecision(p) && !isMember(p.author) && p.pull.size !== null);

// ----- the writer ----------------------------------------------------------

const byNewest = (a, b) => itemTime(b).localeCompare(itemTime(a));

/**
The whole sentences of a text: split after . ! ? and at line ends. A quote is only ever one of these, never a cut of one.
*/
export const sentencesOf = (text) => text.split(/(?<=[.!?])\s+|\n+/).map((sentence) => sentence.trim()).filter(Boolean);
const isWhole = (body, quote) => typeof body === 'string' && quote !== '' && sentencesOf(body).includes(quote);

function inWindow(at, dayText) {
  const start = new Date(`${dayText}T00:00:00Z`);
  start.setUTCMonth(start.getUTCMonth() - DIRECTION_MONTHS);
  return isDate(at) && day10(at) >= start.toISOString().slice(0, 10) && day10(at) <= dayText;
}

// ----- stated lessons: whole member sentences that answer a section's question ----

// What a member says, by section, tried in this order; the first cue a sentence holds picks its section.
const CUES = [
  [5, /\b(?:smaller|small(?:er)? (?:pr|pull|change|step)s?|split (?:this|it)|too (?:big|large)|one thing at a time|focused)\b/i],
  [3, /\b(?:won'?t|will not|not planned|out of scope|decline|reject|closing this|doesn'?t fit|not (?:something|a goal|in scope)|instead of)\b/i],
  [1, /\b(?:good first issue|help wanted|we(?:'ll| will)? (?:take|accept|welcome|pick)|happy to (?:take|accept|review)|contributions? (?:are )?welcome|priority)\b/i],
  [2, /\b(?:tests?|regression|root cause|reproduc\w*|lgtm|looks good|approved)\b/i],
  [6, /\b(?:please|we prefer|we expect|always|never|convention|style|guideline|template|rebase|squash|changelog)\b/i],
];
const LEADS = {
  1: 'A member says what gets picked up',
  2: 'A member says what a good fix has',
  3: 'A member gives a ground for declining',
  4: 'A member states where the project goes',
  5: 'A member sets a limit on size',
  6: 'A member states an expectation',
};

const isUsable = (sentence) => words(sentence) >= MIN_QUOTE_WORDS && sentence.length <= MAX_QUOTE && !/https?:\/\/|^[/@#`>]/.test(sentence);

// What is never a rule: code, a question, a step of a procedure, or a description of one change.
const SYMBOLS = /[()[\]{}<>=;|\\]/g;
const isCode = (sentence) => (sentence.match(SYMBOLS) ?? []).length >= 3 || /\)\)|\s:\w+\b|\w\/\w+ :|=>|`/.test(sentence);
const isQuestion = (sentence) => /\?["')\]]*$/.test(sentence);
const isProcedure = (sentence) => sentence.endsWith(':') || /\*\*|^(?:to )?reproduce\b/i.test(sentence) || /^to \w+ .*\b(?:open|select|click|choose|press)\b/i.test(sentence) || /^(?:then |first |next )?(?:open|run|click|navigate|go to|type|press|select|install|clone|see|check|try|use|add|set|enter)\b/i.test(sentence) || /\bin the (?:console|terminal|browser)\b/i.test(sentence);
const isOneChange = (sentence) => /\b(?:is|are|was|were|been) now\b|\bnow (?:limited|returns?|uses?|supports?|handles?|works?|shows?)\b|\b(?:this|the) (?:pr|pull request|commit|patch|change) (?:adds?|fix(?:es)?|changes?|removes?|makes?)\b|\b(?:fix(?:es|ed)?|closes|resolves) #\d+/i.test(sentence);

// Section 3 answers "why decline": a reason. Section 4 answers "where it goes": a plan or a direction.
const REASON = /\b(?:won'?t|will not|not planned|(?:is|are|it'?s|as|be) (?:\w+ )?out of scope|decline|reject|closing this|doesn'?t fit|not (?:something|a goal|in scope)|because|too (?:big|large|risky)|breaks?|instead of)\b/i;
const DIRECTION_RULE = /\b(?:we (?:plan|are planning|are going|want|intend)|we (?:will|won'?t)(?: not)? (?:build|add|ship|support|release|deprecate|remove|replace|drop|rewrite|rework|introduce|implement|move|migrate|prioriti[sz]e|work on|land|launch|merge|accept|take)|roadmap|planned for|next (?:release|version|milestone)|upcoming|will be (?:deprecated|removed|replaced|dropped)|deprecat\w+|focus(?:ing)? on|in the works|is going to|are going to)\b/i;
// A project's own words (a release, a discussion by a member, a saved page) also name a theme or area as coming or being worked on.
const OWNED_DIRECTION_RULE = /\b(?:coming (?:soon|next|up)|(?:we(?:'re| are)|team is|team are|is|are) (?:working on|building|investing in|developing|exploring|redesigning|reworking)|under (?:development|construction)|on (?:the|our) (?:roadmap|horizon)|next up|later this (?:year|quarter|month)|this (?:quarter|year)'s focus|(?:will|to) (?:land|arrive|ship) (?:in|next|soon|later)|future (?:release|version)s?)\b/i;
// Section 2 answers "what a good fix has": a demand. Section 5 answers "how big": a limit or a preference on size. Neither is a report of what was run.
const FIX_RULE = /\b(?:should|must|needs?|required?|requires|expect(?:ed|s)?|please|have to|want|prefer|add|include|cover)\b/i;
const SIZE_RULE = /\b(?:please|should|must|prefer|keep|split|break|too (?:big|large)|smaller|one thing at a time|limit)\b/i;

/**
The one judgment every candidate sentence goes through: does it state a rule about the section's question?
Code, procedure, questions and descriptions of one change never do.
*/
export function statesRule(sentence, section, isOwned = false) {
  if (isCode(sentence) || isQuestion(sentence) || isProcedure(sentence) || (!isOwned && isOneChange(sentence))) {return false;}
  if (isOwned && section === 4) {return DIRECTION_RULE.test(sentence) || OWNED_DIRECTION_RULE.test(sentence);}
  const rule = { 2: FIX_RULE, 3: REASON, 4: DIRECTION_RULE, 5: SIZE_RULE }[section];
  return rule === undefined || rule.test(sentence);
}

// A spec of a release, a discussion or a saved page names a source the project owns.
const isOwnedSpec = (spec) => /^(?:release|discussion|page) /.test(spec);

/**
The first whole sentence of a text that answers a section, with that section. A text with none gives null.
*/
function pick(body, onlySection, isOwned = false) {
  for (const quote of sentencesOf(body)) {
    if (!isUsable(quote)) {continue;}
    const section = onlySection === 4 ? 4 : CUES.find(([, cue]) => cue.test(quote))?.[0] ?? null;
    if (section !== null && statesRule(quote, section, isOwned)) {return { section, quote };}
  }
  return null;
}

/**
Quotes members wrote, each with the section it answers. The project's own pages and releases count as member words for section 4.
*/
function statedRows(record, form, dayText, ours) {
  const rows = [];
  let isOurs = false;
  const add = (spec, row, label, onlySection = null) => {
    const found = typeof row.body === 'string' && isMember(row.author) && isDate(row.at) ? pick(row.body, onlySection, onlySection === 4) : null;
    if (found !== null) {rows.push({ ...found, spec, item: spec.replace(/ (?:body|comment|review|reviewComment) \d*$/, ''), at: row.at, label, ours: isOurs });}
  };
  for (const item of record.items.values()) {
    isOurs = ours.has(`${item.repo}/${item.number}`);
    const where = `${isOurs ? 'our ' : ''}${item.kind === 'pull' ? 'pull request' : 'issue'} ${item.number}`;
    const url = itemUrl(item);
    for (const c of item.comments) {add(`${url} comment ${c.id}`, c, `on ${where}`);}
    if (form === 'issues-only' || item.kind !== 'pull') {continue;}
    for (const r of item.pull.reviews) {add(`${url} review ${r.id}`, r, `in a review of ${where}`);}
    for (const c of item.pull.reviewComments) {add(`${url} reviewComment ${c.id}`, c, `in a review of ${where}`);}
  }
  // a member's comment next to their closing of a rejected item is the reason given, even when it states no rule
  for (const item of record.items.values()) {
    const closing = closingReason(item);
    if (closing === null) {continue;}
    isOurs = ours.has(`${item.repo}/${item.number}`);
    const url = itemUrl(item);
    const where = `${isOurs ? 'our ' : ''}${item.kind === 'pull' ? 'pull request' : 'issue'} ${item.number}`;
    rows.push({ section: 3, quote: closing.quote, spec: `${url} comment ${closing.id}`, item: url, at: closing.at, label: `closing comment on ${where}`, ours: isOurs });
  }
  isOurs = false;
  for (const r of record.direction.releases) {add(`release ${r.tag}`, { author: ownRelease(r.author), at: r.publishedAt, body: r.body }, `in release ${r.tag}`, 4);}
  for (const d of record.direction.discussions) {add(`discussion ${d.number}`, { author: d.author, at: d.createdAt, body: d.body }, `in discussion ${d.number}`, 4);}
  for (const p of record.pages) {add(`page ${p.address}`, { author: { member: p.authorOnTeam !== false }, at: p.date, body: p.text }, 'on a project page', 4);}
  return rows.filter((row) => row.section !== 4 || inWindow(row.at, dayText));
}

const memberEvents = (item) => item.events.filter((e) => e.by.member === true);
const rejectedBy = (pull) => pull.state === 'closed' && !pull.pull.merged && memberEvents(pull).some((e) => e.type === 'closed');
const slug = (text) => text.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-').replaceAll(/^-+|-+$/g, '');

const CLOSING_WINDOW_MS = 24 * 3600 * 1000;
/**
The first usable sentence of the member comment closest to a member's closing of a rejected pull request or an issue closed as not planned,
within a day of the closing. Code, procedure and questions are not a reason. Anything else is, whether or not it states a rule.
*/
function closingReason(item) {
  if (item.kind === 'pull' ? !rejectedBy(item) : memberEvents(item).every((e) => !(e.type === 'closed' && e.reason === 'not_planned'))) {return null;}
  const closedAt = memberEvents(item).filter((e) => e.type === 'closed').map((e) => Date.parse(e.at)).findLast((t) => Number.isFinite(t));
  if (closedAt === undefined) {return null;}
  const near = item.comments.filter((c) => typeof c.body === 'string' && isMember(c.author) && isDate(c.at) && Math.abs(Date.parse(c.at) - closedAt) <= CLOSING_WINDOW_MS)
    .toSorted((a, b) => Math.abs(Date.parse(a.at) - closedAt) - Math.abs(Date.parse(b.at) - closedAt));
  for (const c of near) {
    const quote = sentencesOf(c.body).find((q) => isUsable(q) && !isCode(q) && !isQuestion(q) && !isProcedure(q));
    if (quote !== undefined) {return { id: c.id, at: c.at, quote };}
  }
  return null;
}

// A member's comment beside the closing of a rejected item is the reason given, so it needs no rule of its own.
function isClosingComment(record, source) {
  const url = /^(?<url>https:\/\/\S+) comment (?<id>\d+)$/.exec(source.spec)?.groups;
  const item = url ? itemByUrl(record, url.url) : null;
  const closing = item ? closingReason(item) : null;
  return closing !== null && String(closing.id) === url.id && closing.quote === source.quote;
}

// ----- seen lessons: a habit the team's decided cases show ------------------------

/**
A claim about a habit, backed by the cases that show it. Fewer than 3 cases give no lesson.
`say(range)` writes the sentence.
*/
function seenLesson({ section, claim, pool, counters, measure = null, universe = pool, say }) {
  if (pool.length < MIN_CASES) {return null;}
  const cases = pool.toSorted(byNewest).slice(0, LISTED_CASES);
  const range = measure === null ? null : MEASURES[measure](cases, pool, universe);
  const bandShare = measure === 'size' ? sizeBand(pool, universe)?.share ?? null : null;
  return { section, claim, sentence: say(range, bandShare), confidence: 'seen', cases, counters: counters.toSorted(byNewest).slice(0, LISTED_COUNTERS), measure, range, share: bandShare, sources: [], used: 0, ours: false };
}

const percent = (part, whole) => Math.round((100 * part) / whole);

/**
A lesson that separates two groups on a trait: the rate of the trait in the group a member took up (merged, taken) against its
rate in the group they did not (closed unmerged, left alone). It is written only when each group holds at least 3 cases and
the two rates differ by at least MIN_GAP points; both rates are in the sentence. The trait, or its absence, is stated for the
side where it is more common among the taken group; the cases are the taken ones that match it, the counters the others that do.
`words` gives the trait as `has` and `lacks` (singular, for the subject) and `have` and `lack` (plural, for the rates).
*/
function contrastLesson({ section, claim, taken, left, test: showsTrait, subject, outcome, takenName, leftName, words: w }) {
  if (taken.length < MIN_CASES || left.length < MIN_CASES) {return null;}
  const gap = percent(taken.filter((item) => showsTrait(item)).length, taken.length) - percent(left.filter((item) => showsTrait(item)).length, left.length);
  if (Math.abs(gap) < MIN_GAP) {return null;}
  const isMore = gap > 0;
  const isMatch = (item) => Boolean(showsTrait(item)) === isMore;
  const [here, there] = [taken.filter((item) => isMatch(item)), left.filter((item) => isMatch(item))];
  const [trait, plural] = isMore ? [w.has, w.have] : [w.lacks, w.lack];
  return seenLesson({
    section, claim: `${claim}:${isMore ? 'with' : 'without'}`, pool: here, counters: there,
    say: () => `${subject} that ${trait} is ${outcome} more often: ${percent(here.length, taken.length)} percent of ${taken.length} ${takenName} ${plural}, against ${percent(there.length, left.length)} percent of ${left.length} ${leftName} (a gap of ${MIN_GAP} points or more).`,
  });
}

const outside = (list) => list.filter((i) => !isMember(i.author));
const hasTest = (pull) => pull.pull.files?.some((f) => /test|spec/i.test(f));
const isApproved = (pull) => pull.pull.reviews.some((r) => isMember(r.author) && r.state === 'approved');
const isPrefixed = (pull) => /^\w+(?:\([^)]*\))?!?:\s/.test(pull.title);
const routeOf = (issue) => memberEvents(issue).find((e) => e.type === 'assigned' || e.type === 'labeled' || (e.type === 'closed' && e.reason === 'completed'))?.type ?? null;

const BODY_WORDS = 50;
const hasLongBody = (issue) => issue.body !== null && words(issue.body) >= BODY_WORDS;
const isOutside = (item) => !isMember(item.author);

const LABEL_LESSONS = 3;
const memberLabelsOf = (item) => new Set(memberEvents(item).filter((e) => e.type === 'labeled' && slug(e.label ?? '') !== '').map((e) => e.label));

/**
Contrast lessons on the labels of two groups: a label that at least MIN_CASES items of the taken group carry, tried one by one;
the few that separate the groups most are kept. `labelsOf(item)` gives the label names of an item.
*/
function labelLessons({ taken, left, labelsOf, claim, section, ...rest }) {
  const counts = new Map();
  for (const item of taken) {for (const label of labelsOf(item)) {counts.set(label, (counts.get(label) ?? 0) + 1);}}
  return [...counts].filter(([label, count]) => count >= MIN_CASES && slug(label) !== '').map(([label]) => contrastLesson({
    ...rest, section, claim: `${claim}-${slug(label)}`, taken, left, test: (item) => labelsOf(item).has(label),
    words: { has: `carries the label "${label}"`, lacks: `lacks the label "${label}"`, have: 'carry it', lack: 'carry it' },
  })).filter(Boolean).sort((a, b) => b.cases.length - a.cases.length || a.claim.localeCompare(b.claim)).slice(0, LABEL_LESSONS);
}

function pickLessons(issues, form) {
  const taken = issues.filter((i) => routeOf(i) !== null);
  const left = issues.filter((i) => routeOf(i) === null);
  const pair = { subject: 'An issue', outcome: 'taken up', takenName: 'taken issues', leftName: 'issues left alone', taken, left };
  // labels a member put on the issue are what routes it above, so the label signal takes an issue as taken when a member assigned it or closed it as done
  const done = issues.filter((i) => memberEvents(i).some((e) => e.type === 'assigned' || (e.type === 'closed' && e.reason === 'completed')));
  const open = issues.filter((i) => !done.includes(i));
  const labelPair = { subject: 'An issue', outcome: 'taken up', takenName: 'taken issues', leftName: 'issues left alone', taken: done, left: open, labelsOf: (i) => new Set(i.labels), claim: 'pick-label', section: 1 };
  return [
    ...labelLessons(labelPair),
    contrastLesson({ ...pair, section: form === 'full' ? 1 : 2, claim: 'pick-author', test: isOutside, words: { has: 'an outsider opened', lacks: 'a member opened', have: 'come from outsiders', lack: 'come from members' } }),
    contrastLesson({ ...pair, section: 1, claim: 'pick-body', test: hasLongBody, words: { has: `has a body of ${BODY_WORDS} words or more`, lacks: `has a body of fewer than ${BODY_WORDS} words`, have: `run ${BODY_WORDS} words or more`, lack: `run fewer than ${BODY_WORDS} words` } }),
  ];
}

function fixLessons(merged, rejected) {
  const pair = { subject: 'A pull request', outcome: 'merged', takenName: 'merged', leftName: 'closed unmerged' };
  return [
    contrastLesson({ ...pair, section: 2, claim: 'fix-tests', taken: merged, left: rejected, test: hasTest, words: { has: 'carries a test file', lacks: 'carries no test file', have: 'carry one', lack: 'carry none' } }),
    contrastLesson({ ...pair, section: 2, claim: 'fix-review', taken: merged, left: rejected, test: isApproved, words: { has: 'has a recorded member approval', lacks: 'has no recorded member approval', have: 'have one', lack: 'have none' } }),
  ];
}

function sizeLessons(merged, pulls, issues, form) {
  if (form === 'full') {
    const sized = sizedOutside(merged);
    const universe = pulls.filter((p) => p.kind === 'pull' && p.pull.size !== null);
    // too few pull requests, or no band that leaves a quarter of the record out: the file states no size range
    if (sizeBand(sized, universe) === null) {return [];}
    return [seenLesson({
      section: 5, claim: 'size:merged-outside', pool: sized, counters: outside(pulls).filter((p) => p.state === 'closed' && !p.pull.merged && p.pull.size !== null), measure: 'size', universe,
      say: (range, held) => `Merged outside pull requests mostly stay within ${range}: ${held} sit inside, the widest band that leaves out a quarter of the record's pull requests.`,
    })];
  }
  const accepted = outside(issues).filter((i) => routeOf(i) !== null && i.body !== null);
  return [seenLesson({
    section: 5, claim: 'size:accepted-issue', pool: accepted, counters: [], measure: 'issueWords',
    say: (range) => `Accepted outside issues run ${range}.`,
  })];
}

function talkLessons(merged, rejected) {
  return [
    contrastLesson({
      section: 6, claim: 'title-style', taken: merged, left: rejected, test: isPrefixed, subject: 'A pull request', outcome: 'merged', takenName: 'merged', leftName: 'closed unmerged',
      words: { has: 'has a title that starts with a type and a colon', lacks: 'has a plain title with no type prefix', have: 'carry a prefix', lack: 'carry none' },
    }),
    seenLesson({ section: 6, claim: 'title-length:merged', pool: merged, counters: [], measure: 'titleWords', say: (range) => `Merged pull requests carry titles of ${range}.` }),
  ];
}

const REASON_LABEL = /won'?t|wont|invalid|duplicate|scope|stale|declin|reject|not[ -]planned|abandon|superseded|unrelated|inactive/i;

/**
The member moves that point an item at a milestone or an area label inside the 6 months before the day, as { claim, name }.
*/
function directionMoves(item, dayText) {
  const moves = [];
  for (const e of memberEvents(item)) {
    if (!inWindow(e.at, dayText)) {continue;}
    if (e.type === 'milestoned' && e.milestone && item.milestone === e.milestone && slug(e.milestone) !== '') {moves.push({ claim: `milestone-${slug(e.milestone)}`, name: `milestone ${e.milestone}` });}
    if (e.type === 'labeled' && /^(?:area|topic|theme)\b/i.test(e.label)) {moves.push({ claim: `area-${slug(e.label)}`, name: `area ${e.label}` });}
  }
  return moves;
}

function groupBy(items, keysOf) {
  const groups = new Map();
  for (const item of items) {
    for (const [key, name] of new Map(keysOf(item).map((k) => [k.claim, k.name]))) {
      if (!groups.has(key)) {groups.set(key, { name, items: [] });}
      groups.get(key).items.push(item);
    }
  }
  return groups;
}

function directionLessons(items, dayText) {
  return groupBy(items, (item) => directionMoves(item, dayText)).entries().map(([claim, { name, items: pool }]) => seenLesson({
    section: 4, claim: `direction:${claim}`, pool, counters: [],
    say: () => `A member moved ${pool.length} items toward ${name} in the last ${DIRECTION_MONTHS} months, so the team works on it.`,
  })).toArray();
}

// What the project shipped: an area that recurs across its member-authored releases of the last 6 months is where it invests.
const GENERIC_LABELS = new Set(['bug', 'bugs', 'feature', 'features', 'enhancement', 'documentation', 'docs', 'question', 'duplicate', 'invalid', 'wontfix', 'help wanted', 'good first issue', 'dependencies', 'chore', 'fix', 'refactor', 'test', 'tests', 'release', 'minor', 'major', 'patch']);
const SHIPPED_AREAS = 3;
const areaWord = (area) => new RegExp(String.raw`\b${area.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`).replaceAll(/[\s-]+/g, String.raw`[\s-]`)}\b`, 'i');

/**
The areas named by the labels of merged pull requests, as the plain words a release would use.
*/
function areaNames(items) {
  const areas = new Set();
  for (const item of items) {
    if (item.kind !== 'pull' || !item.pull?.merged) {continue;}
    for (const label of item.labels ?? []) {
      const area = label.toLowerCase().replace(/^(?:area|topic|theme)\s*[:/-]\s*/, '').trim();
      if (/^[a-z][a-z0-9 -]{2,29}$/.test(area) && !GENERIC_LABELS.has(area)) {areas.add(area);}
    }
  }
  return areas;
}

/**
The releases a member wrote in the 6 months before the day that name each area, as claim => { area, rows: [{ tag, at, quote }] }, newest first.
Each release gives the first whole sentence of its body that names the area and can be quoted.
*/
function shippedAreas(record, dayText) {
  const releases = record.direction.releases.filter((r) => typeof r.body === 'string' && isDate(r.publishedAt) && inWindow(r.publishedAt, dayText));
  const items = record.items.values().filter((item) => item.repo === record.manifest.repo).toArray();
  const areas = new Map();
  for (const area of areaNames(items)) {
    const word = areaWord(area);
    const rows = releases.flatMap((r) => {
      const quote = sentencesOf(r.body).find((sentence) => word.test(sentence) && isUsable(sentence) && !isCode(sentence) && !isQuestion(sentence));
      return quote === undefined ? [] : [{ tag: r.tag, at: r.publishedAt, quote }];
    });
    if (rows.length >= SHIPPED_AREAS && slug(area) !== '') {areas.set(`shipped:area-${slug(area)}`, { area, rows: rows.toSorted((a, b) => b.at.localeCompare(a.at)) });}
  }
  return areas;
}

function shippedLessons(record, dayText) {
  return shippedAreas(record, dayText).entries().toArray()
    .toSorted((a, b) => b[1].rows.length - a[1].rows.length || a[0].localeCompare(b[0])).slice(0, SHIPPED_AREAS)
    .map(([claim, { area, rows }]) => ({
      section: 4, claim, confidence: 'seen', cases: [], counters: [], measure: null, range: null, share: null, used: 0, ours: false,
      sentence: `${rows.length} releases of the last ${DIRECTION_MONTHS} months shipped work on ${area}, newest ${rows[0].tag}, so the team keeps investing there.`,
      sources: rows.slice(0, LISTED_CASES).map((row) => ({ spec: `release ${row.tag}`, quote: row.quote, at: row.at })),
    }));
}

function rejectLessons(rejected, merged, issues) {
  const labels = groupBy(rejected, (pull) => memberEvents(pull).filter((e) => e.type === 'labeled' && REASON_LABEL.test(e.label ?? '') && slug(e.label) !== '').map((e) => ({ claim: `label-${slug(e.label)}`, name: e.label })));
  const lessons = labels.entries().map(([claim, { name, items: pool }]) => seenLesson({
    section: 3, claim: `reject:${claim}`, pool, counters: [],
    say: () => `Pull requests that a member closed unmerged often carry the label "${name}": ${pool.length} of ${rejected.length}.`,
  })).toArray();
  const notPlanned = rejected.filter((pull) => memberEvents(pull).some((e) => e.type === 'closed' && e.reason === 'not_planned'));
  // any label a member puts on a rejected pull request, and how often outsiders are the ones rejected
  const pullPair = { subject: 'A pull request', outcome: 'closed unmerged', takenName: 'closed unmerged', leftName: 'merged', taken: rejected, left: merged };
  const closedIssues = issues.filter((i) => i.state === 'closed' && memberEvents(i).some((e) => e.type === 'closed'));
  const notDone = closedIssues.filter((i) => memberEvents(i).some((e) => e.type === 'closed' && e.reason === 'not_planned'));
  const issuePair = { subject: 'An issue', outcome: 'closed as not planned', takenName: 'closed as not planned', leftName: 'closed as done', taken: notDone, left: closedIssues.filter((i) => !notDone.includes(i)) };
  lessons.push(
    ...labelLessons({ ...pullPair, labelsOf: memberLabelsOf, claim: 'reject-label', section: 3 }),
    contrastLesson({ ...pullPair, section: 3, claim: 'reject-author', test: isOutside, words: { has: 'an outsider opened', lacks: 'a member opened', have: 'come from outsiders', lack: 'come from members' } }),
    ...labelLessons({ ...issuePair, labelsOf: (i) => new Set([...(i.labels ?? []), ...memberLabelsOf(i)]), claim: 'reject-issue-label', section: 3 }),
    contrastLesson({ ...issuePair, section: 3, claim: 'reject-issue-author', test: isOutside, words: { has: 'an outsider opened', lacks: 'a member opened', have: 'come from outsiders', lack: 'come from members' } }),
    seenLesson({ section: 3, claim: 'reject:not-planned', pool: notPlanned, counters: [], say: () => `A member closed ${notPlanned.length} of ${rejected.length} rejected pull requests as not planned.` }),
  );
  return lessons;
}

function seenLessons(items, form, dayText, record) {
  const issues = items.filter((i) => i.kind === 'issue');
  const pulls = items.filter((i) => i.kind === 'pull');
  const merged = pulls.filter((p) => p.pull.merged && hasDecision(p));
  const rejected = pulls.filter((p) => rejectedBy(p));
  return [
    ...pickLessons(issues, form),
    ...(form === 'full' ? fixLessons(merged, rejected) : []),
    ...sizeLessons(merged, pulls, issues, form),
    ...talkLessons(merged, rejected),
    ...rejectLessons(rejected, merged, issues),
    ...directionLessons(items, dayText),
    ...shippedLessons(record, dayText),
  ].filter(Boolean);
}

function newestOf(record, lesson) {
  const dates = [...lesson.cases.map((c) => itemTime(c)), ...lesson.sources.map((s) => s.at)];
  return day10(dates.sort().at(-1));
}

function renderLesson(lesson, record) {
  const lines = [`- ${lesson.sentence}`, `  confidence: ${lesson.confidence}`];
  if (lesson.claim) {lines.push(`  claim: ${lesson.claim}`);}
  lines.push(`  newest: ${newestOf(record, lesson)}`);
  if (lesson.used > 0) {lines.push(`  used: ${lesson.used}`);}
  if (lesson.ours) {lines.push('  ours: yes');}
  if (lesson.measure) {
    lines.push(`  measure: ${lesson.measure}`, `  range: ${lesson.range}`);
    if (lesson.share) {lines.push(`  share: ${lesson.share}`);}
  }
  for (const c of lesson.cases) {lines.push(`  case: ${itemUrl(c)}`);}
  for (const s of lesson.sources) {lines.push(`  source: ${s.spec}`, `  quote: ${JSON.stringify(s.quote)}`);}
  for (const c of lesson.counters) {lines.push(`  counter: ${itemUrl(c)}`);}
  return lines;
}

/**
Every lesson a record gives: the habits its cases show, then whole sentences members said. A member's words on one of our own items are marked.
*/
function buildLessons(record, form, ours) {
  const dayText = day10(record.manifest.until);
  const items = record.items.values().filter((item) => item.repo === record.manifest.repo).toArray();
  const lessons = seenLessons(items, form, dayText, record);
  const seenSlots = new Set();
  const rows = statedRows(record, form, dayText, ours).sort((a, b) => b.at.localeCompare(a.at)).filter((row) => {
    const slot = `${row.item}|${row.section}`;
    if (seenSlots.has(slot)) {return false;}
    seenSlots.add(slot);
    return true;
  });
  for (let section = 1; section <= TITLES[form].length; section += 1) {
    const inSection = rows.filter((r) => r.section === section);
    const listed = new Set([...inSection.filter((r) => !r.ours).slice(0, LISTED_STATED), ...inSection.filter((r) => r.ours).slice(0, LISTED_STATED)]);
    for (const row of inSection) {
      if (!listed.has(row)) {continue;}
      lessons.push({ section, sentence: `${LEADS[section]} (${row.label}): ${row.quote}`, confidence: 'stated', cases: [], counters: [], measure: null, range: null, share: null, sources: [{ spec: row.spec, quote: row.quote, at: row.at }], used: 0, ours: row.ours });
    }
  }
  return lessons;
}

function renderFile(record, form, lessons, retired) {
  const dayText = day10(record.manifest.until);
  const body = [];
  const summary = [];
  for (const [index, title] of TITLES[form].entries()) {
    const mine = lessons.filter((l) => l.section === index + 1);
    body.push('', `## ${index + 1}. ${title}`);
    // section 3 with too few rejected pull requests to learn what separates them from merged ones: the line says so, with the count
    const rejectedCount = form === 'full' && index === 2 ? record.items.values().filter((i) => i.kind === 'pull' && rejectedBy(i)).toArray().length : FEW_REJECTED;
    const fewNote = rejectedCount < FEW_REJECTED ? ` Too few to learn signals that separate merged from rejected pull requests: the record holds ${rejectedCount} that a member closed unmerged, under ${FEW_REJECTED}.` : '';
    if (mine.length === 0) {body.push(`- No evidence: the record as of ${dayText} holds no member's words and no 3 cases for this section.${fewNote}`);}
    for (const lesson of mine) {body.push(...renderLesson(lesson, record));}
    summary.push(`${index + 1}. ${title}: ${mine.length === 0 ? 'no evidence' : `${mine.length} lesson${mine.length === 1 ? '' : 's'}`}.`);
  }
  if (retired.length > 0) {
    body.push('', `## ${RETIRED}`);
    for (const r of retired) {
      body.push(`- ${r.sentence}`, `  retired: ${r.retired}`);
      if (r.claim) {body.push(`  claim: ${r.claim}`);}
      body.push(...(r.case ? [`  case: ${r.case}`] : [`  source: ${r.spec}`, `  quote: ${JSON.stringify(r.quote)}`]));
    }
  }
  const newest = lessons.map((l) => newestOf(record, l)).sort().at(-1) ?? 'none';
  const head = [
    '# Learning file', '', `project: ${record.manifest.repo}`, `day: ${dayText}`, `form: ${form}`, '',
    '## Read first',
    `This file is valid for ${record.manifest.repo} as of ${dayText}. Newest evidence: ${newest}.`,
    'Every lesson is one sentence with a confidence, its sources and the date of the newest.',
    'stated: a member said it, and the quote is a whole sentence of the record.',
    `seen: at least ${MIN_CASES} different cases where a member decided. A lesson that compares gives both rates and is written only when they differ by ${MIN_GAP} points or more.`,
    "An opinion from someone who is no member is no lesson.",
    'A section the record cannot answer says so.',
    ...(retired.length > 0 ? ['A lesson a later member statement or later cases contradicted is retired, with what ended it.'] : []),
    ...summary,
  ];
  return `${[...head, ...body].join('\n')}\n`;
}

/**
The learning file for a record: one lesson per line group, six sections, a block to read first.
*/
export function writeLearning(record, { issuesOnly = false } = {}) {
  const form = issuesOnly ? 'issues-only' : 'full';
  return renderFile(record, form, buildLessons(record, form, new Set()), []);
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
    } else if (!isWhole(found.body, source.quote)) {
      problems.push(`the quote is not a whole sentence of the source, it is cut: ${source.spec}`);
    } else if (isMember(found.author)) {
      members.push(found);
      if (confidence === 'stated' && !isClosingComment(record, source) && !statesRule(source.quote, section, isOwnedSpec(source.spec))) {problems.push(`the quote states no rule about the question of section ${section}: ${source.spec}`);}
      if (confidence === 'stated' && (/^A member wrote (?:on|in) /.test(lesson.sentence) || words(lesson.sentence.replace(source.quote, '')) < MIN_LEAD_WORDS)) {
        problems.push(`a stated lesson is only its quote: ${source.spec}`);
      }
    } else {
      problems.push(`the quote is by someone the record does not mark as a member: ${source.spec}`);
    }
  }
  if (confidence === 'stated' && members.length === 0) {problems.push('a stated lesson needs a quote by a member');}
  const [claimText] = fields('claim');
  if (section === 4 && confidence === 'seen' && claimText?.startsWith('shipped:')) {
    const rows = shippedAreas(record, dayText).get(claimText)?.rows;
    const tags = new Set(sources.map((source) => source.spec));
    if (rows === undefined) {problems.push(`no area recurs across the releases of the ${DIRECTION_MONTHS} months before ${dayText}: ${claimText}`);}
    else {
      if (tags.size < SHIPPED_AREAS) {problems.push(`a shipped lesson needs ${SHIPPED_AREAS} different releases, this one has ${tags.size}`);}
      for (const source of sources) {
        if (rows.every((row) => `release ${row.tag}` !== source.spec || row.quote !== source.quote)) {problems.push(`the release does not show the area in the quote: ${source.spec}`);}
      }
    }
  } else if (section === 4 && confidence === 'seen') {
    const claim = fields('claim')[0]?.replace(/^direction:/, '');
    const group = groupBy(record.items.values().filter((item) => item.repo === record.manifest.repo).toArray(), (item) => directionMoves(item, dayText)).get(claim);
    const listed = fields('case').map((address) => itemByUrl(record, address));
    if (group === undefined || listed.some((item) => item === null || !group.items.includes(item))) {problems.push(`the cases do not all show a member moving an item toward ${claim ?? 'a milestone or area'} in the ${DIRECTION_MONTHS} months before ${dayText}`);}
  } else if (section === 4 && (members.length === 0 || sources.some((source) => !inWindow(resolveSource(record, source.spec)?.at, dayText)))) {
    problems.push(`a lesson in section 4 needs a member's words from the ${DIRECTION_MONTHS} months before ${dayText}`);
  }
  if (confidence === 'seen' && !/^[a-z0-9-]+:[a-z0-9-]+$/.test(fields('claim')[0] ?? '')) {problems.push('a seen lesson states no claim of the form habit:variant');}

  // cases and counters: each link exists in the record
  const cases = [];
  for (const [key, address] of [...fields('case').map((v) => ['case', v]), ...fields('counter').map((v) => ['counter', v])]) {
    const item = itemByUrl(record, address);
    if (item === null) {problems.push(`the link is not in the record: ${address}`);}
    else if (key === 'case') {cases.push(item);}
  }
  const distinct = new Set(cases.map((item) => itemUrl(item)));
  if (confidence === 'seen' && !claimText?.startsWith('shipped:')) {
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
    const mine = record.items.values().filter((item) => item.repo === record.manifest.repo).toArray();
    const pool = sizedOutside(mine);
    const universe = mine.filter((p) => p.kind === 'pull' && p.pull.size !== null);
    if (!Object.hasOwn(MEASURES, measure) || MEASURES[measure](cases, pool, universe) !== range) {problems.push(`the numbers do not match the cases: ${range ?? 'missing'}`);}
    if (measure === 'size' && (sizeBand(pool, universe)?.share ?? null) !== (fields('share')[0] ?? null)) {problems.push(`the share does not match the record: ${fields('share')[0] ?? 'missing'}`);}
  }
  return problems;
}

function checkRetired(lesson, record, dayText) {
  const problems = [];
  const field = (key) => lesson.fields.find(([k]) => k === key)?.[1];
  const when = field('retired');
  if (!isDate(when) || when > dayText) {problems.push('the day it was retired is missing or after the day of the file');}
  if (field('source') === undefined && field('case') !== undefined) {
    const item = itemByUrl(record, field('case'));
    if (item === null || !hasDecision(item)) {problems.push('the case that ended it is not in the record, or no member decided in it');}
    return problems;
  }
  const found = resolveSource(record, field('source') ?? '');
  if (found === null) {problems.push('the case that ended it is not in the record');}
  else if (!isMember(found.author) || !isWhole(found.body, parseQuote(field('quote') ?? '') ?? '\u{0}')) {
    problems.push('the words that ended it are not a quote by a member, word for word');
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
  const retired = blocks.at(-1)?.title === RETIRED ? blocks.pop() : null;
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
  for (const lesson of retired?.lessons ?? []) {
    for (const problem of checkRetired(lesson, record, dayText)) {problems.push(`retired, "${lesson.sentence.slice(0, 60)}": ${problem}`);}
  }
  return problems;
}

// ----- the update ------------------------------------------------------------

const IGNORED_STEMS = new Set(['membe', 'issue', 'reque', 'wrote', 'pleas', 'alway', 'never', 'shoul', 'would', 'could', 'every', 'there', 'their', 'thank', 'which', 'about']);
const stemsOf = (text) => new Set(text.toLowerCase().matchAll(/[a-z]{5,}/g).map(([word]) => word.slice(0, 5)).filter((stem) => !IGNORED_STEMS.has(stem)));
const isTouching = (a, b) => stemsOf(a).intersection(stemsOf(b)).size > 0;

/**
A judge for `updateLearning` from a function that asks a model: it is given one pair and answers true only when the
reply is exactly OPPOSITE.
*/
export const judgeWith = (ask) => async ({ lesson, statement }) => {
  const reply = await ask([
    'Two sentences from a project team. Does the second one deny or reverse the very claim the first one makes?',
    'Answer with one word: OPPOSITE only if both sentences are about the same thing and the second states the opposite of the first. Answer SAME if the second is about another subject, adds a fact, or only touches the same topic.',
    '', `First: ${lesson}`, `Second: ${statement}`,
  ].join('\n'));
  return reply.trim().toUpperCase().replaceAll(/[^A-Z]/g, '') === 'OPPOSITE';
};

/**
One lesson of an old file, put back together from the record. Anything the record lacks is added to `gaps`.
*/
function readOld(raw, section, record, gaps) {
  const fields = (key) => raw.fields.filter(([k]) => k === key).map(([, v]) => v);
  const sources = [];
  for (const [key, value] of raw.fields) {
    if (key === 'source') {sources.push({ spec: value, quote: '', at: null });}
    else if (key === 'quote' && sources.length > 0) {sources.at(-1).quote = parseQuote(value) ?? '';}
  }
  for (const source of sources) {
    const found = resolveSource(record, source.spec);
    if (found === null) {gaps.push(source.spec);}
    else {source.at = found.at;}
  }
  const link = (key) => fields(key).map((address) => {
    const item = itemByUrl(record, address);
    if (item === null) {gaps.push(address);}
    return item;
  }).filter(Boolean);
  const cases = link('case');
  const counters = link('counter');
  const [measure] = fields('measure');
  const [range] = fields('range');
  return {
    section, sentence: raw.sentence, claim: fields('claim')[0], confidence: fields('confidence')[0], cases, counters, measure: measure ?? null,
    range: range ?? null, share: fields('share')[0] ?? null, sources, used: Number(fields('used')[0] ?? 0), ours: fields('ours')[0] === 'yes', retired: fields('retired')[0],
  };
}

const keyOf = (lesson) => lesson.claim ?? lesson.sentence;
const familyOf = (lesson) => lesson.claim?.split(':', 1)[0];

/**
Carries an old learning file forward to a newer record: a new case adds a lesson or strengthens one; a counted lesson
is retired only when newer cases flip its claim; a quoted lesson is retired only when `judge(pair)` says a member's newer
statement of the same section says the opposite (the pair is { lesson, statement }, both sentences; without a judge no
quoted lesson is retired); a member's words on one of our own items are history like any other and are marked; a
direction lesson whose source is older than 6 months on the day is dropped; and a full file drops its least used and
oldest lessons first. Throws, with the gaps, when the record lacks a source the file cites.
*/
export async function updateLearning(oldText, record, { ours = [], judge = null } = {}) {
  const { head, blocks } = parse(oldText);
  const dayText = day10(record.manifest.until);
  const { form } = head;
  if (head.project !== record.manifest.repo || TITLES[form] === undefined || !isDate(head.day)) {
    throw new OsstrichError('STATE', `the file is not a learning file of ${record.manifest.repo}`, { hint: 'run osstrich study check on it first' });
  }
  if (head.day > dayText) {throw new OsstrichError('STATE', `the record is of ${dayText}, older than the file of ${head.day}`);}
  if (head.day === dayText) {return oldText;}

  const gaps = [];
  const old = [];
  let oldRetired = [];
  for (const block of blocks) {
    const section = Number(/^(?<n>\d)\. /.exec(block.title)?.groups.n ?? 0);
    if (section > 0) {old.push(...block.lessons.map((raw) => readOld(raw, section, record, gaps)));}
    else if (block.title === RETIRED) {oldRetired = block.lessons.map((raw) => readOld(raw, 0, record, gaps));}
  }
  if (gaps.length > 0) {
    throw Object.assign(new OsstrichError('STATE', `the record lacks what the file cites: ${[...new Set(gaps)].join('; ')}`, { hint: 'collect again with --cited <the learning file>' }), { gaps: [...new Set(gaps)] });
  }

  const movesToward = (item, claim) => directionMoves(item, dayText).some((m) => `direction:${m.claim}` === claim);
  const stale = (lesson) => lesson.section === 4 && (lesson.sources.some((source) => !inWindow(source.at, dayText)) || (lesson.confidence === 'seen' && lesson.cases.some((item) => !movesToward(item, lesson.claim))));
  old.splice(0, old.length, ...old.filter((lesson) => !stale(lesson)));

  const oursKeys = new Set(ours.map(({ repo, number }) => `${repo}/${number}`));
  const goneOn = new Map(oldRetired.map((r) => [keyOf(r), r.retired]));
  const fresh = buildLessons(record, form, oursKeys).filter((l) => {
    const when = goneOn.get(keyOf(l));
    return when === undefined || l.cases.some((c) => day10(itemTime(c)) > when);
  });
  const merged = new Map(old.map((lesson) => [keyOf(lesson), lesson]));
  const retired = [];
  const retire = (lesson, ending) => {
    if (merged.delete(keyOf(lesson))) {retired.push({ sentence: lesson.sentence, claim: lesson.claim, retired: dayText, ...ending });}
  };
  // a member's newer statement that touches a quoted lesson of its section: the judge reads each pair
  const statements = fresh.filter((l) => l.confidence === 'stated' && day10(l.sources[0].at) > head.day && !merged.has(keyOf(l)));
  const spent = new Set();
  for (const statement of statements) {
    const [{ spec, quote }] = statement.sources;
    for (const lesson of old) {
      if (judge === null || lesson.confidence !== 'stated' || lesson.section !== statement.section || !isTouching(lesson.sources[0].quote, quote) || !merged.has(keyOf(lesson)) || await judge({ lesson: lesson.sources[0].quote, statement: quote }) !== true) {continue;}
      retire(lesson, { spec, quote });
      spent.add(statement);
    }
  }
  // newer cases that show the other habit of the same family: the old claim no longer holds
  for (const lesson of fresh) {
    const [newest] = lesson.cases;
    if (newest === undefined || lesson.claim === undefined || day10(itemTime(newest)) <= head.day) {continue;}
    for (const before of old) {
      if (familyOf(before) === familyOf(lesson) && before.claim !== lesson.claim) {retire(before, { case: itemUrl(newest) });}
    }
  }
  const ended = new Set(retired.map((r) => r.claim ?? r.sentence));
  for (const lesson of fresh) {
    if (spent.has(lesson) || ended.has(keyOf(lesson))) {continue;}
    const before = merged.get(keyOf(lesson));
    merged.set(keyOf(lesson), { ...lesson, used: before === undefined ? 0 : before.used + 1, ours: lesson.ours || before?.ours === true });
  }

  const kept = merged.values().toArray();
  const history = [...retired, ...oldRetired.map((r) => ({ sentence: r.sentence, claim: r.claim, retired: r.retired, spec: r.sources.map((x) => x.spec)[0], quote: r.sources.map((x) => x.quote)[0], case: r.sources.length === 0 ? r.cases.map((c) => itemUrl(c))[0] : undefined }))].slice(0, LISTED_RETIRED);
  const render = () => renderFile(record, form, kept, history);
  while (render().split('\n').length - 1 > MAX_LINES && kept.length > 0) {
    const [weakest] = kept.map((lesson) => [lesson.used, newestOf(record, lesson), lesson]).sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
    kept.splice(kept.indexOf(weakest[2]), 1);
  }
  return render();
}
