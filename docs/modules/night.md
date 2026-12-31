# Module night

- Owner: naezo (see OWNERS)
- Paths: `src/deputy/night.ts`, `src/deputy/night.test.ts`
- Contracts: none of its own, consumes `contracts/runner.md`, `contracts/decide.md`, `contracts/sprites.md`, `contracts/db.md`
- Related ADRs: ADR-0005, ADR-0006, ADR-0010, ADR-0019
- For the card: `read: docs/spec/SPEC.md#4, docs/spec/SPEC.md#7, docs/architecture/contracts/runner.md#Contract, docs/architecture/contracts/sprites.md#Contract, docs/architecture/contracts/db.md#Contract, docs/architecture/contracts/decide.md#Contract` and the needed scenarios from AC-21 … AC-26

## Purpose

The night loop, recovery from failures and redo. SPEC §14, A5 and A8.

## Public API

Start a night; continue the unfinished on start; redo a decision. `web` calls these functions.

Optional `appUrl(sprite)`: the app address, written to `runs.app_url` when a run is created (A-63).

For the entry point (`src/deputy/server.ts`): `makeKeepAwake()` from `night.ts` is the real keep-awake, passed to
`makeNight` as the `keepAwake` argument.

## Depends on

`src/contract.ts`; `decide`, `sprites`, `db`, the runner HTTP client, keep-awake and the clock are arguments.

## Notes for the worker

- Split into tasks: the normal loop; failures and recovery; limits; redo. Each with its own set of ACs.
- The order is fixed: `pending` record → checkpoint → decision → write result → `resume`. Recovery rests on it.
- The SPEC §7 failure table is a list of tests. The fake runner can drop the connection, crash and repeat events.
- On start: a `pending` decision without a result is decided again and continued; with a result but no delivered
  `resume`, send it again. On `409` look at `/state`.
- A `work` restart is continued once per run: the sign is `runs.continued`, not memory (ADR-0019).
- Checkpoint not created: the night goes on, the decision has no `checkpoint_id`, the reason is saved.
- Night limits are `NightLimits`. A stretch's `limits` get the remainder: `costUsd` and `turns` of past stretches are
  subtracted. Time is up: `POST /stop`.
- Redo: the owner's answer goes to `resume` directly, without `decide()` (A-43). Fork events are read from the number of
  the original decision's `deferred`, a foreign `runId` is skipped (A-41).
- Keep-awake: 15 minutes, extended every 10, released at the end, on error too.
- Timers in tests are fake.
