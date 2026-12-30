/**
 * A thread of its own that unpacks one picture after the other. A browser would do it by itself, but Firefox stops the whole page for that,
 * and other ways lose the colours that lie under no cover: the layers have their edges drawn out there.
 */
import webp from '@jsquash/webp/codec/dec/webp_dec.js';

/** An unpacked picture: four numbers a pixel, just as they are in the file. */
export interface Pixels { width: number; height: number; data: Uint8Array<ArrayBuffer> }
/** What the thread is told: first what it works with, then picture after picture. It gets the memory of each back when nobody needs it any more. */
export type Order = { tool: ArrayBuffer } | { picture: Blob } | { waste: ArrayBuffer };
/** What it answers: that it is ready, the picture, or that this is none. */
export type Answer = { ready: true } | Pixels | { error: string };

interface Decoder { decode(file: ArrayBuffer): { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> } | null }
const make = webp as (o: { wasmBinary: ArrayBuffer }) => Promise<Decoder>;

const page = self as unknown as Worker;
const say = (answer: Answer, transfer: Transferable[] = []): void => page.postMessage(answer, transfer);
let decoder: Decoder | undefined;

page.onmessage = async ({ data: order }: MessageEvent<Order>) => {
  try {
    if ('tool' in order) {
      decoder = await make({ wasmBinary: order.tool });
      say({ ready: true });
    } else if ('picture' in order) {
      const picture = decoder!.decode(await order.picture.arrayBuffer());
      if (!picture) throw new Error('not a picture');
      const { width, height, data: { buffer } } = picture;
      say({ width, height, data: new Uint8Array(buffer) }, [buffer]);
    }
  } catch (error) { say({ error: String(error) }); }
};
