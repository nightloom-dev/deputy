/** Markup that is already safe to put on the page. */
export class Safe {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
  toString(): string {
    return this.text;
  }
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escape = (text: string): string => text.replace(/[&<>"']/g, (c) => ENTITIES[c]!);

type Value = Safe | string | number | false | null | undefined | readonly Value[];

function put(value: Value): string {
  if (value === null || value === undefined || value === false) return '';
  if (value instanceof Safe) return value.text;
  if (Array.isArray(value)) return value.map(put).join('');
  return escape(String(value));
}

/** Tagged template for markup. Everything put into it is escaped unless it came from `html` itself. */
export function html(parts: TemplateStringsArray, ...values: Value[]): Safe {
  let out = parts[0]!;
  values.forEach((value, i) => {
    out += put(value) + parts[i + 1]!;
  });
  return new Safe(out);
}
