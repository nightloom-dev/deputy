# Deputy architecture

> Based on SPEC §3. `arch-auditor` resolves divergence from the code. Decisions are in `adr/`, only the result here.

## Machines

| Sprite | Label | What is on it | What it has access to |
| --- | --- | --- | --- |
| `deputy` | `deputy` | night loop, decisions, SQLite, pages | `runner` on `work`, checkpoint and fork of `work`, Claude connector |
| `work` | `work` | runner, Claude Code, project, Postgres | Claude connector |
| `fork-…` | `work`, copied on fork | second version of `work` | same as `work` |

Free allows at most three Sprites (SPEC §12), so one fork. No reverse access from `work` to `deputy` (ADR-0005).

## Stack

TypeScript on Node 24, `.ts` runs directly, no build. Dependencies: `@anthropic-ai/claude-agent-sdk` (0.3.339+),
`@anthropic-ai/sdk`, `zod`. HTTP is `node:http`, database `node:sqlite`, tests `node:test`, pages server HTML.
`work` needs Claude Code 2.1.349+, the stand flyctl 0.5.34+. `package-lock.json` pins versions. ADR-0003.

## Modules

| Module | Purpose | Files | Runs on | SPEC §14 |
| --- | --- | --- | --- | --- |
| `runner` | HTTP service, runs Claude Code, hook with `defer` and answer | `src/runner/server.ts` | `work` | A3 |
| `watch` | what counts as a decision | `src/runner/watch.ts` | `work` | A4 |
| `drift` | git comparison after a step | `src/runner/drift.ts` | `work` | A6 |
| `night` | night loop, recovery, redo | `src/deputy/night.ts` | `deputy` | A5, A8 |
| `sprites` | checkpoint, fork, delete | `src/deputy/sprites.ts` | `deputy` | A5, A8 |
| `judge` | model request | `src/deputy/judge.ts` | `deputy` | B4 |
| `decide` | decision rules | `src/deputy/decide.ts` | `deputy` | B5 |
| `db` | SQLite: cards, runs, log | `src/deputy/db.ts` | `deputy` | B3 |
| `web` | private and public pages, `/try` | `src/deputy/server.ts`, `src/deputy/pages/` | `deputy` | B3, B6–B8, B10 |
| `cards` | card import, secret redaction | `tools/import-cards.ts`, `src/redact.ts` | owner's machine, `deputy` | B1, B2 |
| `provision` | creating Sprites and access, probes | `tools/provision.sh`, `tools/probe/` | owner's machine | A1, A2 |
| `demo` | demo app with Postgres | `demo-app/` | `work` | A7 |
| `eval` | running four modes | `eval/run.ts` | owner's machine | A9 |
| `tasks` | five tasks with checks | `eval/tasks/` | owner's machine | B9 |

Exact paths: `OWNERS`; descriptions: `docs/modules/<module>.md`. The file list is from SPEC §3 with three differences:
`tools/` instead of `scripts/` (A-29), a separate `src/redact.ts` (A-31) and `src/deputy/pages/`: otherwise five `web`
tasks fight over one file.

## Boundaries and directions

```
        deputy                                    work / fork-…
web ──> night ──HTTP: /run, /events, /state──> runner ──> watch, drift
         │  └──> sprites ──> checkpoint and fork of work
         ├──> decide <── judge ──> Claude connector
         └──> db                                  runner ──> Claude Code ──> Claude connector
eval ──> runner, decide, judge, pages/results.ts   directly, without Sprites
all ──> src/contract.ts
```

- `src/runner/` and `src/deputy/` do not import each other: different machines. Shared: `src/contract.ts`,
  `src/redact.ts`.
- `watch` and `decide` are pure: no network, no clock. What they need (git files, cards, model answer, time) comes as an
  argument.
