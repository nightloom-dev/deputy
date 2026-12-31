# Module db

- Owner: naezo (see OWNERS)
- Paths: `src/deputy/db.ts`, `src/deputy/db.test.ts`
- Contracts: `contracts/db.md`, `contracts/cards.md`
- Related ADRs: ADR-0013, ADR-0019
- For the card: `read: docs/spec/SPEC.md#10, docs/architecture/contracts/cards.md#Contract, docs/architecture/contracts/decide.md#Contract, docs/spec/ACCEPTANCE.md#AC-33`

## Purpose

SQLite on `deputy`: cards, runs, the decision log. SPEC §14, part of B3.

## Public API

Functions by meaning, no SQL outside: add cards, disable a card, active cards, start a run, create a `pending`
decision, write the result, write the owner's word, find unfinished.

## Depends on

`src/contract.ts`, `node:sqlite`. The file path is an argument, tests use an in-memory database.

## Notes for the worker

- No deletion of decisions. Writing a result twice is an error, not a silent replacement (A-22).
- An event and `last_seq` go in one transaction.
- A card's `source` is unique: re-import neither changes nor duplicates. A disabled card stays disabled.
- `*_json` and `card_ids` fields are checked by `zod` on read.
- Parameter binding only, no strings glued into SQL.
- Time is UTC, ISO 8601.
- Which fields are missing (rules, limits, `/try` counters): A-37, A-46. A new field or table goes through the lead.
