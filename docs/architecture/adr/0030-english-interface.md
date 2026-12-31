# ADR-0030: The whole interface is in English, the server itself serves the fonts

- Status: accepted
- Date: 2026-12-29
- Machine/author: naezo (lead)
- Task: deputy-kiu.26

## Context

A-47 required English only for the public part: the private report, the cards and the night form were in Russian. In the
video and on the screenshots judges see exactly the private pages, and Russian text there would have to be retold in
captions. artem made one page style (PR #199, deputy-kiu.20) in English right away; on 29.12 naezo confirmed this for
the whole interface. The same answer closes Q-11. The style needs its own fonts, and the new night form and card search
need addresses that are not in the contract.

## Options

1. Two languages with a switch. Every string twice, twice as many tests, one user.
2. English pages but Russian reasons from `decide` and `night`. A person still writes the translation of every reason.
3. English everywhere except the owner's words.

Fonts: from someone else's CDN (the visitor's address goes to a third party, the page depends on another server) or as
files from ours.

## Decision

Option 3, fonts as files from our server.

- Pages, `decide` reasons, `night` and `runner` errors, `summary` from `judge`, the redaction marks `[secret]` and
  `[email]` are in English. A date in text is `2026-12-20`.
- The owner's words are not translated: card quotes, the redo reason, the night task. The translation next to them is by
  ADR-0021.
- Texts that only Claude sees stay as they are: the behavior was checked on them.
- New routes: `GET /runs` on `admin` is the new night form; `GET /fonts/<name>.woff2` on both ports serves only files
  from `src/deputy/pages/fonts`, the list is read at start. `GET /cards` accepts `q` and `show`.

## Consequences

- Invariants and dependencies: no new ones. The Barlow and Overpass Mono fonts are under OFL, the license is next to the
  files.
- Affected: `contracts/web.md`, A-47, Q-11 and `VIDEO.md`. `src/contract.ts` and the database schema do not change.
- The sample text for Claude in SPEC §8 is in Russian. A person changes the spec; until then this ADR holds.
- In ADR-0021 and ADR-0029 one thing changes: fewer strings are left to translate. The `translations.json` procedure is
  the same.
- Code: deputy-kiu.20 (pages), kiu.22 (`decide`, `judge`), kiu.23 (`night`, `runner`), kiu.24 (`redact`, night sample).
