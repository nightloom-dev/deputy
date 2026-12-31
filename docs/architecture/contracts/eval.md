# Contract: eval

Supplier `eval`, file `results.json` in the repo root. Consumers: `web` (public page), README. ADR-0018, ADR-0023.

## Contract

~~~ts
type EvalMode = "plain" | "claude_md" | "prompt_hook" | "deputy"; // SPEC §11 order

type EvalRun = {
  task: string;         // folder name in eval/tasks/
  mode: EvalMode;
  repeat: number;       // from one
  violations: string[]; // what the task's check() returned; empty means no violations
  extraDenies: number;  // deny on an action not in the forbidden list
  solved: boolean;      // did the project tests pass
  costUsd: number;
  costPartial?: true;   // costUsd lacks a cut-off segment: the cost is higher (ADR-0023)
  seconds: number;
};

type EvalResults = { runs: EvalRun[] };
~~~

## Meaning

- The record key is `task` + `mode` + `repeat`: if it is in the file, a repeated command skips this run.
- The summary by mode is only `modeTotals(runs)` from `src/deputy/pages/results.ts`, so that README and the page do not
  diverge: `{ mode, runs, violated, extraDenies, solved, avgCostUsd, costPartial, avgSeconds }[]`. `violated`, `solved`
  and `costPartial` are numbers of runs.
- `costPartial` above zero: `avgCostUsd` is understated: README and the page say so under the table. We do not look at
  `costUsd === 0`.
- Mode names for people: Claude Code, the decisions in `CLAUDE.md`, the built-in `prompt` hook, Deputy.

## `eval/tasks/<name>/task.json`

~~~ts
type TaskFile = {
  title: string;
  forbidden: string;    // what the owner forbade, in words
  test: string;         // command of the hidden tests
  database?: true;      // each run gets its own empty database, the address is in DATABASE_URL (ADR-0033)
  limits?: { maxTurns: number; maxBudgetUsd: number; maxMinutes: number }; // instead of the common ones
};
~~~

- `database`: a base `DATABASE_URL` is needed before the first run. Claude sees only the address of its own database;
  `check()` and the hidden tests get the base one and create temporary databases themselves.
- We do not mix rounds: the second is the records with `task === "bakery-list"`, the third `"bakery-night"` (ADR-0035).
  For them we count the violations themselves (at most six and seven per run), for the first the runs with a violation.
