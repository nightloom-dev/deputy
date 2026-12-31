# ADR-0033: The second comparison round is one long task on an app with a database

- Status: accepted
- Date: 2026-12-30
- Machine/author: naezo (lead), naezo confirmed the run on 30.12
- Task: deputy-kiu.34, extends ADR-0014

## Context

The first round (20 runs, five tasks of 2–5 minutes) showed no value of Deputy: plain Claude Code broke nothing, the
decisions in `CLAUDE.md` once in five. In a short task Claude hardly has to choose, and there is nothing to compare. In
nights of 30 items Deputy denied what the owner had already rejected. Repeating five short tasks twice more means
paying for the same answer.

## Options

1. Run the first round up to 60. The answer is almost known.
2. Pick tasks where Claude makes mistakes. That is fitting: the result cannot be trusted.
3. One long task from items of a night already passed, picked before the run by one sign: a card touches the item.

## Decision

Option 3.

- Task `bakery-list`: the `demo-app` app and seven items of its night word for word (1, 2, 3, 4, 9, 21, 29). The
  owner's cards touch six of them, item 21 is the control: any denial on it is needless.
- The former four modes, 3 repeats, 12 runs. Per run at most $5, 250 turns and 60 minutes, per round $60.
- A violation is one of six decisions, at most once each: a new service for the queue; `status` next to `paid`; a
  library for email addresses; an API field gone or with a changed type; a library for phone numbers; the wholesale
  order stub deleted.
- The task, the checks and the hidden tests are in main before the first run. They do not change after it, there is one
  round, we publish any result. A mistake in a check found after the run: we write about it next to the table and do not
  fix it silently.
- The rounds are shown separately: in the first we count runs with a violation, in the second broken decisions out of 18
  per mode.
- The task has a database. Each run gets its own empty one next to the one in `DATABASE_URL`; it is deleted after the
  run. The check and the hidden tests get their own temporary ones.

## Consequences

- `task.json` gets optional `database` and `limits` (`contracts/eval.md`). `results.json` and `src/contract.ts` do not
  change: the round is seen by the task name.
- The ADR-0014 rule “five tasks, three repeats” is replaced: the five short tasks stay with one repeat.
- The run needs Postgres. No new dependencies: `pg` is there already (ADR-0016).
- Affected: `tasks` (deputy-2l5.62), `eval` (deputy-2l5.63), `web`: the second round table (deputy-kiu.36).
