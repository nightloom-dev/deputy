/** The words on the board, the plate and your card, drawn once and lit by the scene. */
import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from 'three';

/** Enamel paint under a lamp comes out lighter than on a page, so it starts darker than the site's ink. */
const INK = '#050b09';
const FAMILY = 'Barlow, "Helvetica Neue", Arial, sans-serif';

/** A weight that does not come is painted in the next best letters: the night does not wait for it. */
export async function fontsReady(): Promise<void> {
  await Promise.allSettled([400, 500, 600].map((w) => document.fonts.load(`${w} 40px Barlow`, 'Redis 02:14 “”')));
}

function sheet(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  if (!g) throw new Error('no 2d context');
  g.textBaseline = 'alphabetic';
  return [c, g];
}

function texture(c: HTMLCanvasElement, anisotropy: number): CanvasTexture {
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.anisotropy = anisotropy;
  t.premultiplyAlpha = false;
  return t;
}

/** `share`: how large it is painted; half of it is plenty on a phone. */
export function board(time: string, name: string, line: string, anisotropy: number, share = 1): CanvasTexture {
  const [c, g] = sheet(2048 * share, 1060 * share);
  g.scale(share, share);
  g.fillStyle = '#e9efe9';
  g.fillRect(0, 0, 2048, 1060);
  g.strokeStyle = INK;
  g.lineWidth = 14;
  g.beginPath();
  g.roundRect(27, 27, 1994, 1006, 20);
  g.stroke();
  g.fillStyle = INK;
  g.textAlign = 'center';
  g.font = `500 104px ${FAMILY}`;
  g.fillText(time, 1024, 190);
  // A long name has smaller letters. One with letters that hang down stands in the middle of its field, clear of the line below.
  g.letterSpacing = '-16px';
  g.font = `600 640px ${FAMILY}`;
  const size = Math.min(640, Math.floor((640 * 1700) / g.measureText(name).width));
  g.font = `600 ${size}px ${FAMILY}`;
  g.letterSpacing = `${-size / 40}px`;
  g.fillText(name, 1024 - size / 80, /[gjpqy]/.test(name) ? 520 + 0.26 * size : 734);
  g.letterSpacing = '0px';
  g.font = `500 111px ${FAMILY}`;
  g.font = `500 ${Math.min(111, Math.floor((111 * 1780) / g.measureText(line).width))}px ${FAMILY}`;
  g.fillText(line, 1024, 926);
  return texture(c, anisotropy);
}

/** The board at the station: what tonight's task is. A task of any length: long ones are written smaller, and end where the board does. */
export function task(label: string, text: string, anisotropy: number): CanvasTexture {
  const [c, g] = sheet(2048, 1138);
  g.fillStyle = '#e9efe9';
  g.fillRect(0, 0, 2048, 1138);
  g.strokeStyle = INK;
  g.lineWidth = 15;
  g.beginPath();
  g.roundRect(30, 30, 1988, 1078, 20);
  g.stroke();
  g.fillStyle = INK;
  g.textAlign = 'center';
  g.font = `500 126px ${FAMILY}`;
  g.fillText(label, 1024, 292);
  let size = 248;
  let lines: string[];
  let most: number;
  do {
    size -= 10;
    g.font = `600 ${size}px ${FAMILY}`;
    g.letterSpacing = `${-size / 60}px`;
    lines = level(g, text, 1810);
    most = Math.floor(640 / (size * 1.11));
  } while (size > 118 && (lines.length > most || lines.some((line) => g.measureText(line).width > 1810)));
  if (lines.length > most) lines = [...lines.slice(0, most - 1), `${lines[most - 1]!.replace(/[\s,.;:]+\S*$/, '')} …`];
  lines.forEach((line, i) => g.fillText(line, 1024 - size / 120, 736 + 0.336 * size + (i - (lines.length - 1) / 2) * size * 1.11 - (lines.length > 1 ? 0 : 20)));
  g.letterSpacing = '0px';
  return texture(c, anisotropy);
}

/** Lines of about the same length, no more of them than it takes. */
function level(g: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines = wrap(g, text, width);
  for (let w = width * 0.96; w > width * 0.4; w *= 0.96) {
    const tighter = wrap(g, text, w);
    if (tighter.length > lines.length || tighter.some((line) => g.measureText(line).width > w)) return wrap(g, text, w / 0.96);
  }
  return lines;
}

/** The plate under the board. What waits for you is said on yellow, what got past the deputy on red, everything else on ink. */
export type Enamel = 'ink' | 'waits' | 'slipped';
const ENAMEL: Record<Enamel, [ground: string, letters: string]> = { ink: [INK, '#fcfdfc'], waits: ['#ffc62e', INK], slipped: ['#c0301d', '#fcfdfc'] };

/** Another ruling is painted over the last one. `wide`: the long plate at the barrier, with room for a whole sentence on one line. */
export class Plate {
  readonly texture: CanvasTexture;
  private readonly g: CanvasRenderingContext2D;
  private readonly wide: boolean;

  constructor(anisotropy: number, wide = false) {
    const [c, g] = wide ? sheet(2048, 453) : sheet(1280, 466);
    this.g = g;
    this.wide = wide;
    this.texture = texture(c, anisotropy);
  }

