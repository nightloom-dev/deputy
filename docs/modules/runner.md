# Module runner

- Owner: naezo (see OWNERS)
- Paths: `src/runner/server.ts`, `src/runner/server.test.ts`
- Contracts: `contracts/runner.md`, `contracts/common.md`
- Related ADRs: ADR-0005, ADR-0006, ADR-0008, ADR-0022
- For the card: `read: docs/spec/SPEC.md#6. Runner, docs/spec/SPEC.md#4, docs/architecture/contracts/common.md#Contract, docs/spec/ACCEPTANCE.md#AC-17, docs/spec/ACCEPTANCE.md#AC-18, docs/spec/ACCEPTANCE.md#AC-19`

## Purpose

An HTTP service on `work`: runs Claude Code through the Agent SDK, stops it on a decision and resumes with the answer.
SPEC §14, A3.

## Public API

`POST /run`, `GET /events?after=N`, `GET /state`, port 8090. For `eval`, the same run function without HTTP.

The process is `node src/runner/server.ts`. Environment, all optional: `DEPUTY_PROJECT_DIR` is the project folder under
git (default `~/project`), `DEPUTY_EVENTS_FILE` (default `/opt/deputy/data/events.jsonl`), `DEPUTY_RUNNER_PORT`
(default 8090). For `eval` with the real watch: `makeProjectLaunch`.

## Depends on

`src/contract.ts`, `watch`, `drift`, `@anthropic-ai/claude-agent-sdk`. `query` and the events file path are arguments.

## Notes for the worker

- An `Edit` is not a `public_api` decision if it changes only blank and `//` lines, or only removes what was added since
  the last commit (`git show HEAD:<path>`); a removed line that holds the text of a committed line still missing after
  the edit (lines joined earlier) is a decision; any doubt is a decision. The server accepts such an edit in `drift`, else
  Claude would be told to restore what it removed.
- Background commands are off in the night's Claude (`settings.env`): a command over its timeout ends with an error. In the
  background it would keep the stream open for up to 30 minutes, and a deferred call would wait all that time.
- You have no real Claude. Tests use a fake `query` that returns a recorded stream; a person sends a live stream
  (H-3, H-6).
- Run parameters are the SPEC §6 table, every one. The permission mode is passed again on resume: it is not restored.
- Resume is the session ID and an **empty** generator. Claude takes any text as a reply and does not execute the
  deferred call.
- Order: end of turn → `sync` → write `deferred` to the file → send. Otherwise the session does not get into the
  checkpoint.
- The answer is stored with `toolUseId` and applies once. Same command but another `toolUseId` is a new decision.
- The hook rejects `irreversible` itself, without `defer`: event `held`, work goes on.
- Send the first empty line of `/events` right away: a Sprite has 100 seconds for the first byte (hackathon §5).
- After a restart the state is restored from `events.jsonl`. In a fork it holds the original night's events (A-41).
- `bypassPermissions` mode may not work under root (A-9).
