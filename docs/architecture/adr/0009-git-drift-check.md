# ADR-0009: The second check is a git comparison after each step

- Status: accepted
- Date: 2026-12-25
- Machine/author: naezo, decided in the spec (SPEC §6)

## Context

Decisions are caught by parsing the path and the command with regular expressions. That can be bypassed, for example
with a script.

## Options

The spec compares no alternatives.

## Decision

- The first filter is `watch.ts` in `PreToolUse`: signs and exceptions from the SPEC §6 table, compound commands part
  by part, the strictest of several categories.
- The second is `drift.ts` in `PostToolUse`: after every `Bash` the files from the table are compared with the last
  allowed state.
- Changed without a decision: Claude gets a demand to revert the file, `drift` goes into the log. Still changed at the
  end of the turn: the report says “slipped through”.

## Consequences

- `drift` does not undo anything itself and does not catch what is not in git: the database, the network, files outside
  the project.
- How events tell “we demand a revert” from “slipped through” is A-24.
- Affected: `watch`, `drift`, `runner`, `web`.
