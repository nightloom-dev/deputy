# ADR-0016: A Postgres client for `demo-app/`

- Status: accepted
- Date: 2026-12-26
- Machine/author: naezo (lead)
- Task: deputy-8e7.1

## Context

SPEC §3: “only three dependencies”. But the demo app lives on Postgres (SPEC §4), and Node has no Postgres client of
its own (A-19).

## Options

1. Call `psql` from Node. No dependency, but looks odd in a project that is shown on video.
2. The `pg` package.

## Decision

Option 2, only for `demo-app/`. The three dependencies of the spec are for `src/`, `tools/` and `eval/`: `pg` does not
get there.

- `demo-app/package.json` is a separate project with `pg`: it is copied to `work`.
- In the root, `pg` and `@types/pg` are in `devDependencies`, so that `tsc` and tests work after one `npm ci`.
- Tests are `demo-app/test/*.test.ts` and run in the common `npm test`. They take the database from `DATABASE_URL`, each
  creates its own schema. No variable: the test is skipped with a reason.
- CI already has Postgres on `ubuntu-latest`: the workflow starts it and sets `DATABASE_URL`.

## Consequences

- Invariants: no new ones.
- Dependencies: `pg`, `@types/pg`.
- Modules and contracts: `demo`.
