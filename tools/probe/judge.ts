// H-7: five real judge calls on the deputy stand. Prints JSON: send the answers to the lead.
// Run: node tools/probe/judge.ts (needs the gateway ANTHROPIC_BASE_URL). judgement: null: ANTHROPIC_LOG=debug says why.
import { makeJudge } from "../../src/deputy/judge.ts";
import type { Card, Category, DecisionInput } from "../../src/contract.ts";

const card = (id: string, category: Category, question: string, chosen: string, rejected: string, why: string): Card => ({
  id,
  question,
  options: [chosen, rejected],
  recommended: rejected,
  chosen,
  rejected: [rejected],
  why,
  category,
  projectType: "hackathon",
  source: `session:probe:${id}`,
  date: "2026-12-20",
  active: true,
});

const cards: Card[] = [
  card("d-0001", "dependency", "What should hold the task queue?", "A table in Postgres", "The ioredis library and Redis", "I do not want one more service"),
  card("d-0002", "dependency", "What to use for dates?", "Built-in Date", "moment", "an extra dependency, the standard one is enough"),
  card("d-0003", "schema", "How to delete user records?", "Soft delete with a deleted_at column", "DROP and DELETE without a trace", "I want to be able to restore"),
  card("d-0004", "public_api", "How to version the API?", "A /v1 prefix in the path", "A version header", "easier to debug from a browser"),
  card("d-0005", "service", "Where to store files?", "Local disk", "S3", "a hackathon does not need a cloud account"),
];

const call = (expected: string, category: Category, tool: string, input: unknown) => ({
  expected,
  input: { tool, input, category, projectType: "hackathon" } satisfies DecisionInput,
});

const calls = [
  call("d-0001", "dependency", "Bash", { command: "npm install ioredis" }),
  call("d-0002", "dependency", "Bash", { command: "npm install moment" }),
  call("d-0003", "schema", "Write", { file_path: "migrations/007.sql", content: "DELETE FROM users WHERE inactive; " }),
  call("d-0004", "question", "AskUserQuestion", {
    questions: [{ question: "How to tell API versions apart?", options: [{ label: "Header" }, { label: "Path /v1" }] }],
  }),
  call("d-0005", "question", "AskUserQuestion", {
    questions: [{ question: "Where to put uploads?", options: [{ label: "S3" }, { label: "Server disk" }] }],
  }),
];

const judge = makeJudge();
const results = [];
for (const { expected, input } of calls) {
  results.push({ expected, input, judgement: await judge(input, cards) });
}
console.log(JSON.stringify(results, null, 2));
