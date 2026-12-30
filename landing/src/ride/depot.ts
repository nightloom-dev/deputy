/**
 * The files of the ride. They stay once they are here: a place seen before comes back without the network.
 * What somebody waits for goes first. The rest of the night comes in the time that leaves.
 */
import { file } from './file.ts';

interface Item {
  packed: Promise<Blob>;
  /** Nobody waits for it yet. */
  spare: boolean;
  here: boolean;
  /** It was given up on its way. */
  off: boolean;
  /** Gives it up, unless it has come already. */
  stop(): void;
}

export class Depot {
  private readonly items = new Map<string, Item>();

  private send(url: string, spare: boolean): Item {
    const call = new AbortController();
    const forget = (): void => { if (this.items.get(url) === item) this.items.delete(url); };
    const item: Item = { packed: file(url, call.signal, spare), spare, here: false, off: false, stop: () => { if (!item.here) { item.off = true; forget(); call.abort(); } } };
    item.packed.then(() => { item.here = true; }, forget);
    this.items.set(url, item);
    return item;
  }

  /** A file that somebody waits for, until `stop` says that nobody does any more. Whatever is only fetched ahead gives way to it. */
  need(url: string, stop?: AbortSignal): Promise<Blob> {
    const item = this.items.get(url) ?? this.send(url, false);
    item.spare = false;
    for (const other of [...this.items.values()]) if (other.spare) other.stop();
    stop?.addEventListener('abort', item.stop, { once: true });
    return item.packed;
  }

  /** Fetches a file before anybody waits for it. Resolves when that is over, however it ended: to `false` where it was given up on its way, so that it is worth asking for again. */
  ahead(url: string): Promise<boolean> {
    const item = this.items.get(url) ?? this.send(url, true);
    return item.packed.then(() => true, () => !item.off);
  }

  /** What came was damaged. */
  drop(url: string): void { this.items.delete(url); }
}
