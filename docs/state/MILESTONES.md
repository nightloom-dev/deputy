# Milestones

A milestone is a vertical slice that can be run and looked at. The current one has `status: active`.
Statuses: planned · active · demo · done. There are no human gates (`gates = false`): milestones follow one another, a
demo is a `to:human` message. Dates and demo criteria are SPEC §14, the evening checkpoint.

**No code before 26 December 2026** (hackathon §2; the safe hour is 08:00Z, A-54). Until then only documents and tasks.

**Milestones themselves block nothing.** A milestone is a set of scenarios and a deadline. Only dependencies between
tasks in bd (`blocked-by`) block: a task of any milestone starts as soon as its own dependencies are closed. All of P0
(M0–M4) is broken into tasks at once. P1 (M5) only after the P0 code.

**A person does the live part.** Agents have no keys, stand or owner's machine. The demo criterion of almost every
milestone is closed by a human step `H-n` from the list below: the lead files it as a `to:human` message with a due
date as soon as the needed code is ready.

## M0: Skeleton, runner, stand probes — status: active

- Due: 26 Dec. Epic: `deputy-8e7`
- Result: skeleton and contract in code, runner with `defer`, import, SQLite and two services, `provision.sh`, answers to seven probes.
- Order: **1)** lead: reconfigure the checks by ADR-0004, `src/contract.ts` from `docs/architecture/contracts/`, stubs;
  close contract holes A-20, A-23, A-24, A-25 **before** the freeze. **2)** The `defer` probe (`tools/probe/`) and
  `tools/provision.sh`: a person waits for them. **3)** In parallel `runner`, `cards`, `db`, `web`; `watch` and `decide`
  ahead of time.
- For a person: H-1 … H-6. **H-3 first**: the whole redo depends on it.
- AC: AC-17, AC-18, AC-19, AC-27, AC-29, AC-30, AC-31, AC-32, AC-33, AC-38, AC-39, AC-41
- Demo criterion: Claude wants Redis, a stub denies, Claude does it on Postgres.
- Closes risk: A-1 … A-13, A-17, A-18
- How to run the demo: —
- New assumptions: —
- Arch audit report: —

## M1: A real decision — status: planned

- Due: 27 Dec. Epic: `deputy-xpj`
- Result: `watch` over the whole table, `judge`, `decide`, the night loop with checkpoints and recovery from failures.
- Builds on: the contract from M0. `watch` and `decide` wait for nobody, `night` for stubs of runner and Sprites.
- For a person: H-7, H-8
- AC: AC-1, AC-4, AC-10, AC-11, AC-12, AC-13, AC-14, AC-15, AC-16, AC-21, AC-22, AC-23, AC-24, AC-25, AC-28
- Demo criterion: the same as M0, but the denial is real and cites a card.
- Closes risk: A-15, A-27, A-33
- How to run the demo: —
- New assumptions: —

## M2: Night and morning report — status: planned

- Due: 28 Dec. Epic: `deputy-x7h`
- Result: git drift check after a step, held actions, limits, the demo app, report, night start, cards page.
- Builds on: M0 (`db`, `web`), M1 (`night`). The report is done earlier, on `fixtures/night.jsonl`.
- For a person: H-9
- AC: AC-2, AC-3, AC-5, AC-6, AC-20, AC-26
- Demo criterion: the first real night is started from the page.
- After the checkpoint: the Pinecone decision (Q-7); from this evening some tasks go to nights under the deputy (A-35).
- Closes risk: A-16, A-42
- How to run the demo: —
- New assumptions: —

## M3: Redo and comparison — status: planned

