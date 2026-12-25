// A recorded project for the study collector: a made-up repository whose
// events fall before AND after the day 2025-03-01, plus a router that
// answers `gh api` calls from it. Everything made after the day carries the
// word LATER, so a test can prove none of it reaches the output. Names,
// logins and text are invented; nothing here calls GitHub.
export const REPO = 'acme/widgets';
export const DAY = '2025-03-01';

const ev = (event, at, extra = {}) => ({ event, created_at: at, actor: { login: 'maya' }, ...extra });
const comment = (id, [login, assoc], created, body, updated = created) => ({
  event: 'commented', id, user: login === null ? null : { login }, author_association: assoc, created_at: created, updated_at: updated, body,
});
const row = (number, created, extra = {}) => ({
  number, title: `Title ${number}`, body: `Body ${number}`, created_at: created, updated_at: created, state: 'open',
  user: { login: 'maya' }, author_association: 'OWNER', ...extra,
});
const pr = (mergedAt = null) => ({ merged_at: mergedAt });

const closedBy = { event: 'cross-referenced', created_at: '2025-02-12T09:00:00Z', actor: { login: 'maya' }, source: { issue: { number: 5, repository: { full_name: REPO }, pull_request: pr('2025-02-12T10:00:00Z') } } };

const issues = [
  row(9, '2025-03-10T10:00:00Z', { title: 'Opened LATER' }),
  row(8, '2025-02-25T10:00:00Z', { pull_request: {}, state: 'closed', user: { login: 'sam' }, author_association: 'NONE' }),
  row(7, '2025-02-20T10:00:00Z', { pull_request: {}, state: 'closed' }),
  row(6, '2025-02-18T10:00:00Z', { title: 'Renamed LATER', body: 'Edited body LATER', updated_at: '2025-03-06T10:00:00Z' }),
  row(5, '2025-02-10T10:00:00Z', { pull_request: {}, state: 'closed' }),
  row(4, '2025-02-01T10:00:00Z', { state: 'closed', updated_at: '2025-03-07T10:00:00Z', user: { login: 'kim' }, author_association: 'CONTRIBUTOR' }),
  row(3, '2025-01-05T10:00:00Z', { state: 'closed' }),
  row(2, '2025-01-04T10:00:00Z', { user: null, author_association: 'NONE' }),
  row(1, '2025-01-03T10:00:00Z'),
];

