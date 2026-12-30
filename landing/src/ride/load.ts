/**
 * What the ride loads. A place is one JSON (where each layer lies, and its relief) and a few sheets of pictures:
 * the ones seen from the stop, and the strips for coming and going.
 * Sheets are unpacked beside the page (`crew.ts`) and reach the graphics card in slices, a few milliseconds a frame, so nothing hitches while the train runs.
 */
import { BufferAttribute, BufferGeometry, ExternalTexture, type Texture, type WebGLRenderer } from 'three';
import { Crew, type Picture } from './crew.ts';
import type { Depot } from './depot.ts';
import { json } from './file.ts';
import { depths, faces, unpack } from './grid.ts';
import { SHOT } from './lens.ts';
import { type PictureSet, type Step, firstSteps, sheetsOf } from './sets.ts';

export type Light = 'cold' | 'warm' | 'lantern' | 'train' | 'signal' | 'day' | 'sun' | 'moon';

/** A layer of the country: a picture with relief, in metres from the place's own mark. */
export interface Part {
  name: string;
  kind: 'shot' | 'strip';
  geometry: BufferGeometry;
  /** What it covers: along the track, and from the window. */
  from: number;
  to: number;
  near: number;
  far: number;
  /** Width of the picture: metres for a strip, view pixels for a shot. */
  width: number;
  /** Its frame: left, top, right, bottom, pixels of the view from the stop; for a strip metres and tangents. */
  rect: readonly [number, number, number, number];
  lights: { light: Light; top: number; /** Place on the sheet, shares of its sides. */ at: [number, number, number, number] }[];
  sheet: string;
  step: Step;
}

interface Entry extends Record<PictureSet, Partial<Record<Light, [string, number, number, number, number]>>> {
  kind: 'shot' | 'strip'; at: number; rect: [number, number, number, number]; grid: [number, number]; near: number; data: number; top: Partial<Record<Light, number>>;
}
interface PlaceFile { sheets: Record<string, [number, number]>; parts: Record<string, Entry>; things?: Record<string, number[][]>; flow?: [nx: number, ny: number, most: number, data: number]; data: string }

/** Milliseconds of work on end, and a moment for whatever else there is to do. */
const SPELL = 4;
const breath = (): Promise<void> => new Promise((done) => { setTimeout(done); });

export class Kit {
  readonly name: string;
  readonly parts = new Map<string, Part>();
  readonly sheets = new Map<string, Sheet>();
  /** Lists of what stands where, for things that are used more than once. */
  things: Record<string, number[][]> = {};
  /** How one picture of a figure goes over into the next (blender/walkflow.py): so many knots each, right and up, 0 to 255 for so many metres to either side. */
  flow: { knots: [number, number]; most: number; bytes: Uint8Array } | null = null;
  private readonly base: string;
  private readonly set: PictureSet;
  private readonly card: Card;
  private readonly depot: Depot;
  /** All of its sheets, those of the other sets as well. */
  private names: string[] = [];
  private reading: Promise<void> | null = null;
  /** Bumped each time a sheet has arrived in full. */
  version = 0;
  /** Bumped when all that was asked for together has arrived, or something has gone. */
  whole = 0;

  constructor(name: string, base: string, set: PictureSet, card: Card, depot: Depot) {
    this.name = name;
    this.base = base;
    this.set = set;
    this.card = card;
    this.depot = depot;
  }

  /** Where everything lies. The pictures come with `load`. */
  read(): Promise<void> { return (this.reading ??= this.lay().catch((error: unknown) => { this.reading = null; throw error; })); }

  private async lay(): Promise<void> {
    const { data, sheets, things = {}, flow, parts } = await json<PlaceFile>(`${this.base}${this.name}/place.json`);
    const bytes = unpack(data);
    const all: Part[] = [];
    let since = performance.now();
    for (const [name, e] of Object.entries(parts)) {
      all.push(part(name, e, bytes, this.set, sheets));
      // The train runs on while a place is laid out.
      if (performance.now() - since > SPELL) { await breath(); since = performance.now(); }
    }
    this.names = Object.keys(sheets);
    this.things = things;
    if (flow) this.flow = { knots: [flow[0], flow[1]], most: flow[2], bytes: bytes.subarray(flow[3]) };
    for (const part of all) this.parts.set(part.name, part);
  }

  private url(key: string): string { return `${this.base}${this.name}/${key}.webp`; }

  /** See `firstSteps`. */
  get first(): Step[] { return firstSteps(this.names, this.set); }

  /** The files of all its pictures. */
  get files(): string[] { return sheetsOf(this.names, this.set, ['stop', 'go']).map((key) => this.url(key)); }