  say(lines: string[], enamel: Enamel = 'ink'): this {
    const { g, wide } = this;
    const { width: w, height: h } = g.canvas;
    const [ground, ink] = ENAMEL[enamel];
    g.fillStyle = ground;
    g.fillRect(0, 0, w, h);
    g.strokeStyle = ink;
    g.lineWidth = 13;
    g.beginPath();
    g.roundRect(40, 40, w - 80, h - 80, 12);
    g.stroke();
    g.fillStyle = ink;
    g.textAlign = 'center';
    if (wide || lines.length === 1) {
      const line = lines.join(' ');
      const most = wide ? 244 : 292;
      g.font = `600 ${most}px ${FAMILY}`;
      const size = Math.min(most, Math.floor((most * (w - 190)) / g.measureText(line).width));
      g.font = `600 ${size}px ${FAMILY}`;
      g.fillText(line, w / 2, h / 2 + size * 0.346);
    } else {
      // A little snow lies over the upper edge.
      g.font = `600 170px ${FAMILY}`;
      lines.forEach((line, i) => g.fillText(line, w / 2, 212 + i * 152));
    }
    this.texture.needsUpdate = true;
    return this;
  }
}

export const plate = (lines: string[], anisotropy: number, enamel: Enamel = 'ink', wide = false): CanvasTexture => new Plate(anisotropy, wide).say(lines, enamel).texture;

/** What a card says: your words, when you said them, and its number. */
export type CardWords = readonly [words: string, from: string, number: string];

export interface Ticket {
  texture: CanvasTexture;
  /** 0 = whole, 1 = the punch has gone through. */
  punch(amount: number): void;
  /** Another card. */
  say(card: CardWords): void;
}

export function ticket(card: CardWords, anisotropy: number, tall: boolean): Ticket {
  const W = 2048;
  const H = tall ? 806 : 683;
  const [c, g] = sheet(W, H);
  const t = texture(c, anisotropy);
  t.flipY = false;
  let last = -1;
  const draw = (amount: number): void => {
    if (amount === last) return;
    last = amount;
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#c3dfcc';
    g.fillRect(0, 0, W, H);
    // Paper: a fibre here and there.
    for (let i = 0; i < 900; i++) {
      const x = (Math.sin(i * 12.9898) * 43758.5453) % 1;
      const y = (Math.sin(i * 78.233) * 12543.123) % 1;
      g.fillStyle = i % 2 ? 'rgb(255 255 255 / 0.10)' : 'rgb(19 36 28 / 0.05)';
      g.fillRect(Math.abs(x) * W, Math.abs(y) * H, 8 + (i % 7) * 4, 2);
    }
    g.fillStyle = '#13241c';
    g.textAlign = 'left';
    const [words, from, number] = card;
    const pad = tall ? 96 : 104;
    const top = tall ? 226 : 212;
    // Words that need a third line are written smaller, so the date keeps its own.
    let size = tall ? 142 : 127;
    let lines: string[];
    do {
      g.font = `500 ${size}px ${FAMILY}`;
      lines = wrap(g, `“${words.replaceAll('[cut]', '•••••')}”`, W - pad * 2 - (tall ? 40 : 190));
    } while (top + (lines.length - 1) * size * 1.24 > H - (tall ? 208 : 190) && (size -= 6) > 60);
    lines.forEach((line, i) => g.fillText(line, pad, top + i * size * 1.24));
    g.font = `400 ${tall ? 80 : 72}px ${FAMILY}`;
    g.fillText(from, pad, H - (tall ? 88 : 84));
    g.textAlign = 'right';
    g.fillText(number, W - pad, H - (tall ? 88 : 84));
    if (amount > 0) {
      // The notch: same shape as on the site.
      const x1 = W - 3.05 * 85;
      const x0 = W - 2.05 * 85;
      const deep = 66 * amount;
      g.globalCompositeOperation = 'destination-out';
      g.beginPath();
      g.moveTo(x1, -4);
      g.lineTo(x1, deep);
      g.lineTo((x0 + x1) / 2, deep * 1.5);
      g.lineTo(x0, deep);
      g.lineTo(x0, -4);
      g.closePath();
      g.fill();
      g.globalCompositeOperation = 'source-over';
    }
    t.needsUpdate = true;
  };
  draw(0);
  return { texture: t, punch: draw, say(next) { card = next; const amount = last; last = -1; draw(amount); } };
}

/** A path or an address may be longer than any line: it goes on in the next one. */
function broken(g: CanvasRenderingContext2D, word: string, width: number): string[] {
  const out: string[] = [];
  let rest = word;
  while (g.measureText(rest).width > width && rest.length > 1) {
    let n = rest.length - 1;
    while (n > 1 && g.measureText(rest.slice(0, n)).width > width) n--;
    // Better after a stroke or a dot than in the middle of a name.
    const joint = Math.max(...['/', '.', '-', '_'].map((c) => rest.lastIndexOf(c, n - 1))) + 1;
    if (joint > n * 0.5) n = joint;
    out.push(rest.slice(0, n));
    rest = rest.slice(n);
  }
  return [...out, rest];
}

function wrap(g: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(' ').flatMap((w) => broken(g, w, width))) {
    const next = line ? `${line} ${word}` : word;
    if (line && g.measureText(next).width > width) {
      out.push(line);
      line = word;
    } else line = next;
  }
  out.push(line);
  return out;
}

/** A small job on an enamel plate by the line. `long`: the wide kind on two posts. */
export function small(text: string, long: boolean, anisotropy: number): CanvasTexture {
  const w = long ? 880 : 598;
  const h = 202;
  const [c, g] = sheet(w, h);
  g.fillStyle = '#e9efe9';
  g.fillRect(0, 0, w, h);
  g.strokeStyle = INK;
  g.lineWidth = 7;
  g.beginPath();
  g.roundRect(15, 15, w - 30, h - 30, 12);
  g.stroke();
  g.fillStyle = INK;
  g.textAlign = 'center';
  g.font = `600 97px ${FAMILY}`;
  g.fillText(text, w / 2, 134);
  return texture(c, anisotropy);
}
