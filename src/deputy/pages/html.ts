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

// Один стиль на все страницы. Цвета — только переменными: тёмная тема меняет их, а не правила.
const STYLE = `:root{color-scheme:light dark;--bg:#fff;--card:#f5f6f8;--line:#d5d9e0;--text:#1b1d21;--muted:#545a66;--link:#0b53b5;--deny:#a40e26;--hold:#7a4b00;--slipped:#6d28a8;--allow:#14652b}
@media (prefers-color-scheme:dark){:root{--bg:#121316;--card:#1c1e23;--line:#3a3e47;--text:#e8e9ec;--muted:#b0b6c2;--link:#8ab8ff;--deny:#ff9191;--hold:#f2bd4b;--slipped:#d3a6ff;--allow:#7fdb95}}
body{max-width:44rem;margin:0 auto;padding:1rem;background:var(--bg);color:var(--text);font:1rem/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,h3{line-height:1.25}h1{font-size:1.6rem}h2{font-size:1.25rem;margin-top:2rem}h3{font-size:1.05rem}article h2,article h3{margin-top:0}
a{color:var(--link)}
article{margin:1rem 0;padding:1rem;background:var(--card);border:1px solid var(--line);border-radius:8px}
blockquote{margin:1rem 0;padding:0 0 0 .75rem;border-left:4px solid var(--line);color:var(--muted)}
pre{white-space:pre-wrap;padding:.75rem;background:var(--bg);border:1px solid var(--line);border-radius:6px;font:.875rem/1.45 ui-monospace,monospace}
table{width:100%;border-collapse:collapse;font-size:.9rem}th,td{padding:.4rem .5rem;border:1px solid var(--line);text-align:left;vertical-align:top;overflow-wrap:normal}
button,input,textarea{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--muted);border-radius:6px}
button{min-height:44px;min-width:44px;padding:.5rem 1rem;cursor:pointer}button:disabled{border-style:dashed;color:var(--muted);cursor:default}
input,textarea{box-sizing:border-box;width:100%;max-width:40em;padding:.5rem}input[type=radio],input[type=checkbox]{width:auto}
summary{min-height:44px;line-height:44px;cursor:pointer}fieldset{min-width:0;border:1px solid var(--line);border-radius:6px}
.versions{display:flex;flex-wrap:wrap;gap:1em}.versions>div{flex:1 1 15em;min-width:0}
.v-deny,.v-hold,.v-slipped,.v-allow{padding-left:.6rem;border-left:6px solid;color:var(--tone)}
.v-deny{--tone:var(--deny)}.v-hold{--tone:var(--hold)}.v-slipped{--tone:var(--slipped)}.v-allow{--tone:var(--allow)}`;

/** Класс цвета для строки с вердиктом; слово в самой строке остаётся. Без вердикта и на ответе — без цвета. */
export const tone = (status: string, kind: string | undefined): string => `v-${status === "slipped" ? status : (kind ?? "none")}`;

export const page = (lang: "ru" | "en", title: string, body: Html): string =>
  html`<!doctype html>
<html lang="${lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>${{ markup: STYLE }}</style></head>
<body>
<h1>${title}</h1>
${body}
</body>
</html>
`.markup;
