# Module web

- Owner: naezo (see OWNERS)
- Paths: `src/deputy/server.ts`, `src/deputy/server.test.ts`, `src/deputy/pages/`
- Contracts: `contracts/web.md`, `contracts/db.md`
- Related ADRs: ADR-0013, ADR-0018, ADR-0021, ADR-0029, ADR-0034, ADR-0036
- For the card: `read: docs/spec/SPEC.md#10, docs/architecture/contracts/db.md#Contract, docs/architecture/contracts/cards.md#Contract` and the task's scenario: AC-6 (report), AC-9 (public), AC-32 (access), AC-34 (`/try`), AC-35 (redo)

## Purpose

The owner's private pages and the public page for the contest judges. SPEC §14, B3, B6, B7, B8, B10.

## Public API

The `admin` service on 8081 and `http` on 8080, routes in `contracts/web.md`. `src/deputy/server.ts` is the entry point
of the `deputy` machine: it assembles `db`, `judge`, `decide`, `sprites`, `night`.

## Depends on

`src/contract.ts`, `src/redact.ts`, `db`, `night`. For the report until `night` is ready: `fixtures/night.jsonl`.

## Notes for the worker

- Each page is its own file in `src/deputy/pages/`: a function “data → HTML”. `server.ts` only parses the route.
- `fixtures/night.jsonl` holds runner events, while the report reads `decisions`. Run the events through `night` with a
  stub `decide()`, do not add a second format.
- All text is escaped: Claude's commands, the owner's phrases, questions are foreign input.
- Fly.io does the sign-in on `admin`, not our code. Our code checks `Sec-Fetch-Site: same-origin` on every `POST` except
  `/cards/import`.
- Two ports, two route sets. A private route on 8080 is `404`, not “no access”.
- Public night: only `public = 1`, all through `src/redact.ts`, no `source` field (A-26).
- Report: block order from SPEC §10, buttons are plain forms, status as a word, phone width. The total is one line.
- The app link is `DEPUTY_APP_URL` with `{sprite}` replaced by the Sprite name (A-63); `night` writes `runs.app_url`.
- “Redo”: a warning before the press; a fork exists: confirm its removal; no checkpoint: the button is disabled with
  the reason.
- `/try`: only five ready calls by number. Limits come before calling the model. Where the counters live: A-46, visitor
  address: A-14.
- The public main page is `home.ts` over the built template `landing/index.html`: the server replaces `<!-- @live:name -->`
  marks. Edit words and look in `/landing`, then `npm ci && npm run build` there; do not touch
  `src/deputy/pages/landing/` by hand.
- Language: A-47, translation instead of the original from `translations.json` (ADR-0036). The cards page is cut second,
  `/try` third (SPEC §14).
