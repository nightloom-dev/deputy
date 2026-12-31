# ADR-0001: We record decisions in ADRs

- Status: accepted
- Date: 2026-12-25
- Machine/author: Longhaul template

## Context

Agents forget decisions after compaction and make contradicting ones. State has to live in files.

## Decision

Every architecture decision is a file `adr/NNNN-slug.md` made from the template `0000-template.md`.
A worker makes no decisions: it creates a `decision` task, and the lead writes the ADR (skill `write-adr`).
A rule becomes an invariant only if it has a machine check (`check:`).

## Consequences

- `hydrate` shows the lead the headings of all ADRs, and the worker the ADRs mentioned in its task.
- A new dependency or a contract change requires an ADR.
