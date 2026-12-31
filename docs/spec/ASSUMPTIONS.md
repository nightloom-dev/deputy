# Assumptions

Statuses: `open` (awaits check or demo) · `confirmed` · `rejected` (→ redo tasks).
An assumption is not a spec decision: while `open`, it can be withdrawn. The lead edits it. Human steps `H-n` are in
`docs/state/MILESTONES.md`.

## Not verified

A-1 … A-7 are the seven first-day probes of SPEC §13, same numbers. Results are recorded here: only a person
edits SPEC (A-32). The spec does not call the rest probes; found while reading it.

| ID | What | If false | When | Status |
| --- | --- | --- | --- | --- |
| A-1 | A deferred session resumes in a fork with another answer. **The redo depends on it** | The fork restarts Claude with a short summary of the work done (SPEC §13). Human decision the same day, rewrite ADR-0010 | 26 Dec, H-3 | confirmed: H-3, deputy-8e7.15 |
| A-2 | Claude Code works via the connector | Connector with an API key (SPEC §12) | 26 Dec, H-4 | confirmed: H-6, deputy-8e7.18 |
| A-3 | Checkpoint and fork are callable from inside `deputy` by grants | A limited `deputy` token (SPEC §7), see A-28 | 26 Dec, H-4 | confirmed: H-4, deputy-8e7.16. HTTP over socket `/.sprite/api.sock`, no token: `contracts/sprites.md` |
| A-4 | The runner and an open event stream survive a checkpoint | Reconnect from the last number, already in the design | 26 Dec, H-4 | confirmed: H-4, deputy-8e7.16 |
| A-5 | Postgres comes up in a fork without loss | A Postgres `CHECKPOINT` command before the snapshot | 26 Dec, H-4 | confirmed: H-4, deputy-8e7.16. Checkpoint mid-write, no `CHECKPOINT`: no rows lost |
| A-6 | Pause, checkpoint, fork and wake-up are fast for the demo | Change the demo scenario | 26 Dec, H-4 | confirmed: H-4, deputy-8e7.16. Seconds: pause 4–5, checkpoint 1–3, fork 3–6, wake-up 3–4 |
| A-7 | The Sprite has Node 24 | Install Node 24 in `provision.sh` | 26 Dec, H-4 | confirmed: H-4, deputy-8e7.16. 24.24.0 is `/usr/bin/node`; the console defaults to v26, so we use the full path |
| A-8 | At least 10 cards with the owner's phrase can be gathered (SPEC §2: “most likely enough”, §15). Some refusals are about a one-off command, not taste (SPEC §9) | Take refusals from ordinary messages (idea, first-day checks). We do not invent cards | 26 Dec, H-5 | confirmed: H-5, by the fallback. 7 cards from refusals and answers, 42 with decisions from ordinary messages before naezo's pick (`source` is `message:<uuid>:<number>`) |
| A-9 | `bypassPermissions` works under the user running the `runner` service. Claude Code may refuse it under root; not in the spec | A separate service user in `provision.sh` | 26 Dec, H-4 | confirmed: H-6, deputy-8e7.18 |
| A-10 | Stand versions meet the minimum: Claude Code 2.1.349, Agent SDK 0.3.339, flyctl 0.5.34 (SPEC §3) | `provision.sh` updates them | 26 Dec, H-4 | confirmed: H-4, deputy-8e7.16. Claude Code 2.1.358, SDK 0.3.358, flyctl 0.5.42 |
| A-11 | `maxTurns` and `maxBudgetUsd` limit the night, not one stretch up to a pause: each resume is a new `query()` | `deputy` passes the remainder in `limits`, see A-25 | 26 Dec, H-3 | confirmed: H-3. `total_cost_usd` after `resume` includes past stretches, `num_turns` does not |
| A-12 | The agents' cloud env has Node 24 and Postgres; docs.fly.io, code.claude.com and platform.claude.com (SPEC sources) are open | The env script installs Node; Postgres in CI only; a person puts doc pages into `docs/spec/sources/` | 26 Dec | open |
| A-13 | Claude Code logs match SPEC §9: `toolUseResult.answers`, `doesn't want to proceed` | Fix the parser from samples | 26 Dec, H-5 | confirmed: H-5, Claude Code 2.1.328–2.1.355 |
| A-14 | The Sprite sees the visitor's address: the `/try` limit “5 per hour per address” relies on it (SPEC §10) | The total limit of 200 a day remains | 30 Dec, H-15 | open |
| A-15 | `deputy` does not fall asleep mid-night. After a restart it continues “on start” (SPEC §7), but without keep-awake nothing wakes it | Automations wake it on a schedule (hackathon §5) | 27 Dec, H-8 | open |
| A-16 | A night fits the budget. Guide: 6 hours on 2 CPU and 4 GB is $1.03, a default Sprite is 8 CPU and 8 GB (hackathon §5, §6) | Fewer nights; count after one (SPEC §12) | 29 Dec, H-10 | open |
| A-17 | One process `src/deputy/server.ts` can serve the `admin` and `http` services; after a fork Postgres and the app start by themselves as services | Two processes sharing SQLite; start from `provision.sh` | 26 Dec, H-4 | confirmed: H-4, deputy-8e7.16 |
| A-18 | The connector gateway accepts a request with a placeholder instead of a key (SPEC §12). hackathon §5 shows a call without `Authorization` | Drop the header in `judge.ts` only when the client key is the placeholder `sprites`: on the own machine (H-12) a real key is sent; for Claude Code, a `decision` | 26 Dec, H-4 | open |

