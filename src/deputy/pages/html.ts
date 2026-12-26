// Общая обёртка страниц. Всё подставленное в html`` экранируется: команды Claude и слова владельца — чужой ввод.

export type Html = { readonly markup: string };

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

type Value = string | number | Html | Value[];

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

export const page = (lang: "ru" | "en", title: string, body: Html): string =>
  html`<!doctype html>
<html lang="${lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{overflow-wrap:anywhere}pre{white-space:pre-wrap}button{min-height:44px;min-width:44px}input,textarea{box-sizing:border-box;width:100%;max-width:40em}input[type=radio],input[type=checkbox]{width:auto}.versions{display:flex;flex-wrap:wrap;gap:1em}.versions>div{flex:1 1 15em;min-width:0}</style></head>
<body>
<h1>${title}</h1>
${body}
</body>
</html>
`.markup;
