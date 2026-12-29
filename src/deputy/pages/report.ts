// The night's report on admin (SPEC §10): the total in one line, "Check first", then the other decisions.
import type { Card } from "../../contract.ts";
import type { DecisionRecord, Run } from "../db.ts";
import { adminPage, clock, day, facts, head, notice, row, sheet, slip, tone } from "./board.ts";
import { html, type Html } from "./html.ts";
import { VERDICT } from "./quote.ts";
import { redoForm, redoProblem, versionsBlock, type Forks } from "./redo.ts";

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

/** What Claude wanted to do: the command, file, question or files that slipped through; otherwise the raw input. */
export function wanted(input: unknown): string {
  const { command, file_path, questions, files } = (input ?? {}) as Record<string, unknown>;
  if (typeof command === "string") return command;
  if (typeof file_path === "string") return file_path;
  if (Array.isArray(questions)) return questions.map((q) => (q as { question?: unknown } | null)?.question).join("\n");
  return Array.isArray(files) ? files.join("\n") : JSON.stringify(input);
}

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
  return d.ownerVerdict === "agree" ? html`<span class="plate yours">You agreed</span>` : "";
};

function item(d: DecisionRecord, cards: Card[], run: Run, large: boolean, lastFork?: Run): Html {
  const quotes = cards.filter((c) => d.cardIds?.includes(c.id))
    .map((c) => slip(c.why, { from: `${c.id}, ${c.date.slice(0, 10)}` }));
  const reason = d.verdict ? html`<p>Deputy: ${d.verdict.reason}</p>` : "";
  // No name from the model: the command itself names the row.
  const title = d.status === "slipped" ? "Files changed without a decision" : (d.summary ?? wanted(d.input));
  const command = title === wanted(d.input) ? "" : html`<pre>${wanted(d.input)}</pre>`;
  const agree = d.ownerVerdict === null && d.status !== "pending"
    ? html`<form method="post" action="/decisions/${d.id}/agree"><button>Agree</button></form>`
    : "";
  const problem = redoProblem(d, run);
  const refusal = html`<button class="quiet" disabled>Redo</button> <small>Can’t redo: ${problem ?? ""}</small>`;
  const base = {
    id: `d-${d.id}`, when: clock(d.createdAt), word: status(d), tone: tone(d), open: "Details", title,
  };
  const redo = d.status === "slipped" ? "" : problem ? html`<p>${refusal}</p>` : redoForm(d, lastFork);
  if (!large) {
    return row({
      ...base,
      aside: quotes.length ? quotes : reason,
      note: ownerSaid(d),
      more: [command, quotes.length ? reason : "", agree, redo],
    });
  }
  // "Redo" is part of the row here: clicking the row opens the form.
  const open = html`<span class="button quiet" aria-hidden="true">Redo</span>`;
  return row({
    ...base, large,
    note: [command, reason, ...quotes],
    actions: [agree || ownerSaid(d), d.status === "slipped" ? "" : problem ? refusal : open],
    ...(!problem && { more: redo }),
  });
}

const publication = (run: Run): Html => {
  const file = html`<a href="/runs/${run.id}/translations.json" download="translations.json">Translations file for the public page</a>`;
  return run.public
    ? notice("This night is open on the public page", file)
    : notice("Only you can see this night", html`${file}
<form method="post" action="/runs/${run.id}/publish"><button class="quiet">Show on the public page</button></form>`);
};

function body({ run, decisions, cards, lastFork, versions }: Report & Forks): Html {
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
  return html`${head({
    when: day(run.startedAt),
    title: `${RUN_STATUS[run.status]}.${stop}${calls}`,
    lead: `Task: ${run.task}`,
    total,
    aside: facts(run),
  })}
${sheet({ title: "Check first", wait: waiting > 0 }, first.map((d) => item(d, cards, run, true, lastFork)))}
${sheet({ title: "Other decisions" }, rest.map((d) => item(d, cards, run, false, lastFork)))}
${versionsBlock({ versions, lastFork })}
${publication(run)}`;
}

export const reportPage = (report: (Report & Forks) | undefined, running?: Run): string =>
  adminPage("Morning report", report ? body(report) : head({
    title: "No nights yet.",
    lead: html`<p>Leave Claude a task and go to bed. The report will be here in the morning.</p><a class="button" href="/runs">Start a night</a>`,
  }), { current: "/", running });
