# ADR-0025: The turn is continued with a text after a restart

- Status: accepted
- Date: 2026-12-26
- Machine/author: naezo (lead)
- Task: deputy-0tj

## Context

`work` restarted in the middle of a turn: the session is continued once (SPEC §7, AC-23). Now `night` repeats the last
`resume`. H-3 (deputy-8e7.15) showed: if the deferred call has already run, `resume` with empty input ends without
messages, result or error. No work goes on. And on a fall before the first pause there is nothing to repeat: no
`toolUseId`, the night is `failed`.

Same place: after a refusal Claude in the fork listed options and ended with a question to the owner. At night the work
stops there.

## Options

1. First empty input, as SPEC §6 requires; the turn is empty: the same session with a text. Before the first pause, a
   text right away.
2. Always a text. Then a deferred call that has not run will not run (SPEC §6), and the deputy's answer is lost.
3. `CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1`: Claude Code continues the cut turn itself. The reason for a refusal cannot
   be passed, and the documentation does not say how this works with a deferred call.

## Decision

Option 1.

- `resume`: the first `query` has empty input. It ended without a result and without Claude messages, the hook did not
  take the answer, there was no interruption: `runner` calls `query` once more in the same segment: the same `resume`,
  but with a text. There is no second repeat.
- A new kind of request `{ mode: "continue"; sessionId }`: there is a `sessionId`, there were no decisions yet. `night`
  sends it once, the flag is `runs.continued` (ADR-0019). No `sessionId`: a repeated `start`, as before.
- `runner` writes the text: the machine restarted, check what is done already, and continue from where you stopped
  (`CONTINUE` in `src/runner/server.ts`, in English since 30.12, like the `append` below: ADR-0032). For `deny`, `hold`
  and `answer` the reason or the answer is added. For `allow` it is not: otherwise Claude may repeat what has run.
- The former answer does not become an approval: the repeated call has a new `toolUseId`, it is checked anew.
- An `append` is added to the `claude_code` preset, the same for all runs and comparison modes: “The owner is not
  answering now. A hook refusal is the owner's decision: do not repeat the call and do not work around the denial,
  choose another way yourself and finish the task. Ask only through AskUserQuestion, do not end a turn with a question
  or a list of options”. The session keeps the prompt from the first request, so it is needed already in `start`.
- 30.12, after the first night (H-9): added to `append` “Change files right in the project folder: edits from a copy or
  another worktree bypass the owner's decisions”. Claude built everything in a worktree in `/tmp` and merged it in one
  command with a migration: the database changed before the schema decision, and that decision's checkpoint was no good
  for a redo. `drift` sees this only after the command.

## Consequences

- Invariants: no new ones, the `runner` and `night` tests hold the rule (AC-23).
- Dependencies: no new ones.
- Modules and contracts: `contracts/runner.md`, `src/contract.ts`; `runner` is deputy-xpj.45, `night` deputy-xpj.46.
- Continuation with a text and `append` are not checked on a live Claude: A-60, A-61.
- ADR-0010 stays in force: check No. 1 passed (A-1).
