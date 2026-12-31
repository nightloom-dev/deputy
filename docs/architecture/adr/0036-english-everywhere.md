# ADR-0036: English everywhere a judge can look, the repository included

- Status: accepted
- Date: 2026-12-31
- Machine/author: naezo (lead)
- Task: deputy-kiu.45

## Context

ADR-0021, ADR-0029 and ADR-0030 made the interface English but kept the owner's phrases in Russian with a translation
on the next line. The repository is public and its link goes into the submission, while its documents, comments and
prompts are in Russian. On 31.12 naezo decided: everything is in English, a judge must not meet Russian anywhere.

## Options

1. Keep the original with a translation below. Rejected by naezo: half of every page stays unreadable for a judge.
2. Translate only what the pages show. The cards, the judge prompt and the repository stay in Russian.
3. English in the data, on the pages, in the prompts and in the repository.

## Decision

Option 3.

- **Cards.** The owner's cards are translated in full before they are loaded into a stand. The id, source and date do not
  change, so a card can still be traced to its session. The Russian original stays with the owner and is never committed
  (Q-9). README says that the phrases are translated from Russian.
- **Pages.** A string with an entry in `translations.json` is shown in English instead of the original, not next to it.
  Without an entry the text is shown as it is. A string needs a translation if it has a letter outside the Latin script. This holds for the public night, `/try` and the owner's report.
- **The decision log is not rewritten.** Nights recorded with Russian cards keep their reasons; the pages show them through
  `translations.json`.
- **Code.** `ACTION_OPTION` is `"do it"`, the project type of `/try` and of the comparison is `hackathon`. A redo card
  stored before this decision holds the old option: on our stand it is changed by hand together with the deployment.
- **Prompts** of the judge and of the import are in English. The importer writes `question` and `rejected` in English;
  `chosen` and `why` stay word for word in the owner's language and are translated with the rest of the card.
- **Repository.** Documents, comments, test names and process files are in English. In code only comments and strings that
  held Russian change. Tests that check Cyrillic input (redaction, names, search) keep it as data. New documents, tasks and
  PR titles are written in English.

The English judge prompt with the English cards was replayed on 42 decisions recorded on our stand: every distinct
refusal twice and 20 approvals and questions. 40 gave the recorded verdict. The other two are both runs of the one known
mistake, the refusal to delete the old CSV export: the new prompt allows it.

## Consequences

- Replaces the "original with a translation next to it" part of ADR-0021, ADR-0029 and ADR-0030. How `translations.json` is
  filled and exported does not change.
- The three comparison rounds ran with the Russian cards and the Russian prompt (ADR-0014, ADR-0033, ADR-0035). README says
  so, the results are not recalculated.
- A stand gets the English `cards.json`; with it no new night needs `translations.json`.
- Invariants: none. Dependencies: none.
- Modules and contracts: `web.md`, `judge.md`, `common.md`; `src/deputy/pages`, `src/deputy/judge.ts`,
  `tools/import-cards.ts`, `src/contract.ts`; A-47.
