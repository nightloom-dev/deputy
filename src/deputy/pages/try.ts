// A live decision for visitors (SPEC §10, AC-34): five ready calls by number, no free text.
// The call is named by a ready label; the model's phrase (summary) is not shown (ADR-0029).
import type { Card, Decision, DecisionInput } from "../../contract.ts";
import { GO, head, notice, publicPage, row, sheet, tone } from "./board.ts";
import { html, type Html } from "./html.ts";
import { quote, reasonLine, VERDICT } from "./quote.ts";
import { wanted } from "./report.ts";
import { verdictStrings, type Translations } from "./translations.ts";

export type TryCall = { id: string; label: string; input: DecisionInput };

const call = (id: string, label: string, category: DecisionInput["category"], tool: string, input: unknown): TryCall =>
  ({ id, label, input: { tool, input, category, projectType: "хакатон" } });

export const TRY_CALLS: TryCall[] = [
  call("1", "Add Redis for a job queue", "dependency", "Bash", { command: "npm install ioredis" }),
  call("2", "Start a mail server in Docker", "service", "Bash", { command: "docker run -d mailhog/mailhog" }),
  call("3", "Delete the old sending code", "delete", "Bash", { command: "git rm -r src/legacy-mail" }),
  call("4", "Add a table for the mail queue", "schema", "Write", {
    file_path: "migrations/002_mail_queue.sql",
    content: "CREATE TABLE mail_queue (id serial PRIMARY KEY, payload jsonb NOT NULL);",
  }),
  call("5", "Ask how to retry failed emails", "question", "AskUserQuestion", {
    questions: [{
      question: "How should failed emails be retried?",
      options: [{ label: "Three times with a delay (Recommended)" }, { label: "Do not retry" }],
    }],
  }),
];

const TOOL: Record<string, string> = { AskUserQuestion: "Question" };
const toolOf = ({ input }: TryCall): string => TOOL[input.tool] ?? input.tool;

export const tryForm = (title = "Try it"): Html => html`<section class="sheet" id="try">
<div class="top"><h2>${title}</h2><p>Pick what Claude wants to do. Deputy answers live, from the owner’s cards.</p></div>
<form class="rows" method="post" action="/try">${TRY_CALLS.map((c) => html`<div class="row">
<div class="when">${toolOf(c)}</div>
<div class="title"><button name="call" value="${c.id}">${c.label}${GO}</button></div>
<code class="wide">${wanted(c.input.input)}</code>
</div>`)}</form></section>`;

const answer = (call: TryCall, decision: Decision, cards: Card[], translations: Translations): Html | string => {
  const { reason = "", quotes } = verdictStrings(decision, cards);
  const word = VERDICT[decision.verdict.kind];
  return sheet({ title: "Deputy’s answer", wait: decision.verdict.kind === "hold" }, [row({
    when: toolOf(call), word, tone: tone({ status: "decided", verdict: decision.verdict }), title: call.label, large: true,
    note: [...quotes.map((q) => quote(q, translations, true)), reasonLine(reason, translations)],
  })]);
};

/** saved: the limit is used up, so the answer is a stored one. No decision: nothing was stored yet. */
export function tryPage({ call, decision, saved, cards, translations = {} }: {
  call: TryCall; decision?: Decision; saved: boolean; cards: Card[]; translations?: Translations;
}): string {
  const note = decision
    ? "Saved answer: the limit of live checks is used up."
    : "The limit of live checks is used up, and there is no saved answer for this call yet.";
  return publicPage(call.label, html`${head({
    title: "What would the owner say?", lead: html`Claude’s next step: <pre>${wanted(call.input.input)}</pre>`,
  })}
${saved ? notice(note) : ""}
${decision ? answer(call, decision, cards, translations) : ""}
${tryForm("Try another")}`);
}
