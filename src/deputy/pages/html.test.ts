import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { html, page, tone } from "./html.ts";

const css = /<style>([\s\S]*)<\/style>/.exec(page("ru", "Заголовок", html`<p>x</p>`))![1]!;

/** Относительная яркость по WCAG 2.x для #rgb и #rrggbb. */
const luminance = (hex: string): number => {
  const full = hex.length === 4 ? hex.replace(/[0-9a-f]/gi, "$&$&") : hex;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

const contrast = (a: string, b: string): number => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
};

const themes = [...css.matchAll(/:root\{([^}]*)\}/g)].map((m) =>
  Object.fromEntries([...m[1]!.matchAll(/--([a-z]+):(#[0-9a-f]+)/g)].map((v) => [v[1]!, v[2]!])),
);

describe("общий стиль", () => {
  for (const [name, i] of [["светлая", 0], ["тёмная", 1]] as const) {
    it(`${name} тема: контраст текста не ниже 4.5:1`, () => {
      const theme = themes[i]!;
      for (const ink of ["text", "muted", "link", "deny", "hold", "slipped", "allow"]) {
        for (const ground of ["bg", "card"]) {
          const ratio = contrast(theme[ink]!, theme[ground]!);
          assert.ok(ratio >= 4.5, `${ink} на ${ground}: ${ratio}`);
        }
      }
    });
  }

  it("четыре вердикта различаются цветом в обеих темах", () => {
    assert.equal(themes.length, 2);
    for (const theme of themes) assert.equal(new Set([theme.deny, theme.hold, theme.slipped, theme.allow]).size, 4);
    for (const kind of ["deny", "hold", "slipped", "allow"]) assert.ok(css.includes(`.v-${kind}{--tone:var(--${kind})}`));
  });

  it("класс цвета берётся из вердикта, проскочившее — по статусу", () => {
    assert.equal(tone("decided", "deny"), "v-deny");
    assert.equal(tone("held", "hold"), "v-hold");
    assert.equal(tone("slipped", undefined), "v-slipped");
    assert.equal(tone("decided", "allow"), "v-allow");
    assert.equal(tone("pending", undefined), "v-none");
  });
});