- All that goes outside (SDK, Sprites, model, timers) is passed at creation. So tests run on stubs.
- Only `src/runner/server.ts`, `src/deputy/server.ts` and `eval/run.ts` assemble modules.
- `@anthropic-ai/claude-agent-sdk` only in `runner`, `eval` and the probe, `@anthropic-ai/sdk` only in `judge`.

## Shared files

Only the lead changes them, before parallel work: `src/contract.ts`, `package.json` and lock file, check configs
(ADR-0004), `fixtures/night.jsonl` and the `decide()` stub, `README.md`. All `deps.allow` dependencies are installed at
once in M0, so branches do not fight over the lock file. Recorded stand responses: `fixtures/<source>/`, sent by a
person.

## What goes in parallel

| Wave | Modules | Waits for |
| --- | --- | --- |
| 1 | `defer` probe, `provision`, `runner`, `watch`, `decide`, `db`, `cards`, `web` skeleton | skeleton and contract (lead, first task) |
| 2 | `judge`, `night`, `sprites`, `drift`, `demo`, `tasks`, `web` report and form | contract and stubs; `sprites` also check No. 3 (H-4) |
| 3 | redo, `eval`, `/try`, README | wave 2; redo also check No. 1 (H-3) |

`watch`, `decide`, `drift`, `tasks` wait only for the contract: they fill free slots without waiting for their day.

## Data flows

### Night (SPEC §4)

1. `POST /runs` on `admin` → `night` takes keep-awake for 15 minutes, extends every 10, sends `POST /run`.
2. `runner` starts Claude Code, writes events to a file; `night` keeps `GET /events` open.
3. Claude calls a tool → `watch`. Not a decision: passes. Irreversible: refused at once as “held for the owner”, event
   `held`. Decision: `defer`, end of turn, `sync`, event `deferred`.
4. `night`: `pending` record → checkpoint with the same ID → `decide` → outcome record → `POST /run` with `resume` and
   the answer.
5. The hook fires on the same call and returns the answer. So until `done` or a limit; then keep-awake is released.

### Decision (SPEC §8)

The call without Claude's arguments and active cards → `judge` → matches → `decide`: drop invalid ones, weigh, go
through seven rules top to bottom → `Verdict` and text for Claude, assembled by code.

### Redo (SPEC §4)

Owner's reason → new card → fork from the decision's checkpoint → `resume` of the same session on the fork with the new
answer → usual cycle. The new run is linked to the original, the report has two links.

### Cards (SPEC §9)

Logs on the owner's machine, only `--include` projects → refusals and answers → secret redaction → `claude -p` words the
question and category → `cards.json` → owner removes extras → `--push` → `POST /cards/import`.

### Public page (SPEC §10)

Nights with `public = 1` → `src/redact.ts` → HTML. `/try`: one of five ready calls → live decision within the limit,
then the saved answer.

## Ports, files and environment

| What | Where |
| --- | --- |
| `runner`: 8090, no public address | `work` |
| `admin`: 8081, Fly.io sign-in; `http`: 8080, public | `deputy` |
| `/opt/deputy`: runner, `/opt/deputy/data/events.jsonl`: events | `work` |
| `ANTHROPIC_BASE_URL`: gateway address, placeholder instead of a key (ADR-0011) | both machines |
| `DEPUTY_URL` (`admin` address), `DEPUTY_TOKEN` (organization token) for `import-cards --push` | owner's machine |
| `DEPUTY_APP_URL`: app address template with `{sprite}`, set by `provision.sh` (A-63) | `deputy` |
| `DEPUTY_MODEL`: decision model, default `claude-opus-5-6` | `deputy` |

No keys in the environment. The gateway address with `connection_id`, database path and test ports also come from the
environment.

## Checks and running

- `scripts/verify --fast` locally, full in CI. The first M0 task reconfigures them for this stack: ADR-0004.
- No live requests in tests: neither to the model nor to Sprites. Recorded responses are in `fixtures/`.
- CI starts Postgres for `demo-app/`.
- What only the stand proves: `docs/state/MILESTONES.md`, “Human steps by day”.
