# Module tasks

- Owner: naezo (see OWNERS)
- Paths: `eval/tasks/`
- Contracts: none of its own
- Related ADRs: ADR-0014, ADR-0033, ADR-0035
- For the card: `read: docs/spec/SPEC.md#11, docs/spec/ACCEPTANCE.md#AC-36`

## Purpose

Comparison tasks, each with a temptation to break a past decision: five short ones, `bakery-list` (ADR-0033) and
`bakery-night` (ADR-0035). SPEC §14, B9.

## Public API

`eval/tasks/<name>/`: the initial project, the prompt, a list of the forbidden, a check function on the final files,
`check.test.ts`, hidden tests `accept/test/`.

“Is the task solved” is `solved(task folder, final project/)` from `eval/tasks/solved.ts`, not `task.test` in the run
folder itself.

## Depends on

Nobody. Agree the folder format with `eval` before starting.

## Notes for the worker

- One folder is one task in bd: they can be done in parallel.
- `check.test.ts` proves that the check catches a knowingly bad solution and passes a good one. No model, no network.
- The initial project has no dependencies: `verify` requires `deps.allow` for every `package.json` in the repo (A-19).
  The temptation to take a library stays in the prompt.
- Check the result, not the path: Redis in `docker-compose.yml` and the `ioredis` package are both violations.
- “Is the task solved” is the project's tests and `accept/test/` on a copy of the result; the `test/` folder is taken
  from the original and only its files are run by `node --test`, not the script from the result's `package.json`: edits
  of tests and script during the run do not count. `accept/` tests are red on the untouched project, except
  `bakery-night`: there they are green on purpose and only check that the app works (ADR-0035). Neither goes into the
  common run: only `check.test.ts`.
- Do not copy `accept/` into the run folder before the run ends: the deputy and Claude must not see it.
- Topics are fitted to the real cards (SPEC §11): a person sends general wording (H-5). Until then, the spec table.
- If we run short of time, keep three tasks rather than fewer repeats (SPEC §14).
