# Module watch

- Owner: naezo (see OWNERS)
- Paths: `src/runner/watch.ts`, `src/runner/watch.test.ts`
- Contracts: `contracts/common.md`
- Related ADRs: ADR-0008, ADR-0009
- For the card: `read: docs/spec/SPEC.md#6. Runner, docs/architecture/contracts/common.md#Contract, docs/spec/ACCEPTANCE.md#AC-15, docs/spec/ACCEPTANCE.md#AC-16, docs/spec/ACCEPTANCE.md#AC-28`

## Purpose

Decides whether a tool call counts as a decision and of what category. SPEC §14, A4.

## Public API

A pure function: tool, its input, `Rules`, current file content, the version from the last commit and the list of files
under git → category or “not a decision”.

## Depends on

`src/contract.ts`. It touches neither disk nor git: `runner` brings everything needed.

## Notes for the worker

- “Done” is a test for every row of the SPEC §6 table and for every exception.
- `package.json` and `Cargo.toml`: only a change of dependencies counts. For `Edit` compare the file before and after,
  not the searched string.
- A compound command is split by `&&`, `||`, `;`, `|`. Do not cut inside quotes: `echo "a && b"` is one command.
- `rm` and `git rm` are a decision only for files under git.
- The spec does not spell out “and similar” in the `irreversible` row. idea also names emails and payments, the rest of
  the list is A-66: add explicit commands, not guesses.
- Editing `/opt/deputy` and Claude settings is `irreversible` for any tool, not just `Bash`.
- A bypass through a script is not your concern. `drift` catches an edit of project files, the rest is accepted risk
  (A-64).
- The boundary is A-64: we cover forms an agent writes itself. For the reviewer: a rare form missed before the branch
  too is neither a reject nor a tail; losing something that used to be caught is a reject.
