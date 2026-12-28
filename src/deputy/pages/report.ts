// Отчёт за ночь на admin (SPEC §10): итог одной строкой, «Проверь первым», остальные решения.
import type { Card, Verdict } from "../../contract.ts";
import type { DecisionRecord, Run } from "../db.ts";
import { html, page, ruDate, tone, type Html } from "./html.ts";
import { redoForm, versionsBlock, type Forks } from "./redo.ts";
import { startForm, type StartValues } from "./start.ts";

export type Report = { run: Run; decisions: DecisionRecord[]; cards: Card[] };

const RUN_STATUS: Record<Run["status"], string> = {
  running: "идёт", done: "закончена", failed: "сбой", stopped: "остановлена",
};
const VERDICT: Record<Verdict["kind"], string> = {
  allow: "разрешено", deny: "запрещено", hold: "отложено", answer: "дан ответ",
};
const STOP_REASON: Record<string, string> = {
  turns: "кончились ходы", budget: "кончился бюджет", time: "вышло время", request: "остановлена по запросу",
};

const status = (d: DecisionRecord): string => {
  if (d.status === "slipped") return "проскочило";
  return d.verdict ? VERDICT[d.verdict.kind] : "без ответа";
};

/** Что Claude хотел сделать: команда, файл, вопрос или проскочившие файлы; иначе вход как есть. */
export function wanted(input: unknown): string {
  const { command, file_path, questions, files } = (input ?? {}) as Record<string, unknown>;
  if (typeof command === "string") return command;
  if (typeof file_path === "string") return file_path;
  if (Array.isArray(questions)) return questions.map((q) => (q as { question?: unknown } | null)?.question).join("\n");
  return Array.isArray(files) ? files.join("\n") : JSON.stringify(input);
}

// Отложенное первым (AC-5), затем проскочившее, затем всё, что ждёт глаз владельца.
export const urgency = (d: DecisionRecord): number => {
  if (d.status === "held" || d.verdict?.kind === "hold") return 0;
  if (d.status === "slipped") return 1;
  return d.status === "pending" || d.needsOwner ? 2 : 3;
};

const quote = (card: Card): Html => html`<blockquote>${card.id}, ${ruDate(card.date)}: “${card.why}”</blockquote>`;

function item(d: DecisionRecord, cards: Card[], run: Run, lastFork?: Run): Html {
  const agree = html`<form method="post" action="/decisions/${d.id}/agree"><button>Согласен</button></form>`;
  const owner =
    d.ownerVerdict === "redo"
      ? html`<p>Вы переделали: “${d.ownerReason ?? ""}”</p>`
      : d.ownerVerdict === "agree" ? html`<p>Вы согласились</p>` : "";
  return html`<article id="d-${d.id}">
<h3 class="${tone(d.status, d.verdict?.kind)}">[${status(d)}] ${d.status === "slipped" ? "Файлы изменены без решения" : (d.summary ?? d.tool)}</h3>
<pre>${wanted(d.input)}</pre>
${d.verdict ? html`<p>Заместитель: ${d.verdict.reason}</p>` : ""}
${cards.filter((c) => d.cardIds?.includes(c.id)).map(quote)}
${d.ownerVerdict === null && d.status !== "pending" ? agree : owner}
${d.status === "slipped" ? "" : redoForm(d, run, lastFork)}
</article>`;
}

export const block = (title: string, decisions: DecisionRecord[], render: (d: DecisionRecord) => Html): Html | string =>
  decisions.length ? html`<section><h2>${title}</h2>${decisions.map(render)}</section>` : "";

const publication = (run: Run): Html =>
  run.public
    ? html`<p>Ночь открыта на публичной странице</p>`
    : html`<form method="post" action="/runs/${run.id}/publish"><button>Показать на публичной странице</button></form>`;

function body({ run, decisions, cards, lastFork, versions }: Report & Forks): Html {
  const count = (test: (d: DecisionRecord) => boolean) => decisions.filter(test).length;
  const slipped = count((d) => d.status === "slipped");
  const total = [
    `Решений: ${count((d) => d.status === "decided")}`,
    `запретов: ${count((d) => d.verdict?.kind === "deny")}`,
    `отложено: ${count((d) => d.verdict?.kind === "hold")}`,
    ...(slipped ? [`проскочило: ${slipped}`] : []),
    `ночь стоила $${run.costUsd.toFixed(2)}`,
  ].join(", ");
  const stop = run.stopReason ? `. Причина остановки: ${STOP_REASON[run.stopReason] ?? run.stopReason}` : "";
  const first = decisions.filter((d) => urgency(d) < 3).sort((a, b) => urgency(a) - urgency(b));
  const render = (d: DecisionRecord) => item(d, cards, run, lastFork);
  return html`<p><strong>${total}</strong></p>
<p>Ночь ${RUN_STATUS[run.status]}${stop}</p>
<p>Задача: ${run.task}</p>
${block("Проверь первым", first, render)}
${block("Остальные решения", decisions.filter((d) => urgency(d) === 3), render)}
${versionsBlock({ versions, lastFork })}
${publication(run)}
<p><a href="/runs/${run.id}/translations.json" download="translations.json">Файл переводов для публичной страницы</a></p>`;
}

// Форма — внизу: отчёт читают первым.
export const reportPage = (report: (Report & Forks) | undefined, start: StartValues): string =>
  page("ru", "Отчёт за ночь", html`${report ? body(report) : html`<p>Ночей ещё не было.</p>`}
<section><h2>Новая ночь</h2>${startForm(start)}</section>`);
