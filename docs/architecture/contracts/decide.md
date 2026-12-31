# Contract: decide

Supplier `decide`. Consumers: `night`, `eval`. SPEC §5 word for word, §8 the rules.

~~~ts
// night.ts calls: decide(input): Promise<Decision>
type DecisionInput = {
  tool: string; input: unknown; category: Category; projectType: string;
};
type Decision = {
  verdict: Verdict;
  summary: string;        // “Add Redis for a queue”
  basis: "cards" | "none" | "error";
  cardIds: string[];
  needsOwner: boolean;    // show first in the report
};
~~~

## Where the network is and where the rules are (ADR-0015)

In the spec `decide(input)` is asynchronous, while `decide.ts` is a pure function without network. We combine them so:

~~~ts
// pure rules: no network, no clock, no database
function applyRules(input: DecisionInput, cards: Card[], judged: Judgement | null, now: Date): Decision;
// wrapper with the contract signature; whoever assembles passes cards and model: the server or eval
function makeDecide(deps: { cards: () => Card[]; judge: Judge; now: () => Date }): (input: DecisionInput) => Promise<Decision>;
~~~

`judged = null` means the model did not answer: `hold`, basis `error`. `Judge` and `Judgement` are in
`contracts/judge.md`, `Card` in `contracts/cards.md`.

## Order of rules for a question (A-40)

SPEC §8 describes rules 5–7 for one sum. In a question each option has its own sum:

1. An option has a sum above zero: take the largest (rule 5).
2. All are at most zero and one is negative: the best of the others; several with an equal sum: the first in order and
   “check first” (rule 6).
   All below zero, including a single one: there are no others: take the option with the largest sum, on equal ones the
   first, and always “check first” with `needsOwner = true` (ADR-0017).
3. All sums are exactly zero but there are cards: the freshest card decides (rule 7).

Two freshest with one date: the “against” card is stronger. An option from the model answer that is not in the question
is not counted, like a nonexistent `cardId`.
Several questions in one call: `makeDecide` calls `judge` and `applyRules` for each and puts the answers into one
`Verdict`. `needsOwner` if at least one needs it; at least one `hold` makes the whole call `hold`.
