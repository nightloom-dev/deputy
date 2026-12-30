/** The relief of the compartment: a picture as the seat sees it, with the distance of each knot. */
import { json } from './file.ts';
import { depths, faces, unpack } from './grid.ts';
import type { Shape } from './plans.ts';

export type CabinLight = 'cabin' | 'outside' | 'refract' | 'tint';

export interface Part {
  rect: [number, number, number, number];
  top: Partial<Record<CabinLight, number>>;
  /** Pixel x, pixel y, distance, for each point. */
  points: Float32Array;
  faces: Uint16Array;
  /** Where words lie on the part: pixel to 0..1, row by row. */
  words?: number[];
}

export interface Relief { parts: Record<string, Part> }

interface Entry { rect: Part['rect']; top: Part['top']; grid: [number, number]; near: number; at: number; words?: number[] }

/** The pictures that this shape of window needs: what each is called, and its file. `empty`: those of a table without a card as well. */
export function pictures(parts: Record<string, Pick<Part, 'top'>>, shape: Shape, empty: boolean): [name: string, file: string][] {
  const tall = shape === 'tall';
  const list: [string, string][] = [[`${shape}_frost`, tall ? 'frost-tall.webp' : 'frost.webp']];
  for (const [name, part] of Object.entries(parts)) {
    if (name.startsWith(`${shape}_`) && (empty || !name.endsWith('_bare'))) for (const light of Object.keys(part.top)) list.push([`${name}.${light}`, `${tall ? 's' : 'l'}/${name}.${light}.webp`]);
  }
  return list;
}

/** One JSON file: where each part lies, and all points and faces as base64. */
export async function loadRelief(url: string): Promise<Relief> {
  const file = await json<{ parts: Record<string, Entry>; data: string }>(url);
  const bytes = unpack(file.data);
  const parts: Relief['parts'] = {};
  for (const [name, e] of Object.entries(file.parts)) parts[name] = { rect: e.rect, top: e.top, ...unfold(e, bytes), ...(e.words && { words: e.words }) };
  return { parts };
}

function unfold(e: Entry, bytes: Uint8Array): Pick<Part, 'points' | 'faces'> {
  const [nx, ny] = e.grid;
  const [x0, y0, x1, y1] = e.rect;
  const points = new Float32Array(nx * ny * 3);
  depths(bytes, e.at, e.grid, e.near).forEach((d, i) => points.set([x0 + ((x1 - x0) * (i % nx)) / (nx - 1), y0 + ((y1 - y0) * Math.floor(i / nx)) / (ny - 1), d], i * 3));
  return { points, faces: faces(bytes, e.at, e.grid) };
}
