// Общая обёртка страниц. Всё подставленное в html`` экранируется: команды Claude и слова владельца — чужой ввод.
import { readFileSync } from "node:fs";

export type Html = { readonly markup: string };

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export type Value = string | number | Html | Value[];

const render = (value: Value): string => {
  if (Array.isArray(value)) return value.map(render).join("");
  if (typeof value === "object") return value.markup;
  return String(value).replace(/[&<>"']/g, (c) => ENTITIES[c]!);
};

export const html = (strings: TemplateStringsArray, ...values: Value[]): Html => ({
  markup: strings.reduce((out, part, i) => out + render(values[i - 1]!) + part),
});

/** "2026-12-26T…" → "26.12.2026". */
export const ruDate = (iso: string): string => iso.slice(0, 10).split("-").reverse().join(".");

const STYLE: Html = {
  markup: readFileSync(new URL("style.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""),
};
const ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='8' fill='%230c1512'/%3E%3Cpath d='M30 24h4v34h-4zM14 24 25 12h14l11 12z' fill='%23f3f7f3'/%3E%3Cpath d='M22 24h20a10 8 0 0 1-20 0z' fill='%23ffc62e'/%3E%3C/svg%3E";

/** night — ночь ещё идёт: тёмная тема; lamp — огонёк в шапке. */
export type Shell = {
  lang: "ru" | "en"; title: string; nav: [href: string, label: string][]; current?: string; night?: boolean; lamp?: Html;
};

export const page = ({ lang, title, nav, current, night, lamp }: Shell, body: Html): string =>
  html`<!doctype html>
<html lang="${lang}" data-hour="${night ? "night" : "day"}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<link rel="icon" href="${ICON}">
<style>${STYLE}</style></head>
<body>
<main>
${body}
</main>
<header><div class="bar"><a class="name" href="/">Deputy</a>
<nav>${nav.map(([href, label]) => html`<a href="${href}"${href === current ? html` aria-current="page"` : ""}>${label}</a>`)}</nav>
${lamp ?? ""}</div></header>
</body>
</html>
`.markup;
