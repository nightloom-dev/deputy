# ADR-0022: `slipped` is sent before `error` too

- Status: accepted
- Date: 2026-12-26
- Machine/author: naezo (lead)
- Task: deputy-zds

## Context

By ADR-0015 `slipped` is sent before `deferred`, `done` and `stopped`. After `error` the night may continue, and the
tracker of the new segment takes what is on disk as allowed. A change that was not reverted thus becomes silently
accepted: the log keeps `drift`, the report has no “slipped through”. This breaks the point of AC-20: in the morning the
owner does not learn of an edit without a decision.

`night` writes `slipped` into the decisions no matter which event comes next.

## Options

1. Send `slipped` before `error` too. Only `runner` changes.
2. Leave it as is and record the gap. Cheap, but an SDK failure hides the edit from the owner.
3. Pass the accepted state between segments. That would also cover a process restart, but the tracker would have to be
   stored on disk.

## Decision

Option 1: `slipped` is sent before any outcome of a segment: `deferred`, `done`, `stopped` and `error`.

- For `error`, on all paths inside a segment: an SDK result with an error, an exception from `query`, the end of the
  stream without a result.
- `error` matters more: if the comparison itself crashed, `error` is still sent with the original text, the comparison
  failure goes to `console.error`.
- Per segment `slipped` is sent at most once, even if the failure happened after it.
- An interrupted allowed call is accepted before the comparison, as before the other outcomes.

A restart of the `runner` process in the middle of a segment is not covered: the new process writes `error`, and it has
no tracker. The log keeps `drift` if it had time to be sent. Recorded in A-57.

## Consequences

- Invariants: no new ones, the AC-20 tests in `src/runner/server.test.ts` hold the rule.
- Dependencies: no new ones.
- Modules and contracts: `contracts/runner.md`; `runner`: task deputy-x7h.17. `src/contract.ts`, `night`, `db` and the
  pages do not change.
- ADR-0015 is in force, only the list of outcomes before which `slipped` is sent changes.
