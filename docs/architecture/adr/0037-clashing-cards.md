# ADR-0037: Cards about different parts of one action do not outvote each other

- Status: accepted
- Date: 2026-12-31
- Machine/author: naezo (lead), from the third comparison round
- Task: deputy-2l5.75

## Context

In two of three Deputy runs of the third round Claude wrote one CI file that ran the tests and audited the dependencies on
every push. The owner has ruled on this: a separate file, only when the dependencies change (d-10cc604eb520). `judge`
found that card, but also two consents to other parts of the same file: have CI at all, run the heavy check in CI. The sum
of SPEC §8 came out positive and Deputy allowed it. Replayed on the saved actions: allowed 6 times out of 6.

The same sum could drown a redo: the owner's fresh "keep the old column" lost to an older card about the same column
together with a card about the email queue from the same migration.

## Options

1. A line in the prompt: drop the consents about other parts. It fixed both files, 8 of 8, but spoiled other decisions:
   the correct refusal of a phone library fell from 9 of 10 to 4 of 10, and two harmless actions were refused in 7 of 20
   replays instead of 0.
2. In `decide`: any refusal beats any consent. Then the owner can never change their mind.
3. A second request, only when an action has cards both for and against.

## Decision

Option 3.

- `judge` sends the action and only the clashing cards. The model names the refusals the action really breaks and the
  consents that answer the same question. The rest leaves `matches`.
- The model still only matches. The sum in `decide` does not change (ADR-0007, SPEC §8).
- No answer after the retries: `null`, and the action is held, as with the first request.
- Options of a question do not clash: there each option has its own sum.

## Consequences

- The first request is the same as before, so decisions without a clash do not change.
- Checked on saved actions: both CI files are refused, 10 of 10. Of 12 past actions with several cards, three replays each,
  with and without the redo cards, two changed, both to a refusal the owner's cards ask for: the redo above, and an API
  file that keeps the old column in step.
- A clash costs one more short request.
- The results of the third round stay as they are, there is no fourth (ADR-0035).
- The contract `judge.md`: the shape of the answer does not change.