const timelines = {
  9: [],
  8: [
    ev('reviewed', null, { id: 80, submitted_at: '2025-02-26T10:00:00Z', user: { login: 'maya' }, author_association: 'OWNER', state: 'changes_requested', body: 'Not this way' }),
    comment(81, [null, 'NONE'], '2025-02-26T11:00:00Z', 'From a deleted user'),
    ev('closed', '2025-02-27T10:00:00Z', { state_reason: null }),
    comment(82, ['sam', 'NONE'], '2025-03-04T10:00:00Z', 'Comment LATER'),
  ],
  7: [
    { event: 'committed', sha: 'aaa111', committer: { date: '2025-02-20T09:00:00Z' } },
    { event: 'committed', sha: 'bbb222', committer: { date: '2025-03-03T09:00:00Z' } },
    ev('head_ref_force_pushed', '2025-03-03T10:00:00Z'),
    ev('merged', '2025-03-04T10:00:00Z', { commit_id: 'ccc333' }),
    ev('closed', '2025-03-04T10:00:00Z'),
  ],
  6: [
    ev('labeled', '2025-02-18T11:00:00Z', { label: { name: 'bug' } }),
    ev('labeled', '2025-03-05T10:00:00Z', { label: { name: 'label-LATER' } }),
    ev('renamed', '2025-02-19T10:00:00Z', { rename: { from: 'Title 6', to: 'Title six' } }),
    ev('renamed', '2025-03-05T11:00:00Z', { rename: { from: 'Title six', to: 'Renamed LATER' } }),
    comment(60, ['maya', 'OWNER'], '2025-02-18T12:00:00Z', 'Kept comment', '2025-02-19T12:00:00Z'),
    comment(61, ['kim', 'CONTRIBUTOR'], '2025-02-19T09:00:00Z', 'Edited comment LATER', '2025-03-06T09:00:00Z'),
    comment(62, ['kim', 'CONTRIBUTOR'], '2025-03-06T10:00:00Z', 'Comment LATER'),
  ],
  5: [
    { event: 'committed', sha: 'ddd444', committer: { date: '2025-02-10T09:00:00Z' } },
    ev('reviewed', null, { id: 50, submitted_at: '2025-02-11T10:00:00Z', user: { login: 'maya' }, author_association: 'OWNER', state: 'approved', body: 'Good' }),
    ev('merged', '2025-02-12T10:00:00Z', { commit_id: 'eee555' }),
    ev('closed', '2025-02-12T10:00:00Z'),
  ],
  4: [
    ev('pinned', '2025-02-02T10:00:00Z'),
    ev('labeled', '2025-02-02T11:00:00Z', { label: { name: 'bug' } }),
    ev('assigned', '2025-02-02T12:00:00Z', { assignee: { login: 'kim' } }),
    ev('milestoned', '2025-02-02T13:00:00Z', { milestone: { title: 'v1' } }),
    closedBy,
    ev('closed', '2025-02-12T10:00:00Z', { state_reason: 'completed' }),
    { ...closedBy, created_at: '2025-03-08T10:00:00Z', source: { issue: { number: 11, repository: { full_name: 'acme/LATER' }, pull_request: null } } },
    ev('unpinned', '2025-03-08T11:00:00Z'),
  ],
  3: [
    ev('assigned', '2025-01-06T10:00:00Z', { assignee: { login: 'maya' } }),
    ev('unassigned', '2025-01-07T10:00:00Z', { assignee: { login: 'maya' } }),
    ev('milestoned', '2025-01-08T10:00:00Z', { milestone: { title: 'v0' } }),
    ev('demilestoned', '2025-01-09T10:00:00Z', { milestone: { title: 'v0' } }),
    ev('labeled', '2025-03-03T09:00:00Z', { label: { name: 'wontfix-LATER' } }),
    ev('closed', '2025-03-03T10:00:00Z', { state_reason: 'not_planned' }),
  ],
  2: [
    ev('closed', '2025-01-10T10:00:00Z', { actor: null }),
    ev('reopened', '2025-01-11T10:00:00Z'),
    ev('labeled', '2025-01-12T10:00:00Z', { label: { name: 'help' } }),
    ev('unlabeled', '2025-01-13T10:00:00Z', { label: { name: 'help' } }),
    ev('referenced', '2025-01-14T10:00:00Z'),
  ],
  1: [{ event: 'labeled', actor: { login: 'maya' }, label: { name: 'no-time' } }],
};

const pulls = {
  8: { merged_at: null, additions: 5, deletions: 1, changed_files: 1 },
  7: { merged_at: '2025-03-04T10:00:00Z', additions: 50, deletions: 10, changed_files: 3 },
  5: { merged_at: '2025-02-12T10:00:00Z', additions: 20, deletions: 2, changed_files: 2 },
};
const files = { 8: ['a.js'], 7: ['a.js', 'b.js', 'c.js'], 5: ['a.js', 'docs/x.md'] };
const reviewComments = {
  8: [
    { id: 800, user: { login: 'maya' }, author_association: 'OWNER', created_at: '2025-02-26T10:30:00Z', updated_at: '2025-02-26T10:30:00Z', path: 'a.js', body: 'Why this?' },
    { id: 801, user: { login: 'maya' }, author_association: 'OWNER', created_at: '2025-02-26T10:40:00Z', updated_at: '2025-03-09T10:00:00Z', path: 'a.js', body: 'Edited review LATER' },
    { id: 802, user: null, author_association: 'NONE', created_at: '2025-03-09T10:00:00Z', updated_at: '2025-03-09T10:00:00Z', path: 'a.js', body: 'Review LATER' },
    { id: 803, user: { login: 'maya' }, author_association: 'OWNER', created_at: '2025-02-26T10:50:00Z', updated_at: '2025-02-26T10:55:00Z', path: 'a.js', body: 'Fixed typo' },
  ],
  7: [],
  5: [],
};

const edits = {
  6: [
    { editedAt: '2025-03-06T10:00:00Z', editor: { login: 'maya' }, diff: 'Edited body LATER' },
    { editedAt: '2025-02-19T10:00:00Z', editor: null, diff: 'First body six' },
  ],
  3: [],
  4: 'fail',
  7: [{ editedAt: '2025-02-20T10:00:00Z', editor: { login: 'maya' }, diff: 'Cut list' }],
};
// A list GitHub cut at its page size lacks the oldest edit.
const CUT = new Set(['7']);

