# Contributing

Thank you. osstrich exists to make contributing easier, so contributing to it should be easy too.

## Before you start

- For anything bigger than a typo, open an issue first and say what you are seeing. Two sentences is enough.
- Check the open issues; someone may already be on it.
- The agent block is [AGENTS.md](AGENTS.md) at the repo root; read it before wiring osstrich into a CI job or another agent.

## Install and run

Install the package from the tarball GitHub attaches to each release:

```sh
npm install --global https://github.com/oficiallyAkshay/osstrich/releases/latest/download/osstrich.tgz
```

`gh`, `gitleaks`, and any headless coding agent CLI (for example `claude -p` or `codex exec`) must be on PATH for the judgment phases, along with Node 22 or newer.

```sh
osstrich init
osstrich discover --out ./runs
osstrich discover --build --headless --out ./runs
osstrich build owner/repo#123 --out ./runs
osstrich rules owner/repo
osstrich welcome owner/repo
osstrich products --targets targets.json
osstrich lane check examples/lane
osstrich status --out ./runs
```

`osstrich --help` prints the command table (`init`, `config`, `env`, `status`, `study`, `discover`, `build`, `rules`, `welcome`, `products`, `lane`, `propose`, `scrub`, `leak`, `recheck`, `record`), one line each. `osstrich study collect <owner/repo> --out <folder>` saves a project's decision record (issues, pull requests, direction sources, outside pages) for study; it only reads, writes only to the folder named, and `--until <date>` keeps out everything made after that day (`--limit`, `--rejected <n>` reads up to n pull requests closed unmerged first, outside the limit, `--jobs <n>` reads n items at once (default 4; a stopped run continues on the same folder), `--cited <learning file>` and `--sources <file>` are in `osstrich --help`). `osstrich study write --from <folder> --out <file>` turns that record into a learning file (a project, a day, six sections; every lesson is one claim about how this team decides, with a confidence, its sources and the date of the newest: a habit its decided cases show, with counters, or whole sentences members wrote, and the project's own pages and releases count as member words for section 4 inside 6 months; a section the record cannot answer says so; `--issues-only` is for a project that takes no outside pull requests). `osstrich study check <file> --from <folder>` is code, not a model: it checks each quote (a whole sentence of its source, and a lesson is never only its quote), link, member and date (a section 4 statement is at most 6 months old) against the record and exits 1 on a fault. `osstrich study update <file> --from <folder> [--ours <file>] --out <file>` carries a learning file to a newer record; it collects the items and pages the file cites, and the items in the `--ours` list, itself when the record lacks them. A new case adds or strengthens a lesson. A counted lesson is retired only when newer cases flip its claim (the other habit of the same family now wins). A quoted lesson is retired only when a member's newer statement of the same section says the opposite, which the configured `claude -p` model judges for each pair (given as the two sentences; with no model, nothing quoted is retired). A retired lesson goes to a short retired list with what ended it. A member's words on an item in the `--ours` list are history like any other and are marked `ours: yes`. A direction lesson whose source is older than 6 months on the update day is dropped, and a full file drops its least used and oldest lessons first. The new file passes `study check`; a second run with the same record changes nothing. `osstrich study test <owner/repo> --file <learning file> --from <folder> --out <file> --knowledge-ends <date>` asks whether the file predicts decisions made after its day (merged or rejected, what outside issues get taken up, and the size of merged outside pull requests), with a model that has no tools and no web, and writes the sealed hidden items, their hash and the report to the file named; it exits 1 unless all three tests pass. `osstrich discover --help` prints every flag and argument of `discover`, `build`, `rules`, `welcome`, `products`, `scrub`, `leak`, `recheck` and `record`.

`osstrich config set` saves a number for `maxFileBytes` and a comma-separated list for `ignore`, `skipDirs`, `stopwords` and `workaroundNotes` (`osstrich config set skipDirs node_modules,dist`); every other key takes the text as given.

## How it thinks

Two flow diagrams walk `discover` and `build` step by step, marking which parts are deterministic, which are judgment calls, and where a human green light is required: [skill/references/how-it-thinks.md](skill/references/how-it-thinks.md).

## The bar, which is the skill's own bar

