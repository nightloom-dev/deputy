# ADR-0007: The model matches, the code decides

- Status: accepted; card selection by category replaced by ADR-0027
- Date: 2026-12-25
- Machine/author: naezo, decided in the spec (SPEC §2, §8)

## Context

A denial must rest on a real past refusal, not on a model's guess. There are tens of cards, not thousands.

## Options

1. Similarity search through Pinecone, as in the idea. 2. All cards of the needed category right in the request.

## Decision

Option 2; Pinecone is P1.

- The model gets an edit or a question and the active cards, and returns by schema: the gist, the category, matches
  “for” and “against”. Claude's arguments are removed before sending.
- A pure function computes the result: drop invalid matches, weigh the cards, go through seven rules top to bottom.
- Three limits are covered by tests: `deny` without an existing card is impossible; a card does not allow
  `irreversible`; a nonexistent `cardId` does not affect the result.
- The code assembles the text for Claude: ID, date, the owner's phrase word for word.
- The model is `claude-opus-5-6`, changed by the `DEPUTY_MODEL` variable.
- `decide(input)` from the contract is a wrapper over the pure function (A-20).

## Consequences

- Invariants: INV-10, INV-11, INV-15, INV-17.
- Dependencies: `@anthropic-ai/sdk`, `zod` (ADR-0003).
- The model saw the cards of one category only, and a refusal of a service did not stop a package for it (A-33).
  Fixed: ADR-0027.
- Affected: `judge`, `decide`, `night`, `eval`.
