# ADR-0013: The log is in SQLite, the pages are two services

- Status: accepted
- Date: 2026-12-25
- Machine/author: naezo, decided in the spec (SPEC §3, §10)

## Context

The log must survive a rollback and a fork of the work machine and be shown to two audiences: the owner and contest
judges.

## Options

The spec compares no alternatives.

## Decision

- SQLite on `deputy`, three tables: `cards`, `runs`, `decisions`. Held and slipped actions are in `decisions`.
- Decision records are not deleted or rewritten: only `status` and the owner's fields change. The outcome is written
  once (A-22).
- The private service `admin` (8081): sign-in with a Fly.io account, `POST` only from its own page. The public `http`
  (8080): only nights with `public = 1`, secrets redacted.
- Pages are HTML from the server, no framework.
- `/try`: five ready calls, no text of your own can be entered, 5 checks an hour from one address and 200 a day in all.

## Consequences

- Invariants: INV-14, INV-19.
- The three tables have no place for the `/try` counters and saved answers (A-46).
- Affected: `db`, `web`, `night`.