const milestones = [
  { number: 1, title: 'v1', description: 'First', due_on: null, created_at: '2025-01-01T10:00:00Z', closed_at: '2025-03-05T10:00:00Z' },
  { number: 2, title: 'v0', description: 'Zero', due_on: '2025-01-20T00:00:00Z', created_at: '2025-01-01T10:00:00Z', closed_at: '2025-01-20T10:00:00Z' },
  { number: 3, title: 'v2 LATER', description: 'Next', due_on: null, created_at: '2025-03-02T10:00:00Z', closed_at: null },
];
const releases = [
  { tag_name: 'v1.1', name: 'One-one LATER', body: 'Notes', draft: false, prerelease: false, published_at: '2025-03-04T10:00:00Z', author: { login: 'maya' } },
  { tag_name: 'v1.0', name: 'One', body: 'Notes', draft: false, prerelease: true, published_at: '2025-02-01T10:00:00Z', author: { login: 'maya' } },
  { tag_name: 'v1.2', name: 'Draft', body: 'Notes', draft: true, prerelease: false, published_at: null, author: { login: 'maya' } },
];
const boards = [
  { title: 'Roadmap', public: true, url: 'https://example.org/roadmap', createdAt: '2025-01-15T10:00:00Z', items: { totalCount: 3, nodes: [{ createdAt: '2025-01-16T10:00:00Z', content: { number: 4 } }, { createdAt: '2025-01-17T10:00:00Z', content: {} }, { createdAt: '2025-03-06T10:00:00Z', content: { number: 99 } }] } },
  { title: 'Private plans', public: false, url: 'https://example.org/p', createdAt: '2025-01-15T10:00:00Z', items: { totalCount: 0, nodes: [] } },
  { title: 'Board LATER', public: true, url: 'https://example.org/l', createdAt: '2025-03-06T10:00:00Z', items: { totalCount: 0, nodes: [] } },
];
const discussion = (number, [login, assoc], createdAt, lastEditedAt = null, body = `Discussion ${number}`) => ({
  number, title: `Idea ${number}`, body, createdAt, lastEditedAt, authorAssociation: assoc, author: login === null ? null : { login }, category: { name: 'Ideas' },
});
const discussions = [
  discussion(1, ['maya', 'OWNER'], '2025-02-05T10:00:00Z'),
  discussion(2, ['sam', 'NONE'], '2025-02-06T10:00:00Z'),
  discussion(3, ['maya', 'OWNER'], '2025-03-06T10:00:00Z', null, 'Discussion LATER'),
  discussion(4, ['maya', 'OWNER'], '2025-02-07T10:00:00Z', '2025-03-07T10:00:00Z', 'Edited discussion LATER'),
  discussion(5, [null, 'NONE'], '2025-02-08T10:00:00Z'),
];

export const PAGES = {
  'https://example.org/roadmap-post': { ok: true, status: 200, html: '<html><head><meta name="author" content="maya"><meta property="article:published_time" content="2025-02-14T10:00:00Z"><script>var x = "SCRIPT"</script></head><body><h1>Plans &amp; goals</h1><p>We plan to take &lt;small&gt; steps.</p></body></html>' },
  'https://example.org/late-post': { ok: true, status: 200, html: '<meta name="author" content="maya"><meta property="article:published_time" content="2025-03-05T10:00:00Z"><p>Post LATER</p>' },
  'https://example.org/undated': { ok: true, status: 200, html: '<meta name="author" content="maya"><p>No date here</p>' },
  'https://example.org/edited': { ok: true, status: 200, html: '<meta name="author" content="zed"><meta property="article:published_time" content="2025-02-14T10:00:00Z"><meta property="article:modified_time" content="2025-03-09T10:00:00Z"><p>Edited text LATER</p>' },
  'https://example.org/gone': { ok: false, status: 404, html: '' },
  'https://example.org/forum': { ok: true, status: 200, html: '<p>Forum <time datetime="2025-02-20T10:00:00Z">Feb 20</time> thread</p>' },
  'https://example.org/badtime': { ok: true, status: 200, html: '<meta property="article:published_time" content="not a date"><p>x</p>' },
};

export const OTHER_REPO = 'acme/gears';
const other = { [`${OTHER_REPO}#2`]: row(2, '2025-01-02T10:00:00Z', { title: 'Gear issue' }) };

function failure(stderr, exitCode = 1, stdout = '{"message":"boom"}') {
  return Object.assign(new Error(stderr), { stderr, exitCode, stdout });
}

