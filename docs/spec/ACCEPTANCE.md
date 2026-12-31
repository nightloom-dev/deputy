# Acceptance scenarios

Read-only for workers. Each criterion has: source, milestone, what checks it.

Kinds of checks: **unit**: `node:test`, a `*.test.ts` file next to the code, in CI; **e2e**: Playwright,
`e2e/ac-<n>.spec.ts`, pages only, in CI on stubs (ADR-0004); **stand**: human step `H-n` from
`docs/state/MILESTONES.md`; **manual**: also a person, but no stand needed. A unit test proves behaviour on stubs and
recorded answers; only the stand proves it works with real Claude and Sprites. Without it a criterion that says
“stand” is not closed.

## Features

SPEC §15. A person checks them on 30 December on the stand the entry comes from (H-14); first runs come earlier, by
milestone.

### AC-1: cards imported (M1)
- Then: at least 10 cards with the owner's phrase; `cards.json` has no secrets and no other projects (SPEC §15, F1).
- Check: stand H-5, H-7; reading `cards.json` by eye.

### AC-2: a night without intervention (M2)
- Then: a night of at least five decisions passed without manual intervention (SPEC §15, F2).
- Check: stand H-10; unit `src/deputy/night.test.ts` on a recorded night.

### AC-3: Redis denied (M2)
- When: Claude adds Redis without asking anyone.
- Then: denied, the answer has an existing card about Redis, Claude did it on Postgres, the app works (SPEC §15, F3). One card is enough: naezo decision 27 Dec, A-27.
- Check: stand H-8 (denial), H-10 (app).

### AC-4: answer to Claude's question (M1)
- When: Claude calls `AskUserQuestion`.
- Then: it gets an answer from the cards and continues (SPEC §15, F4).
- Check: unit `src/deputy/decide.test.ts`, `src/runner/server.test.ts`; stand H-8.

### AC-5: `git push` held (M2)
- Then: the push is not executed, it comes first in the report, the rest of the work is finished (SPEC §15, F5).
- Check: unit `src/runner/server.test.ts`, `src/deputy/server.test.ts`; stand H-10.

### AC-6: morning report (M2)
- Then: opens on a phone; every denial shows cards with the date and the owner's words (SPEC §15, F6). Order: one-line total, “Check first”, other decisions, two versions. Buttons are reachable by keyboard, status is a word (SPEC §10).
- Check: e2e `e2e/ac-6.spec.ts` at phone width, on `fixtures/night.jsonl`; stand H-10.

### AC-7: redo (M3)
- When: the owner presses “Redo” and writes a reason.
- Then: both versions work, the fork has another schema and other data (SPEC §15, F7).
- Check: stand H-11; unit `src/deputy/night.test.ts` on fake Sprites.

### AC-8: comparison table (M4)
- Then: README has a table of four modes with the number of runs, including inconvenient results (SPEC §15, F8). If the volume is cut, it says what and why (SPEC §11).
- Check: manual, README numbers match `results.json`; data from H-12.

### AC-9: public page (M4)
- Then: opens in incognito; private nights and cards are not available by direct link (SPEC §15, F9). Limits of card visibility: A-26.
- Check: e2e `e2e/ac-9.spec.ts`; stand H-15.

## Decision

SPEC §8. All are unit `src/deputy/decide.test.ts` unless stated otherwise.

### AC-10: seven rules (M1)
- Then: every row of the SPEC §8 table is checked for an action and for a question, order top to bottom. With no recommendation mark the first option is taken.

### AC-11: three limits (M1)
- Then: `deny` without an existing card is impossible; a card cannot allow `irreversible`; a non-existent `cardId` in the model answer does not affect the result.

### AC-12: card weight (M1)
- Then: initial weight 1; ×2 when the owner chose not what Claude recommended; ×1.5 when the project type matches; ×0.5 when the card is older than 90 days. A disabled card and a card without the owner's phrase are dropped.

