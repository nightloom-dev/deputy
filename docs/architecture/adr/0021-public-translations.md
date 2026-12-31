# ADR-0021: The translation for the public page is a `translations.json` file that a person fills

- Status: accepted
- Date: 2026-12-26
- Machine/author: naezo (lead)
- Task: deputy-1zh

## Context

The public page is in English, the owner's phrases are as is with a translation next to them (A-47). Three write
Russian text on it: the model (`summary`), the code (`verdict.reason` from `decide.ts`, with the card's phrase inside)
and the owner (`card.why`). Claude's question from `input` can be in Russian too. Where the translation comes from is
not set. There will be one or two public nights. Q-11 has no answer yet, so the solution must be easy to remove.

## Options

1. `judge` returns the translation right away. Does not cover `why` and the reasons from `decide.ts`; extra tokens in
   every decision.
2. A translations file that a person fills before publishing. No model calls and no new database fields.
3. A model translates at publishing. A new call bypassing the `judge` role, database fields, cost and network failures;
   the owner's words go outside in a translation nobody has read.

## Decision

Option 2.

- `translations.json` is a flat object “original → English text”. The key is the string exactly as it is seen on the
  page: whole and after `redact`. An empty string means “no translation”.
- Four kinds of strings are translated: `summary`, `verdict.reason`, `why` of the quoted cards and the text of Claude's
  questions. Only strings with Cyrillic. Commands and paths are not translated.
  Since 30.12.2026 there is a fifth: the options rejected in a card (`rejected`), for denials.
- One function in `src/deputy/pages/translations.ts` gives the list of strings, and the page shows those same strings:
  the keys and the text on the page cannot diverge.
- The private `GET /runs/:id/translations.json` returns the whole current file plus the strings of this night without a
  translation, with an empty value. The link to it is in the report next to publishing. Download, fill, put back: the
  former translations are intact.
- On the public page the translation is below the original on a separate line with `lang="en"`. The original is not
  replaced or changed. No translation: only the original. The translation also goes through `redact` and escaping
  (INV-19).
- The file is in the repo root, on `deputy` it is `/opt/deputy/translations.json`, put there by `provision.sh`, like
  `results.json`. It is read once at start: `loadTranslations(path)`, the result goes to `Deps.translations`. No file:
  a page without translations; a file that fails the schema: a log record and the same.
- We do not commit the file to git: it holds phrases of nights that are not public yet (Q-9, like `cards.json`).

## Consequences

- Invariants: no new ones, the `web` and `provision` tests cover the behavior.
- Dependencies: none.
- Modules and contracts: `contracts/web.md`; `web` (deputy-kiu.11), `provision` (a separate task). `src/contract.ts`
  and `db` do not change: one module writes and reads the file.
- A new file arrives through `provision.sh`, which restarts the services: do not run it during a night.
- If `redact` or the reason text changes, the key will not match and the string comes empty again. The page shows the
  original.
- If the answer to Q-11 is “Russian”: we do not fill the file, the code does not get in the way; the page labels are a
  separate task.
