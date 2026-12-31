# ADR-0015: The contract is in code, and the gaps of the spec are closed

- Status: accepted
- Date: 2026-12-26
- Machine/author: naezo (lead)
- Task: deputy-8e7.1

## Context

We freeze the contract before the code. SPEC §5, §7, §8 and §10 left places where modules would agree differently:
A-20, A-22 … A-25, A-37, A-39, A-46.

## Options

1. Only the types from SPEC §5, each module closes the gaps itself. Three workers give three answers.
2. `zod` schemas in `src/contract.ts`, types are inferred from them, the gaps are closed here.

## Decision

Option 2. The fields from the spec are not renamed or removed, only added.

| Gap | Decision |
| --- | --- |
| A-20: pure `decide.ts` and async `decide(input)` | `applyRules` is pure, `makeDecide` wraps it: cards, `judge` and clock come as arguments |
| A-22: “only `status` and the owner's fields change” | Outcome fields are written once, from empty |
| A-23: several questions in one call | `makeDecide` calls `judge` for each question and puts the answers into one `Verdict`. `needsOwner` if at least one needs it. At least one `hold` makes the whole call `hold` |
| A-24: `drift` and “slipped through” look the same | `drift`: noticed, Claude is asked to revert. New event `slipped`: not reverted by the end of the turn; sent before `deferred`, `done` and `stopped` |
| A-25: no cost for a pause, time and “stop” | `costUsd` and `turns` in `deferred`, `done`, `stopped` are for the segment since `POST /run`. New `POST /stop`. New event `stopped` with reason `turns`, `budget` or `request`. `night` counts time: when it is up, `/stop` |
| A-37: `rules` and `limits` after a restart | `runs.rules_json`, `runs.limits_json` |
| A-39: statuses | The list is in `contracts/db.md` |
| A-46: where the `/try` counters are | A fourth table, `try_log` |
| Reasons for a stop and a failed checkpoint | `runs.stop_reason`, `decisions.checkpoint_error`: the report has to show them |

Also decided:

- `resume` on a run that waits after `deferred` is `202`, not `409`.
- Functions between modules are contract types too: `Classify`, `DriftTracker`, `Judge`, `Decide`, `Sprites`, `Night`.
  The database type is exported by `src/deputy/db.ts`: only neighbours on the same machine use it.
- Night limits are `NightLimits` with hours. The runner gets the remainder for the segment.
- `src/contract.ts` is closed to the worker. A field is missing: a `decision` to the lead.

## Consequences

- Invariants: INV-10, INV-11, INV-20 go to the active ones.
- Dependencies: no new ones, `zod` is allowed by ADR-0003.
- Modules and contracts: all files of `contracts/`; `runner`, `night`, `db`, `web`, `decide`, `judge`, `drift`.
- Cost of a mistake: the `slipped` and `stopped` events and the cost in `deferred` rest on SDK fields that H-3 will
  show. If it gives no cost before a pause, then `costUsd: 0`, we count the night budget by `done` and say so in the
  report.
