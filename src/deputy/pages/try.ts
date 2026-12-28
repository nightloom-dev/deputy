// Живое решение для судьи (SPEC §10, AC-34): пять готовых вызовов по номеру, своего текста нет.
import type { Card, Decision, DecisionInput } from "../../contract.ts";
import { redact } from "../../redact.ts";
import { html, page, tone, type Html } from "./html.ts";
import { english, quote, VERDICT } from "./quote.ts";
import { wanted } from "./report.ts";
import type { Translations } from "./translations.ts";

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

export const tryForm = (): Html => html`<h2>Try it</h2>
<p>Pick one of five prepared calls and see what Deputy answers.</p>
<form method="post" action="/try">${TRY_CALLS.map(
  (c) => html`<p><button name="call" value="${c.id}">${c.label}</button></p>`,
)}</form>`;

const answer = (decision: Decision, cards: Card[], translations: Translations): Html => {
  const summary = redact(decision.summary);
  const reason = redact(decision.verdict.reason);
  const quotes = cards.filter((c) => decision.cardIds.includes(c.id)).map((card) => {
    const why = redact(card.why);
    return html`${quote(card, why)}${english(translations, why)}`;
  });
  return html`<p class="${tone("decided", decision.verdict.kind)}"><strong>[${VERDICT[decision.verdict.kind]}] ${summary}</strong></p>
${english(translations, summary)}
<p>Deputy: ${reason}</p>
${english(translations, reason)}
${quotes}`;
};

/** saved — ответ не живой, а сохранённый: лимит исчерпан. Без decision сохранять было ещё нечего. */
export function tryPage({ call, decision, saved, cards, translations = {} }: {
  call: TryCall; decision?: Decision; saved: boolean; cards: Card[]; translations?: Translations;
}): string {
  const note = decision
    ? "Saved answer: the limit of live checks is used up."
    : "The limit of live checks is used up, and there is no saved answer for this call yet.";
  return page("en", call.label, html`<p><a href="/">Back</a></p>
<pre>${wanted(call.input.input)}</pre>
${saved ? html`<p><em>${note}</em></p>` : ""}
${decision ? answer(decision, cards, translations) : ""}`);
}