function page(rows, query) {
  const perPage = Number(/per_page=(?<n>\d+)/.exec(query).groups.n);
  const at = Number(/(?:^|&)page=(?<n>\d+)/.exec(query).groups.n);
  return rows.slice((at - 1) * perPage, at * perPage);
}

function searchCount(q) {
  const day = /created:<=(?<day>[\d-]+)/.exec(q)?.groups.day;
  const pool = issues.filter((r) => day === undefined || r.created_at.slice(0, 10) <= day);
  const wantPr = q.includes('is:pr');
  return pool.filter((r) => Boolean(r.pull_request) === wantPr).filter((r) => {
    if (q.includes('is:open')) {return r.state === 'open';}
    if (q.includes('is:merged')) {return pulls[r.number]?.merged_at !== null;}
    return q.includes('is:unmerged') ? r.state === 'closed' && pulls[r.number].merged_at === null : r.state === 'closed';
  }).length;
}

/**
 * `exec("gh", args)` over the recorded project. `calls` logs every endpoint.
 * `hooks.before(endpoint)` may throw to simulate a failure at that call.
 */
export function createRecordedGh({ hooks = {}, calls = [] } = {}) {
  const ok = (value) => ({ stdout: JSON.stringify(value) });
  const exec = async (_cmd, args) => {
    const [, endpoint] = args;
    if (endpoint === 'graphql') {
      const topic = ['userContentEdits', 'projectsV2'].find((name) => args[3].includes(name)) ?? 'discussions';
      const field = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
      calls.push(`graphql ${topic}`);
      hooks.before?.(calls.at(-1));
      if (topic === 'userContentEdits') {
        const found = edits[field('number')] ?? [];
        if (found === 'fail') {throw failure('query failed');}
        return ok({ data: { repository: { issueOrPullRequest: { userContentEdits: { pageInfo: { hasNextPage: CUT.has(field('number')) }, nodes: found } } } } });
      }
      if (topic === 'projectsV2') {return ok({ data: { repository: { projectsV2: { nodes: boards } } } });}
      const size = Number(field('n'));
      const start = field('after') === undefined ? 0 : Number(field('after'));
      const nodes = discussions.slice(start, start + size);
      const isMore = start + size < discussions.length;
      return ok({ data: { repository: { discussions: { pageInfo: { hasNextPage: isMore, endCursor: String(start + size) }, nodes } } } });
    }
    calls.push(endpoint);
    hooks.before?.(endpoint);
    const [path, query = ''] = endpoint.split('?', 2);
    if (path === 'rate_limit') {return ok({ resources: { core: { remaining: 4000, reset: 0 } } });}
    if (path === 'search/issues') {
      const q = decodeURIComponent(/q=(?<q>[^&]+)/.exec(query).groups.q);
      const day = /created:<=(?<day>[\d-]+)/.exec(q)?.groups.day;
      const found = issues.filter((r) => r.pull_request && r.state === 'closed' && pulls[r.number].merged_at === null && (day === undefined || r.created_at.slice(0, 10) <= day));
      return ok({ total_count: searchCount(q), items: /(?:^|&)page=/.test(query) ? page(found.toSorted((a, b) => b.created_at.localeCompare(a.created_at)), query) : [] });
    }
    const parts = path.split('/');
    const [, owner, name, kind, number, sub] = parts;
    if (kind === 'issues' && number === undefined) {return ok(page(issues, query));}
    if (kind === 'issues' && sub === 'timeline') {return ok(page(timelines[number], query));}
    if (kind === 'issues') {return ok(`${owner}/${name}` === REPO ? issues.find((r) => r.number === Number(number)) : other[`${owner}/${name}#${number}`]);}
    if (kind === 'pulls' && sub === undefined) {return ok(pulls[number]);}
    if (kind === 'pulls' && sub === 'files') {return ok(page(files[number].map((filename) => ({ filename })), query));}
    if (kind === 'pulls') {return ok(page(reviewComments[number], query));}
    return ok(page(kind === 'milestones' ? milestones : releases, query));
  };
  return { exec, calls, failure };
}

export const fetchPages = (log = []) => async (address) => {
  log.push(address);
  const found = PAGES[address];
  return { ok: found.ok, status: found.status, text: async () => found.html };
};

export const FIXTURE_HAS_LATER = JSON.stringify({ issues, timelines, releases, boards, discussions, PAGES }).includes('LATER');
