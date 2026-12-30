/** Unpacks pictures on threads of their own, so that the page never stands still for it. Where there are none the browser does it, as well as it can. */
import decoder from '@jsquash/webp/codec/dec/webp_dec.wasm?url';
import { file } from './file.ts';
import type { Answer, Order, Pixels } from './unpack.ts';

export type Picture = Pixels | HTMLImageElement;

/** Unpacked pictures are large: no more than so many lie in memory at a time. */
const HANDS = 2;
/** Milliseconds a thread has to get ready, and for each picture: then it goes the other way. And the times a thread may fail before nobody asks for another. */
const READY = 4000;
const PATIENCE = 8000;
const TRIES = 3;
/** Milliseconds without work after which only one of them stays: each keeps as much memory as its largest picture took. */
const REST = 10_000;

function within<T>(ms: number, job: Promise<T>): Promise<T> {
  let clock: ReturnType<typeof setTimeout>;
  return Promise.race([job, new Promise<never>((_, fail) => { clock = setTimeout(() => fail(new Error('no answer')), ms); })]).finally(() => clearTimeout(clock));
}

/** One of the threads, or the place where it was. */
class Hand {
  private readonly tool: () => Promise<ArrayBuffer>;
  private thread: Promise<Worker> | null = null;
  /** When it was asked for. */
  private since = 0;
  private failed = 0;

  constructor(tool: () => Promise<ArrayBuffer>) { this.tool = tool; }

  private async hire(): Promise<Worker> {
    const worker = new Worker(new URL('./unpack.ts', import.meta.url), { type: 'module' });
    try {
      // It comes over the network, and so does what it works with: both at once.
      const lost = new Promise<never>((_, fail) => { worker.onerror = () => fail(new Error('the thread did not come')); });
      const tool = await Promise.race([this.tool(), lost]);
      const answer = await ask(worker, { tool });
      if (!('ready' in answer)) throw new Error('error' in answer ? answer.error : 'the thread does not listen');
      return worker;
    } catch (error) { worker.terminate(); throw error; }
  }

  private fail(error: unknown): void { if (++this.failed === TRIES) console.warn('pictures are unpacked by the browser', error); }

  /** Gets ready, even before there is anything to do. */
  start(): Promise<Worker> {
    if (this.thread) return this.thread;
    this.since = performance.now();
    // It may have been sent away before it came, and another one asked for since.
    const thread: Promise<Worker> = this.hire().catch((error: unknown) => { if (this.thread === thread) this.thread = null; this.fail(error); throw error; });
    return (this.thread = thread);
  }

  /** The picture, or nothing where the thread cannot do it. */
  async unpack(picture: Blob): Promise<Pixels | null> {
    if (this.failed >= TRIES) return null;
    let worker: Worker;
    try {
      const come = this.start();
      worker = await within(Math.max(0, this.since + READY - performance.now()), come);
    } catch { return null; }
    try {
      const answer = await within(PATIENCE, ask(worker, { picture }));
      return 'data' in answer ? answer : null;
    } catch (error) {
      this.fail(error);
      this.leave();
      return null;
    }
  }

  /** The memory goes back to where it came from: there nobody notices when it is cleared away. */
  clear({ data: { buffer } }: Pixels): void { void this.thread?.then((worker) => worker.postMessage({ waste: buffer } satisfies Order, [buffer]), () => {}); }

  leave(): void {
    void this.thread?.then((worker) => worker.terminate(), () => {});
    this.thread = null;
  }
}

/** Tells the thread something and waits for its answer. It has one thing to do at a time. */
function ask(worker: Worker, order: Order): Promise<Answer> {
  return new Promise((done, fail) => {
    worker.onmessage = ({ data }: MessageEvent<Answer>) => done(data);
    worker.onerror = () => fail(new Error('the thread is gone'));
    worker.postMessage(order);
  });
}

export class Crew {
  private readonly free: Hand[];
  /** The largest is last: it takes longest, so it goes first. */
  private readonly waiting: { size: number; go(hand: Hand): void }[] = [];
  private tool: Promise<ArrayBuffer> | null = null;
  private clock: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    const tool = (): Promise<ArrayBuffer> => (this.tool ??= file(decoder).then((blob) => blob.arrayBuffer()).catch((error: unknown) => { this.tool = null; throw error; }));
    this.free = Array.from({ length: HANDS }, () => new Hand(tool));
  }

  /** There will be pictures soon. */
  start(): void { for (const hand of this.free) hand.start().catch(() => {}); }

  /** Unpacks a picture and lets `use` have it. The next one waits until `use` is done with it. Nothing comes of it once `stop` says so. */
  async open<T>(packed: Blob, stop: AbortSignal | undefined, use: (picture: Picture) => Promise<T>): Promise<T | null> {
    clearTimeout(this.clock);
    const hand = this.free.pop() ?? await new Promise<Hand>((go) => {
      this.waiting.push({ size: packed.size, go });
      this.waiting.sort((a, b) => a.size - b.size);
    });
    try {
      if (stop?.aborted) return null;
      const pixels = await hand.unpack(packed);
      if (!pixels) return await unaided(packed, use);
      try { return stop?.aborted ? null : await use(pixels); } finally { hand.clear(pixels); }
    } finally {
      const next = this.waiting.pop();
      if (next) next.go(hand); else this.rest(hand);
    }
  }

  private rest(hand: Hand): void {
    this.free.push(hand);
    if (this.free.length < HANDS) return;
    clearTimeout(this.clock);
    this.clock = setTimeout(() => { for (const idle of this.free.slice(0, -1)) idle.leave(); }, REST);
  }
}

/** The browser's own way. It also tells whether the file is a picture at all. */
async function unaided<T>(packed: Blob, use: (picture: Picture) => Promise<T>): Promise<T> {
  const image = new Image();
  image.src = URL.createObjectURL(packed);
  try {
    await image.decode();
    return await use(image);
  } finally { URL.revokeObjectURL(image.src); }
}
