# ADR-0019: “Continued once” is stored in the database

- Status: accepted
- Date: 2026-12-26
- Machine/author: naezo (lead)
- Task: deputy-nmi

## Context

`work` restarted in the middle of a turn: the session is continued once, it falls again: `failed` (SPEC §7, AC-23).
`night.ts` keeps this flag in memory. A restart of `deputy` clears it, and the night can be continued once more. `runs`
has no field for it.

## Options

1. A column `runs.continued`, written before `POST /run`. `deputy` fell between the write and the request, and `work`
   lost the turn: the night becomes `failed` although there was no continuation.
2. The same column, written after `202`. A fall between them gives a second continuation, which the spec forbids.
3. Leave it in memory and record the limit in the assumptions. The SPEC §7 violation remains.

## Decision

Option 1. For an error in a rare window we choose a stop, not an extra turn.

- `runs.continued INTEGER NOT NULL DEFAULT 0`. In `Run`, `continued: boolean`, in `RunPatch`, `continued?: true`:
  the flag is never taken back.
- One flag per run, not per segment: a successful continuation does not reset it. A redo is a new `runs` row with its
  own flag.
- `night` reads the flag from the database and writes it before `POST /run`. `Watch` no longer has a `continued` field.
- It is set where `once()` is now: `work` lost our turn. Repeats of one `POST /run`, the answer to `deferred` and a
  first start that did not reach the runner do not count as a continuation.
- An old database: `CREATE TABLE IF NOT EXISTS` does not add the column. `openDb` checks `pragma_table_info('runs')`
  and, if the column is missing, runs `ALTER TABLE runs ADD COLUMN`. No rows are lost. We add no general migration
  mechanism.

## Consequences

- Invariants: no new ones, the `night` and `db` tests hold the rule.
- Dependencies: no new ones.
- Modules and contracts: `contracts/db.md`; `db`, `night` in one task, deputy-xpj.19.
- What to continue the turn with is decided by deputy-0tj. That does not change the place of the flag.
