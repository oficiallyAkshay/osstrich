/**
 * lib/products.mjs — `osstrich products --targets <file> [--previous <file>]`:
 * run the rules check and the welcome check for each listed project, order
 * them, and list what changed since the previous output.
 *
 * Order: blocked last, issues-only just before them, the rest by merged
 * share and then by number of fixed issues (both high first). A tie keeps
 * the order of the targets file. A check that fails for a project is
 * recorded on its entry: failed rules read as blocked, a failed welcome
 * check has no merged share and sorts last among the rest.
 */

import { OsstrichError } from './errors.mjs';

const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

export function parseTargets(text) {
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    list = null;
  }
  const ok = Array.isArray(list) && list.length > 0 && list.every((item) => typeof item === 'string' && REPO_RE.test(item)) && new Set(list).size === list.length;
  if (!ok) {
    throw new OsstrichError('CONFIG', 'osstrich products: the targets file must be a JSON list of owner/repo names, each once', { hint: 'for example ["penpot/penpot"]' });
  }
  return list;
}

export function parsePrevious(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!Array.isArray(data?.projects) || data.projects.some((item) => typeof item?.repo !== 'string')) {
    throw new OsstrichError('CONFIG', 'osstrich products: the previous file is not an output of this command', { hint: 'pass a file written by osstrich products --out' });
  }
  return data.projects;
}

const rank = (entry) => (entry.verdict === 'blocked' ? 2 : (entry.verdict === 'issues-only' ? 1 : 0));

export function orderProjects(entries) {
  return entries
    .map((entry, index) => ({ entry, index }))
    .toSorted((a, b) => rank(a.entry) - rank(b.entry)
      || (b.entry.mergedShare ?? -1) - (a.entry.mergedShare ?? -1)
      || (b.entry.issuesWithMergedFix ?? -1) - (a.entry.issuesWithMergedFix ?? -1)
      || a.index - b.index)
    .map(({ entry }) => entry);
}

/**
What changed between two ordered lists of entries. Pure.
*/
export function changesSince(previous, current) {
  const before = new Map(previous.map((entry, index) => [entry.repo, { ...entry, position: index + 1 }]));
  const changes = [];
  for (const [index, entry] of current.entries()) {
    const old = before.get(entry.repo);
    if (!old) {
      changes.push({ repo: entry.repo, change: 'added', position: index + 1 });
      continue;
    }
    for (const field of ['verdict', 'mergedShare', 'issuesWithMergedFix']) {
      if (old[field] !== entry[field]) {changes.push({ repo: entry.repo, change: field, from: old[field] ?? null, to: entry[field] ?? null });}
    }
    if (old.position !== index + 1) {changes.push({ repo: entry.repo, change: 'position', from: old.position, to: index + 1 });}
    before.delete(entry.repo);
  }
  for (const old of before.values()) {changes.push({ repo: old.repo, change: 'removed', position: old.position });}
  return changes;
}

/**
 * Injected: `readRules(repo)` and `readWelcome(repo)`, each resolving to its
 * command's result.
 */
export async function buildProducts({ targets, previous, readRules, readWelcome }) {
  const entries = [];
  for (const repo of targets) {
    const entry = { repo };
    try {
      const rules = await readRules(repo);
      Object.assign(entry, { verdict: rules.verdict, conditions: rules.conditions, rulesReason: rules.reason ?? null });
    } catch (error) {
      Object.assign(entry, { verdict: 'blocked', conditions: [], rulesReason: `rules failed: ${error.message}` });
    }
    try {
      const welcome = await readWelcome(repo);
      Object.assign(entry, {
        mergedShare: welcome.mergedShare,
        closed: welcome.closed,
        merged: welcome.merged,
        issuesWithMergedFix: welcome.issuesWithMergedFix,
        medianDaysToFirstAnswer: welcome.medianDaysToFirstAnswer,
        medianDaysToMerge: welcome.medianDaysToMerge,
        cutOff: welcome.cutOff,
        welcomeError: null,
      });
    } catch (error) {
      Object.assign(entry, { mergedShare: null, issuesWithMergedFix: null, cutOff: true, welcomeError: error.message });
    }
    entries.push(entry);
  }
  const projects = orderProjects(entries);
  return { projects, changes: previous ? changesSince(previous, projects) : null };
}