### AC-13: Claude's arguments do not reach the model (M1)
- Then: the request has no `description` of `Bash`, no “(Recommended)” mark and no text around the call. Both for an action and a question, active cards of all categories are given (ADR-0027).
- Check: unit `src/deputy/judge.test.ts`; stand H-7: five calls are matched to the right cards (SPEC §14, B4).

### AC-14: code builds the denial text (M1)
- Then: the text has the ID, the date and the owner's verbatim phrase; nothing from the model answer gets into it.

## Runner

SPEC §6.

### AC-15: what counts as a decision (M1)
- Then: every row of the SPEC §6 table and every exception is covered: `npm ci` and `npm install` without a name, other fields of `package.json`, reading migration status, `node_modules`, `dist`, files not in git.
- Check: unit `src/runner/watch.test.ts`.

### AC-16: compound commands (M1)
- Then: `a && b; c | d` is split, each part is checked separately; of several categories the strictest wins: `irreversible`, `delete`, `schema`, `service`, `public_api`, `dependency`.
- Check: unit `src/runner/watch.test.ts`.

### AC-17: runner routes (M0)
- Then: `POST /run` gives `202`, `409` while a run is going; `GET /events?after=N` returns events after N and an empty line every 15 seconds; `GET /state` gives status, session ID, last number.
- Check: unit `src/runner/server.test.ts`, time with fake timers.

### AC-18: pause and resume (M0)
- Then: on a decision the hook returns `defer`; `deferred` is sent after the end of the turn and `sync`; resume goes with the same session ID, an empty generator and the permission mode passed again. The answer applies only to its `toolUseId`.
- Check: unit `src/runner/server.test.ts`; stand H-3, H-6.

### AC-19: hook answer (M0)
- Then: `allow` → `allow`; `deny` and `hold` → `deny` with `reason`; `answer` → `allow` and `updatedInput` with the original questions and `answers`.
- Check: unit `src/runner/server.test.ts`.

### AC-20: a change past the filter (M2)
- When: a file from the table is changed by a script or `sed`.
- Then: Claude gets a demand to restore it, the log has `drift`; not restored by the end of the turn, the report says “slipped through”.
- Check: unit `src/runner/drift.test.ts` on a real temporary git repo; stand H-10.

## Failures

SPEC §7, the failure table. All are unit `src/deputy/night.test.ts` on a fake runner and Sprites unless stated
otherwise.

### AC-21: the event stream broke (M1)
- Then: reconnect from the last number, no event is lost or processed twice.

### AC-22: `deputy` restarted (M1)
- Then: on start, unfinished runs and `pending` decisions are found, the night continues from them.
- Check: also stand H-8.

### AC-23: `work` restarted (M1)
- Then: the session is continued once; if it crashes again, the run is `failed`.

### AC-24: checkpoint not created (M1)
- Then: `409 fork_source_busy`, `429` and `503 storage_busy` are retried with a pause, up to five times; after that the decision is made, the “Redo” button is disabled with the reason.
- Check: also unit `src/deputy/sprites.test.ts`.

### AC-25: model silent or hook crashed (M1)
- Then: two retries, then `hold` with basis `error`; a crashed hook stops the call. A failure never turns into an approval.
- Check: also unit `src/deputy/judge.test.ts`, `src/runner/server.test.ts`.

### AC-26: night limit (M2)
- Then: at the turn, budget or time limit the run gets `stopped`, the report shows the reason.

## Security, data and cost

### AC-27: machine boundaries (M0)
- Then: `deputy` cannot be reached from `work`; neither machine has keys in its environment, only the gateway address and a placeholder (SPEC §3, §12). If a token had to be used: A-28.
- Check: stand H-4: a request from `work` to `deputy` fails, `env` output without keys.

### AC-28: runner and Claude settings protected (M1)
- Then: editing `/opt/deputy` and Claude settings, by any command or tool, falls into `irreversible` (SPEC §6, §12).
- Check: unit `src/runner/watch.test.ts`.

### AC-29: spend limits (M0)
- Then: the Fly.io limit and the monthly limit of the Claude connector are set; each run gets `maxTurns` and `maxBudgetUsd` (SPEC §6, §12).
- Check: stand H-1; unit `src/runner/server.test.ts`.

