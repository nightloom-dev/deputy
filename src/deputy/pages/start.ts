// Форма «Начать ночь» (SPEC §10, A-37): задача, Rules и NightLimits. Значения — строки, как их ввёл владелец.
import type { Run } from "../db.ts";
import { html, page, type Html } from "./html.ts";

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

const field = (label: string, name: keyof StartValues, values: StartValues, mode = "text"): Html =>
  html`<p><label>${label}<br><input name="${name}" value="${values[name]}" inputmode="${mode}"></label></p>`;

// Первый перевод строки после <textarea> браузер съедает: отдаём ему наш, а не из текста владельца.
export const startForm = (values: StartValues): Html => html`<form method="post" action="/runs">
<p><label>Задача<br><textarea name="task" rows="6">
${values.task}</textarea></label></p>
${field("Папки публичного API, через пробел", "apiPaths", values)}
${field("Папки миграций и схемы, через пробел", "schemaPaths", values)}
${field("Тип проекта", "projectType", values)}
${field("Ходов не больше", "maxTurns", values, "numeric")}
${field("Долларов не больше", "maxBudgetUsd", values, "decimal")}
${field("Часов не больше", "maxHours", values, "decimal")}
<button>Начать ночь</button>
</form>`;

/** Отказ: причина сверху, ниже — форма с тем, что было введено. */
export const startPage = (values: StartValues, problem: Html): string =>
  page("ru", "Ночь не начата", html`${problem}
${startForm(values)}`);
