# ADR-0012: Cards are imported on the owner's machine

- Status: accepted
- Date: 2026-12-25
- Machine/author: naezo, decided in the spec (SPEC §2, §9)

## Context

Past decisions sit in Claude Code logs together with other people's code and secrets.

## Options

1. Nothing from the logs goes outside, as in the idea. 2. The owner's Claude Code parses cleaned fragments of
refusals.

## Decision

Option 2: without a model, a phrase like “no, not needed” gives no question and no category.

- The script reads only projects from `--include`, by default nothing.
- Answers to `AskUserQuestion` are taken without a model; a refusal counts only if an owner's message follows it.
- Secrets are redacted before the model is called. The owner's phrase (`why`) stays word for word.
- The model may answer “this is not a rule”: such a fragment is skipped.
- The owner looks through `cards.json` and removes what is extra, then `--push`. A repeat creates no duplicates: the
  key is `source`.

## Consequences

- Whole logs never leave the owner's machine; Anthropic sees cleaned fragments, only cards reach the Sprites.
- Agents do not see the logs: the parser is written from samples given by a person (H-5).
- Invariants: INV-13. Category and phrase of cards made from answers: A-21.
- Affected: `cards`, `db`, `web`.
