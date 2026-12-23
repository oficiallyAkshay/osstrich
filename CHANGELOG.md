# Changelog

## Unreleased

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
