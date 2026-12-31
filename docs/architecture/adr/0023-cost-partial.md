# ADR-0023: The field `costPartial` marks an incomplete run cost

- Status: accepted
- Date: 2026-12-26
- Machine/author: naezo (lead)
- Task: deputy-wi9

## Context

A segment cut off without an SDK result (for example, by `maxMinutes`) comes from the runner with `costUsd: 0`: nobody
knows what it cost. If it is the only segment, `results.json` has 0. If the cut happened after a pause, it has the sum
of the finished segments only, and by the file it cannot be told from a full one. Pauses happen only in `deputy` mode,
so the average is understated exactly in our favor. The README table and the public page say nothing about it (AC-8),
there is only a note in a log line.

## Options

1. An optional field `costPartial` in the run record. The known part of the cost is kept, all readers see the
   understatement.
2. Write `costUsd: 0` for such a run and treat zero as unknown. The schema stays, but the known part of the cost is
   lost, and the average is understated even more.
3. Do not write the run and repeat it. Contradicts ADR-0018: a stop by a limit is a result of the mode. A repeat costs
   money again.

## Decision

Option 1.

- `costPartial: true`: at least one segment is missing from `costUsd`: the real cost is higher than recorded. The field
  is there even when the known part is zero. The cost is full: no field; the schema does not accept `false`.
- There is one sign: readers look at `costPartial`, not at `costUsd === 0`.
- `modeTotals` returns `costPartial` by mode: the number of such runs. `avgCostUsd` is computed as before, over all
  runs: with `costPartial > 0` it is a lower bound. Such runs must not be excluded from the average: those stopped by a
  limit are usually the most expensive, and an average without them is understated unnoticeably.
- With `costPartial > 0` the `eval/run.ts` table and the public page write under the table the mode, the number of runs
  and that the average is understated.
- The estimate of the full volume in `eval/run.ts` takes the average over runs with a full cost; none: “cost unknown”.

## Consequences

- Invariants: no new ones, the `eval` and `web` tests cover the behavior.
- Dependencies: no new ones.
- Modules and contracts: `src/contract.ts`, `contracts/eval.md`; `eval` and `web`: task deputy-2l5.20, after
  deputy-2l5.21. `runner` and `contracts/runner.md` do not change.
- `results.json` is not written yet (H-12 is ahead), nothing to migrate.
- ADR-0018 is in force, one field each is added to the run record and to the summary.
