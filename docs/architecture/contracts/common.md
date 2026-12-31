# Contract: common

Common types. Supplier: the lead, `src/contract.ts`. SPEC §5, word for word.

~~~ts
type Category =
  | "dependency" | "service" | "schema" | "public_api"
  | "delete" | "irreversible" | "question" | "other";

// Rules come with every run, so Claude cannot change them on work
type Rules = {
  apiPaths: string[];      // public API folders
  schemaPaths: string[];   // migrations and schema
  projectType: string;     // such as "hackathon"
};

type Verdict = {
  kind: "allow" | "deny" | "hold" | "answer";
  reason: string;                              // Claude will see this text
  answers?: Record<string, string | string[]>; // question text and the chosen option
};
~~~

## Meaning

- `deny`: the owner has refused before, there is a card. `hold`: held for the owner: an irreversible action or a model
  failure; there is no card for it (SPEC §2). To Claude both look like a refusal with a reason.
- `answer` is only for `question`.
- The runner sets `question`, only the model sets `other`, when a question belongs to no category.
- `service`, `schema`, `public_api`, `delete` are expensive to change. The rest is easy (SPEC §8).
- Strictness for compound commands: `irreversible`, `delete`, `schema`, `service`, `public_api`, `dependency`
  (SPEC §6).

## How to import

Node runs the code itself, without a build: `import type` for types and the `.ts` extension in the path (ADR-0003).
