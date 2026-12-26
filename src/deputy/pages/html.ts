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

export const page = (lang: "ru" | "en", title: string, body: Html): string =>
  html`<!doctype html>
<html lang="${lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{overflow-wrap:anywhere}pre{white-space:pre-wrap}button{min-height:44px;min-width:44px}</style></head>
<body>
<h1>${title}</h1>
${body}
</body>
</html>
`.markup;
