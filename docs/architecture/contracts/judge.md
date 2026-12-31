# Contract: judge

Supplier `judge`. Consumer: `decide`. The shape of the model answer is SPEC §8, word for word:

~~~ts
{
  summary: string;
  category: Category;     // matters for questions: what the choice is about
  matches: { cardId: string; option: string; relation: "for" | "against" }[];
}
~~~

## Names

~~~ts
type Judgement = z.infer<typeof JudgementSchema>;  // the shape above
type Judge = (input: DecisionInput, cards: Card[]) => Promise<Judgement | null>;  // null: no answer after retries
~~~

## Rules

- An action has one option: `"do it"` (`ACTION_OPTION`). A question has the options Claude proposed.
- Cards: the active ones of all categories, both for an action and for a question (ADR-0027, diverges from SPEC §8).
- Before sending we remove `description` of `Bash`, “(Recommended)” on options, any Claude text around the call.
- The input has exactly one question: `makeDecide` splits several.
- One request, `messages.parse` and `zodOutputFormat`. Model `claude-opus-5-6`, changed by the `DEPUTY_MODEL` variable.
- An action with cards both for and against: a second request, only with these cards. `matches` keeps the refusals the
  action really breaks and the consents to the same question (ADR-0037).
- No answer or an answer that fails the schema: two retries (SPEC §7) after 1 and 4 s, then `null`. The same for each request.
- The model allows and denies nothing: it only matches (ADR-0007).
