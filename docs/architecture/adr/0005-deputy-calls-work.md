# ADR-0005: deputy calls work, there is no access in reverse

- Status: accepted
- Date: 2026-12-25
- Machine/author: naezo, decided in the spec (SPEC §2, §3)

## Context

Whoever proposes a decision must not judge whether it breaks the owner's rules, and must not edit the record of a
denial (idea, “Why not Claude Code itself”).

## Options

1. `work` calls the decision service, as in the idea. 2. `deputy` calls `work`.

## Decision

Option 2. The deputy, the cards and the log live on a separate Sprite.

- `deputy` sends the task and the answers to `POST /run` and keeps `GET /events` open. The open connection also keeps
  `work` from falling asleep.
- Grants go only from the `deputy` label to the `work` label: the `runner` service, checkpoint, fork, run, delete.
- The rules (`Rules`) come with every run, so Claude cannot change them on `work` (SPEC §5).
- The label is copied on fork: the fork's runner is reachable without new grants (SPEC §7).

## Consequences

- Limit of the protection: the user on `work` has `sudo`, so Claude can technically stop the runner. The log stays
  intact and `deputy` sees the interruption. README says exactly this (SPEC §12).
- Nothing is lost on an interruption: events are in a file, `deputy` reconnects with the last number (SPEC §6).
- Check: AC-27, INV-6.
- Affected: `runner`, `night`, `sprites`, `provision`, `db`.
