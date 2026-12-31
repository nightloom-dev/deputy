# ADR-0028: The `source` of a card from an ordinary message is `message:<uuid>:<number>`

- Status: accepted
- Date: 2026-12-27
- Machine/author: naezo (lead)
- Task: deputy-8e7.47, question deputy-000

## Context

In H-5 few refusals and answers to questions were found: import gave 7 cards. The other decisions were taken by a
one-off parse of the owner's ordinary messages, outside the repo (deputy-8e7.17). Such cards have `source`
`message:<uuid>:<number>`, and they are already on `deputy`. The contract knows only `session:` (ADR-0020) and `redo:`
(ADR-0026).

This does not break the code: to the schema and the database `source` is just a string, only `redo:` is parsed by its
beginning.

## Options

1. Accept `message:` as a third kind of `source`.
2. Rewrite `source` to `session:`. A message has no call ID, and the card's `id` is a hash of `source`: duplicates would
   land on `deputy`, and the bases of decisions already recorded would point to the old cards.

## Decision

Option 1.

- `uuid` is the `uuid` field of the message record in the Claude Code log, the number is the ordinal of the decision in
  this message.
- `tools/import-cards.ts` does not create such a `source`. A third fragment kind is deferred (deputy-x5g.2).
- The code must not assume there are only two kinds: `source` stays a non-empty string.

Not checked: the parse script is not in the repo, so the meaning of the number is recorded from the H-5 description.
Whether `uuid` is the same in copies of a continued session is unknown too. It does not matter now: the parse is
one-off. Before deputy-x5g.2 check on real logs, otherwise a repeated import may give duplicates.

## Consequences

- Invariants and dependencies: no new ones.
- Affected: `contracts/cards.md`, `docs/modules/cards.md` and a comment in `src/contract.ts`. Code behavior does not
  change.
- We do not touch the cards on `deputy`, no repeated `--push` is needed.
