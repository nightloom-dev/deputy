# Module sprites

- Owner: naezo (see OWNERS)
- Paths: `src/deputy/sprites.ts`, `src/deputy/sprites.test.ts`
- Contracts: `contracts/sprites.md`
- Related ADRs: ADR-0005, ADR-0010
- For the card: `read: docs/spec/SPEC.md#7, docs/spec/sources/hackathon.md#5, docs/spec/ACCEPTANCE.md#AC-24`

## Purpose

Three actions on the `work` machine: checkpoint, fork, destroy. SPEC §14, part of A5 and A8.

## Public API

`makeSprites(call, sleep)` → `checkpoint(sprite, id)`, `fork(sprite, checkpointId, name)`, `destroy(sprite)`.
`platformCall(socketPath?)` is the real call through the platform's unix socket, request timeout 60 s.
A platform refusal is thrown as `PlatformError(status, code)`; a taken checkpoint ID has code
`checkpoint_already_exists`.

## Depends on

`makeSprites` gets the platform call as an argument; `main()` builds it from `platformCall()`.

## Notes for the worker

- Requests, answers and error codes are in `contracts/sprites.md`, recorded on the stand in H-4. There is no real socket
  in tests: test on your own `node:http` server on a unix socket.
- Retry only `409 fork_source_busy`, `429`, `503 storage_busy`: with a pause, up to five times.
- The checkpoint ID is the decision ID. A retry after a break may have created the checkpoint already: “this ID exists”
  on our own decision is success.
- `destroy` is only for forks. The function rejects the names `work` and `deputy`.
- There is no token and none is needed: grants work (A-3). Error text gets status and code, not the platform's `message`
  and `details`: they may contain the organization name.
