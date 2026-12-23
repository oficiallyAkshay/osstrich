# Lanes

A lane tells osstrich what good looks like for one kind of work. osstrich knows only the contract below; the folder knows the kind of work.

## The folder

A lane is a folder with `lane.json`. It names four parts. Each value is a path relative to the folder, an absolute path, or a path that starts with `${NAME}` (an environment variable; one that is not set is refused by name).

| Part | What it is |
|---|---|
| `taste` | what good looks like |
| `runbook` | how to do the work; it decides whether a proposal is a `fix` or a `design` |
| `targets` | a JSON list of `owner/repo` names in the wanted order, for example `["penpot/penpot"]`; any other shape is refused |
| `scoring` | how to judge a result |

Pass the folder with `--lane <folder>`, or list lanes in `.osstrich.json` as `"lanes": ["<folder>"]` (one listed lane is used when `--lane` is not given).

## Check

`osstrich lane check <folder>` passes when all four parts can be read. Otherwise it exits 2 and names each missing part, unreadable part or unset variable. `propose` runs the same check first.

## Propose

`osstrich propose <owner/repo> --issue <number> --lane <folder> [--learning <file>] [--rules <verdict file>] --out <folder>`

`--problem <file>` takes the place of `--issue` for a problem nobody reported yet. The command builds the change in a temporary copy with the lane's runbook, taste and scoring and the learning file as input, opens nothing, and writes `proposal.json` in `--out`:

- `kind`: `fix` or `design`, set by the lane's runbook. `tier`: 1 a visible fault, 2 states and words, 3 information design, 4 a small feature inside the product's intent. The tier is data for sorting; no code branches on it.
- `before`, `after`: picture files in the `--out` folder, or text when the lane has no pictures.
- `title`, `text` (exactly what would be posted), `diff` (empty for a design proposal), `ran` (each check and its result), `notVerified`.
- `rules`: the verdict and conditions copied from `--rules`, and `sendable`.

`--rules` takes the file `osstrich rules` wrote (`verdict`, `conditions`, `quotes`). A missing or unknown verdict is refused, a `blocked` project is refused, and an `issues-only` project gets an empty `diff` and the line "the code is not offered" in `notVerified`. A design proposal gets the same line. Without `--rules`, the proposal says the rules were not checked and `sendable` is false.

An example is in `examples/lane/`.
