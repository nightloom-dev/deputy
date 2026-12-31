# Module judge

- Owner: naezo (see OWNERS)
- Paths: `src/deputy/judge.ts`, `src/deputy/judge.test.ts`
- Contracts: `contracts/judge.md`, `contracts/cards.md`
- Related ADRs: ADR-0007, ADR-0011, ADR-0027, ADR-0037
- For the card: `read: docs/spec/SPEC.md#8, docs/architecture/contracts/cards.md#Contract, docs/architecture/contracts/decide.md#Contract, docs/spec/ACCEPTANCE.md#AC-13, docs/spec/ACCEPTANCE.md#AC-25`

## Purpose

A request to the model: what decision this is and which cards it resembles. If the cards on an action clash, a second one
sorts out which of them speak about the same thing (ADR-0037). SPEC §14, B4.

## Public API

`Judge` from `contracts/judge.md`: input and cards → matches or `null`.

## Depends on

`src/contract.ts`, `@anthropic-ai/sdk`. The client is an argument.

## Notes for the worker

- You have no key and no gateway. Tests use a fake client; a person sends the real answers of five calls (H-7), they
  become fixtures.
- The main test is what went into the request: no `description`, no “(Recommended)”, no text around the call.
- Tool input and the question are foreign text. Pass them as a separate data block, do not glue them to instructions.
- Network error, refusal, answer not matching the schema: the same, two retries after 1 and 4 s, then `null`. No
  exceptions escape.
- The gateway address is `ANTHROPIC_BASE_URL`, the key is the placeholder `sprites` from `tools/provision.sh`. It is not
  sent out (A-18), any other key is sent as usual: the owner's machine has no gateway (H-12). The model is
  `DEPUTY_MODEL`.
- The input has one question: `makeDecide` splits several (ADR-0015).
- The model sees active cards of all categories (ADR-0027). Do not bring back a category filter: a package for a
  rejected service would pass.
