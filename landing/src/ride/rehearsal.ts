/**
 * Every place brings programs of its own for the graphics card, and to make one takes longer than a frame has. So they are made one by one long before the
 * train is there: each place is put up once where nobody sees it, and taken down again. Its boards go to the graphics card on that occasion as well.
 */
import type { RawShaderMaterial, Texture } from 'three';
import type { Thing } from './piece.ts';
import type { Part, Ride } from './ride.ts';
import type { Program } from './stage.ts';

/** Nobody needs the rest of it. */
const STOPPED = new Error('stopped');

export type Cast = Pick<Thing, 'mesh' | 'dispose'>[];

export class Rehearsal {
  private readonly ride: Ride;
  /** What has been played: kinds of things, boards, whole parts. Many stops of a night are made of the same things, and one of each kind is enough. */
  private seen = new Set<unknown>();
  private going: Promise<void> = Promise.resolve();
  private next: (() => void) | null = null;
  private run = 0;

  constructor(ride: Ride) { this.ride = ride; }

  /** There is time for one more thing. Returns whether there was any to do. */
  turn(): boolean {
    const { next } = this;
    this.next = null;
    next?.();
    return !!next;
  }

  /** The graphics card has lost everything: whatever is going on ends, and all of it is to be played again. */
  stop(): void {
    this.run++;
    this.seen = new Set();
    this.going = Promise.resolve();
    // It ends when it wakes.
    this.turn();
  }

  /** These parts of the night, one after the other, when those before them are done. `inside`: the compartment, ahead of all of them. */
  start(parts: readonly Part[], inside?: Promise<() => Cast>): void {
    const { run } = this;
    const compartment = inside?.catch(() => null);
    this.going = this.going.then(() => this.play(run, parts, compartment));
  }

  private async play(run: number, parts: readonly Part[], inside?: Promise<(() => Cast) | null>): Promise<void> {
    const { stage, kits, night } = this.ride;
    const { seen } = this;
    const cast: Cast = [];
    /** Programs that have not drawn anything yet, each with something for it to draw. */
    const fresh: Program[] = [];
    const first = (what: unknown): boolean => !seen.has(what) && !!seen.add(what);
    const go = (): void => { if (run !== this.run) throw STOPPED; };
    const read = async (names: readonly string[]): Promise<boolean> => { try { for (const name of names) await kits.get(name)!.read(); return true; } catch { return false; } };
    /** Waits for time. A program that was made in the meantime has its first go: part of the work is only done then. */
    const time = async (): Promise<void> => {
      go();
      await new Promise<void>((done) => { this.next = done; });
      go();
      const i = fresh.findIndex(({ ready }) => ready());
      if (i >= 0) stage.rehearse(fresh.splice(i, 1)[0]!);
    };
    const put = async (build: () => Cast): Promise<void> => {
      await time();
      const all = build();
      cast.push(...all);
      for (const { mesh } of all) {
        const { vertexShader, fragmentShader, defines, uniforms } = mesh.material as RawShaderMaterial;
        if (first([vertexShader, fragmentShader, JSON.stringify(defines)].join())) {
          const made = stage.prepare([{ mesh }]);
          fresh.push(...made);
          if (made.length) await time();
        }
        const board = uniforms['tWords']?.value as Texture | undefined;
        if (board && first(board)) { stage.renderer.initTexture(board); await time(); }
      }
    };
    try {
      go();
      const compartment = await inside;
      if (compartment) await put(compartment);
      for (const part of parts) {
        const names = [...part.kits, ...(part.later ?? []), ...(part.meets ? [part.meets] : [])];
        const all = names.join();
        if (seen.has(all) || !(await read(names))) continue;
        for (const name of names) if (first(name)) await put(() => this.ride.along(name));
        for (const spec of part.specs) await put(() => spec.build());
        // What lies before it may still be made of the country of the part before.
        if (!(await read(night.parts[night.parts.indexOf(part) - 1]?.kits ?? []))) continue;
        for (const spec of [...part.before, ...(part.after ?? [])]) await put(() => spec.build());
        seen.add(all);
      }
      while (fresh.length) await time();
    } catch (error) {
      if (error !== STOPPED) console.warn('programs are made when they are needed', error);
    } finally { for (const thing of cast) thing.dispose(); }
  }
}