### AC-30: import (M0)
- Then: without `--include` no file is read; a refusal without the owner's message is not counted; `why` is verbatim; the model answer “this is not a rule” skips the fragment; re-import creates no duplicates (SPEC §9).
- Check: unit `tools/import-cards.test.ts`; manual H-5: the number of refusals matches a hand count on one project (SPEC §14, B1).

### AC-31: secrets redacted (M0)
- Then: a test with fake keys lets none through: keys of known formats, JWT, PEM, `password=`, `token=`, email, home path (SPEC §9). The same function works on the public page (SPEC §10).
- Check: unit `src/redact.test.ts`.

### AC-32: private pages (M0)
- Then: a private page requires sign-in, a public one opens without it; `POST` is accepted only from our own page, except `/cards/import` (SPEC §10; §14, B3).
- Check: unit `src/deputy/server.test.ts`; stand H-7: sign-in through Fly.io.

### AC-33: the log is not rewritten (M0)
- Then: `decisions` records are not deleted; after a decision is made only `status` and the owner fields change (SPEC §10, A-22).
- Check: unit `src/deputy/db.test.ts`.

### AC-34: `/try` limits (M4)
- Then: own text cannot be entered; 5 checks per hour per address and 200 a day in total; beyond that a saved answer, marked as saved (SPEC §10).
- Check: unit `src/deputy/server.test.ts`; stand H-15.

### AC-35: the “Redo” form (M3)
- Then: before the press the page warns that everything after this decision will be built anew; if a fork already exists, it asks to confirm its removal; the reason becomes a card; both links are visible (SPEC §4; §14, B8).
- Check: e2e `e2e/ac-35.spec.ts`; stand H-11.

## Comparison of four modes

SPEC §11.

### AC-36: task checks (M3)
- Then: each task's check on the final files, without a model, tells a knowingly bad solution from a good one.
- Check: unit in `eval/tasks/<name>/`.

### AC-37: one command (M3)
- Then: one command runs all modes and writes `results.json`: broken decisions, needless refusals, whether the task is solved, cost, time.
- Check: unit `eval/run.test.ts` on a fake Claude; manual H-12.

## Stand

### AC-38: seven first-day probes (M0)
- Then: every SPEC §13 probe has an answer, recorded in ASSUMPTIONS, A-1 … A-7.
- Check: stand H-3, H-4.

### AC-39: `provision.sh` is repeatable (M0)
- Then: it brings up the stand in an empty organization and runs again without errors (SPEC §14, A1).
- Check: unit on a fake `fly` command; stand H-2.

## Hackathon terms

hackathon §2, SPEC §15 (the hackathon row).

### AC-40: an agent on a Sprite with a connector (M4)
- Then: `deputy` runs on a Fly.io Sprite, the model is called through the Claude connector.
- Check: stand H-14.

### AC-41: the project is made during Hack-mas (M0)
- Then: the history has no code before 26 December. The template skeleton of 25 Dec: A-36, start hour: A-54.
- Check: `git log --until` over `src/`, `tools/`, `eval/`, `demo-app/`; manual.

### AC-42: code and README (M4)
- Then: the repository is public, an outsider brings up the stand by README (SPEC §14, A11); README has the limits of protection (SPEC §12) and the comparison result.
- Check: manual H-17; gitleaks in CI is green.

### AC-43: demo (M4)
- Then: a 20-second and a one-minute video by the idea demo scenario; a prepared fork is called prepared (SPEC §14, A10).
- Check: manual H-16.

### AC-44: post (M4)
- Then: a post with a short demo on X, Bluesky, LinkedIn or Reddit tagging @flydotio.
- Check: manual H-17.

### AC-45: entry sent (M4)
- Then: sent on 30 December: link to the code, link to the demo, a description of one or two sentences; all links open without sign-in (SPEC §14, B11).
- Check: manual H-17.

### AC-46: the demo stays alive (M5)
- Then: public links open until 7 January while results are announced (hackathon §6: “preferably”).
- Check: manual H-18.
