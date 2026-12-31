# ADR-0011: The model goes through a connector, no keys on the Sprites

- Status: accepted
- Date: 2026-12-25
- Machine/author: naezo, decided in the spec (SPEC §2, §12)

## Context

The hackathon requires at least one connector. Claude on `work` runs without confirmations, so a key next to it is a
risk.

## Options

1. Linked Claude billing. 2. A connector with an API key. The person chooses: Q-4.

## Decision

- The model is called through the Claude connector, allowed for the `deputy` and `work` labels (access replaced by
  ADR-0024). `work` has no other connectors.
- The environment holds only `ANTHROPIC_BASE_URL` with the gateway address and a placeholder instead of a key.
- Linked billing works only with a Claude organization that has prepaid credit or invoicing; a subscription does not
  fit. No such organization: a connector with an API key. A monthly limit is set right away in both cases.
- A network policy on `work` only if there is time left and only before the night starts: turning it on restarts the
  machine.

## Consequences

- The call works only from inside a Sprite (hackathon §5): agents and CI test the code on a fake client.
- Check: AC-27, AC-29, AC-40. A spare Sprites token on `deputy` would break “no keys” (A-28).
- Affected: `judge`, `runner`, `provision`.
