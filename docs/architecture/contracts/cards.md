# Contract: cards

Supplier `cards`. Consumers: `decide`, `judge`, `db`, `web`, `eval`. SPEC §9, word for word:

~~~ts
type Card = {
  id: string;              // d-0042
  question: string;
  options: string[];
  recommended: string | null;
  chosen: string | null;   // null if only the rejected is known
  rejected: string[];
  why: string;             // the owner's words, not retold
  category: Category;
  projectType: string;
  source: string;          // "session:<id>:<line>" or "redo:<decision id>"
  date: string;
  active: boolean;
};
~~~

## File and sending

- `cards.json` is an array of `Card`. Sending is `POST /cards/import` with the organization token, command `--push`.
- The key is `source`: a repeated import creates no duplicates (SPEC §9). A card the owner turned off is not turned on
  by a repeat.
- `cards.json` does not get into the repository until a person decides otherwise (Q-9).

## Secret redaction: `src/redact.ts`

~~~ts
function redact(text: string): string;  // A-31
~~~

Keys of known formats, JWT, PEM, `password=` and `token=` pairs, email, the home path. One function both for import and
for the public page (SPEC §10).

## Clarifications

- A-21: for an answer to a question `why` is the chosen option or the owner's own text, word for word. Without it
  SPEC §8 drops the card.
- `source` for import is `session:<tool_use_id>:<question number from 1>`, a refusal has number 1 (ADR-0020). The block
  above has the SPEC format: with it a copy of history in a continued session would give a duplicate.
- Cards gathered in H-5 from ordinary messages: `source` is `message:<message uuid>:<decision number>`. Import does not
  create this kind (ADR-0028).
- A-44: `projectType` is taken from the parameter next to the project in `--include`.
- A card from a redo: `source` is `redo:<decision id>:<redo run id>`, `why` is the owner's reason, the rest comes from
  the decision. A second redo adds a new card and turns off the former cards of this decision (ADR-0026).
