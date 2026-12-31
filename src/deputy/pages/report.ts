// The night's report on admin (SPEC §10): the total in one line, "Check first", then the other decisions.
import type { Card } from "../../contract.ts";
import { redact } from "../../redact.ts";
import type { DecisionRecord, Run } from "../db.ts";
import { adminPage, clock, day, DOWN, facts, head, notice, row, sheet, slip, tone } from "./board.ts";
import { html, type Html } from "./html.ts";
import { english, refusedThen, VERDICT } from "./quote.ts";
import { redoForm, redoProblem, versionsBlock, type Forks } from "./redo.ts";
import { shownStrings, type Translations } from "./translations.ts";

export type Report = { run: Run; decisions: DecisionRecord[]; cards: Card[] };

const RUN_STATUS: Record<Run["status"], string> = {
  running: "Night in progress", done: "Done", failed: "The night failed", stopped: "The night was stopped",
};
const STOP_REASON: Record<string, string> = {
  turns: "out of turns", budget: "out of budget", time: "out of time", request: "stopped on request",
};

export const status = (d: DecisionRecord): string => {
  if (d.status === "slipped") return "slipped through";
  return d.verdict ? VERDICT[d.verdict.kind] : "no answer";
};

/** What Claude wanted to do: the command, file, question or files that slipped through; otherwise the raw input. A question with a translation is shown in English (ADR-0036). */
export function wanted(input: unknown, translations: Translations = {}): string {
  const { command, file_path, questions, files } = (input ?? {}) as Record<string, unknown>;
  if (typeof command === "string") return command;
  if (typeof file_path === "string") return file_path;
  if (Array.isArray(questions)) {
    return questions.map((q) => {
      const text = (q as { question?: unknown } | null)?.question;
      return typeof text === "string" ? english(translations, redact(text), text) : text;
    }).join("\n");
  }
  return Array.isArray(files) ? files.join("\n") : JSON.stringify(input);
}

/** The name of a row the model gave none: the first line of what Claude wanted, the rest is in Details. */
export const firstLine = (text: string): string => {
  const [line = ""] = text.trim().split("\n");
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
};

const LEAD = 140;
/** The task in the head: its first sentence or line, cut at a word; the whole text opens below it. */
const taskLead = (task: string): Html => {
  const full = task.trim();
  const [line = ""] = full.split("\n");
  // A dot after a digit is a list number, not the end of a sentence.
  let first = (/^.*?(?<!\d)[.!?](?=\s|$)/.exec(line)?.[0] ?? line).trim();
  if (first.length > LEAD) first = `${first.slice(0, LEAD).replace(/\s+\S*$/, "").slice(0, LEAD - 1)}…`;
  if (first === full) return html`Task: ${full}`;
  return html`<details class="task"><summary>Task: ${first}${DOWN}</summary><p>${full}</p></details>`;
};

/** Held: not done, and there is no pause to go back to (ADR-0031). */
const isHeld = (d: DecisionRecord): boolean => d.status === "held" || (d.verdict?.kind === "hold" && !d.checkpointId);

// Held first (AC-5), then slipped through, then everything else that waits for the owner's eyes.
const urgency = (d: DecisionRecord): number => {
  if (d.status === "held" || d.verdict?.kind === "hold") return 0;
  if (d.status === "slipped") return 1;
  return d.status === "pending" || d.needsOwner ? 2 : 3;
};

/** "Check first", then the others in order. */
export const split = (decisions: DecisionRecord[]): [first: DecisionRecord[], rest: DecisionRecord[]] => [
  decisions.filter((d) => urgency(d) < 3).sort((a, b) => urgency(a) - urgency(b)),
  decisions.filter((d) => urgency(d) === 3),
];

const ownerSaid = (d: DecisionRecord): Html | string => {
  if (d.ownerVerdict === "redo") return slip(d.ownerReason ?? "", { from: "You asked for a redo", uses: 0 });
  if (d.ownerVerdict !== "agree") return "";
  return html`<span class="plate yours">${isHeld(d) ? "Seen" : "You agreed"}</span>`;
};

type Shown = { run: Run; cards: Card[]; lastFork?: Run; translations: Translations };

