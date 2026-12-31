# Module drift

- Owner: naezo (see OWNERS)
- Paths: `src/runner/drift.ts`, `src/runner/drift.test.ts`
- Contracts: `contracts/runner.md`
- Related ADRs: ADR-0009
- For the card: `read: docs/spec/SPEC.md#6. Runner, docs/architecture/contracts/runner.md#Contract, docs/spec/ACCEPTANCE.md#AC-20`

## Purpose

After every `Bash` it checks the files from the SPEC §6 table against the last allowed state. SPEC §14, A6.

## Public API

`makeDrift(cwd, rules)` → `DriftTracker` from `src/contract.ts`: `changed()` and `accept(paths?)`.

## Depends on

`src/contract.ts`, the `git` command. The project folder is an argument.

## Notes for the worker

- Test on a real git repository in a temporary folder: an edit by `sed`, deletion by a script, a new migration file.
- An allowed decision updates the state. Otherwise an approved edit would “slip through” at the next step.
- Compare the working tree, not commits: Claude may commit the change itself.
- `drift` reverts nothing itself: Claude gets the text of the demand.
- `accept()` without paths does not accept what `changed()` already found: otherwise a neighbouring decision would
  legalize a foreign edit.
- `runner` sends `drift` and `slipped` (ADR-0015, ADR-0022).
- `package.json` and `Cargo.toml`: only the dependency sections, as in `watch`.
