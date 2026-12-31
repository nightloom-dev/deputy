# Contract: runner

Supplier `runner` (the `work` machine). Consumers: `night`, `eval`. SPEC §5 word for word, §6 the routes.

~~~ts
// deputy sends to the runner: POST /run
type RunRequest = {
  runId: string;
  rules: Rules;
  limits: { maxTurns: number; maxBudgetUsd: number };
} & (
  | { mode: "start"; prompt: string }
  | { mode: "resume"; sessionId: string; toolUseId: string; verdict: Verdict }
  | { mode: "continue"; sessionId: string } // ADR-0025: the turn broke off before the first pause
);

// the runner gives to deputy: GET /events?after=N, one JSON line per event
type RunnerEvent = { seq: number; ts: string; runId: string } & (
  | { type: "started"; sessionId: string }
  | { type: "progress"; text: string }
  | { type: "deferred"; sessionId: string; toolUseId: string;
      tool: string; input: unknown; category: Category }
  | { type: "held"; tool: string; input: unknown; reason: string }
  | { type: "drift"; files: string[] }
  | { type: "done"; result: string; costUsd: number }
  | { type: "error"; message: string }
);
~~~

## HTTP, port 8090, no public address

| Request | Response |
| --- | --- |
| `POST /run` | `202`; a run is already going: `409` |
| `POST /stop` | `202`, interrupts the turn, `stopped` will come; nothing is going: `409` (ADR-0015) |
| `GET /events?after=N` | events after N, the connection stays open; an empty line every 15 seconds |
| `GET /state` | current status, session ID, last event number |

- Address from `deputy`: `http://runner--NAME.sprite.internal/`, a fork is reachable the same way, without new grants
  (SPEC §7).
- Events are appended to `/opt/deputy/data/events.jsonl`, the path is set at start so that tests write to a temporary
  folder.
- `deferred` is sent after the end of the turn and `sync` (SPEC §6). `held` is without a pause, work goes on (SPEC §4).

## Added (ADR-0015)

~~~ts
  | { type: "deferred"; …; costUsd: number; turns: number }
  | { type: "done"; …; turns: number }
  | { type: "slipped"; files: string[] }
  | { type: "stopped"; reason: "turns" | "budget" | "request"; costUsd: number; turns: number }
~~~

- `costUsd` and `turns` are for the segment since `POST /run`, not for the night.
- `drift`: a file changed past the filter, Claude is asked to revert. `slipped`: not reverted by the end of the turn;
  sent before `deferred`, `done`, `stopped` and `error` (ADR-0022), at most once per segment. After that the state
  counts as accepted: we do not report it a second time.
- `stopped`: the segment limit ran out or `POST /stop` came. `error`: a failure, the night may continue.
- A run waiting for an answer after `deferred` does not count as going: `resume` on it is `202`.
- The runner does not know the time limit: `night` counts it and calls `/stop`.
- A-41: a fork's events file starts with the events of the original night. `after` is the number of the `deferred`
  event, a foreign `runId` is skipped.
- Inside the runner: `watch` gives `Classify` and `WatchContext`, `drift` gives `DriftTracker`. Signatures are in
  `src/contract.ts`.

## Continuation after a restart (ADR-0025)

- `resume` of an already executed call is not an error: `runner` continues an empty turn itself with a text in the same
  segment.
- `continue`: there is a `sessionId`, there were no decisions yet. `night` sends it once per run (ADR-0019).
- The system prompt is the preset and `append`, the same in all modes.