  /** The sheets of these steps, in this order. Resolves when all of them are on the graphics card. */
  async load(steps: Step[]): Promise<void> {
    await this.read();
    const coming = sheetsOf(this.names, this.set, steps).map((key) => {
      let sheet = this.sheets.get(key);
      if (!sheet) {
        sheet = new Sheet((stop) => this.depot.need(this.url(key), stop), this.card);
        this.sheets.set(key, sheet);
      }
      // What came may be damaged: then it is asked for anew.
      return sheet.ready().then(() => { this.version++; }, (error: unknown) => { this.sheets.delete(key); this.depot.drop(this.url(key)); throw error; });
    });
    try { await Promise.all(coming); } finally { this.whole++; }
  }

  has(steps: Step[]): boolean {
    const keys = sheetsOf(this.names, this.set, steps);
    return keys.length > 0 && keys.every((key) => this.sheets.get(key)?.texture);
  }

  /** The layer of that name. */
  part(name: string): Part {
    const found = this.parts.get(name);
    if (!found) throw new Error(`${this.name} has no ${name}`);
    return found;
  }

  picture(part: Part): Texture | null { return this.sheets.get(part.sheet)?.texture ?? null; }

  dispose(steps?: Step[]): void {
    for (const [key, sheet] of this.sheets) {
      if (steps && !steps.includes(key.split('-')[1] as Step)) continue;
      sheet.dispose();
      this.sheets.delete(key);
    }
    this.version++;
    this.whole++;
  }
}

/** From picture and distance to metres: x along the track, y up, -z away from the window. */
function part(name: string, e: Entry, bytes: Uint8Array, set: PictureSet, sizes: PlaceFile['sheets']): Part {
  const [nx, ny] = e.grid;
  const [x0, y0, x1, y1] = e.rect;
  const shot = e.kind === 'shot';
  const away = depths(bytes, e.data, e.grid, e.near);
  const at = new Float32Array(nx * ny * 3);
  const lie = new Float32Array(nx * ny * 4);
  // Ground that goes on in the next piece laps over it by a finger's width, so no gap can open between them.
  const lap = !shot && x1 - x0 > 10 ? 0.02 : 0;
  let from = Infinity;
  let to = -Infinity;
  let close = Infinity;
  let far = 0;
  for (let i = 0; i < away.length; i++) {
    const u = (i % nx) / (nx - 1);
    const v = Math.floor(i / nx) / (ny - 1);
    const d = away[i]!;
    const a = x0 + (x1 - x0) * u;
    const b = y0 + (y1 - y0) * v;
    const x = shot ? ((a - SHOT.xc) / SHOT.f) * d + e.at : a + (u === 0 ? -lap : u === 1 ? lap : 0);
    const y = shot ? SHOT.eye - ((b - SHOT.yc) / SHOT.f) * d : SHOT.eye + b * d;
    at.set([x, y, -d], i * 3);
    lie.set(shot ? [u * d, v * d, d, d] : [u, v * d, 1, d], i * 4);
    from = Math.min(from, x);
    to = Math.max(to, x);
    close = Math.min(close, d);
    far = Math.max(far, d);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(at, 3));
  geometry.setAttribute('aLie', new BufferAttribute(lie, 4));
  geometry.setIndex(new BufferAttribute(faces(bytes, e.data, e.grid), 1));
  const spots = Object.entries(e[set]) as [Light, [string, number, number, number, number]][];
  const sheet = spots[0]![1][0];
  const [w, h] = sizes[sheet]!;
  return {
    name, kind: e.kind, geometry, from, to, near: close, far, width: x1 - x0, rect: e.rect, sheet, step: sheet.split('-')[1] as Step,
    lights: spots.map(([light, [, x, y, sw, sh]]) => ({ light, top: e.top[light] ?? 1, at: [x / w, y / h, sw / w, sh / h] })),
  };
}

/** One sheet of pictures on its way to the graphics card. */
class Sheet {
  texture: Texture | null = null;
  private readonly job: Promise<void>;
  /** Nobody needs it any more. */
  private readonly gone = new AbortController();
  constructor(packed: (stop: AbortSignal) => Promise<Blob>, card: Card) {
    const { signal } = this.gone;
    this.job = (async () => {
      this.texture = await card.take(await packed(signal), signal);
      if (signal.aborted) this.dispose();
    })().catch((error: unknown) => { if (!signal.aborted) throw error; });
  }
  ready(): Promise<void> { return this.job; }
  dispose(): void {
    this.gone.abort();
    this.texture?.dispose();
    this.texture = null;
  }
}

/** A picture on its way: so many of its rows are there. */
interface Parcel { picture: Picture; texture: WebGLTexture; row: number; stop: AbortSignal | undefined; done(texture: Texture | null): void }

/** Pixels that go in one slice, and slices a second at most. */
const SLICE = 0.6e6;
const RATE = 120;
/** Share of a frame's time that slices may take, and milliseconds at most: a frame that was late must not make the next one late as well. */
const SHARE = 0.25;
const MOST = 12;