## Contradictions

The spec conflicts with itself, its sources or the Longhaul template.

| ID | Conflict | Assumption | M | Status |
| --- | --- | --- | --- | --- |
| A-19 | “Only three dependencies” (SPEC §3), but `demo-app/` needs a Postgres client and comparison tasks have projects. `verify` reads **all** `package.json` in the repo | Three for `src/`. The Postgres client gets its own ADR in M2. Projects in `eval/tasks/` have no dependencies | M2 | confirmed: ADR-0016 |
| A-20 | `night.ts` calls `decide(input): Promise<Decision>` (SPEC §5), but `decide.ts` is a “pure function without network” (SPEC §8), and `DecisionInput` has no cards or model answer | Rules are pure; wrapper `decide(input)` gets cards and `judge` at creation. `decide.ts` imports no network. `contracts/decide.md` | M0 | confirmed: ADR-0015 |
| A-21 | Cards from answers to questions are built without the model (SPEC §9), so no `category` or owner phrase. The decision drops a card without a phrase (SPEC §8): F4 may have no grounds | `why` is the text the owner chose or typed, verbatim; the model that parses refusals sets `category`. Awaits Q-8 | M0 | open |
| A-22 | In `decisions` “only `status` and the owner fields change” (SPEC §10), but a record is created `pending` before the decision (SPEC §4) | Result fields are filled once. A second write errors | M0 | confirmed: ADR-0015 |
| A-23 | One `AskUserQuestion` may hold several questions: `Verdict.answers` allows it (SPEC §5), the model answer does not: `matches` has an option without a question and one `category` (SPEC §8) | Ask the model per question, merge into one `Verdict`; `needsOwner` if any needs it | M0 | confirmed: ADR-0015 |
| A-24 | `drift` is both a demand to restore a file and “slipped through” if not restored by the end of the turn (SPEC §6). The event has only `files` (SPEC §5): the two cannot be told apart | Lead decides before contract freeze. We propose a second end-of-turn event | M0 | confirmed: ADR-0015 |
| A-25 | The turn, budget **or time** limit stops a night (SPEC §7). No time in `limits`, no cost in `deferred`, no “stop” command in runner (SPEC §5, §6) | `deputy` counts time: limit hit, no resume after a pause, run `stopped`. Cost in `deferred` and a mid-turn stop are a contract change in M0 | M0 | confirmed: ADR-0015 |
| A-26 | “Cards are not available by direct link” (SPEC §15), but the open night and `/try` show cards (SPEC §10) | Only cards a decision cited are public: date and phrase, after redaction. No `source` field and no card route. Awaits Q-9 | M4 | open |
| A-27 | F3 requires two cards about Redis (SPEC §15). Only the import shows whether they exist | If not found, build the demo on another real refusal, a person changes the criterion | M1 | rejected: naezo decision 27 Dec, deputy-xpj.10. One card is enough (`d-26ede0f7cff6`), AC-3 changed, naezo fixes SPEC §15 |
| A-28 | “No keys on Sprites” (SPEC §12), yet the fallback is a token on `deputy` (SPEC §7) | If it comes to a token, README says so directly | M0 | open |
| A-29 | Spec puts `provision.sh` and `import-cards.ts` in `scripts/` (SPEC §3), Longhaul closes `scripts/` to workers | `tools/provision.sh`, `tools/import-cards.ts` | M0 | open |
| A-30 | `node:test`, tests alongside, `src/contract.ts` (SPEC §3) versus vitest, `tests/`, `src/contracts/` in the template | SPEC wins. Reconfiguration: ADR-0004 | M0 | confirmed: ADR-0004 |
| A-31 | “No shared files except the contract” (SPEC §14), but import and the public page both need redaction (SPEC §10) | `src/redact.ts`, module `cards` | M0 | open |
| A-32 | “Results are recorded in this section” (SPEC §13), but agents do not edit SPEC. SPEC links to `idea.md` and `../hackathon.md` miss `sources/` | Results are in the table above. Links are read as `sources/…` | M0 | open |
| A-33 | The model sees one category's cards (SPEC §8). `npm i ioredis` is `dependency` (SPEC §6), a refusal of Redis is `service`: the package passes as “no cards” | As the spec says. Adding `service` cards is a `decision` after the first five calls (H-7) | M1 | rejected: H-7. The Redis package passed as “no cards”; the model gets all active cards: ADR-0027 |
| A-34 | The §13 probes are “before the main work”, but #1 needs code with `defer`, and code starts 26 Dec | `tools/probe/` is the first task after the skeleton | M0 | open |
| A-35 | From the evening of 28 Dec some tasks go to nights under the deputy (SPEC §14), while the Longhaul dispatcher hands out tasks | Such tasks are marked `dispatch=0`, a person takes the result from `work`. P0 does not depend on them | M2 | open |
| A-36 | Code is from 26 Dec, but the template skeleton (configs, a one-line `src/contracts/index.ts`) was prepared on the 25th | A development tool. First repo commit: 26 Dec, after the start | M0 | confirmed |

