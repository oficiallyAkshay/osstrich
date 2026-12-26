/**
 * lib/study-collect.mjs — `osstrich study collect`: saves a project's whole
 * decision record (issues, pull requests, direction sources, outside pages)
 * into a folder the caller names, as one JSON file per item.
 *
 * READ ONLY. Every call is a GET (or a GraphQL query) through `gh`; nothing
 * is posted, forked, starred or reacted to.
 *
 * `--until` means what a person could see at the END of that day. Anything
 * made later is left out: items, comments, labels, assignments, closings,
 * links, pushes. GitHub keeps only the current body of an edited text, so a
 * text edited after the day is left out and marked `editedLater` with the
 * date; when GitHub cannot say when (`unknown`), the text is left out as well.
 * A time GitHub does not give is the string "unknown", never a guess.
 *
 * RESUME. An item is one file, named by its number and written atomically.
 * A rerun on the same folder walks the same listing, skips every item whose
 * file exists and reads the rest, so no item is missing or doubled. The
 * counts are always recounted from the files, never carried between runs.
 * `--jobs <n>` reads n items of a listing page at once (default 1).
 * `--rejected <n>` first reads up to n pull requests closed unmerged, newest
 * first, whatever `--limit` says, so a small record still holds enough of them.
 *
 * PACE. A sign-in is shared: when under half of an hourly limit is left, the
 * run waits for the next hour instead of spending the rest. `--spare <n>`
 * (percent, 0 to 90) sets that share; each wait is printed on stderr.
 *
 * Text read from outside is data. It is saved, never run.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { OsstrichError } from './errors.mjs';
import { execGh } from './fs.mjs';

const MEMBER = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const MAX_WAITS = 5;
const SECONDARY_WAIT_MS = 60_000;
// The share of each hourly limit left for whoever else uses the same sign-in.
const SHARE_LEFT = 0.5;
const CLOSING_WINDOW_MS = 60_000;
const UNKNOWN = 'unknown';

/**
`--until` to the last second of that day (a bare date) or the given instant.
*/
export function normalizeUntil(value) {
  if (value === undefined) {return null;}
  const stamp = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59Z` : value;
  const time = new Date(stamp);
  if (Number.isNaN(time.getTime())) {
    throw new OsstrichError('CONFIG', `--until is not a date: ${value}`, { hint: 'use a date such as 2025-03-01' });
  }
  return time.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function isRateLimit(error) {
  return /rate limit|abuse detection/i.test(`${error.stderr}\n${error.stdout}\n${error.message}`);
}

/**
The HTTP status gh reports for a failed call (`HTTP 404` on stderr, or `"status":"404"` in the body); null when none shows.
*/
function httpStatus(error) {
  const found = /(?:HTTP |"status":\s*"?)(?<code>\d{3})/.exec(`${error.stderr}\n${error.stdout}`);
  return found ? Number(found.groups.code) : null;
}

// GitHub answers these for one item that is gone or taken down; every other failure still stops the run.
const GONE = new Set([404, 410]);

/**
 * Splits what `gh api -i` prints into the body and the limit its headers name (null when they name none).
 * GitHub can count one sign-in in more than one bucket with the same name, and `gh api rate_limit` shows only one
 * of them, so the headers of the answer itself are what counts.
 */
function readAnswer(text) {
  const [, head, body] = /^(?<head>HTTP\/[^]*?)\r?\n\r?\n(?<body>[^]*)$/.exec(text) ?? [null, '', text];
  const header = (name) => Number(new RegExp(String.raw`^x-ratelimit-${name}: *(\d+)`, 'im').exec(head)?.[1] ?? NaN);
  const limit = { total: header('limit'), remaining: header('remaining'), resetMs: header('reset') * 1000 };
  return { body, limit: Object.values(limit).some((value) => Number.isNaN(value)) ? null : limit };
}

/**
Milliseconds until the limit that refused the call resets: the one its headers name, else the first exhausted bucket; a minute when none shows (a secondary limit).
*/
async function waitMs(exec, now, limit) {
  if (limit?.remaining === 0) {return Math.max(0, limit.resetMs - now()) + 1000;}
  try {
    const { stdout } = await execGh(exec, ['api', 'rate_limit']);
    const resets = Object.values(JSON.parse(stdout).resources)
      .filter((bucket) => bucket.remaining === 0)
      .map((bucket) => bucket.reset * 1000);
    if (resets.length > 0) {return Math.max(0, Math.min(...resets) - now()) + 1000;}
  } catch {
    // no reading of the limit: fall through to the fixed wait.
  }
  return SECONDARY_WAIT_MS;
}

/**
The one reader of GitHub: JSON in, JSON out, waits out a rate limit and leaves half of each hourly limit unused.
*/
export function createGh({ exec, sleep, now, perPage = 100, spare = SHARE_LEFT, onWait = null }) {
  // REST and GraphQL have a limit each: the time before which no more calls of that kind are made.
  const restUntil = { rest: 0, graphql: 0 };
  async function call(args, waits = 0) {
    const kind = args[1] === 'graphql' ? 'graphql' : 'rest';
    const rest = restUntil[kind] - now();
    if (rest > 0) {
      onWait?.(`waiting ${Math.ceil(rest / 60_000)} min for the ${kind} limit to reset; the sign-in keeps ${Math.round(spare * 100)}% of it for others (--spare)`);
      await sleep(rest);
    }
    try {
      const { stdout } = await execGh(exec, [...args, '-i']);
      const { body, limit } = readAnswer(stdout);
      if (limit && limit.remaining < limit.total * spare) {restUntil[kind] = limit.resetMs + 1000;}
      return JSON.parse(body);
    } catch (error) {
      if (!isRateLimit(error) || waits >= MAX_WAITS) {
        const failure = new OsstrichError('GH', `gh ${args.slice(0, 2).join(' ')} failed: ${String(error.stderr || error.message).split('\n', 1)[0]}`, { cause: error });
        failure.status = httpStatus(error);
        throw failure;
      }
      const { limit } = readAnswer(String(error.stdout));
      const wait = await waitMs(exec, now, limit);
      onWait?.(`GitHub refused the call; waiting ${Math.ceil(wait / 60_000)} min`);
      await sleep(wait);
      return call(args, waits + 1);
    }
  }
  const get = (endpoint) => call(['api', endpoint]);
  async function* pages(endpoint) {
    const joiner = endpoint.includes('?') ? '&' : '?';
    for (let isMore = true, page = 1; isMore; page += 1) {
      const rows = await get(`${endpoint}${joiner}per_page=${perPage}&page=${page}`);
      yield rows;
      isMore = rows.length >= perPage;
    }
  }
  async function all(endpoint) {
    const rows = [];
    for await (const page of pages(endpoint)) {rows.push(...page);}
    return rows;
  }
  async function graphql(query, fields) {
    const flags = Object.entries(fields).flatMap(([key, value]) => ['-F', `${key}=${value}`]);
    const { data } = await call(['api', 'graphql', '-f', `query=${query}`, ...flags]);
    return data;
  }
  return { get, pages, all, graphql, perPage };
}

function writeJson(fs, file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

const readJson = (fs, file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/**
What a person could see: a time at or before the end of the day. An unknown time is never provably before it.
*/
function makeVisible(until) {
  return (time) => until === null || (typeof time === 'string' && time <= until);
}

const stamp = (time) => time ?? UNKNOWN;

/**
Who: the login with whether they are a member (true), not (false) or not known (null).
*/
function makePeople(known) {
  return {
    note(login, association) {
      if (association) {known[login] = MEMBER.has(association);}
    },
    who(login) {
      return { login, member: known[login] ?? null };
    },
  };
}

// How each kept timeline event moves the item's state, as of the day.
const APPLY = {
  labeled: (s, e) => s.labels.add(e.label),
  unlabeled: (s, e) => s.labels.delete(e.label),
  assigned: (s, e) => s.assignees.add(e.assignee),
  unassigned: (s, e) => s.assignees.delete(e.assignee),
  milestoned: (s, e) => { s.milestone = e.milestone; },
  demilestoned: (s) => { s.milestone = null; },
  pinned: (s) => { s.pinned = true; },
  unpinned: (s) => { s.pinned = false; },
  closed: (s, e) => { s.state = 'closed'; s.closedAt = e.at; s.closeReason = e.reason ?? null; },
  reopened: (s) => { s.state = 'open'; s.closedAt = null; s.closeReason = null; },
};
const RECORDED = new Set([...Object.keys(APPLY), 'renamed', 'merged', 'head_ref_force_pushed']);

const login = (user) => user?.login ?? 'ghost';
const eventTime = (e) => e.created_at ?? e.submitted_at ?? e.committer?.date ?? null;

/**
 * Pure: turns what GitHub returned for one item into the saved record, as of
 * `until`. Nothing made after the day reaches the record.
 */
export function shapeItem({ repo, row, timeline, edits, pull, files, reviewComments, until, people }) {
  const visible = makeVisible(until);
  const isPull = Boolean(row.pull_request);
  const state = { state: 'open', closedAt: null, closeReason: null, labels: new Set(), assignees: new Set(), milestone: null, pinned: false };
  const events = [];
  const titleEdits = [];
  const comments = [];
  const reviews = [];
  const pushes = [];
  const links = [];
  let titleAtDay = row.title;
  let isTitleFixed = false;
  let isPushedLater = false;

  people.note(login(row.user), row.author_association);
  for (const e of timeline) {
    const time = eventTime(e);
    const type = e.event;
    if (type === 'commented' || type === 'reviewed') {people.note(login(e.user), e.author_association);}
    if (visible(time)) {switch (type) {
 case 'commented': {
      const isEdited = e.updated_at !== e.created_at;
      const later = isEdited && !visible(e.updated_at) ? e.updated_at : null;
      comments.push({ id: e.id, author: people.who(login(e.user)), at: e.created_at, editedAt: isEdited ? e.updated_at : null, editedLater: later, body: later ? null : e.body });
    
 break;
 }
 case 'reviewed': {
      reviews.push({ id: e.id, author: people.who(login(e.user)), at: stamp(time), state: e.state, body: e.body, bodyEditTime: UNKNOWN });
    
 break;
 }
 case 'committed': {
      pushes.push({ kind: 'commit', sha: e.sha, committedAt: stamp(time), pushedAt: UNKNOWN });
    
 break;
 }
 case 'cross-referenced': {
      const source = e.source.issue;
      links.push({ at: stamp(time), repo: source.repository.full_name, number: source.number, isPull: Boolean(source.pull_request), mergedAt: source.pull_request?.merged_at ?? null });
    
 break;
 }
 default: { if (RECORDED.has(type)) {
      const entry = { type, at: stamp(time), by: people.who(login(e.actor)), label: e.label?.name, assignee: e.assignee?.login, milestone: e.milestone?.title, reason: e.state_reason, commit: e.commit_id };
      if (type === 'renamed') {titleEdits.push({ at: entry.at, by: entry.by, from: e.rename.from, to: e.rename.to });}
      else if (type === 'head_ref_force_pushed') {pushes.push({ kind: 'force-push', pushedAt: entry.at });}
      APPLY[type]?.(state, entry);
      events.push(entry);
    }
 }
 }} else {
      if (type === 'renamed' && !isTitleFixed) {titleAtDay = e.rename.from; isTitleFixed = true;}
      isPushedLater ||= type === 'committed' || type === 'head_ref_force_pushed';
    }
  }

  // Body: GitHub gives only the current text, so an edit after the day, or an edit time it will not give, withholds it.
  const bodyEditedLater = edits === null
    ? (until !== null && !visible(row.updated_at) ? UNKNOWN : null)
    : (edits.map((edit) => edit.editedAt).find((time) => !visible(time)) ?? null);
  const bodyEdits = edits === null ? UNKNOWN : edits.filter((edit) => visible(edit.editedAt)).map((edit) => ({ at: edit.editedAt, by: people.who(edit.editor?.login ?? 'ghost') }));

  // The text as first written: the oldest saved edit holds it. Unreadable (null) when GitHub gave no edit list or no text for that edit.
  const oldest = edits === null || edits.length === 0 ? null : edits.toSorted((a, b) => a.editedAt.localeCompare(b.editedAt))[0];
  let bodyFirst = null;
  if (edits !== null) {bodyFirst = oldest === null ? row.body : (oldest.diff ?? null);}

  const closingLink = state.state === 'closed' ? links.find((link) => link.isPull && Math.abs(Date.parse(link.mergedAt) - Date.parse(state.closedAt)) <= CLOSING_WINDOW_MS) : undefined;
  const item = {
    repo,
    kind: isPull ? 'pull' : 'issue',
    number: row.number,
    author: people.who(login(row.user)),
    createdAt: row.created_at,
    title: titleAtDay,
    titleEdits,
    body: bodyEditedLater === null ? row.body : null,
    bodyEditedLater,
    bodyEdits,
    bodyFirst,
    state: state.state,
    closedAt: state.closedAt,
    closeReason: state.closeReason,
    closedByPullRequest: closingLink ? { repo: closingLink.repo, number: closingLink.number } : null,
    labels: [...state.labels],
    assignees: [...state.assignees],
    milestone: state.milestone,
    pinned: state.pinned,
    events,
    comments,
    links,
  };
  if (isPull) {
    const mergedAt = visible(pull.merged_at) && pull.merged_at ? pull.merged_at : null;
    item.pull = {
      merged: mergedAt !== null,
      mergedAt,
      // A push after the day changed what the pull request held that day: its size and files are left out.
      sizeWithheld: isPushedLater,
      size: isPushedLater ? null : { additions: pull.additions, deletions: pull.deletions, changedFiles: pull.changed_files },
      files: isPushedLater ? null : files.map((file) => file.filename),
      pushes,
      reviews,
      reviewComments: reviewComments
        .filter((c) => visible(c.created_at))
        .map((c) => {
          const isEdited = c.updated_at !== c.created_at;
          const later = isEdited && !visible(c.updated_at) ? c.updated_at : null;
          people.note(login(c.user), c.author_association);
          return { id: c.id, author: people.who(login(c.user)), at: c.created_at, path: c.path, editedAt: isEdited ? c.updated_at : null, editedLater: later, body: later ? null : c.body };
        }),
    };
  }
  return item;
}

const EDITS_QUERY = 'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issueOrPullRequest(number:$number){... on Issue{userContentEdits(first:100){pageInfo{hasNextPage} nodes{editedAt editor{login} diff}}} ... on PullRequest{userContentEdits(first:100){pageInfo{hasNextPage} nodes{editedAt editor{login} diff}}}}}}';

/**
Reads one item whole and shapes it. A body-edit read that fails is `unknown`, never a stop.
*/
async function readItem(ctx, repo, row) {
  const { gh, until, people } = ctx;
  const base = `repos/${repo}`;
  const [owner, name] = repo.split('/', 2);
  const isPull = Boolean(row.pull_request);
  const timeline = await gh.all(`${base}/issues/${row.number}/timeline`);
  // A list cut at 100 edits lacks the oldest one, so no text is taken from it.
  const edits = await gh.graphql(EDITS_QUERY, { owner, name, number: row.number }).then((data) => {
    const { nodes, pageInfo } = data.repository.issueOrPullRequest.userContentEdits;
    return pageInfo?.hasNextPage ? nodes.map((node) => ({ ...node, diff: null })) : nodes;
  })
    .catch(() => null);
  const detail = isPull ? await gh.get(`${base}/pulls/${row.number}`) : null;
  const files = isPull ? await gh.all(`${base}/pulls/${row.number}/files`) : null;
  const reviewComments = isPull ? await gh.all(`${base}/pulls/${row.number}/comments`) : null;
  return shapeItem({ repo, row, timeline, edits, pull: detail, files, reviewComments, until, people });
}

/**
Counts from the saved files: the one place counts come from.
*/
function countItems(fs, dir) {
  const read = { issues: { open: 0, closed: 0 }, pulls: { open: 0, merged: 0, rejected: 0 } };
  if (!fs.existsSync(dir)) {return read;}
  const names = fs.readdirSync(dir).filter((file) => file.endsWith('.json'));
  for (const name of names) {
    const item = readJson(fs, path.join(dir, name));
    if (item.kind === 'issue') {read.issues[item.state] += 1;}
    else if (item.pull.merged) {read.pulls.merged += 1;}
    else {read.pulls[item.state === 'open' ? 'open' : 'rejected'] += 1;}
  }
  return read;
}

async function countExisting(gh, repo, until) {
  const created = until === null ? '' : ` created:<=${until.slice(0, 10)}`;
  const count = async (q) => {
    const found = await gh.get(`search/issues?q=${encodeURIComponent(`repo:${repo}${created} ${q}`)}&per_page=1`);
    return found.total_count;
  };
  return {
    issues: { open: await count('is:issue is:open'), closed: await count('is:issue is:closed') },
    pulls: { open: await count('is:pr is:open'), merged: await count('is:pr is:merged'), rejected: await count('is:pr is:closed is:unmerged') },
    basis: until === null ? 'now' : 'items created by the day, state as GitHub holds it now',
  };
}

/**
Walks the newest-first listing, reading each item not yet saved, until `limit` of each kind.
With `rejected`, the pull requests closed unmerged are read first, newest first, outside the limit.
*/
async function collectItems(ctx, repo, dir) {
  const { gh, fs, until, limit, jobs, rejected } = ctx;
  const seen = { issue: 0, pull: 0 };
  const visible = makeVisible(until);
  const save = async (kind, row, file) => {
    try {
      writeJson(fs, file, await readItem(ctx, repo, row));
    } catch (error) {
      if (!GONE.has(error.status)) {throw error;}
      ctx.leftOut.push({ kind, number: row.number, reason: `GitHub answered ${error.status}` });
    }
    ctx.saveMembers();
  };
  const reading = async (todo) => {
    // `jobs` readers share the page's list; a failure stops the run, and the files already written stay for the resume.
    await Promise.all(Array.from({ length: Math.min(jobs, todo.length) }, async () => {
      for (let next = todo.shift(); next; next = todo.shift()) {await next();}
    }));
  };
  if (rejected !== null) {
    const created = until === null ? '' : ` created:<=${until.slice(0, 10)}`;
    const query = encodeURIComponent(`repo:${repo}${created} is:pr is:closed is:unmerged`);
    let taken = 0;
    // the search answers 1000 results at most
    for (let page = 1; taken < rejected; page++) {
      const { items = [] } = await gh.get(`search/issues?q=${query}&sort=created&order=desc&per_page=${gh.perPage}&page=${page}`);
      const todo = [];
      for (const row of items) {
        if (taken >= rejected) {break;}
        if (!visible(row.created_at)) {continue;}
        taken += 1;
        const file = path.join(dir, `pull-${row.number}.json`);
        if (fs.existsSync(file) || ctx.leftOut.some((item) => item.kind === 'pull' && item.number === row.number)) {continue;}
        todo.push(() => save('pull', row, file));
      }
      await reading(todo);
      if (items.length < gh.perPage || page * gh.perPage >= 1000) {break;}
    }
  }
  for await (const rows of gh.pages(`repos/${repo}/issues?state=all&sort=created&direction=desc`)) {
    const todo = [];
    for (const row of rows) {
      const kind = row.pull_request ? 'pull' : 'issue';
      if (!visible(row.created_at)) {continue;}
      if (limit !== null && seen[kind] >= limit) {continue;}
      seen[kind] += 1;
      const file = path.join(dir, `${kind}-${row.number}.json`);
      if (fs.existsSync(file) || ctx.leftOut.some((item) => item.kind === kind && item.number === row.number)) {continue;}
      todo.push(() => save(kind, row, file));
    }
    await reading(todo);
    if (limit !== null && seen.issue >= limit && seen.pull >= limit) {return;}
  }
}

/**
Items a learning file cites, whatever their age or the limit; the day still applies.
*/
async function collectCited(ctx, cited, outDir) {
  const result = [];
  for (const { repo, number } of cited) {
    const row = await ctx.gh.get(`repos/${repo}/issues/${number}`);
    const kind = row.pull_request ? 'pull' : 'issue';
    const dir = repo === ctx.repo ? path.join(outDir, 'items') : path.join(outDir, 'cited', repo.replace('/', '__'));
    const file = path.join(dir, `${kind}-${number}.json`);
    if (makeVisible(ctx.until)(row.created_at)) {
      if (!ctx.fs.existsSync(file)) {
        writeJson(ctx.fs, file, await readItem(ctx, repo, row));
        ctx.saveMembers();
      }
      result.push({ repo, number, saved: true });
    } else {
      result.push({ repo, number, saved: false, reason: 'made after the day' });
    }
  }
  return result;
}

const MILESTONES = 'milestones?state=all';
const BOARDS_QUERY = 'query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){projectsV2(first:$n){nodes{title public url createdAt items(first:100){totalCount nodes{createdAt content{... on Issue{number} ... on PullRequest{number}}}}}}}}';
const DISCUSSIONS_QUERY = 'query($owner:String!,$name:String!,$n:Int!,$after:String){repository(owner:$owner,name:$name){discussions(first:$n,after:$after,orderBy:{field:CREATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{number title body createdAt lastEditedAt authorAssociation author{login} category{name}}}}}';

/**
Roadmap boards need the read:project scope; without it the boards are skipped, as if the repository had none.
*/
async function readBoards(gh, fields) {
  try {
    const data = await gh.graphql(BOARDS_QUERY, fields);
    return data.repository.projectsV2.nodes;
  } catch (error) {
    const said = `${error.message}\n${error.cause?.stderr ?? ''}\n${error.cause?.stdout ?? ''}`;
    if (/read:project|INSUFFICIENT_SCOPES|required scopes/i.test(said)) {return [];}
    throw error;
  }
}

/**
Milestones, releases, public roadmap boards and discussions by members, as of the day.
*/
async function collectDirection(ctx, repo) {
  const { gh, until, people } = ctx;
  const visible = makeVisible(until);
  const [owner, name] = repo.split('/', 2);
  const milestoneRows = await gh.all(`repos/${repo}/${MILESTONES}`);
  const milestones = milestoneRows
    .filter((m) => visible(m.created_at))
    .map((m) => ({ number: m.number, title: m.title, description: m.description, dueOn: m.due_on, createdAt: m.created_at, state: visible(m.closed_at) ? 'closed' : 'open', closedAt: visible(m.closed_at) ? m.closed_at : null, editTimes: UNKNOWN }));
  const releaseRows = await gh.all(`repos/${repo}/releases`);
  const releases = releaseRows
    .filter((r) => !r.draft && visible(r.published_at))
    .map((r) => ({ tag: r.tag_name, name: r.name, body: r.body, prerelease: r.prerelease, publishedAt: r.published_at, author: people.who(r.author.login), editTimes: UNKNOWN }));
  const boardNodes = await readBoards(gh, { owner, name, n: gh.perPage });
  const boards = boardNodes
    .filter((b) => b.public && visible(b.createdAt))
    .map((b) => {
      const items = b.items.nodes.filter((i) => visible(i.createdAt)).map((i) => ({ createdAt: i.createdAt, number: i.content.number ?? null }));
      return { title: b.title, url: b.url, createdAt: b.createdAt, items, itemsTotal: b.items.totalCount, columnsAsOfDay: UNKNOWN };
    });
  const discussions = [];
  for (let after = null, isMore = true; isMore;) {
    const data = await gh.graphql(DISCUSSIONS_QUERY, { owner, name, n: gh.perPage, ...(after !== null && { after }) });
    const page = data.repository.discussions;
    for (const d of page.nodes) {
      const authorLogin = d.author?.login ?? 'ghost';
      people.note(authorLogin, d.authorAssociation);
      if (!MEMBER.has(d.authorAssociation) || !visible(d.createdAt)) {continue;}
      const later = d.lastEditedAt && !visible(d.lastEditedAt) ? d.lastEditedAt : null;
      discussions.push({ number: d.number, title: d.title, category: d.category.name, author: people.who(authorLogin), createdAt: d.createdAt, editedAt: d.lastEditedAt, editedLater: later, body: later ? null : d.body });
    }
    isMore = page.pageInfo.hasNextPage;
    after = page.pageInfo.endCursor;
  }
  return { milestones, releases, boards, discussions };
}

// ----- outside pages ------------------------------------------------------

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

function metaContent(html, names) {
  for (const name of names) {
    const found = new RegExp(String.raw`<meta\s+[^>]*?(?:name|property|itemprop)=["']${name}["'][^>]*?content=["']([^"']*)["']`, 'i').exec(html);
    if (found) {return found[1];}
  }
  return null;
}

/**
An instant the page proves, normalised; null when it gives none that parses.
*/
function provableDate(value) {
  const time = value === null ? NaN : Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const monthOf = (name) => MONTHS.indexOf(name.toLowerCase()) + 1;

const DAY_NAMED = String.raw`(?<mon>jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?`;
const DAY_PATTERNS = [
  /\b(?<y>\d{4})-(?<m>\d{2})-(?<d>\d{2})\b/g,
  new RegExp(String.raw`\b${DAY_NAMED}\s+(?<d>\d{1,2})(?:st|nd|rd|th)?,?\s+(?<y>\d{4})\b`, 'gi'),
  new RegExp(String.raw`\b(?<d>\d{1,2})(?:st|nd|rd|th)?\s+${DAY_NAMED}\s+(?<y>\d{4})\b`, 'gi'),
];

/**
Every day written in a text (2026-12-02, Dec 2, 2026 or 2 December 2026), as { at, end, date } in the order they stand.
*/
function writtenDays(text) {
  const days = [];
  for (const pattern of DAY_PATTERNS) {
    for (const m of text.matchAll(pattern)) {
      const month = m.groups.mon === undefined ? m.groups.m : String(monthOf(m.groups.mon));
      const date = provableDate(`${m.groups.y}-${month.padStart(2, '0')}-${m.groups.d.padStart(2, '0')}T00:00:00Z`);
      if (date !== null) {days.push({ at: m.index, end: m.index + m[0].length, date });}
    }
  }
  return days.sort((a, b) => a.at - b.at);
}

const timeTagDates = (html) => Array.from(html.matchAll(/<(?:relative-)?time[^>]*datetime=["'](?<at>[^"']+)["']/gi), (m) => provableDate(m.groups.at)).filter(Boolean);
const LISTING = /\brelease|changelog|what'?s new|version history|patch notes/i;

/**
A page that gives no date of its own but lists dated releases: the newest listed day the cut leaves in, and its text with
every entry listed after the cut taken out (an entry runs from its day to the next day written). `date` is null when the
page lists no day, or none the cut leaves in; `text` is null when a later day is listed where its entry cannot be cut out.
*/
function listing(html, text, visible) {
  const written = writtenDays(text);
  const tagged = timeTagDates(html);
  if (!LISTING.test(html) && new Set([...written.map((d) => d.date), ...tagged]).size < 2) {return { date: null, text };}
  const dates = [...written.map((d) => d.date), ...tagged].filter((date) => visible(date));
  const date = dates.sort().at(-1) ?? null;
  const hidden = written.filter((d) => !visible(d.date));
  const hiddenTags = tagged.filter((d) => !visible(d) && written.every((w) => w.date !== d));
  if (hiddenTags.length > 0) {return { date, text: null };}
  if (hidden.length === 0) {return { date, text };}
  const parts = [text.slice(0, written[0].at)];
  for (const [i, d] of written.entries()) {
    if (visible(d.date)) {parts.push(text.slice(d.at, written[i + 1]?.at ?? text.length));}
  }
  return { date, text: parts.join('') };
}

/**
Pure: a fetched page to its saved shape, as of `until`; `null` when the day leaves it out.
*/
export function shapePage({ address, html, until, people }) {
  const visible = makeVisible(until);
  const author = metaContent(html, ['author', 'article:author']);
  const timeTag = /<(?:relative-)?time[^>]*datetime=["'](?<at>[^"']+)["']/i.exec(html);
  // a releases page has a <time> for every release, so its first one is no date of the page itself
  const own = provableDate(metaContent(html, ['article:published_time', 'datePublished']) ?? (LISTING.test(html) ? null : timeTag?.groups.at) ?? null);
  // lines end at a block tag, so a heading or a list item is never glued to the sentence after it
  const flat = html
    .replaceAll(/<(?<tag>script|style)[\s\S]*?<\/\k<tag>>/gi, ' ')
    .replaceAll(/<\/?(?:p|div|li|ul|ol|h[1-6]|br|section|article|tr|table|header|footer|blockquote)\b[^>]*>/gi, '\n')
    .replaceAll(/<[^>]+>/g, ' ')
    .replaceAll(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITIES[entity])
    .replaceAll(/[^\S\n]+/g, ' ')
    .replaceAll(/ ?\n[\s]*/g, '\n')
    .trim();
  const listed = own === null ? listing(html, flat, visible) : { date: null, text: flat };
  const date = own ?? listed.date;
  if (until !== null && !visible(date)) {
    return { left: true, address, reason: date === null ? 'no provable date' : 'made after the day' };
  }
  const modified = provableDate(metaContent(html, ['article:modified_time', 'dateModified']));
  const later = modified !== null && !visible(modified) ? modified : null;
  return { address, author, authorOnTeam: author === null ? null : people.who(author).member, date, editedLater: later, text: later ? null : listed.text };
}

/**
Parses the `--sources` list: one address a line, `#` lines and blanks ignored.
*/
export function parseSources(text) {
  return text.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#')).map((line) => {
    if (!/^https?:\/\/\S+$/.test(line)) {
      throw new OsstrichError('CONFIG', `--sources: not a public address: ${line}`, { hint: 'one http(s) address a line' });
    }
    return line;
  });
}