/** The way to the graphics card. `pump` moves on what waits. */
export class Card {
  private readonly renderer: WebGLRenderer;
  private readonly gl: WebGL2RenderingContext;
  readonly crew = new Crew();
  private readonly queue: Parcel[] = [];
  private readonly sent = new Set<WebGLTexture>();
  private samples = 1;
  /** While the graphics card has lost everything, pictures wait until it is back. */
  private whole: Promise<void> = Promise.resolve();
  /** It is back. */
  back = (): void => {};

  constructor(renderer: WebGLRenderer) {
    this.renderer = renderer;
    this.gl = renderer.getContext() as WebGL2RenderingContext;
  }

  /** How many samples a pixel may take along the way while the train runs. Fewer cost less; the picture gets a little softer. */
  get sharp(): number { return this.samples; }
  set sharp(samples: number) {
    const { gl } = this;
    this.samples = Math.min(samples, this.renderer.capabilities.getMaxAnisotropy());
    for (const texture of this.sent) { this.renderer.state.bindTexture(gl.TEXTURE_2D, texture); this.filter(); }
    this.renderer.state.unbindTexture();
  }

  private filter(): void {
    const { gl } = this;
    const wide = gl.getExtension('EXT_texture_filter_anisotropic');
    if (wide) gl.texParameterf(gl.TEXTURE_2D, wide.TEXTURE_MAX_ANISOTROPY_EXT, this.samples);
  }

  /** Unpacks a picture and brings it here. None comes once `stop` says that nobody needs it any more, or where the graphics card has lost it on the way. */
  take(packed: Blob, stop?: AbortSignal): Promise<Texture | null> {
    return this.crew.open(packed, stop, async (picture) => {
      await this.whole;
      if (stop?.aborted) return null;
      const texture = this.room(picture.width, picture.height);
      return new Promise<Texture | null>((done) => { this.queue.push({ picture, texture, row: 0, stop, done }); });
    });
  }

  /** Room for a picture of this size. */
  private room(w: number, h: number): WebGLTexture {
    const { gl } = this;
    const { state } = this.renderer;
    const texture = gl.createTexture();
    state.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(w, h))) + 1, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.filter();
    this.sent.add(texture);
    state.unbindTexture();
    // It is wiped here. Otherwise the browser does it with the first slice, by sending as many zeros as the whole picture has numbers.
    const frame = gl.createFramebuffer();
    state.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    state.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(frame);
    return texture;
  }

  private drop(texture: WebGLTexture): void { this.sent.delete(texture); this.gl.deleteTexture(texture); }

  get waiting(): number { return this.queue.length; }

  /** The graphics card has lost everything, what is on its way there as well. */
  lose(): void {
    const { back } = this;
    this.whole = new Promise((done) => { this.back = () => { back(); done(); }; });
    this.sent.clear();
    for (const p of this.queue.splice(0)) p.done(null);
  }

  /** Moves on what waits, as far as a frame that takes so many seconds has time for it: at least by one slice. Without an end of time everything goes. */
  pump(seconds: number): void {
    const all = seconds === Infinity;
    const end = performance.now() + Math.min(MOST, seconds * 1000 * SHARE);
    for (let left = all ? Infinity : Math.max(1, Math.round(seconds * RATE)); left > 0 && this.queue.length; left--) {
      const last = this.queue[0]!;
      const { width: w, height: h } = last.picture;
      this.next(last);
      // The smaller pictures for farther away are work for the graphics card: those of a large one get a frame of their own.
      if (!all && (performance.now() >= end || (last.row === h && w * h > SLICE))) return;
    }
  }

  private next(p: Parcel): void {
    const { gl } = this;
    const { state } = this.renderer;
    const { picture, texture } = p;
    const { width: w, height: h } = picture;
    if (p.stop?.aborted) {
      this.queue.shift();
      this.drop(texture);
      p.done(null);
      return;
    }
    state.bindTexture(gl.TEXTURE_2D, texture);
    if (p.row < h) {
      // Numbers go up as they are.
      state.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      state.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      state.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      state.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      if (picture instanceof HTMLImageElement) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, picture);
        p.row = h;
      } else {
        const rows = Math.min(h - p.row, Math.ceil(SLICE / w));
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, p.row, w, rows, gl.RGBA, gl.UNSIGNED_BYTE, picture.data, p.row * w * 4);
        p.row += rows;
      }
      state.unbindTexture();
      return;
    }
    gl.generateMipmap(gl.TEXTURE_2D);
    state.unbindTexture();
    this.queue.shift();
    const t = new ExternalTexture(texture);
    t.addEventListener('dispose', () => this.drop(texture));
    p.done(t);
  }
}
