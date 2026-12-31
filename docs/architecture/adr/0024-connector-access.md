# ADR-0024: The Claude connector is open to all Sprites of the organization

- Status: accepted
- Date: 2026-12-26
- Machine/author: naezo (lead)
- Task: deputy-av5

## Context

SPEC §12 and ADR-0011 give access to the connector to “the `deputy` and `work` labels”. The connector policy on Fly.io
works differently: the Sprite Labels field lets through only a Sprite that has **all** the listed labels
([documentation](https://docs.fly.io/sprites/concepts/connectors.md)). `deputy` and `work` have one label of their own
each, so with two labels in the policy no machine gets access. An empty policy also denies everyone.

Forks of `work` need access too: in a fork Claude continues working after “Redo”.

## Options

1. Allow all sprites: all machines of the organization have access.
2. One common label `claude` on both machines. Narrower, but it has to be set in `provision.sh` and checked on forks.
3. Name Prefix. The names `deputy` and `work` have no common beginning.

## Decision

Option 1, while the organization has only our machines: `deputy`, `work` and forks of `work`.

- The monthly limit in Claude Console holds the cost, the connector policy does not replace it.
- We create no other connectors with access for `work` in the organization: the SPEC §12 rule stays.
- If someone else's machine appears in the organization, we switch to option 2: the label `claude` on `deputy`, `work`
  and forks.
- The provider in the gateway address of a connector with an API key is `anthropic`:
  `/v1/gateway/anthropic/<connection_id>`.

## Consequences

- Invariants: no new ones. Dependencies: no new ones.
- Affected: `provision` (default provider and probes), step H-1 in MILESTONES. Machine labels do not change.
- Replaces only the phrase about labels in ADR-0011, the rest is in force. A person edits the SPEC §12 text, the
  divergence is A-58.