## Holes

The spec is silent; a worker needs an answer.

| ID | Missing | Assumption | M | Status |
| --- | --- | --- | --- | --- |
| A-37 | Where `Rules` (`apiPaths`, `schemaPaths`, `projectType`) and `limits` come from and live: the `runs` table lacks them, and after a restart `deputy` needs them for `resume` | “Start a night” form fields with last values, stored in `runs`; numbers are Q-14 | M1 | confirmed: ADR-0015 |
| A-38 | How the project gets onto `work` and the code back (SPEC §10): push is forbidden, `work` has no other connectors | In: clone of a public repo in `provision.sh`; out: a `fly sprites` command, learned in H-4 | M2 | confirmed: H-4, deputy-8e7.16. Out: `fly sprites file pull --recursive`; with `.venv` or `node_modules` it does not finish in 2 minutes, then `tar` via `fly sprites exec` |
| A-39 | A full list of statuses. The spec has `pending`, `failed`, `stopped` | List: `contracts/db.md` | M0 | confirmed: ADR-0015 |
| A-40 | Rules 5–7 describe one sum, a question has several. Equal dates are not covered | Order: `contracts/decide.md`. Equal dates: the “against” card wins. All options rejected: ADR-0017 | M1 | open |
| A-41 | A fork gets a copy of `events.jsonl`: it holds the original night's events | Read from the `deferred` event number, drop other `runId`. The runner restores state from the file on start | M3 | open |
| A-42 | More than 100 decisions, but only 100 checkpoints are kept (SPEC §7) | “Redo” is disabled with the reason, as on checkpoint failure | M2 | open |
| A-43 | What “new answer” means when redoing an action (SPEC §4, §10) | Allowed gets `deny` with the owner's reason, denied gets `allow`. The answer goes straight to `resume`, no `decide()`. A held one cannot be redone: no checkpoint | M3 | open |
| A-44 | Where the `projectType` of an imported card comes from | Set by the project in `--include` | M0 | open |
| A-45 | Weight ×2 is “chose not what Claude recommended”. A refusal has an empty `recommended` | ×2 only when `recommended` is set | M1 | open |
| A-46 | Where to store `/try` counters and saved answers: there are exactly three tables | A fourth table by ADR: memory does not survive a restart, and the limit saves money | M4 | confirmed: ADR-0015 |
| A-47 | Language of pages, README and video | All English, cards and repo too (ADR-0036) | M4 | confirmed: naezo 31 Dec |
| A-48 | “Redo” while the night is still running | The button is available after the night ends | M3 | open |
| A-49 | What the cost of a night includes | `costUsd` from `done` plus `judge` requests; Fly.io separately, by hand | M2 | open |
| A-50 | `summary` when the model did not answer | Code builds it from the tool and its input | M1 | open |
| A-51 | `held` and `drift` have no `toolUseId` but sit in `decisions` (SPEC §10) | Fields empty, no checkpoint, no “Redo”. `held` has one “Got it” button (ADR-0031) | M2 | confirmed: H-10 |
| A-52 | Who opens the app address in a fork: closed by default (SPEC §7) | The owner signs in via Fly.io. For video and contest judges a person opens it | M3 | open |
| A-53 | Conditions of modes 1–3 in the comparison | SPEC §6 run parameters, without our hook | M3 | open |
| A-54 | Hackathon start hour and time zone (hackathon §2) | 26 Dec 08:00Z is midnight PST, as for the deadline | M0 | confirmed |
| A-55 | Which decision to redo in the demo so the fork gets “another schema and other data” (SPEC §15) | A `schema` decision, the night task leads to it | M2 | open |
| A-56 | `source` format is `session:<id>:<line>` (SPEC §9), but the history copy in a continued session changes both, so re-import duplicates | `session:<tool_use_id>:<number>`, ADR-0020. Call IDs in copies are checked on H-5 samples | M0 | confirmed: H-5, deputy-8e7.17 |
| A-57 | The `runner` process restarted mid-stretch: what Claude did not restore is lost, the next one silently accepts it | Rare: the log keeps `drift` if it got sent (ADR-0022) | M2 | open |
| A-60 | A mid-turn cut-off session continues if sent text (ADR-0025). H-3 checked only empty input: no continue | After a `work` crash the night fails (`failed`) or ends early. Check by restarting `runner` | 27 Dec, H-6 | confirmed: H-6, deputy-8e7.18. After both `allow` and `deny` |
| A-61 | SPEC §6 sets the system prompt as the `claude_code` preset. We add an `append`: after a denial pick a replacement and do not end with a question (ADR-0025) | One text for all comparison modes. If not enough, strengthen the denial reason | 27 Dec, H-6 | confirmed: H-6, deputy-8e7.18. Two denials out of two |
| A-62 | A fork does not inherit the Sprite spend limit (H-3), and only an admin or a full-access token can set it | No such token on `deputy`: one fork, `limits` bound its night. A person sets it: `fly sprites spend-limit set` | 29 Dec, H-11 | open |
| A-63 | Where `runs.app_url` comes from (SPEC §10): the platform assigns it, `deputy` has no call for it yet (A-3) | Per Sprites docs the short address is `https://<name>-<org code>.sprites.app`, one code per organization. `provision.sh` gives `deputy` the template `DEPUTY_APP_URL` (`work` address, `{sprite}` for the name), `night` writes `app_url` when creating a run. The address answers if the app is the `http` service on `work`. The org code is not in the repo | 29 Dec, H-11 | open |
| A-64 | AC-28 says “by any command”, while SPEC §6 admits command parsing can be bypassed. `watch` review tails keep spawning | Covered: forms an agent writes itself: compound commands, common wrappers and flags, quotes, heredoc, `find … \| xargs`. Not: abbreviated long flags, rare flag order, code inside `node -e`, `python`. Price: `drift` catches a bypass only for project files, it misses such a form of `git push` or a `/opt/deputy` edit | 27 Dec | open |
| A-65 | Claude Code reads its memory (`~/.claude/projects/…/memory`), so every night report would start with “held for the owner” (H-6). SPEC §6 counts as `irreversible` all that touches Claude settings | Memory is off everywhere: `autoMemoryEnabled: false`. Reading the project's `.claude` is not a decision, the rest stays protected (ADR-0031); not shown to the owner (ADR-0032) | 27 Dec, H-8 | confirmed: ADR-0031, ADR-0032 |
| A-66 | SPEC §6: `irreversible` “and similar”, no list. Irreversible commands got through, `npm run deploy` hid `fly deploy` | Added to `irreversible`: `gh` writes (repo, api, issue, workflow, secret), terraform, kubectl, helm, aws deletes, `fly` destroy and secrets, `DROP`/`TRUNCATE`/`DELETE` without `WHERE`, `dropdb`, `FLUSHALL`, curl and wget writes to an external address, ssh, scp and rsync to another host, `rm` of a `.git` folder. To `delete`, like `git clean`: `git reset --hard`, rollback of the whole tree, `branch -D`, `stash drop`. `npm run X` by the script body. Not a decision: rollback of named files (`drift` demands it), localhost, reads, `dropdb` of a database and `drop schema` of a temporary schema (`$$`, `smoke`) from the same command. Gap: an address in a variable and an SQL file are unseen | 27 Dec | open |
| A-67 | The denial text in SPEC §8 quotes only the owner's phrase. For an answer to a question the phrase is the choice, and Claude read “Delete in the same migration” as a ban on deleting (H-13) | The owner's choice follows the phrase; a phrase equal to the choice is not repeated | 30 Dec, third night | confirmed: H-13 |
| A-68 | SPEC §8 flags any migration without cards, §6 sees API only in `apiPaths` | ADR-0032: an additive migration has no flag; `/api/` routes and autostart are decisions | 30 Dec | confirmed: naezo 30 Dec |
| A-69 | `drift` misses `.gitignore`d new code with an `/api/` route outside `apiPaths` in hidden folders, `out/`, `coverage/`, `site-packages/`, `build/`, `target/`, `vendor/`, `venv/`, `node_modules/`, `dist/` | Build and installer write there | M3 | open |
| A-58 | SPEC §12 allows the connector for labels `deputy` and `work`, but Fly.io policy requires all labels at once | Allow all sprites, ADR-0024; fallback is a shared `claude` label. A person fixes SPEC | 26 Dec, H-4 | open |
| A-59 | An allowed command starts a server with `&` and does not stop it. `runner` waits for all background jobs, and the turn stands until the 600 s timeout | No refusal: a server looks like a long install, and a refusal would waste the owner's answer. Per docs a timed-out command backgrounds or stops. A 10+ minute install may give a false `drift` | 27 Dec, H-6 | confirmed: H-6, deputy-8e7.18. The turn stood 600 s, then went on, server alive; price: 10 minutes of the night |

