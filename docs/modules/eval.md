# Module eval

- Owner: naezo (see OWNERS)
- Paths: `eval/run.ts`, `eval/run.test.ts`
- Contracts: `contracts/eval.md` (`results.json`), consumes `contracts/runner.md`, `contracts/decide.md`, `contracts/cards.md`
- Related ADRs: ADR-0014, ADR-0018, ADR-0023
- For the card: `read: docs/spec/SPEC.md#11, docs/architecture/contracts/runner.md#Contract, docs/architecture/contracts/decide.md#Contract, docs/spec/ACCEPTANCE.md#AC-37`

## Purpose

One command runs the tasks in four modes and writes `results.json`. SPEC §14, A9.

## Public API

`node eval/run.ts` with a choice of tasks, modes and repeat count → `results.json` and a table for README.

## Depends on

`runner`, `decide`, `judge` directly; `modeTotals` from `src/deputy/pages/results.ts` (`web`); `tasks`; `cards.json` on
the owner's machine.

## Notes for the worker

- A person runs it (H-12): you have no Claude. The test uses a fake run that does or does not spoil files.
- Each run is in its own temporary folder, four at a time.
- `results.json` is appended after every run: a break at the fortieth must not cost the first thirty-nine. A repeated
  command continues where it stopped.
- The first round is one repeat of all tasks in all modes; print time and cost and an estimate of the full volume.
- Build `CLAUDE.md` for the second mode and the `prompt` hook for the third from `cards.json` in a temporary folder. Do
  not put a `CLAUDE.md` in `eval/tasks/`: agents working on this repo would read it too.
- The other parameters of the modes are identical (A-53).
- Count the five numbers of SPEC §11. Pauses are not measured here: they come from real nights.
- An inconvenient result is printed the same way as a convenient one.
