// Публичные страницы. Заглушки без данных ночи: содержимое и вырезание секретов — отдельная задача.
import { html, page } from "./html.ts";

export const homePage = (): string =>
  page("en", "Deputy", html`<p>A deputy that answers Claude's questions overnight the way the owner would.</p>`);

export const publicRunPage = (runId: string): string => page("en", "Night run", html`<p>Run ${runId}</p>`);
