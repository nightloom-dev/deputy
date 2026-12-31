# ADR-0008: Irreversible and failure mean hold, not approval

- Status: accepted
- Date: 2026-12-25
- Machine/author: naezo, decided in the spec (SPEC §2, §7, §8)

## Context

The idea had one kind of refusal: a denial with a link to a card. But an irreversible action and a model failure must
be stopped too, and there are no cards for them.

## Options

1. Only `deny` with a link. 2. A separate kind of refusal, `hold`.

## Decision

Option 2.

- `hold` means “held for the owner”: for `irreversible`, and when the model did not answer or the answer failed the
  schema.
- The hook itself stops an irreversible action, without a pause or a checkpoint; work goes on, the `held` event comes
  first in the report.
- Neither the model nor a card allows an irreversible action.
- The model is silent: two retries, then `hold`. The hook crashed: the call is stopped (`onFailure: "block"`).
- An expensive choice without cards is neither a `hold` nor a fork, but Claude's recommendation marked “check first”.
- The deputy does no push or deploy even after the owner agrees: that is out of scope (SPEC §1).

## Consequences

- Invariants: INV-15, INV-16, INV-18.
- A held action has no checkpoint, so “Redo” is off for it (A-43, A-51).
- Affected: `runner`, `watch`, `decide`, `judge`, `web`.
