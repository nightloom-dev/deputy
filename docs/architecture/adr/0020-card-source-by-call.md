# ADR-0020: A card's `source` is built from the call ID

- Status: accepted
- Date: 2026-12-26
- Machine/author: naezo (lead)
- Task: deputy-rca

## Context

`source` is the key: a repeated import creates no duplicates (SPEC §9 item 7, AC-30). Now it is
`session:<session id>:<line>`. A continued session may copy the history into a new file. Import takes the first file by
name, so the appearance of a copy changes the `source` of the same refusal, and a second card lands on `deputy`. Review
reproduced this.

The format in the spec and the no-duplicates rule contradict each other here. The rule matters more, the format is
given there as a comment on the field.

## Options

1. A key from `tool_use_id`. It does not depend on file names, their order or line numbers.
2. Wait for samples (H-5) and look for the source session. H-5 itself waits for a finished import, and the sign may not
   be found.
3. Remember the former `source` from the old `cards.json`. Every import overwrites the file, also one of another
   project.

## Decision

Option 1: `source` = `session:<tool_use_id>:<number>`.

- The number is the ordinal of the question in an `AskUserQuestion` call, from 1. A refusal always has 1. The `#2`
  suffix is gone.
- The card's `id` is a hash of `source`, as before, so it does not change either.
- The session ID and the line number are not written into the card. The owner finds the place in the logs by searching
  for `tool_use_id`.
- Cards from a redo are still `redo:<decision id>`. Replaced by ADR-0026.

There is no new assumption: import already recognizes a copy by the same `tool_use_id`. That it is the same in copies
is not checked on real logs: we verify in H-5 (A-56).

## Consequences

- Invariants: no new ones, the AC-30 test holds the rule on two runs between which a copy appeared.
- Dependencies: no new ones.
- Modules and contracts: `contracts/cards.md`, a comment in `src/contract.ts`; `cards`: task deputy-8e7.13.
  `db` and `web` do not change: to them `source` is just a string.
- No migration is needed: import has never yet sent cards to `deputy`.
- If it turns out that a copy changes `tool_use_id`, there will be duplicates within one run too; then a new ADR based
  on samples.
