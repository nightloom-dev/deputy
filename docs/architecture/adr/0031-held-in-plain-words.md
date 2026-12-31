# ADR-0031: Held actions in the report in plain words, reading the project's `.claude` is not a decision

- Status: accepted
- Date: 2026-12-30
- Machine/author: naezo (lead), from the owner's remarks on the third night's report
- Task: deputy-2l5.35

## Context

naezo goes through the third night's report (H-10). A held action has “Agree” and a grey “Redo”: a choice of one button.
The line heading is a raw four-line command, the reason “this cannot be undone” does not explain what happened. First in
the report is `ls -la . .claude`: the command only reads but is called irreversible, because INV-18 puts into
`irreversible` everything that touches Claude settings (A-65). AC-28 requires protection from editing.

Judges read English, and in the private report, which will get into the video, the owner's cards are in Russian without
a translation.

## Options

Buttons on a held action:

1. Remove “Redo”, keep a “seen” mark and say what to do next.
2. A “run now” button: `runner` runs the held command. SPEC §1 and ADR-0008 put push and deploy out of scope. It needs a
   new `runner` route, an outcome field in the database and protection from running in an already different project.

Description of a held action: from `judge`, as for other decisions, or a table of phrases by command kind. A table does
not cover compound commands.

## Decision

- Buttons: option 1. A held action has one button, “Got it”; the former `agree` goes into the database. Option 2 only on
  a person's word: it changes the scope of SPEC §1.
- In view in the report: what Claude wanted, the decision, the reason and the cards. The command, the path and the raw
  input are under “Details”.
- After recording `held`, `night` calls `decide` and takes only `summary` from the answer. The verdict stays `hold`: the
  model and cards do not allow the irreversible (ADR-0008, INV-15). There is no pause or checkpoint, a model failure
  leaves `summary` empty.
- `summary` from `judge` describes what changes for the project, without commands.
- Reading the project's own `.claude` is not a decision. Writing there is `irreversible`. `/opt/deputy`, `~/.claude`,
  `~/.claude.json` and `/etc/claude-code` are protected from reading too: they hold the decision log, the Claude sign-in
  and the machine rules.
- The private report shows a translation next to the owner's phrase the same way as the public page: from
  `translations.json` (ADR-0021). The phrase itself does not change.

## Consequences

- Invariants: INV-18 is refined. No dependencies, `src/contract.ts`, routes and the database schema do not change.
- One model call per held action. Old nights stay without a description: records are not rewritten.
- Affected: A-51, A-65, `contracts/web.md`.
