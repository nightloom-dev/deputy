# BRIEF: deputy

A brief for the lead. For details, follow `INDEX.md` to the section you need. `SPEC §N` is `docs/spec/SPEC.md`, `idea`
and `hackathon` are in `docs/spec/sources/`. Where idea and the spec differ, SPEC wins: the differences are in SPEC §2.

**No code before 26 December 2026** (SPEC, top; hackathon §2). The rules give no start hour, the safe reading is
26 Dec 08:00Z, midnight PST (A-54). Until then only documents and task breakdown.

## Product

Deputy is an agent on a Fly.io Sprite that decides for the owner at night while Claude Code works on the neighbouring
Sprite (SPEC §1). It:

1. stops edits the owner has refused before, and cites those refusals;
2. answers Claude's questions from the owner's past decisions;
3. holds irreversible actions until morning;
4. shows a report in the morning and redoes any decision from the point where it was made: two versions run side by
   side.

One phrase for the contest judges: “Memory tells Claude what I like. My deputy stops it from doing anything else”
(idea, the opening section). This is not a second memory: the deputy stands outside and acts, and the cards of past
decisions are its evidence.

## Decisions everything rests on

- **`deputy` calls `work`, there is no access back.** Claude cannot reach the log (SPEC §2, §3). ADR-0005.
- **The pause is `defer`, then a checkpoint.** A checkpoint saves the disk but not processes, so by the time of the
  snapshot the session is already stopped and on disk (SPEC §4, idea, architecture). ADR-0006.
- **The model matches, code decides.** A pure function picks the result by seven rules (SPEC §8). ADR-0007.
- **A failure never turns into an approval** (SPEC §7). Hook crashed: the call is stopped; model silent: `hold`. ADR-0008.
- **A redo is a fork of the checkpoint and the same session with another answer** (SPEC §4). ADR-0010. It depends on
  probe #1 (A-1).

## Easy to forget

- `deny` without an existing card is impossible. Irreversible and failure give `hold`, not `deny` (SPEC §8).
- An expensive choice without cards is not a fork but Claude's recommendation marked “check first” (SPEC §2).
- On resume, `query()` gets the session ID and an empty generator: Claude would answer a text and not execute the
  deferred call. The permission mode is passed again (SPEC §6).
- The answer is bound to `toolUseId`, any other call is checked anew (SPEC §6).
- Claude's arguments do not reach the model: `description` of `Bash`, “(Recommended)”, the text around the call (SPEC §8).
- The checkpoint ID equals the decision ID and cannot be reused; the last 100 are kept (SPEC §7).
- Import without `--include` reads nothing (SPEC §9).
- The deputy guards against decisions the owner would not like, not against a malicious agent. README says so (SPEC §12).

## Stack (SPEC §3, ADR-0003)

TypeScript on Node 24, `.ts` runs directly, no build. Three dependencies: `@anthropic-ai/claude-agent-sdk`,
`@anthropic-ai/sdk`, `zod`. HTTP is `node:http`, the database is `node:sqlite`, tests are `node:test` next to the file,
pages are plain HTML from the server. The checks are set up for this by ADR-0004, the contract is `src/contract.ts`
(ADR-0015).

## Priorities

**P0, all required by 30 December (SPEC §1):**

| № | Feature | № | Feature |
| --- | --- | --- | --- |
| F1 | import of cards from Claude Code sessions | F6 | log and morning report with buttons |
| F2 | pause, checkpoint, answer, resume of the same session | F7 | redo through a fork, two versions side by side |
| F3 | denial citing past refusals | F8 | comparison of four modes in README |
| F4 | answer to `AskUserQuestion` | F9 | public page: night log and `/try` |
| F5 | irreversible actions wait for the owner | | |

**P1, if time remains, strictly in this order:** Pinecone for similar decisions (makes us eligible for a prize) →
auto-fork when the choice is expensive and there are no cards → pull request with the chosen version through the GitHub
connector → morning message (Resend or Slack) → import from Git, five questions for the judge profile, voice report
(Deepgram).

**Cut order (SPEC §14):** number of comparison tasks, down to three → the cards page → `/try` (the log stays).
**We do not cut redo through a fork.** In the comparison we cut tasks, not repeats, and say so in README (SPEC §11).

**Not doing:** other coding agents, team mode and accounts, our own memory, push and deploy on our own (SPEC §1).
`/try` does not accept the visitor's own text (SPEC §10).

## How we work

Agents write the code in cloud sessions: no keys, no Fly.io, Sprites or the owner's machine, network by a domain list.
So an agent does and checks everything on stubs and recorded answers, while the live stand, the import, 60 comparison
runs, the video and the entry are a person's job. The split into tasks and the human steps by day are in
`docs/state/MILESTONES.md`. The Longhaul process replaces the branches and review by a second person of SPEC §14; the
deadlines and the evening checkpoints stay.

## Deadlines (SPEC §14)

| Date | Milestone | Evening checkpoint |
| --- | --- | --- |
| 26 Dec | M0 skeleton, runner, stand probes | Claude wants Redis, a stub denies, Claude does it on Postgres |
| 27 Dec | M1 real decision | the same, but the denial is real and cites a card |
| 28 Dec | M2 night and report | the first real night is started from the page |
| 29 Dec | M3 redo and comparison | the “Redo” button gives a second version |
| 30 Dec | M4 submission | the entry is sent |
| 31 Dec – 1 Jan | M5 reserve and P1 | — |

The rules deadline is 2 January 2027, 08:00Z (hackathon §1). **We submit on 30 December.** The demo should preferably
stay alive until 7 January, when the results are announced (hackathon §1, §6).

## What to submit (hackathon §2)

The agent runs on a Sprite and uses at least one connector (ours is Claude); the project is made since 26 December;
there is a Fly.io account; a post with a short demo on X, Bluesky, LinkedIn or Reddit tagging @flydotio; the entry has
a link to the code, a link to the demo and a description of one or two sentences. One entry per person. The form opens
on 26 December, the fields of the previous one are in hackathon §7. The rules give no judging criteria. The checks are
in `ACCEPTANCE.md`, AC-40 onwards.

## Main risks

1. **The session does not resume in a fork** (A-1). Probed first, 26 Dec; the fallback is a new run with a short
   summary.
2. **Too few cards, or they do not fire** (A-8, A-21): answers to questions have no owner phrase, and without one SPEC
   §8
   drops the card. Needs a human decision (Q-8).
3. **Contract §5 does not cover night limits, several questions in one call and “slipped through”** (A-23, A-24, A-25).
   Close them before the contract is frozen, on the morning of 26 Dec.
4. **Cost:** above $5 a month the whole month is billed from the first cent (SPEC §12). The price of a night is unknown
   (A-16).
5. **29 December is overloaded:** the redo, 60 runs and the second night wait for one person.

The full list, the contradictions and the questions for a person are in `ASSUMPTIONS.md`.
