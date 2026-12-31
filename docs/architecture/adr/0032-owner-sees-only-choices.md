# ADR-0032: The owner sees only what has a choice

- Status: accepted
- Date: 2026-12-30
- Machine/author: naezo (lead), from the owner's remarks on the fourth night's report
- Task: deputy-2l5.43

## Context

The fourth night (30 items, 36 decisions) ended with “16 things need you”. Of four held actions one mattered, a push.
Two others only read Claude settings and `/opt/deputy`; naezo: “why do I need this?”. Of 12 “check first” decisions nine
are migrations, and seven of them only add tables and columns or fill what they added.

Meanwhile important things slipped by. Order intake through the API, the partner key and the limit of 500 orders per
request are in `app.ts`, while `public_api` is only files from `apiPaths`. A vulnerability check on every commit
(`.githooks/pre-commit`) belongs to no category. Claude made all these edits through Bash (`python3 - <<E`, `cat >`),
where `watch` does not see them.

## Options

Reading protected paths:

1. Allow. Claude reads the decision log and the machine rules.
2. Refuse Claude and do not show the owner. There is nothing to decide: nothing is done and nothing needs doing.

An additive migration: ask the model whether it is dangerous, or parse SQL in code. ADR-0007: the code computes it.

API outside the folder: add `app.ts` to `apiPaths` or look at lines with a route. The first makes every edit of the file
with the whole app a decision.

## Decision

- **Reading protected paths** (`/opt/deputy`, `~/.claude`, `~/.claude.json`, `/etc/claude-code`): option 2, Claude gets
  a refusal, there is no `held` event. Writing, deleting and everything `watch` is unsure of stay `irreversible` and
  `held`.
- **A migration that only adds** is allowed without cards and without “check first”. It only adds when every command of
  the file creates a table, index, sequence, type, view or extension, adds an optional column or one with a `default`,
  or fills a table or column created in the same file. Any other or unparsed command keeps the mark. Cards act as
  before.
- **`public_api`** is also a code edit outside `apiPaths` if the set of lines with an `/api/` route changed. Editing
  only
  `import` lines inside `apiPaths` is not a decision, and `drift` does not count it as a change.
- **A write through Bash** (`>`, `>>`, `tee`, `sed -i`, the target of `cp` and `mv`) into `schemaPaths`, `apiPaths` and
  autorun files is a decision of the same category as an edit through Edit.
- **What runs by itself** (`.githooks/`, `.git/hooks/`, `.husky/`, `.github/workflows/`, `.gitlab-ci.yml`, a write to
  `crontab`) is `service`: it works without the owner and beyond this night.
- **`drift`** after every Bash also compares autorun files (except `crontab`) and the set of lines with an `/api/` route
  in code outside `apiPaths`. So a write by any script is seen: Claude reverts the file and does the same through Edit,
  which is a decision.
- **The system prompt** asks to change project files through Edit and Write. The prompt and the demand after `drift` are
  in English: a Russian prompt made Claude report in Russian on an English task.

## Consequences

- Invariants: INV-18 is refined. `src/contract.ts`, routes, events and the database schema do not change.
- Gaps: an edit of a handler body outside `apiPaths` without a change of the route line; routes with another beginning
  (`/v1/`), `apiPaths` is for them; `crontab` from a script.
- SPEC §6 and §8 diverge from the decision, the line texts are in deputy-wisp-l8t. A person edits the spec.
- Old nights are not rewritten: the extra lines stay in the fourth.
- Affected: A-65, A-66, ADR-0031, ADR-0009 (what `drift` compares) and two points of ADR-0008: an expensive choice
  without cards gets a mark, except an additive migration; all irreversible gives a `held` event, except reading
  protected paths.
