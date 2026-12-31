# ADR-0010: Redo is a fork of the checkpoint and the same session

- Status: accepted
- Date: 2026-12-25
- Machine/author: naezo, decided in the spec (SPEC §4, §7)

## Context

In the morning the owner disagrees with a decision. Git brings back only the code, a checkpoint also the database,
packages and the Claude session (idea, “Why a Sprite is needed”). The project rests on this, we do not cut this
feature (SPEC §14).

## Options

1. Fork, same session, different answer. 2. Fallback: the fork starts Claude anew with a short description of what
was done (SPEC §13).

## Decision

Option 1, until check No. 1 proves otherwise (A-1).

- The owner's reason becomes a card, the fork is created from the decision's checkpoint, `resume` goes with the
  owner's new answer.
- Then the usual cycle: the new run is linked to the original, the original version stays next to it.
- Everything after this decision is built anew: the page says so before the click.
- One fork only: Free has three Sprites. If there is an earlier one, the page asks to confirm its deletion.
- Auto-fork when there are no cards is P1.

## Consequences

- If check No. 1 fails, a new ADR replaces this one the same day, a person decides.
- The fork gets a copy of the events file (A-41); redo is impossible for anything older than 100 checkpoints (A-42).
- The app and Postgres on `work` must be services: processes do not get into a checkpoint.
- Affected: `night`, `sprites`, `web`, `demo`.