- Due: 29 Dec. Epic: `deputy-2l5`
- Result: redo through a fork, the “Redo” form, `eval/run.ts`, five tasks with checks.
- Builds on: H-3 (probe #1), M1 (`night`, `sprites`), M2 (report, app with Postgres). Comparison tasks wait for nobody
  except the card topics (H-5).
- For a person: H-10 … H-13. The busiest day of the person: start the comparison in the morning.
- AC: AC-7, AC-35, AC-36, AC-37
- Demo criterion: the “Redo” button gives a second version.
- Closes risk: A-41, A-43, A-55
- How to run the demo: —
- New assumptions: —

## M4: Public page and submission — status: planned

- Due: 30 Dec. Epic: `deputy-kiu`
- Result: public page and `/try`, README with the comparison table and limits of protection, video, post, entry.
- Builds on: M2 (pages), M3 (`results.json`, two versions for the video), answers Q-2, Q-9, Q-11.
- For a person: H-14 … H-17
- AC: AC-8, AC-9, AC-34, AC-40, AC-42, AC-43, AC-44, AC-45
- Demo criterion: the entry is sent, all links open without sign-in.
- Closes risk: A-14, A-26, A-46, A-47
- How to run the demo: —
- New assumptions: —

## M5: Reserve and P1 — status: planned

- Due: 31 Dec – 1 Jan, rules deadline 2 Jan 08:00Z. Epic: `deputy-x5g`
- Result: fixes and results of new nights (SPEC §14). Then P1 in SPEC §1 order: Pinecone, auto-fork, pull request
  through GitHub, morning message, the rest. Unfinished work is not merged.
- For a person: H-18
- AC: AC-46; the others stay green.
- Demo criterion: new nights visible on the stand, public links alive.
- How to run the demo: —
- New assumptions: —

## Human steps

One list: what to run and what to send. Send in reply to `to:human` or as a file in `fixtures/`, without keys and names.
Agents need the recorded answers: tests run on them.

| № | Day | What to do | What to send |
| --- | --- | --- | --- |
| H-1 | 26 Dec, before code | Fly.io organization with a card, spend limit, flyctl 0.5.34 or newer. Claude connector with an API key, access: Allow all sprites (ADR-0024: two labels in the policy would cut access for both machines), monthly limit in Claude Console. Reread the hackathon page: form, daily task (hackathon §10). Email to the organizers (Q-1) | Connector type and `connection_id`; both limit amounts; answers Q-1 … Q-6, Q-8 |
| H-2 | 26 Dec | Run `tools/provision.sh` twice on an empty organization | Output of both runs |
| **H-3** | 26 Dec, **the first probe** | Probe #1: `tools/probe/` on `work`: `defer`, checkpoint, fork, resume with another answer | Probe output on `work` and in the fork, session ID in both, what Claude did in the fork; cost before and after the pause (A-11). If it fails, the redo decision the same day |
| H-4 | 26 Dec | Probes #2–7. #2: a short Claude Code task on `work`. #3: `sprite-env help` and `sprite-env discover` after grants. #4: checkpoint with `GET /events` open. #5: write rows into Postgres, checkpoint, fork, compare. #6: five timings each of pause, checkpoint, fork, wake-up. #7: `node -v`. Also: a request from `work` to `deputy` fails, `env` of both machines has no keys (AC-27), services came up by themselves after the fork (A-17) | Full command output; row count before and after; 20 timings; `claude --version`, user of the `runner` service (A-9); command to get the code from `work` (A-38) |
| H-5 | 26 Dec | Log samples: an `AskUserQuestion` answer and a refusal with the owner's message, cleaned by hand. When import is ready: `node tools/import-cards.ts --include …`, recount one project's refusals by hand, delete extra cards | Two or three sample lines; two numbers, found by script and by hand; how many cards remain; refusal topics in general words: comparison tasks are fitted to them (SPEC §11) |
| H-6 | 26 Dec, evening | Checkpoint: a run on `work` with a stub instead of the decision | The run's `events.jsonl`; whether the result works on Postgres; `costUsd` |
| H-7 | 27 Dec | `--push` cards to `deputy`. A script of five real `judge` calls on the stand | Model answers (JSON), for each whether the cards were chosen right; whether a private page lets in without sign-in |
| H-8 | 27 Dec, evening | Checkpoint: Redis, the denial is real. A Claude question answered from cards. Restart `deputy` while a decision is `pending` | `events.jsonl`, `decisions` records; whether the night continued by itself |
| H-9 | 28 Dec, evening | Deploy `demo-app/` on `work`. Start the first night from a phone; the task should lead to five decisions, a schema edit (A-55) and `git push` | App address, whether the database has data; start time |
| H-10 | 29 Dec, morning | Go through the night: the report from a phone, “Agree” or “Redo” on each decision | `events.jsonl` and `decisions` records; cost at Claude and Fly.io; what was held, what slipped through |
| H-11 | 29 Dec | Redo: press the button on the schema decision, wait for the second version | Do both versions work? Schema and row count in each; how long it took; error texts |
| H-12 | 29 Dec, from the morning | Comparison on your own machine with `ANTHROPIC_API_KEY` in the environment: the decision model needs it, `claude` will use it too. Order: first one repeat of each task in all modes (20 runs), then decide the volume: at the per-run cap 60 runs cost more than the model budget (Q-6), and a reserve for live nights must come from it. If it does not fit, fewer tasks, not repeats (ADR-0014) | Time and cost of the first round, volume decision; `results.json` in the repo root. Then `tools/provision.sh`: the table appears on the page |
| H-13 | 29 Dec, evening | Second night. Prepare a fork for the video | Same as H-10 |
| H-14 | 30 Dec | Acceptance on the stand by `ACCEPTANCE.md`, AC-1 … AC-9 | For each: yes or no, and what is wrong |
| H-15 | 30 Dec | Before publishing a night, download `translations.json` from its report, fill in the English, put it in the repo root and run `tools/provision.sh`, not during a night (ADR-0021). Open the public address of the `http` service, walk through it without sign-in from a phone, press `/try` six times | The address; whether the limit fired the sixth time (A-14) |
| H-16 | 30 Dec | 20-second and one-minute video. Call a prepared fork prepared. Script: `docs/submission/VIDEO.md` | Link |
| H-17 | 30 Dec | Reread the rules. Give README to an outsider. Post tagging @flydotio, entry form. Drafts: `docs/submission/ENTRY.md` | Links to the post and the entry confirmation; where the outsider got stuck |
| H-18 | 31 Dec – 7 Jan | Watch spending, keep the demo alive until the results announcement ends | Cost; new nights |

## Tasks of §14: what an agent checks, what a person checks

An agent prepares the code and texts of each task. The third column is how it proves the work without a stand, the last
is which human step proves the rest.

| Task | Module | Agent checks itself | Person |
| --- | --- | --- | --- |
| A1 | `provision` | second run on a fake `fly` command that writes calls to a file | H-2 |
| A2 | `provision` | the probe and its instructions; it cannot get the answers itself | H-3, H-4 |
| A3 | `runner` | routes, event file, `defer` and answer: on a fake SDK stream, then on the H-3 recording | H-6 |
| A4 | `watch` | everything: every table row and every exception | — |
| A5 | `night`, `sprites` | loop, restart, retries: on a fake runner and Sprites | H-8 |
| A6 | `drift` | a `sed` edit in a real temporary git repo, a held `git push`, limits | H-10 |
| A7 | `demo` | app and data in CI with Postgres | H-9 |
| A8 | `night`, `sprites` | the redo flow on fake Sprites | H-11 |
| A9 | `eval` | all modes on a fake Claude, writing `results.json` | H-12 |
| A10 | lead | script and titles | H-16 |
| A11 | lead | README; its commands run on stubs | H-17 |
| B1 | `cards` | parsing of invented logs after the H-5 samples | H-5 |
| B2 | `cards` | everything: fake keys of all formats | — |
| B3 | `db`, `web` | in-memory database, both ports, `Sec-Fetch-Site` check | H-7 |
| B4 | `judge` | request and answer parsing on a fake client, then on the H-7 recordings | H-7 |
| B5 | `decide` | everything: seven rules, weights, three limits | — |
| B6 | `web` | report on `fixtures/night.jsonl`, phone and keyboard in e2e | H-10 |
| B7 | `web` | form and cards on a fake night loop | H-9 |
| B8 | `web`, `night` | form, new card, two links: on stubs | H-11 |
| B9 | `tasks` | everything: a knowingly bad and a good solution for each task | H-5 (topics) |
| B10 | `web` | page and limits on fake clock and addresses | H-15 |
| B11 | lead | drafts of the post and description | H-17 |
