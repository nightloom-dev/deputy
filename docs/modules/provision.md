# Module provision

- Owner: naezo (see OWNERS)
- Paths: `tools/provision.sh`, `tools/provision.test.ts`, `tools/probe/`
- Contracts: none of its own
- Related ADRs: ADR-0005, ADR-0011, ADR-0024
- For the card: `read: docs/spec/SPEC.md#13, docs/spec/SPEC.md#12, docs/spec/SPEC.md#3, docs/spec/sources/hackathon.md#5, docs/state/MILESTONES.md#Human steps, docs/spec/ACCEPTANCE.md#AC-39`

## Purpose

The stand by one command and the probes for the first-day checks. SPEC §14, A1 and A2.

## Public API

`tools/provision.sh`: Sprites, labels, grants, services, spend limit. `tools/probe/`: the `defer` probe for check #1.

## Depends on

`fly` on a person's machine (flyctl 0.5.34 or newer, `fly sprites` commands: the old `sprite` CLI does not work with
Sprites 2).

## Notes for the worker

- **The `defer` probe is the first task of the project after the skeleton.** The smallest code: a run, `defer` on the
  first decision, print the session ID and `toolUseId`; a second run resumes with another answer. A person runs it on
  `work` and in the fork.
- You have no access to Fly.io. The test uses a fake `fly` in `PATH` that writes calls to a file: a second run creates
  nothing anew.
- Command not found in the docs: do not guess, file a `decision` and a question to a person (A-12).
- `set -euo pipefail`; each step first checks whether it is done. No keys in the script or output.
- The runner is in `/opt/deputy`, outside the project. The `runner` service has no public address, `admin` is private,
  `http` is public.
- Node 24, Claude Code version, service user: A-7, A-9, A-10: the script prints what it found.
- `deputy` gets `DEPUTY_APP_URL`, a template from the `url` of the `work` Sprite (A-63); no address: a warning.
- Set the Fly.io spend limit right away. The connector limit and the connector itself are a person's job (H-1).
- Probes #2–7 are short commands. Write them in `tools/probe/README.md` ready to copy.
- On `work`: Postgres (install if absent), role `deputyd` with createdb and its database `demo`: sign-in through the
  socket without a password; leave existing things alone.
