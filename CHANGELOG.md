# Changelog

## Unreleased

### Added: study write states a direction lesson from what a project shipped

- When an area (a label of merged pull requests, such as editor or sdk) recurs in at least 3 member releases of the 6 months before the day, section 4 gets a seen lesson that cites those releases with a word for word quote from each. `study check` and `study update` hold it to the same rule. A saved page that gives no date of its own is dated by the newest release date it lists.

### Added: study collect --rejected reads pull requests closed unmerged first

- `--rejected <n>` reads up to n pull requests closed unmerged, newest first and outside `--limit`, before the main walk, so a record fitted to a small `--limit` still holds the 40 rejected pull requests that section 3 needs. A rerun on the same folder reads nothing twice. GitHub search answers at most 1000 results, so n above that reads fewer.

### Fixed: study collect leaves half of the GitHub limit for others

- `study collect` used every call the hour allows, so anything else on the same sign-in was refused until the reset. It now reads the limit from each answer and waits for the next hour when under half is left. A large project takes about twice as long. After a refusal it waits for the reset that answer names; `gh api rate_limit` can show calls left when there are none.

### Changed: study write states lessons that separate

- A `seen` lesson about a pull request or an issue is now a contrast: the rate of a trait among merged pull requests (or taken issues) against its rate among pull requests closed unmerged (or issues left alone), with both rates in the sentence. It is written only when each side holds 3 cases and the rates differ by 20 points or more; a trait that does not separate gives no lesson. The base-rate lessons ("a merged pull request carries a test file: 187 of 265") and the lessons that counted only one side are gone. The size range rule is unchanged.

### Changed: study write fits the size range to older pull requests and says when too few were rejected

- With 20 or more sized pull requests, the stated size range is fitted to the older 70 percent and kept only if 8 of 10 of the newest 30 percent sit inside it, so the file's range holds on pull requests it did not see. When the record holds fewer than 40 pull requests that a member closed unmerged, section 3 says so with the count: too few to learn signals that separate merged from rejected pull requests.
- When the narrowest run of pull requests misses the newest ones (sizes with a long tail), `study write` takes the next narrowest run that holds 8 of 10 of them, instead of stating no size range.

### Fixed: study collect goes on past one missing item

- When GitHub answers 404 or 410 for one issue or pull request, `study collect` leaves it out, saves its number and the reason in the manifest, and goes on. A resumed run does not ask for it again, and the printed counts say how many items were left out. Any other failure still stops the run.
### Added: osstrich study test

- `study test <owner/repo> --file <learning file> --from <folder> --out <file> --knowledge-ends <date>` asks whether a learning file predicts decisions after its day, in three tests: merged or rejected for the newest 30 closed pull requests from occasional outsiders (the file must beat no file and the common answer), the 20 outside issues most likely to be taken up (the file's picks must hold more taken-up issues than picks without it), and the share of merged outside pull requests inside the file's stated size range (80 percent or more; the range must leave out a quarter of the record's pull requests).
- Each item is shown as it was when opened, with no comment, label, state or result, and no size or file list that includes commits pushed after opening. An edited item is shown with its title and body as first written, read from GitHub's edit history; one whose first text cannot be read is left out and counted. The model runs with no tools and no web (`claude -p` only), the same prompt with and without the file.
- The hidden items and their answers are written to `--out` with a SHA-256 hash before the first question. The report holds the model, every count, every miss, and pass, fail or too small for each test. Fewer than 30 pull requests, 40 issues or 10 merged changes is too small, and a tie is a fail. The command refuses a window that starts inside the model's stated knowledge, a hidden item opened on or before the file's day, and a range of everything. Exit 1 unless all three pass.

### Added: osstrich study write and study check

- `study write --from <folder> --out <file>` turns a collected record into a learning file with six sections, each lesson a sentence with a confidence (`stated` or `seen`), its sources and the date of the newest. `--issues-only` is for a project that takes no outside pull requests.
- `study check <file> --from <folder>` checks the file against the record in code: quotes word for word, links, members, three cases for `seen`, direction words from the six months before the day, and the line limits. Exit 1 on a fault.

### Breaking: osstrich keeps nothing between runs

- The state folder is gone. `stateDir` in `.osstrich.json` and the `OSSTRICH_STATE_DIR` variable no longer exist. A config that sets `stateDir` now stops with one message that names the replacement, `--out <path>`.
- `discover` and `build` take `--out <path>`: the run folder is made there and stays. With no `--out`, the files a run needs go in one temporary folder, removed at the end, on a failure and on an interrupt (`SIGINT`, `SIGTERM`), and the command prints the results as one JSON object on stdout; the progress lines go to stderr.
- `discover --resume`, `build` with no target and `status` work only from a folder the caller names with `--out`. `status` is now `status --out <path> [--run <id>]`.
- `init`, `config set` and `env set` still write the file you ask them to write in the current repository, and nothing else.
- A state folder that an earlier version made in your home folder is never deleted; keep it or remove it yourself.
- Migration: delete `stateDir` from `.osstrich.json`, and pass `--out <path>` wherever you used to read a run back.
