// Отчёт за ночь на admin. Заглушка: содержимое по SPEC §10 — отдельная задача.
import type { Run } from "../db.ts";
import { html, page } from "./html.ts";

export const reportPage = (run: Run | undefined): string =>
  page("ru", "Отчёт за ночь", run ? html`<p>Задача: ${run.task}</p>` : html`<p>Ночей ещё не было.</p>`);
