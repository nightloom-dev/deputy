// «Новая ночь» (SPEC §10, A-37): задача, Rules и NightLimits. Значения — строки, как их ввёл владелец.
import type { Run } from "../db.ts";
import { adminPage, head, notice, plate } from "./board.ts";
import { html, type Html } from "./html.ts";

export const START_FIELDS = [
  "task", "apiPaths", "schemaPaths", "projectType", "maxTurns", "maxBudgetUsd", "maxHours",
] as const;
export type StartValues = Record<(typeof START_FIELDS)[number], string>;

/** Задача всегда новая, остальное — как у последней ночи. */
export const lastValues = (run: Run | undefined): StartValues => ({
  task: "",
  apiPaths: run?.rules.apiPaths.join(" ") ?? "",
  schemaPaths: run?.rules.schemaPaths.join(" ") ?? "",
  projectType: run?.rules.projectType ?? "",
  maxTurns: String(run?.limits.maxTurns ?? ""),
  maxBudgetUsd: String(run?.limits.maxBudgetUsd ?? ""),
  maxHours: String(run?.limits.maxHours ?? ""),
});

const field = (label: string, name: keyof StartValues, values: StartValues, mode = "text", hint = ""): Html =>
  html`<label class="field">${label}${hint ? html` <small>${hint}</small>` : ""}
<input name="${name}" value="${values[name]}" inputmode="${mode}"></label>`;

const rule = (word: string, color: string, text: string): Html => html`${plate(word, color)}<span>${text}</span>`;

// Первый перевод строки после <textarea> браузер съедает: отдаём ему наш, а не из текста владельца.
const startForm = (values: StartValues): Html => html`<form class="form" method="post" action="/runs">
<div class="fields">
<label class="field">Задача
<textarea class="board" name="task" rows="2">
${values.task}</textarea></label>
<div class="three">
${field("Часов не больше", "maxHours", values, "decimal")}
${field("Долларов не больше", "maxBudgetUsd", values, "decimal")}
${field("Ходов не больше", "maxTurns", values, "numeric")}
</div>
<div class="three">
${field("Папки публичного API", "apiPaths", values, "text", "Через пробел")}
${field("Папки миграций и схемы", "schemaPaths", values, "text", "Через пробел")}
${field("Тип проекта", "projectType", values, "text", "Хакатон, прод, прототип")}
</div>
<button>Начать ночь</button>
</div>
<div class="rules">
${rule("разрешено", "through", "Мелкие дела и всё, на что вы уже соглашались.")}
${rule("запрещено", "no", "Только то, против чего есть ваша карточка.")}
${rule("отложено", "held", "Push, выкатка и публикация ждут вас, что бы ни говорили карточки.")}
</div>
</form>`;

/** problem — ночь не начата: причина сверху, ниже — форма с тем, что было введено. */
export const startPage = (values: StartValues, { problem, running }: { problem?: string; running?: Run } = {}): string =>
  adminPage(problem ? "Ночь не начата" : "Новая ночь", html`${head({ title: "Что Claude сделать этой ночью?" })}
${problem ? notice(problem, undefined, true) : ""}
${running ? notice("Ночь уже идёт", html`<p><a href="/runs/${running.id}">Открыть отчёт</a>. Новую можно начать, когда она закончится.</p>`) : ""}
${startForm(values)}`, { current: "/runs", running });
