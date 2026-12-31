# ADR-0017: The owner rejected every option of a question: the least rejected one and “check first”

- Status: accepted
- Date: 2026-12-26
- Machine/author: naezo (lead)
- Task: deputy-zsj

## Context

Rule 6 for a question (SPEC §8, A-40) is “the best of the other options”. If the sum of every option is below zero,
including when there is one option, there are no others. Now, with different sums, `decide` answers with a rejected
option as with an ordinary one: “Answer by the owner's decisions”, `needsOwner = false`. The owner does not learn that
the night went against their cards.

## Options

1. `hold`. The most careful, but SPEC §8 holds only the irreversible and a model failure (ADR-0008), and this choice is
   reversible.
2. `deny` on a question. The SPEC §8 table has no such outcome for a question, Claude may ask the same question again.
3. The least rejected option with “check first” and `needsOwner = true`. The night goes on, the owner sees the decision
   first.

## Decision

Option 3. A question where every option has a sum below zero:

- the answer is the option with the largest sum, on equal sums the first in order;
- `needsOwner = true`, the basis is `cards`, `cardIds` holds all counted cards, as now;
- `reason`: first the owner's phrases, as now, then “The owner refused every option, we take the least rejected one,
  check first: <option>”. The words “Answer by the owner's decisions” are absent in this case.

If at least one option has a sum of zero, it is not rejected, and the former rule 6 applies. Nothing changes for an
action: a sum below zero is `deny`, `needsOwner = false`.

## Consequences

- Invariants: no new ones, the tests of `src/deputy/decide.test.ts` cover the behavior.
- Dependencies: none.
- Modules and contracts: `contracts/decide.md`; code and tests: `decide`, task deputy-xpj.12.
  `src/contract.ts` does not change.
