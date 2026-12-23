/**
 * lib/welcome.mjs — `osstrich welcome <owner/repo>`: how often a project
 * merges work from occasional outsiders.
 *
 * An occasional outsider is an author who is no member, owner, collaborator
 * or bot (on any of their pull requests in the window), and who closed at
 * most `MAX_PRS` pull requests in the window. Code reads every page of the
 * window; a window that could not be read whole says so in `cutOff`.
 *
 * A private member of an organisation looks like an outsider on GitHub, so
 * the merged share can be too high for that reason (`caution` says so).
 *
 * The command only reads: it posts nothing and keeps nothing between runs.
 */

import { execGh } from './fs.mjs';

export const MAX_PRS = 3;
export const PER_PAGE = 100;
export const MAX_PAGES = 100;
const DAY_MS = 86_400_000;
const INSIDERS = new Set(['MEMBER', 'OWNER', 'COLLABORATOR']);
const CLOSING_RE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)[\s:]+(?:[\w.-]+\/[\w.-]+)?#(?<number>\d+)/gi;
export const CAUTION = 'A private member of an organisation looks like an outsider on GitHub, so the merged share can be too high for that reason.';

const isBot = (user) => user?.type === 'Bot' || /\[bot\]$/.test(user?.login ?? '');
const isInsider = (association, user) => INSIDERS.has(association) || isBot(user);
const days = (from, to) => (Date.parse(to) - Date.parse(from)) / DAY_MS;
const round = (value) => Math.round(value * 100) / 100;

export function median(values) {
  if (values.length === 0) {return null;}
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return round(sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
}

/** Every page of a list endpoint, until `stop(items)` says the window ended,
 * a short page comes back, or `MAX_PAGES` is reached. A page that cannot be
 * read ends the list and is reported as a cut-off reason. The first page
 * failing throws: nothing was read. */
async function readPages({ exec, endpoint, stop, label }) {
  const items = [];
  const reasons = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    let batch;
    try {
      const { stdout } = await execGh(exec, ['api', `${endpoint}&per_page=${PER_PAGE}&page=${page}`]);
      batch = JSON.parse(stdout);
      if (!Array.isArray(batch)) {throw new TypeError('not a list');}
    } catch (error) {
      if (page === 1) {throw error;}
      reasons.push(`${label} page ${page} could not be read`);
      return { items, reasons };
    }
    items.push(...batch);
    if (batch.length < PER_PAGE || stop(batch)) {return { items, reasons };}
  }
  reasons.push(`${label} window not finished after ${MAX_PAGES} pages`);
  return { items, reasons };
}

async function readList(exec, endpoint) {
  try {
    const { stdout } = await execGh(exec, ['api', endpoint]);
    const parsed = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Days from the pull request's opening to the first answer by a member:
 * a comment, a review or a review comment from someone who is no bot and
 * not the author. `days` is null when none; `read` is false when it could not be read. */
async function firstAnswer(exec, repo, pr) {
  const events = [];
  for (const part of [`issues/${pr.number}/comments`, `pulls/${pr.number}/reviews`, `pulls/${pr.number}/comments`]) {
    const list = await readList(exec, `repos/${repo}/${part}`);
    if (list === null) {return { read: false };}
    events.push(...list.map((event) => ({ ...event, at: event.submitted_at ?? event.created_at })));
  }
  const answers = events
    .filter((event) => event.user?.login !== pr.user.login && isInsider(event.author_association, event.user) && !isBot(event.user))
    .map((event) => Date.parse(event.at))
    .filter((at) => at >= Date.parse(pr.created_at));
  return { read: true, days: answers.length === 0 ? null : (Math.min(...answers) - Date.parse(pr.created_at)) / DAY_MS };
}

/**
The pull requests of the window that are by occasional outsiders. Pure.
*/
export function occasionalOutsiders(pulls) {
  const byAuthor = new Map();
  for (const pr of pulls) {
    const entry = byAuthor.get(pr.user.login) ?? { prs: [], insider: false };
    entry.prs.push(pr);
    entry.insider ||= isInsider(pr.author_association, pr.user);
    byAuthor.set(pr.user.login, entry);
  }
  return byAuthor.values().filter((entry) => !entry.insider && entry.prs.length <= MAX_PRS).flatMap((entry) => entry.prs).toArray();
}

/**
Issue numbers a merged pull request body closes by keyword. Pure.
*/
export function closedNumbers(pulls) {
  const numbers = new Set();
  for (const pr of pulls) {
    if (!pr.merged_at) {continue;}
    for (const match of (pr.body ?? '').matchAll(CLOSING_RE)) {numbers.add(Number(match.groups.number));}
  }
  return numbers;
}

/**
 * Read the window of `repo` and return the counts.
 * Injected: `exec` (gh) and `now`.
 */
export async function readWelcome({ repo, days: windowDays = 90, exec, now = Date.now }) {
  const until = new Date(now()).toISOString();
  const since = new Date(now() - windowDays * DAY_MS).toISOString();
  const reasons = [];

  const pulls = await readPages({
    exec,
    endpoint: `repos/${repo}/pulls?state=closed&sort=updated&direction=desc`,
    stop: (batch) => batch.at(-1).updated_at < since,
    label: 'pull request',
  });
  reasons.push(...pulls.reasons);
  const inWindow = pulls.items.filter((pr) => pr.closed_at >= since);
  const outsiders = occasionalOutsiders(inWindow);
  const merged = outsiders.filter((pr) => pr.merged_at);

  const answers = [];
  let unanswered = 0;
  for (const pr of outsiders) {
    const answer = await firstAnswer(exec, repo, pr);
    if (!answer.read) {unanswered += 1;} else if (answer.days !== null) {answers.push(answer.days);}
  }
  if (unanswered > 0) {reasons.push(`first answers of ${unanswered} pull requests could not be read`);}

  const issues = await readPages({
    exec,
    endpoint: `repos/${repo}/issues?state=closed&sort=updated&direction=desc&since=${since}`,
    stop: () => false,
    label: 'issue',
  });
  reasons.push(...issues.reasons);
  const fixes = closedNumbers(inWindow);
  const fixed = issues.items.filter((issue) => !issue.pull_request && issue.closed_at >= since && fixes.has(issue.number));

  return {
    repo,
    days: windowDays,
    since,
    until,
    allClosed: inWindow.length,
    closed: outsiders.length,
    merged: merged.length,
    mergedShare: outsiders.length === 0 ? null : round(merged.length / outsiders.length),
    medianDaysToFirstAnswer: median(answers),
    medianDaysToMerge: median(merged.map((pr) => days(pr.created_at, pr.merged_at))),
    issuesWithMergedFix: fixed.length,
    cutOff: reasons.length > 0,
    cutOffReasons: reasons,
    caution: CAUTION,
  };
}
