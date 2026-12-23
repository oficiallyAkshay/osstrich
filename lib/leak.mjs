/**
 * lib/leak.mjs — the release and proposal leak check. It runs the same scan
 * as `osstrich scrub` (lib/scrub.mjs, so one detection engine), over a whole
 * public tree, an unpacked release file, or a proposal's parts.
 *
 * The private word list is never in the repository: it comes from the
 * OSSTRICH_PRIVATE_WORDS secret, one term per line in the scrub-terms
 * format. With no list the check stops with a failure; it never passes.
 *
 * The log is public, so a finding names a file and a line and the rule's
 * number, never the matched text (scrub's masked snippet is dropped too).
 */

import path from 'node:path';
import os from 'node:os';
import { OsstrichError } from './errors.mjs';
import { scrubPaths } from './scrub.mjs';

export const WORDS_VARIABLE = 'OSSTRICH_PRIVATE_WORDS';

/**
The word list from the environment: `{ termsText, count }`, or a stop.
*/
export function readWordList(env) {
  const termsText = String(env[WORDS_VARIABLE] ?? '');
  const count = termsText.split('\n').filter((line) => line.trim() && !line.trimStart().startsWith('#')).length;
  if (count === 0) {
    throw new OsstrichError('SCRUB', `the private word list is not set (${WORDS_VARIABLE}), so nothing is checked`, { hint: `set ${WORDS_VARIABLE} from the secret; a run without it stops` });
  }
  return { termsText, count };
}

/**
Printable runs of a file's bytes, one per line: the text a picture's metadata holds.
*/
export function printableRuns(buffer) {
  return buffer.toString('latin1').split(/[^ -~]+/).filter((run) => run.length >= 4).join('\n');
}

const quiet = ({ file, line, rule }) => ({ file, line, rule });

async function scanDirectory({ dir, label, termsText, exec, fs }) {
  const result = await scrubPaths({ paths: [dir], termsText, exec, fs });
  if (result.error) {return { ok: false, findings: [], error: result.error };}
  const findings = result.findings.map((finding) => quiet({ ...finding, file: label(finding.file) }));
  return { ok: findings.length === 0, findings };
}

async function inTempDir({ fs, tmpdir = os.tmpdir() }, fn) {
  const dir = fs.mkdtempSync(path.join(tmpdir, 'osstrich-leak-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
Every tracked file of the repository at `root`.
*/
export function scanTree({ root, termsText, exec, fs, tmpdir }) {
  return inTempDir({ fs, tmpdir }, async (dir) => {
    await exec('git', ['checkout-index', '-a', '--prefix', `${dir}/files/`], { cwd: root });
    return scanDirectory({ dir: path.join(dir, 'files'), label: (file) => file, termsText, exec, fs });
  });
}

/**
The unpacked release file (a .tgz).
*/
export function scanRelease({ tarball, termsText, exec, fs, tmpdir }) {
  return inTempDir({ fs, tmpdir }, async (dir) => {
    const target = path.join(dir, 'release');
    fs.mkdirSync(target);
    await exec('tar', ['-xzf', tarball, '-C', target]);
    return scanDirectory({ dir: target, label: (file) => file, termsText, exec, fs });
  });
}

/**
 * A proposal's title, text and diff, its commit names, and the metadata of
 * each picture named in before or after (found in `outDir`).
 */
export function scanProposal({ proposal, outDir, commits = [], termsText, exec, fs, tmpdir }) {
  return inTempDir({ fs, tmpdir }, async (dir) => {
    const names = new Map();
    const add = (file, label, text) => {
      fs.writeFileSync(path.join(dir, file), text);
      names.set(file, label);
    };
    for (const part of ['title', 'text', 'diff']) {add(`${part}.txt`, `proposal ${part}`, String(proposal[part] ?? ''));}
    add('commits.txt', 'commit names', [...commits, ...(proposal.commits ?? [])].join('\n'));
    for (const part of ['before', 'after']) {
      const file = path.join(outDir, String(proposal[part] ?? ''));
      if (/\.(?:png|jpe?g|gif|webp|svg)$/i.test(String(proposal[part])) && fs.existsSync(file)) {
        add(`picture-${part}.txt`, `picture ${part} metadata`, printableRuns(fs.readFileSync(file)));
      }
    }
    return scanDirectory({ dir, label: (file) => names.get(file), termsText, exec, fs });
  });
}
