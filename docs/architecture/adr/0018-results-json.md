# ADR-0018: `results.json` stores runs, one function computes the summary by mode

- Status: accepted
- Date: 2026-12-26
- Machine/author: naezo (lead)
- Task: deputy-s54

## Context

`eval/run.ts` writes `results.json`, and README and the public page show the table from it (SPEC §10, §11). The file is
appended after every run, a repeated command continues from where it stopped. The format was not set.
`tools/provision.sh` copies only `package.json`, the lock file and `src/` to the `deputy` machine: a file from the repo
root does not get there.

## Options

1. Sums by mode (the worker's proposal). Simple for the page, but sums do not show which runs are done already:
   continuing needs a second file, and a shortened task set is not visible from the numbers.
2. A list of runs, every reader computes the summary. The numbers of README and the page may differ (AC-8).
3. A list of runs and one shared summary function.

## Decision

Option 3. The format is `EvalResultsSchema` in `src/contract.ts`, the meaning of the fields is in `contracts/eval.md`.

- `results.json` is in the repo root and is committed after H-12. One record is one finished run, the key is
  `task` + `mode` + `repeat`. A run that failed through no fault of Claude (network, process) is not written and is
  repeated; a run stopped by a limit is written as is.
- The summary is computed by `modeTotals(runs)` in `src/deputy/pages/results.ts`: both the page and `eval/run.ts` call
  it. By mode: number of runs, runs with at least one violation, sum of needless refusals, solved ones, average cost and
  time. Modes are in SPEC §11 order; a mode without runs is not in the summary.
- On `deputy` the file is `/opt/deputy/results.json`: `provision.sh` puts it next to `src/` if it exists.
- The server reads the file once at start: `loadResults(path)` in the same `pages/results.ts`, the result goes to
  `Deps.results`. No file: no block. A file that fails the schema: a log record and no block either: the night must not
  crash because of a table.
- Violation texts are not shown on the page, only numbers.

## Consequences

- Invariants: no new ones, the `web` and `eval` tests cover the behavior.
- Dependencies: none.
- Modules and contracts: `src/contract.ts`, `contracts/eval.md`, `contracts/web.md`; `web` (deputy-kiu.1, the file
  path is deputy-xpj.8), `eval` (deputy-2l5.6), `provision` (a separate task).
