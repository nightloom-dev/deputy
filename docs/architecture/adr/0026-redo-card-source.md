# ADR-0026: Every redo has its own card

- Status: accepted
- Date: 2026-12-26
- Machine/author: naezo (lead)
- Task: deputy-z8j

## Context

A card from a redo has `source` = `redo:<decision id>`. `addCards` skips a known `source`: so a repeated import creates
no duplicates (SPEC §9). If the owner redid the same decision a second time, the card keeps the first words and the
first choice, while `owner_reason` is already new. The next nights decide by a choice the owner has given up.

## Options

1. `source` = `redo:<decision id>:<run id>`: a new card for every redo, the former ones are turned off.
2. `source` stays, `db` replaces the card. The `card_ids` of the past fork refer to it: in its log, words said later
   would become the basis of the decision. And it is unclear whether to turn on a card the owner turned off.

## Decision

Option 1.

- `source` = `redo:<decision id>:<redo run id>`, `id` = `redo-<decision id>-<redo run id>`.
- `night` turns off the former cards of this decision (`source` starts with `redo:<decision id>:`) through
  `disableCard`. Their text does not change.
- The new card is always on, even if the owner turned the former one off: these are their new words.
- Adding, turning off and `owner_verdict` are in one transaction with the decision of the new run. Otherwise a failure
  would leave two cards on with different choices. No fork was created: the cards do not change.

## Consequences

- Invariants: no new ones. A test with two redos of one decision holds the rule.
- Dependencies: no new ones.
- Modules and contracts: `contracts/cards.md`, a comment in `src/contract.ts`; the code is `night`, deputy-2l5.22.
  `db` and `web` do not change.
- The format of a redo card in ADR-0020 is replaced by this one.
- No migration is needed: redo has not been run on a real `deputy` yet (H-11).
