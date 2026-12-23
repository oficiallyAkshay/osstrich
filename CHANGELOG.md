# Changelog

## Unreleased

### Breaking: osstrich keeps nothing between runs

- The state folder is gone. `stateDir` in `.osstrich.json` and the `OSSTRICH_STATE_DIR` variable no longer exist. A config that sets `stateDir` now stops with one message that names the replacement, `--out <path>`.
- `discover` and `build` take `--out <path>`: the run folder is made there and stays. With no `--out`, the files a run needs go in one temporary folder, removed at the end, on a failure and on an interrupt (`SIGINT`, `SIGTERM`), and the command prints the results as one JSON object on stdout; the progress lines go to stderr.
- `discover --resume`, `build` with no target and `status` work only from a folder the caller names with `--out`. `status` is now `status --out <path> [--run <id>]`.
- `init`, `config set` and `env set` still write the file you ask them to write in the current repository, and nothing else.
- A state folder that an earlier version made in your home folder is never deleted; keep it or remove it yourself.
- Migration: delete `stateDir` from `.osstrich.json`, and pass `--out <path>` wherever you used to read a run back.