## Questions for a person

Q-1 … Q-7 are SPEC §16, the rest come from the reading.

| ID | Question | If no answer | Needed by |
| --- | --- | --- | --- |
| Q-1 | Can two people submit together: ask customer-success@email.fly.io | One developer submits | 26 Dec |
| Q-2 | Who submits the entry | The stand owner submits | before the start |
| Q-3 | Whose decisions are the basis | The stand owner's cards; all modules on naezo's machine | before the start |
| Q-4 | Is there a Claude organization with prepaid credit or do we take an API key | **Decided 26 Dec:** a connector with an API key | — |
| Q-5 | Which projects to include in the import | Import is not run: by default it reads nothing | 26 Dec |
| Q-6 | Model spend limit until 1 January | **Decided 26 Dec:** budgeted, live runs and comparison planned; sum in deputy-8e7.11 | — |
| Q-7 | Do we take Pinecone for the prize | No, it is P1 | 28 Dec |
| Q-8 | Is an unexplained answer to a question a valid card (A-21)? | Yes, `why` is the chosen option verbatim | 26 Dec |
| Q-9 | What of the cards is public: `cards.json` in the repo, phrases on open pages (A-26) | `cards.json` is not committed, only quoted ones are shown | 28 Dec |
| Q-10 | What to remove from SPEC, idea and hackathon before publishing | **Decided 26 Dec:** personal data removed before first commit | — |
| Q-11 | Language of public page, README, video and post (A-47) | **Decided 29 Dec:** English, private pages too (ADR-0030) | — |
| Q-12 | Where is the repo, when public | **Decided 26 Dec:** `nightloom-dev/deputy`, public from first commit | — |
| Q-13 | Template skeleton before the hackathon start (A-36) | **Decided:** first commit 26 Dec, after start | — |
| Q-14 | Night limits (turns, dollars, hours), and which project it works on | The demo app; tune limits after H-6 | 28 Dec |
