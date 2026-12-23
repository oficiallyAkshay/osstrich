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

import { execGh, checkGithubBudget } from './fs.mjs';

export const MAX_PRS = 3;
export const PER_PAGE = 100;
export const MAX_PAGES = 100;
export const ANSWER_BATCH = 25;
const DAY_MS = 86_400_000;
const INSIDERS = new Set(['MEMBER', 'OWNER', 'COLLABORATOR']);
const CLOSING_RE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)[\s:]+(?<repo>[\w.-]+\/[\w.-]+)?#(?<number>\d+)/gi;
const lowBudget = (what) => `the GitHub rate limit is low: ${what} was not read`;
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
async function budgetOk(exec) {
  const { ok } = await checkGithubBudget(exec);
  return ok;
}

async function readPages({ exec, endpoint, stop, label }) {
  const items = [];
  const reasons = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    if (page > 1 && !(await budgetOk(exec))) {
      reasons.push(lowBudget(`${label} page ${page}`));
      return { items, reasons };
    }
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

const EVENT = 'authorAssociation createdAt author { login type: __typename }';
const answersQuery = (numbers) => `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
${numbers.map((n) => `p${n}: pullRequest(number: ${n}) {
  comments(first: 100) { nodes { ${EVENT} } }
  reviews(first: 100) { nodes { authorAssociation createdAt submittedAt author { login type: __typename } } }
  reviewThreads(first: 100) { nodes { comments(first: 100) { nodes { ${EVENT} } } } }
}`).join('\n')}
} }`;

/** Days from a pull request's opening to the first answer by a member: a
 * comment, a review or a review comment from someone who is no bot and not
 * the author. Pure. `null` when there is none. */
function firstAnswerDays(pr, node) {
  const events = [
    ...node.comments.nodes,
    ...node.reviews.nodes.map((review) => ({ ...review, createdAt: review.submittedAt ?? review.createdAt })),
    ...node.reviewThreads.nodes.flatMap((thread) => thread.comments.nodes),
  ];
  const opened = Date.parse(pr.created_at);
  const answers = events
    .filter((event) => event.author && event.author.login !== pr.user.login && isInsider(event.authorAssociation, event.author) && !isBot(event.author))
    .map((event) => Date.parse(event.createdAt))
    .filter((at) => at >= opened);
  return answers.length === 0 ? null : (Math.min(...answers) - opened) / DAY_MS;
}

/** First answers of `prs`, `ANSWER_BATCH` pull requests per GraphQL query.
 * Stops when the rate limit is low. Returns the answer days and the reasons
 * for what could not be read. */
async function readAnswers(exec, repo, prs) {
  const [owner, name] = repo.split('/', 2);
  const answers = [];
  const reasons = [];
  let unread = 0;
  for (let from = 0; from < prs.length; from += ANSWER_BATCH) {
    const batch = prs.slice(from, from + ANSWER_BATCH);
    if (!(await budgetOk(exec))) {
      reasons.push(lowBudget(`the first answers of ${prs.length - from} pull requests`));
      break;
    }
    let repository;
    try {
      const { stdout } = await execGh(exec, ['api', 'graphql', '-F', `owner=${owner}`, '-F', `name=${name}`, '-f', `query=${answersQuery(batch.map((pr) => pr.number))}`]);
      repository = JSON.parse(stdout)?.data?.repository;
    } catch {
      repository = null;
    }
    for (const pr of batch) {
      const node = repository?.[`p${pr.number}`];
      if (!node) {unread += 1; continue;}
      const result = firstAnswerDays(pr, node);
      if (result !== null) {answers.push(result);}
    }
  }
  if (unread > 0) {reasons.push(`first answers of ${unread} pull requests could not be read`);}
  return { answers, reasons };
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
Issue numbers a merged pull request body closes by keyword. A reference that
names another repository than `repo` is skipped. Pure.
*/
export function closedNumbers(pulls, repo) {
  const numbers = new Set();
  for (const pr of pulls) {
    if (!pr.merged_at) {continue;}
    for (const match of (pr.body ?? '').matchAll(CLOSING_RE)) {
      const named = match.groups.repo;
      if (named && named.toLowerCase() !== repo?.toLowerCase()) {continue;}
      numbers.add(Number(match.groups.number));
    }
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

  const read = await readAnswers(exec, repo, outsiders);
  reasons.push(...read.reasons);

  const issues = await readPages({
    exec,
    endpoint: `repos/${repo}/issues?state=closed&sort=updated&direction=desc&since=${since}`,
    stop: () => false,
    label: 'issue',
  });
  reasons.push(...issues.reasons);
  const fixes = closedNumbers(merged, repo);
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
    medianDaysToFirstAnswer: median(read.answers),
    medianDaysToMerge: median(merged.map((pr) => days(pr.created_at, pr.merged_at))),
    issuesWithMergedFix: fixed.length,
    cutOff: reasons.length > 0,
    cutOffReasons: reasons,
    caution: CAUTION,
  };
}
