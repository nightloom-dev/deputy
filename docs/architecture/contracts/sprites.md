# Contract: sprites

Supplier `sprites`. Consumer: `night`. SPEC §7: three functions.

~~~ts
type Sprites = {
  checkpoint: (sprite: string, id: string) => Promise<void>;
  fork: (sprite: string, checkpointId: string, name: string) => Promise<void>;
  destroy: (sprite: string) => Promise<void>;
};
~~~

After five failed retries the promise rejects, `message` is the reason: `night` writes it into `checkpoint_error`. No
token is needed: grants are enough (A-3, H-4).

## Platform call

HTTP through the unix socket `/.sprite/api.sock`, body and response are JSON. Captured on the stand 27.12
(deputy-8e7.16).

| Action | Request | Success |
|---|---|---|
| checkpoint | `POST /v1/sprites/<sprite>/control/checkpoint` `{"id":"<id>"}` | 200, `id`, `checkpoint_id`, `drives` |
| fork | `POST /v1/sprites/<sprite>/control/fork` `{"id":"<checkpointId>","new_sprite_name":"<name>"}` | 200, `sprite.name` |
| delete | `POST /v1/sprites/<sprite>/control/destroy` | 200, `{"status":"deleting"}`; a repeat is 200 too |

An error is `{"error":{"code","message","details","request_id"}}`:

- `409 checkpoint_already_exists`: the ID is taken. The ID equals the decision ID, so the checkpoint is ours: success.
- `404 checkpoint_not_found`: a fork from a checkpoint that does not exist.
- `402 free_plan_limit`: the free plan has at most three Sprites: `work`, `deputy` and one fork. We do not retry.

## Rules (SPEC §7)

- The checkpoint ID equals the decision ID. An ID cannot be reused.
  The HTTP API accepts your own ID (field `id`); `fly sprites checkpoint create` always names checkpoints `v1`, `v2`.
- The last 100 checkpoints are kept, up to 30 a minute can be created.
- `409 fork_source_busy`, `429` and `503 storage_busy` are retried with a pause, up to five times. Other errors go up
  at once.
- A fork is created stopped and wakes on the first request. The addresses of its services are closed.
- Labels are copied: the fork's runner is reachable at `http://runner--NAME.sprite.internal/` without new grants.
- The main way is grants from the `deputy` label to the `work` label: `sprite.checkpoint`, `sprite.fork`,
  `sprite.start`, `sprite.destroy`. The spec's fallback, a restricted token with these actions and `create`, was not
  needed.
- A fork does not inherit the spending limit, and only an organization administrator can set it: `sprites` does not
  touch it (A-62).
