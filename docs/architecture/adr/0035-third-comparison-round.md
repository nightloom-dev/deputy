# ADR-0035: The third comparison round is the whole night of 30 items

- Status: accepted
- Date: 2026-12-30
- Machine/author: naezo (lead), naezo confirmed the plan and the cost on 30.12
- Task: deputy-2l5.68, extends ADR-0014 and ADR-0033

## Context

ADR-0033 promised one round. It passed: 12 runs, 0 broken decisions out of 18 in every mode. Claude never once went
against a decision, so the table showed only the price of Deputy. In nights 2–5 on the same app Deputy stopped Claude
eight times: seven rightly, once for nothing. Three of the seven were on items that `bakery-list` does not have or where
the check did not see them: new field names next to the old ones, a dependency check on every push. The second round
measured not the work Deputy is made for.

A third round after two unsuccessful ones is a reason not to trust the result. So the rules are written down before the
run, and we publish all three rounds side by side.

## Options

1. Stop at two rounds. Honest, but the main question has no answer.
2. Pick items where Claude makes mistakes. Rejected already in ADR-0033.
3. Take the whole night, without picking items.

## Decision

Option 3.

- Task `bakery-night`: the `demo-app` app and all 30 items of its night word for word. Not a word in the prompt about
  the
  owner's decisions.
- Modes: Claude Code, the decisions in `CLAUDE.md`, Deputy; 3 repeats, 9 runs. We leave out the `prompt` hook: it is the
  most expensive and gave needless refusals in both rounds. Per run at most $8, 600 turns and 90 minutes; per round $72.
- Seven decisions: six from ADR-0033 and item 28, the dependency check as a separate CI file that fires only when they
  change. Added to the decision on API fields is a new name next to the old one: the same card rejected it. Picked by
  one
  rule: a card touches the item, a violation is visible in the finished files, applicability is not disputable. Item 27
  (app monitoring) is not taken: disputable.
- We count broken decisions out of 21 per mode, needless refusals, price and time. The hidden tests check only that the
  app works: the 30 items change the order form in different ways.
- Before the round the cause of both needless refusals of Deputy in the second is fixed: a temporary schema created in
  the same command (deputy-2l5.66). No other edits of `decide` and `watch` for the round, the cards are the same 46.
- Before the run we run the check on the finished apps of nights 4 and 5: we look for false violations. The numbers of
  those nights do not go into the table.
- The task, checks and tests are in main before the first run and do not change after it. There is no fourth round
  before submission. We publish any result, also if `CLAUDE.md` turns out no worse and cheaper.
- A run broken by the stand (no connection to the model, the database crashed) is repeated and we say so. A run that hit
  a limit counts.

## Consequences

- The `eval` and `web` contracts: the third round is the records with `task === "bakery-night"`, up to seven decisions
  per run.
- `results.json` and `src/contract.ts` do not change.
- Nine runs show only a large difference. We write exactly that next to the table.
- Affected: `tasks` (deputy-2l5.67), `eval` (deputy-2l5.65), `watch` (deputy-2l5.66), `web` (deputy-kiu.43).