/**
Parses a learning file for what it cites: GitHub issue and pull request links, `owner/name#n`, and other addresses.
*/
export function parseCited(text) {
  const items = new Map();
  const pages = new Set();
  const add = (repo, number) => items.set(`${repo}#${number}`, { repo, number: Number(number) });
  for (const match of text.matchAll(/https?:\/\/[^\s)>\]"'`]+/g)) {
    const url = match[0].replace(/[.,;:]+$/, '');
    const ref = /^https?:\/\/github\.com\/(?<repo>[\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(?<number>\d+)/.exec(url);
    if (ref) {add(ref.groups.repo, ref.groups.number);}
    else {pages.add(url);}
  }
  for (const match of text.matchAll(/(?<![\w/.-])(?<repo>[\w.-]+\/[\w.-]+)#(?<number>\d+)\b/g)) {add(match.groups.repo, match.groups.number);}
  return { items: items.values().toArray(), pages: pages.values().toArray() };
}

async function collectPages(ctx, addresses, outDir) {
  const result = [];
  for (const address of addresses) {
    const file = path.join(outDir, 'pages', `${createHash('sha256').update(address).digest('hex').slice(0, 12)}.json`);
    if (ctx.fs.existsSync(file)) {
      result.push({ address, saved: true });
      continue;
    }
    const response = await ctx.fetch(address);
    if (!response.ok) {
      result.push({ address, saved: false, reason: `HTTP ${response.status}` });
      continue;
    }
    const page = shapePage({ address, html: await response.text(), until: ctx.until, people: ctx.people });
    if (page.left) {
      result.push({ address, saved: false, reason: page.reason });
    } else {
      writeJson(ctx.fs, file, page);
      result.push({ address, saved: true });
    }
  }
  return result;
}

/**
 * The command's engine. `repo` is `owner/name`; `out` the folder. Everything
 * external is injected: `exec` (gh), `fetch`, `sleep`, `now`, `fs`.
 */
export async function collectStudy({ repo, until = null, limit = null, out, citedText = null, sourcesText = null, deps, perPage, jobs = 1, rejected = null, spare = SHARE_LEFT }) {
  const { fs } = deps;
  const manifestFile = path.join(out, 'manifest.json');
  const previous = fs.existsSync(manifestFile) ? readJson(fs, manifestFile) : null;
  if (previous && (previous.repo !== repo || previous.until !== until)) {
    throw new OsstrichError('STATE', `${out} holds a different collection (${previous.repo}, until ${previous.until})`, { hint: 'name an empty folder, or the same repository and day to continue' });
  }
  const known = previous?.people ?? {};
  const gh = createGh({ exec: deps.exec, sleep: deps.sleep, now: deps.now, perPage, spare, onWait: deps.onWait });
  const people = makePeople(known);
  const manifest = { repo, until, limit, complete: false, ...previous };
  const saveManifest = () => writeJson(fs, manifestFile, { ...manifest, people: known });
  manifest.leftOut ??= [];
  const ctx = { gh, fs, until, limit, jobs, rejected, people, repo, fetch: deps.fetch, saveMembers: saveManifest, leftOut: manifest.leftOut };
  saveManifest();

  const itemsDir = path.join(out, 'items');
  await collectItems(ctx, repo, itemsDir);
  manifest.direction = await collectDirection(ctx, repo);
  writeJson(fs, path.join(out, 'direction.json'), manifest.direction);
  manifest.direction = { milestones: manifest.direction.milestones.length, releases: manifest.direction.releases.length, boards: manifest.direction.boards.length, discussions: manifest.direction.discussions.length };

  const cited = citedText === null ? { items: [], pages: [] } : parseCited(citedText);
  manifest.cited = await collectCited(ctx, cited.items, out);
  const sources = sourcesText === null ? [] : parseSources(sourcesText);
  manifest.pages = await collectPages(ctx, [...new Set([...sources, ...cited.pages])], out);

  manifest.counts = { read: countItems(fs, itemsDir), exist: await countExisting(gh, repo, until) };
  manifest.complete = true;
  saveManifest();
  return manifest;
}
