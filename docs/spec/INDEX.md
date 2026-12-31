# INDEX: section map of the spec

`SPEC` = `docs/spec/SPEC.md`. Modules are in `OWNERS`. Links inside the spec to `idea.md` and `../hackathon.md` lead to
`docs/spec/sources/` (A-32). Where idea and SPEC differ, SPEC wins.

## How to write read

SPEC sections have no subsections, so the anchor is the section number. A link to a document always has `#`, even for
a whole file: `contracts/runner.md#Contract`. Without `#`, a link in the middle of a line sticks to the next one and
`hydrate` finds neither. A heading in another language is cited by a line range: `file.md:10-20`. Several links go
comma-separated on one line. The whole read list is up to 30 thousand characters, a section up to 8 thousand.

`read: docs/spec/SPEC.md#6. Runner, docs/architecture/contracts/common.md#Contract, docs/spec/ACCEPTANCE.md#AC-15`
`read: docs/spec/SPEC.md#8, docs/architecture/contracts/cards.md#Contract, docs/spec/ACCEPTANCE.md#Decision`
`read: docs/spec/SPEC.md:481-497, docs/spec/sources/hackathon.md#5, docs/state/MILESTONES.md#Human steps`

A worker gets the contract of its own module automatically, others are needed in `read:`. A ready line for each module
is in `docs/modules/<module>.md`, “For the card”.

## SPEC

| Section | About | Modules |
| --- | --- | --- |
| `1` What we submit | F1–F9, P1 in order, what we do not do | lead |
| `2` Clarifications | differences from idea; what is known and needs no check | lead, all |
| `3` Architecture | three Sprites, stack, versions, file list | lead, provision |
| `4` How a night goes | the night step by step, the redo | night, runner, web, demo |
| `5` Contract | types of `src/contract.ts`, stubs | all; better through `contracts/` |
| `6` Runner | routes, run parameters, decision table, drift check, hook answers | runner, watch, drift |
| `7` Orchestrator | checkpoint, fork, retries, failure table | sprites, night |
| `8` Decision | request to the model, weights, seven rules, three limits | judge, decide |
| `9` Cards | the `Card` type, seven import steps | cards, db |
| `10` Storage | tables, routes, `/try`, report | db, web |
| `11` Comparison | modes, volume, tasks, what we count | eval, tasks |
| `12` Security | limits of protection, connector, cost | provision, judge, lead |
| `13` Probes | seven first-day questions and fallbacks | provision, lead |
| `14` Work split | A1–A11, B1–B11, load, cuts | lead |
| `:481-497` Person A: machines | tasks A with “done when” | lead |
| `:498-514` Person B: decisions | tasks B with “done when” | lead |
| `:515-525` Load by day | evening checkpoints | lead |
| `:526-535` Way of working | replaced by the Longhaul process; nights from 28 Dec, cuts | lead |
| `15` Acceptance | a check for each feature | lead |
| `16` Open questions | questions and deadlines | lead |

## idea

The concept. Numbers, formats and deadlines come from SPEC. Its headings are in the source language: cite line ranges.

| Lines | Section | Why | Modules |
| --- | --- | --- | --- |
| `:5-12` | Essence | the phrase for the contest judges | web, README |
| `:35-44` | Why not Claude Code itself | why a separate agent | README |
| `:45-54` | What a night looks like | the whole scenario | night, demo |
| `:55-69` | What is tracked | examples of irreversible: emails, payments | watch |
| `:167-174` | Why a Sprite is needed | what the demo shows: the database, not the code | demo, README |
| `:184-195` | Demo | 20 seconds and a minute | demo, video |
| `:255-261` | First-day checks | what to do if there are few cards | lead |
| `:262-271` | Risks | fallbacks | lead |
| `:272-282` | Differences from similar | similar projects | README |

## hackathon

| Section | Why | When |
| --- | --- | --- |
| `1` In short | dates, deadline, results | lead |
| `2` Requirements | requirements, country restrictions | M0, M4 |
| `3` Prizes | terms of partner prizes | Q-7, P1 |
| `4` Connectors | Pinecone and Deepgram: what they can do | P1 |
| `5` Sprites | sleep, timeouts, gateway address, `fly sprites` | provision, sprites, runner, judge |
| `6` Budget | prices, Free, credit expiry | H-1, lead |
| `7` Previous hackathon | fields of the previous form, what was rated | M4 |
| `10` To check | what to reread on 26 December | H-1, H-17 |

## Architecture docs

Modules, flows and waves: `docs/architecture/ARCHITECTURE.md`; types: `docs/architecture/contracts/`; decisions:
`docs/architecture/adr/`; human steps and what an agent checks: `docs/state/MILESTONES.md`.
