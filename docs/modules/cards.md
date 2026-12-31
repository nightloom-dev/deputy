# Module cards

- Owner: naezo (see OWNERS)
- Paths: `tools/import-cards.ts`, `tools/import-cards.test.ts`, `src/redact.ts`, `src/redact.test.ts`
- Contracts: `contracts/cards.md`
- Related ADRs: ADR-0012, ADR-0020, ADR-0028
- For the card: `read: docs/spec/SPEC.md#9, docs/architecture/contracts/web.md#Private service, docs/spec/ACCEPTANCE.md#AC-30, docs/spec/ACCEPTANCE.md#AC-31`

## Purpose

Import of past decisions from Claude Code sessions and redaction of secrets. SPEC §14, B1 and B2.

## Public API

`node tools/import-cards.ts --include <project>=<type>…` → `cards.json` and a list; `--push` → `deputy` (from the
environment: `DEPUTY_URL` is the `admin` address, `DEPUTY_TOKEN` the organization token). `redact(text)` is for the
import and the public page.

## Depends on

`src/contract.ts`; the `claude` command on the owner's machine, passed as an argument, faked in tests.

## Notes for the worker

- You have no real logs and must not have them. The format is SPEC §9 and samples a person sends (H-5); fixtures are
  invented.
- An empty `--include` is an error with a hint, no file is opened. Check this with a test on file calls.
- Order: find → redact secrets → show the model. The model never sees raw text.
- Foreign text from the clipboard (`<pasted_content>`) and IDE inserts are not the owner's words, cut them out before
  `why`.
- A refusal without the owner's next message is not counted. A model answer “this is not a rule” is a skip.
- `why` is verbatim, after redaction. For answers to questions see A-21, until Q-8 is answered assume that.
- Assemble fake keys in tests from parts at test time: gitleaks finds a whole string and `verify` turns red.
- A person checks the number of found refusals on one project. Print the count per project and per skip reason.
- `cards.json` is not committed (Q-9). The token for `--push` comes from the environment and never appears in output.
