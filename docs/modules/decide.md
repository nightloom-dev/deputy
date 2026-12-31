# Module decide

- Owner: naezo (see OWNERS)
- Paths: `src/deputy/decide.ts`, `src/deputy/decide.test.ts`
- Contracts: `contracts/decide.md`, `contracts/judge.md`, `contracts/cards.md`, `contracts/common.md`
- Related ADRs: ADR-0007, ADR-0008, ADR-0032
- For the card: `read: docs/spec/SPEC.md#8, docs/architecture/contracts/common.md#Contract, docs/architecture/contracts/cards.md#Contract, docs/architecture/contracts/judge.md#Contract, docs/spec/ACCEPTANCE.md#Decision`

## Purpose

The rules that turn matches into a decision. SPEC §14, B5.

## Public API

`applyRules` is a pure function; `makeDecide` is a wrapper that provides `decide(input)` from the contract (A-20).

## Depends on

Only `src/contract.ts`. Cards, `judge` and time are arguments.

## Notes for the worker

- The first version of the file is the lead's stub. Replace it entirely.
- The SPEC §8 rule table is a table of tests: seven rows, for an action and for a question, plus three limits.
- “No cards” means none remain after dropping the invalid ones.
- Rule 1 for an action is a safety net: the hook stops `irreversible` earlier. For a question the model gives the
  category.
- The action category comes from runner, not from the model: its `category` matters only for questions.
- Claude's recommendation is read from the original question before `judge` removes the mark. No mark: the first option.
- Expensive categories are `service`, `schema`, `public_api`, `delete`. An action without cards gets the “check first”
  mark, except a migration that only adds (`onlyAdds`, ADR-0032).
- Exactly 90 days is not yet “more than 90”. Weights multiply. Unclear edges: A-40, A-45.
- Text for Claude: ID, date, verbatim phrase, “Pick another way”. The model's words do not get into it.
- No model answer: code builds `summary` (A-50).