- **Write the failing test first**, run it against the unpatched code, then fix. The test is the reproduction.
- **Smallest diff that fixes the root cause.** Not the smallest diff that plausibly helps.
- **Match the file you are in.** Its comment density, its shape, its naming. Consistency beats an abstract standard.
- **Tests go where tests for that area already live.** New files only when the existing convention uses them.
- **Say what ran, with counts.** "Tests pass" is not a claim; "41 passed, 0 failed" is.
- **No internal names, private paths, or personal details** in commits, PR bodies, or examples.

## AI-assisted contributions

Welcome. Keep the attribution trailer on the commit (`Co-Authored-By: <model> <noreply@...>`) so readers know how the change was made. You are still the author; you still read the diff.

## Licensing

No contributor agreement. By opening a pull request you agree your contribution is licensed under this repository's license.

## Pull request shape

Symptom, then root cause, then what changed, then what ran. Short beats thorough. If it relates to an existing PR or issue, say so and be kind about it.

## Releases

No release waits for a schedule, and no person raises a version number. Each pull request decides if it is a release, and the merge cuts it. A release is due when a file users run changed since the newest release tag: a path that `package.json` lists in `files` (`bin`, `lib`, `skill`, `README.md`, `LICENSE`), or `package.json` itself. A change of only words elsewhere, tests, scripts or CI files is not due. The job `release due` in the pull request's checks succeeds when the release is due, this pull request included, and is skipped when it is not; it writes nothing and is not a required check. A push to main starts `release.yml`, which runs the same decision (`scripts/release-due.mjs`), runs the tests and the private word check on the tree and the package, and then cuts one release with the next version: the newest release tag with its patch number raised. Two merges close together queue one run at a time; a later run covers what an earlier one missed by comparing with the newest release tag, and a repeated run finds nothing due. A start by hand (Actions, release, Run workflow) makes the same decision. The private word list is never in the repository: it is the repository secret `OSSTRICH_PRIVATE_WORDS`, one term per line, which the maintainer sets by hand (`gh secret set OSSTRICH_PRIVATE_WORDS < <file of terms>`). Without it the release stops at the word check and publishes nothing, and the `release due` check of a due pull request from this repository warns of it before the merge. A failed release run opens one issue named "Release failed"; a push to main or a start by hand retries, and the run that succeeds closes the issue. Versions stay in the 0.0.x series until the maintainer says otherwise.

## What CI runs

`npm install` and `npm ci` also point git at the tracked `.githooks` folder, whose pre-push hook runs ESLint, so a lint error stops the push on your machine instead of in CI. This setting makes git ignore hooks in `.git/hooks`, such as those `pre-commit install` adds; `git config --unset core.hooksPath` turns it off.

| Check | Runs on | Blocks merge |
| --- | --- | --- |
| test suite with coverage | `test`, on Node 22 and 24 | yes |
| coverage upload | `test`, Node 24 only | no |
| pre-commit hooks (eslint; the gitleaks hook is skipped in CI, as it sees only staged files, and actionlint and zizmor run in `repo-checks`) | `lint` | yes |
| pinact (every action pinned to the commit its version comment names) | `pins-and-secrets` | yes |
| secrets scan over the whole history (gitleaks-action, not a pre-commit hook here since it needs history a hook never sees) | `pins-and-secrets` | yes |
| zizmor, actionlint, spillproof (new commits only, general rules only, no private list), osv-scanner (only a hole the pull request adds), lychee (links between the repository's own files), knip | `repo-checks`, pull requests | yes |
| lychee-outside (links to other sites), jscpd (copies, listed in the run summary) | `repo-checks`, pull requests | no, warns only |
| release due (skipped when the pull request changes only words, tests or CI files) | `release due`, pull requests | no |
| gate | `ci` | yes |
| README, CONTRIBUTING and docs check, every count badge run and verified | `readme check`, push to main, pull request and weekly | no |
| dependency audit (`npm audit`) | `audit`, weekly and on a pull request touching `package-lock.json` | no |
| dependabot auto-merge | pull requests from Dependabot | no, it only arms auto-merge; the checks above still gate the merge itself |
| codeql | push, pull request and weekly | no, results in the Security tab |
| scorecard | push to main and weekly | no |
| clonometer clone/view counter | daily schedule | no |
