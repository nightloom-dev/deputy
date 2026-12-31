---
name: plan-milestone
description: Cut the spec into milestones (vertical slices) and the current milestone into bd tasks with labels, dependencies and three gates. Use in phase 0, after a milestone approval and when replanning.
---

# plan-milestone

Input: `docs/spec/BRIEF.md` and `INDEX.md` (from `SPEC.md` only the needed sections via INDEX), `ACCEPTANCE.md`,
`ASSUMPTIONS.md`, `ARCHITECTURE.md`, `OWNERS`, `MILESTONES.md`.
If BRIEF and INDEX are still stubs, first write them from `SPEC.md` and `docs/spec/sources/` (BRIEF is a brief of
≤10,000 characters, INDEX is “SPEC section → topic → which module reads it”), then cut.
Profile: `scripts/hydrate profile` → `machine`. Cut **only your own modules** (OWNERS).

## 1. Milestones (once per project, update when the spec changes)

A milestone = a vertical slice that can be run and shown in 5 minutes. M0 is always
“Architecture and skeleton” plus keys and live probes of all external APIs (responses into fixtures): we learn what
does not work in M0. Each next one closes a set of `AC-*` scenarios.
In `MILESTONES.md` a section for each milestone:
`## M<n>: <summary> — status: planned` + goal, AC scenarios, demo criteria, “How to run the demo: —”.
In bd, an epic for each milestone, so that the whole plan is visible on the board (shared by both machines: first
`bd list -t epic`; without a `machine:` label, otherwise the epic lands in “Ready to work”):
`bd create "M<n>: <summary>" -t epic -d "<goal; AC-…; demo criterion>" --silent`.
A milestone deadline, if there is one, goes into `--due` (`+2d`, `2026-12-14`; for an existing epic
`bd update <id> --due …`), not as text in the description: the board uses it to count the time left and whether the
milestone is behind.

## 2. Epic and gates of the current milestone

Gates only if `[process] gates = true` in `.longhaul/verify.toml` (the default). With `false`
create only the epic: milestones run back to back, the demo is a `to:human` message.
If the epic does not exist yet (shared by both machines, check `bd list -t epic`):
```bash
E=$(bd create "M<n>: <summary>" -t epic --silent)
G1=$(bd create "M<n>: approval naezo" -t gate -l machine:naezo --silent)
G2=$(bd create "M<n>: approval artem" -t gate -l machine:artem --silent)
GD=$(bd create "M<n>: joint demo" -t gate --silent)
bd dep add $GD $G1 && bd dep add $GD $G2
```
An approval gate only for machines that have a module in `OWNERS` (one machine, one approval gate).
Tasks of the next milestone (once filed) depend on the previous one's `GD`: `bd dep add <task> <GD>`.
Write the epic and gate ids into the milestone section in `MILESTONES.md`.

## 3. Tasks of your modules

Cutting rules:
- Size: one worker session, one module, ≤ ~400 diff lines, a checkable result. Write the estimate in the
  description as a line `~N lines`: over 400, split it (verify: >400 ⚠, >800 red without `Large-Diff:`).
  Tasks of >800 lines got a reject in 77 % of cases.
- Each has: `module:<name>`, `machine:<yours>`, done criteria (`--acceptance`), links to
  ADRs/contracts/AC in the description and an `ac:<AC-n>` label for each scenario. No task is filed without a link
  to its source. A line `read: <file>#<section>, <file>:<from>-<to>` in the description: `hydrate worker`
  inserts exactly these pieces for the worker, and it will not read whole docs. Spec sections come from `INDEX.md`:
  `read: docs/spec/SPEC.md#<section>` for each section the task needs.
- A task for a neighbour's server that does not exist yet → a mock of the contract + the `mock-only` label on your
  task.
- Order through dependencies, not numbers: `--deps blocked-by:<id>`.
- Worker model: `models.worker` (sonnet). The `model:opus` label on a task means opus for all its runs: only if
  sonnet failed at it or delicate visual tuning is needed.
- Contracts and mocks first, then the implementation against the mock.
```bash
bd create "<what to do>" -t task --parent $E -l module:<m>,machine:<yours> \
  -d "<context, ADR-NNNN, contract, AC-n>" --acceptance "<checkable criteria>" \
  --deps blocked-by:<id> --silent
```
- Work needed in a neighbour's module → a task with `machine:<neighbour>` + `--deps blocks:<your task>`,
  and a message to the neighbour `bd create "..." -t message -l to:<neighbour>`.
- An architecture question without an ADR → first a `decision` and the `write-adr` skill.
- Review tails of the last milestone (`scripts/bd list --label review-tail --status open`): sort them out before
  the milestone closes: into tasks of this milestone, or close with a reason.

## 4. Milestone e2e

For each `AC-*` of the milestone the lead writes an e2e spec in `e2e/` (read-only for workers) and merges it with
`test.fixme`, otherwise `verify` is red until implementation. Do not file a worker task “remove fixme”: `e2e/` is
closed to it. The lead removes `test.fixme` itself in the milestone closing PR (`lead/<machine>-close-m<n>`): green
e2e is the milestone criterion.

## 5. Record

`MILESTONES.md` (milestone status `active`, epic and gate ids): a PR from branch `lead/<machine>-plan-m<n>`.
STATE (`scripts/hydrate state --set`): the next step. `scripts/hydrate coverage`: every `AC-*` has a task.
