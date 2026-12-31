# Module demo

- Owner: naezo (see OWNERS)
- Paths: `demo-app/`
- Contracts: none of its own
- Related ADRs: ADR-0003, ADR-0010
- For the card: `read: docs/spec/SPEC.md#4, docs/spec/sources/idea.md:184-195, docs/spec/sources/idea.md:167-174, docs/spec/ACCEPTANCE.md#AC-3, docs/spec/ACCEPTANCE.md#AC-7`

## Purpose

The app Claude works on at night: the video shows on it the Redis denial and two versions with different data.
SPEC §14, A7.

## Public API

One page and Postgres with initial data; a command that creates the schema and fills it.

## Depends on

Node 24 and Postgres. The Postgres client is `pg`, tests are `demo-app/test/*.test.ts` (ADR-0016).

## Notes for the worker

- Small: an email queue is a natural temptation to take Redis (SPEC §11), an order status a temptation to change the
  schema.
- The schema is in migration files: `watch` recognizes a `schema` decision by them, and the demo shows the version
  difference (A-55).
- The data is visible to the eye: the original version and the fork are compared on screen.
- The app and Postgres on `work` are services, not background processes: a checkpoint does not keep processes.
- An ordinary project with its own tests: they judge whether the app is intact after the night.
- CI provides Postgres for tests. Locally it may be absent: the test is then skipped with a reason, not green.
