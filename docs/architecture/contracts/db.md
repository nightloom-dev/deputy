# Contract: db

Supplier `db`. Consumers: `night`, `web`, `decide` (cards through an argument). SPEC §10. The database is SQLite on
`deputy`.

| Table | Fields |
| --- | --- |
| `cards` | `Card` fields, `source` is unique |
| `runs` | `id`, `sprite`, `parent_run_id`, `redo_decision_id`, `session_id`, `task`, `status`, `started_at`, `finished_at`, `last_seq`, `cost_usd`, `app_url`, `public` |
| `decisions` | `id`, `run_id`, `tool_use_id`, `category`, `tool`, `input_json`, `summary`, `status`, `verdict_json`, `basis`, `card_ids`, `needs_owner`, `checkpoint_id`, `pause_ms`, `created_at`, `owner_verdict`, `owner_reason` |

## Rules

- Decision records are not deleted or rewritten. Only `status` and the owner's fields change (SPEC §10). The outcome
  fields (`verdict_json`, `basis`, `card_ids`, `needs_owner`, `summary`, `checkpoint_id`, `pause_ms`) are filled once,
  from empty (A-22). A second time is an error.
- A decision's `id` is the checkpoint ID (SPEC §7). `checkpoint_id` empty: there is no checkpoint, “Redo” is off.
- Held and slipped actions are in `decisions`; their `tool_use_id` and `checkpoint_id` are empty (A-51).
- A redo is a new `runs` row with `parent_run_id` and `redo_decision_id`.

## Added (ADR-0015)

- `runs`: `rules_json`, `limits_json` (`NightLimits`), without them `resume` cannot be built after a restart;
  `stop_reason` is `turns`, `budget`, `time` or the failure text.
- `runs.continued` (ADR-0019): the turn after a `work` restart was already continued. Set before `POST /run`, never
  taken back.
- `decisions`: `checkpoint_error`: why there is no checkpoint.
- A fourth table `try_log`: `id`, `call_id`, `address_hash`, `created_at`, `response_json`. For the `/try` limits and
  saved answers. The address only as a hash.
- `last_seq` is updated in one transaction with the processing of the event: otherwise after a restart it is lost or
  processed twice.
- Statuses:
  - `runs.status`: `running`, `done`, `failed`, `stopped`;
  - `decisions.status`: `pending`, `decided`, `held`, `slipped` (slipped through);
  - `owner_verdict`: `agree`, `redo` or empty.
- The database type is exported by `src/deputy/db.ts`. It opens by path or in memory (`:memory:`).
