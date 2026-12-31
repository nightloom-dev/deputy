# ADR-0014: We prove the value by comparing four modes

- Status: accepted
- Date: 2026-12-25
- Machine/author: naezo, decided in the spec (SPEC §11)

## Context

Claude Code already has hooks where a model decides (idea, “Why not Claude Code itself”). We have to show that our
mechanism is better.

## Options

The spec compares no alternatives.

## Decision

- Modes: plain Claude Code; the decisions in `CLAUDE.md`; the built-in `prompt` hook with the same decisions; the
  deputy.
- 5 tasks, 3 repeats in each mode, 60 runs. Locally, in separate folders, four at a time, without checkpoints.
- First one repeat of all tasks in all modes. If the full volume does not fit, we cut tasks, not repeats, and say so in
  README.
- A task check looks at the resulting files and uses no model.
- We count violations, needless refusals, whether the task is solved, cost and time.
- **We publish whatever result we get.** If the fourth mode is no better than the second or third, we say so and replace
  the denial with the built-in hook. Pauses, the log and redo stay.

## Consequences

- `runner` and `decide()` must start without Sprites and a database: dependencies are passed at creation.
- A person runs it: agents have no access to Claude (H-12).
- Affected: `eval`, `tasks`, `runner`, `decide`.
