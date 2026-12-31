# ADR-0029: `/try`: the call label instead of the model's phrase, reasons in the translations export

- Status: accepted
- Date: 2026-12-27
- Machine/author: naezo (lead)
- Task: deputy-kiu.19

## Context

Everything public is in English (A-47), the translation is taken from `translations.json` by exact string match
(ADR-0021). On `/try` this does not work: the model writes `summary` anew and in Russian every time, a ready translation
will not fit it. `decide.ts` builds the reason from constant phrases and card words, it repeats word for word with the
same cards, but `/try` strings do not get into the translations export: it has only the strings of a night.

## Options

1. Ask `judge` for an English answer for `/try`. The `judge` contract and `DecisionInput` change, and the model does not
   write the reason.
2. Do not show `summary` on `/try`: each of the five calls already has an English label. Add reasons and quotes to the
   export.
3. Keep the Russian text. A judge will not read it.

## Decision

Option 2.

- The heading of a `/try` answer is the verdict and the call's `label`. `summary` stays in the database and is not on
  the
  page.
- `GET /runs/:id/translations.json` adds to the night's strings `verdict.reason` and `why` of the quoted cards from the
  last saved answer of each of the five calls. The same function that shows them gives the strings, so keys do not
  diverge.
- The order for a person: press all five calls, download the file, fill it, put it back. This is step H-15.

## Consequences

- Invariants and dependencies: no new ones.
- Affected: `contracts/web.md` and the `web` module. `src/contract.ts`, `judge`, `decide` and `db` do not change.
- The model referred to another card: the reason differs, it will have no translation: the page shows only the original.
- A night under ADR-0021 works as before.
