# ADR-0027: The model sees the cards of all categories

- Status: accepted
- Date: 2026-12-27
- Machine/author: naezo (lead), after H-7
- Task: deputy-xpj.78

## Context

For an action SPEC §8 gives the model only the cards of the same category. On real cards (H-7) this breaks F3:
`npm install bullmq ioredis` is `dependency`, the owner's refusal of Redis is `service`. The model does not see the
refusal, the call is allowed with the basis “no cards”.

## Options

1. Keep the spec. The denial is bypassed by installing a client instead of a service.
2. A table of related categories (`dependency` + `service`). Closes one case, the list would need extending.
3. All active cards, as already done for questions.

## Decision

Option 3. The category still goes in every card and `decide` still needs it: “irreversible” and “expensive to change”.

Checked on 46 cards (deputy-xpj.10): in two repeats of eight cases `bullmq` was denied twice by the card about Redis,
the other answers are the same as before, the time too, 1.2–3.2 s.

Along with it, the pauses between attempts are 1 and 4 s. The gateway answers 502 on a burst of requests, and three
attempts in a row ended within 0.1 s.

## Consequences

- Diverges from SPEC §8, “all active cards of this category”: a person edits the line.
- `contracts/judge.md` and AC-13 change, A-33 is closed. The shape of the request and the answer is the same.
- The request grows with the number of cards, not with the size of a category. Unnoticeable with tens of cards;
  hundreds need selection (P1).
- On a model failure the decision comes 5 s later.
- Affected: `judge`; `decide`, `night` and `eval` without changes.
