# Contract: web

Supplier `web`, `src/deputy/server.ts`. Consumers: the owner, contest judges, `cards` (import). SPEC §10, word for word.

## Private service `admin`, port 8081, sign-in with a Fly.io account

| Route | What it does |
| --- | --- |
| `GET /` | Morning report for the last night |
| `GET /runs/:id` | Any night |
| `GET /runs` | New night form |
| `POST /runs` | Start a night with a task |
| `POST /decisions/:id/agree` | Mark agreement |
| `POST /decisions/:id/redo` | Reason and new answer, start of a fork |
| `GET /cards`, `POST /cards/import`, `POST /cards/:id/disable` | Cards |
| `POST /runs/:id/publish` | Show the night on the public page |

Every `POST` accepts only requests from its own page (header `Sec-Fetch-Site: same-origin`), except `/cards/import`: the
script goes there with the organization token.

## Public service `http`, port 8080

| Route | What it does |
| --- | --- |
| `GET /` | Landing page: the ride, video, five `/try` calls, how it is built on Sprites, public nights, comparison |
| `GET /landing/<path>` | Build and images of the landing page |
| `GET /runs/:id` | Only nights with `public = 1`, secrets redacted by the same function as in import |
| `POST /try` | A contest judge picks one of five ready calls and sees a live decision with links to cards |

## Clarifications

- A closed night and a nonexistent one answer the same: `404`. There are no card routes on the public port (A-26).
- `night` gives the server a `Night` from `src/contract.ts`: `start`, `recover` at process start and `redo`. Pages do
  not
  go to the runner and Sprites directly. `replaceFork`: the owner agreed to delete the past fork.
- The comparison table is `modeTotals` over `results.json`, the file is read at start; no file: no block (`eval.md`,
  ADR-0018).
- Private `GET /runs/:id/translations.json`: the translations for the public page and the strings of this night without
  a translation with an empty value. The file `translations.json` is read at start; the translation stands instead of
  the original, without a translation the original (ADR-0036).
- On `/try` the gist of a call is a ready English label, the model's phrase (`summary`) is not shown. Reasons and quotes
  of the last `/try` answers go into the same translations export (ADR-0029).
- `/try` counters and answers are in the `try_log` table (ADR-0015).
- The pages are in English, the owner's words too (ADR-0036).
- Private report: commands only in “Details”, a held action has one button “Got it” (`POST /decisions/:id/agree`)
  (ADR-0031).
- `GET /fonts/<name>.woff2` on both ports: only files from `src/deputy/pages/fonts`, the rest is `404` (ADR-0030).
- `GET /cards?q=<text>&show=all|no|yes|off`: search and card view: refusal, choice, turned off. An unknown `show` is
  `all`.
- `GET /landing/<path>`: only files from `src/deputy/pages/landing`, the rest is `404`. `index.html` from this folder is
  the home page template, `homePage` puts live data in place of its marks (ADR-0034).
- Comparison rounds are shown separately: `bakery-night` and `bakery-list` as broken decisions, the other tasks as
  `modeTotals` (ADR-0033, ADR-0035).
