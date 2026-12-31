# ADR-0006: Pause through defer, then a checkpoint

- Status: accepted
- Date: 2026-12-25
- Machine/author: naezo, decided in the spec (SPEC §4, §6)

## Context

A decision has to be revisited in the morning. A checkpoint keeps the disk but not processes (idea, “Pause and
continuation”).

## Options

The spec compares no alternatives. The fallback in case the session does not continue in the fork is A-1.

## Decision

- On a decision the `PreToolUse` hook returns `defer`: the call does not run, the turn ends, the session is on disk.
- The runner waits for the end of the turn, calls `sync` and only then sends `deferred`.
- `deputy` writes the decision as `pending`, makes a checkpoint of `work` with the decision ID and only then decides.
- Continuation: the session ID and an empty generator instead of a prompt, the permission mode is passed again. The
  hook fires on the same call and returns the answer. The answer is tied to `toolUseId`, any other call is checked anew.
- `onFailure: "block"` on the hook, `disableAllHooks: false` in `settings`, the `Agent` tool is denied: the
  documentation does not describe `defer` inside subagents.
- `AskUserQuestion` is available only if `canUseTool` is passed; it always refuses, the hook gives the answers.

## Consequences

- Every decision costs a pause and a checkpoint; `pause_ms` goes into the log. 100 checkpoints are kept, up to 30 a
  minute.
- Minimum versions: Agent SDK 0.3.339, Claude Code 2.1.349.
- Invariants: INV-12, INV-16.
- Affected: `runner`, `night`, `sprites`.