function item(d: DecisionRecord, { run, cards, lastFork, translations }: Shown, large: boolean): Html {
  // The keys of translations are redacted strings (ADR-0021); without a translation the owner sees the text unredacted.
  const shown = shownStrings(d, cards);
  const quotes = shown.quotes.map(({ card, why, refused }) =>
    html`${slip(english(translations, why, card.why), { from: `${card.id}, ${card.date.slice(0, 10)}` })}${refusedThen(refused, translations)}`);
  const reason = d.verdict ? html`<p>Deputy: ${english(translations, shown.reason!, d.verdict.reason)}</p>` : "";
  const input = wanted(d.input, translations);
  const title = d.status === "slipped" ? "Files changed without a decision" : d.summary ? english(translations, shown.summary, d.summary) : firstLine(input);
  const command = html`<pre>${input}</pre>`;
  const held = isHeld(d);
  const left = held ? html`<p>Not done. If you want it, run it yourself: the command is in Details.</p>` : "";
  const agree = d.ownerVerdict === null && d.status !== "pending"
    ? html`<form method="post" action="/decisions/${d.id}/agree"><button>${held ? "Got it" : "Agree"}</button></form>`
    : "";
  // Slipped files and held actions have nothing to redo.
  const redoable = !held && d.status !== "slipped";
  const problem = redoable ? redoProblem(d, run) : undefined;
  const refusal = problem ? html`<button class="quiet" disabled>Redo</button> <small>Can’t redo: ${problem}</small>` : "";
  const form = redoable && !problem ? redoForm(d, lastFork) : "";
  const base = {
    id: `d-${d.id}`, when: clock(d.createdAt), word: status(d), tone: tone(d), open: "Details", title,
  };
  if (!large) {
    return row({
      ...base,
      aside: quotes.length ? quotes : reason,
      note: [quotes.length ? reason : "", ownerSaid(d)],
      more: [command, agree, refusal ? html`<p>${refusal}</p>` : form],
    });
  }
  // "Redo" is part of the row here: clicking the row opens the form.
  const open = form ? html`<span class="button quiet" aria-hidden="true">Redo</span>` : "";
  return row({
    ...base, large,
    note: [reason, ...quotes, left],
    actions: [agree || ownerSaid(d), refusal || open],
    more: [command, form],
  });
}

const publication = (run: Run): Html => {
  const file = html`<a href="/runs/${run.id}/translations.json" download="translations.json">Translations file for the public page</a>`;
  return run.public
    ? notice("This night is open on the public page", file)
    : notice("Only you can see this night", html`${file}
<form method="post" action="/runs/${run.id}/publish"><button class="quiet">Show on the public page</button></form>`);
};

function body({ run, decisions, cards, lastFork, versions }: Report & Forks, translations: Translations): Html {
  const count = (test: (d: DecisionRecord) => boolean) => decisions.filter(test).length;
  const slipped = count((d) => d.status === "slipped");
  const total = [
    `Decisions: ${count((d) => d.status === "decided")}`,
    `denied: ${count((d) => d.verdict?.kind === "deny")}`,
    `held: ${count((d) => d.verdict?.kind === "hold")}`,
    ...(slipped ? [`slipped through: ${slipped}`] : []),
    `the night cost $${run.costUsd.toFixed(2)}`,
  ].join(", ");
  const stop = run.stopReason ? ` Reason: ${STOP_REASON[run.stopReason] ?? run.stopReason}.` : "";
  const [first, rest] = split(decisions);
  const waiting = first.filter((d) => d.ownerVerdict === null && d.status !== "pending").length;
  const calls = waiting
    ? ` ${waiting}\u00a0${waiting === 1 ? "thing needs" : "things need"} you.`
    : run.status === "done" ? " Nothing needs you." : "";
  const night = { run, cards, lastFork, translations };
  return html`${head({
    when: day(run.startedAt),
    title: `${RUN_STATUS[run.status]}.${stop}${calls}`,
    lead: taskLead(run.task),
    total,
    aside: facts(run),
  })}
${sheet({ title: "Check first", wait: waiting > 0 }, first.map((d) => item(d, night, true)))}
${sheet({ title: "Other decisions" }, rest.map((d) => item(d, night, false)))}
${versionsBlock({ versions, lastFork })}
${publication(run)}`;
}

export const reportPage = (
  report: (Report & Forks) | undefined, running?: Run, translations: Translations = {},
): string =>
  adminPage("Morning report", report ? body(report, translations) : head({
    title: "No nights yet.",
    lead: html`<p>Leave Claude a task and go to bed. The report will be here in the morning.</p><a class="button" href="/runs">Start a night</a>`,
  }), { current: "/", running });
