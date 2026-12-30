/** What every page with a ride in it needs: frames while somebody looks, the size of the window, the hand, and word of a graphics card that lost everything. */
import type { Ride } from './ride.ts';

export interface Seen {
  /** One frame, this many seconds after the last one. */
  paint(seconds: number): void;
  /** The window may have another size. */
  measure(): void;
  /** Nobody looks any more. */
  rest?(): void;
  /** The graphics card lost everything, and has it back. */
  lost(): void;
  back(): void;
}

export class Player {
  running = false;
  private last = 0;
  /** The frame that was asked for: there is never more than one. */
  private next = 0;
  /** Whether it is in the window at all. */
  private near = false;
  private readonly ride: Ride | null;
  private readonly seen: Seen;

  constructor(el: HTMLElement, canvas: HTMLCanvasElement, ride: Ride | null, seen: Seen) {
    this.ride = ride;
    this.seen = seen;
    new ResizeObserver(() => seen.measure()).observe(el);
    addEventListener('resize', () => seen.measure());
    new IntersectionObserver((entries) => { this.near = entries[entries.length - 1]!.isIntersecting; if (this.near) this.run(); else this.halt(); }).observe(el);
    document.addEventListener('visibilitychange', () => (document.hidden ? this.halt() : this.run()));
    addEventListener('pageshow', (event) => { if (event.persisted) { seen.measure(); this.run(); } });
    addEventListener('pointermove', (event) => {
      if (event.pointerType === 'mouse') ride?.pointer((event.clientX / innerWidth) * 2 - 1, (event.clientY / innerHeight) * 2 - 1);
    }, { passive: true });
    document.addEventListener('pointerleave', () => ride?.pointer(0, 0));
    canvas.addEventListener('webglcontextlost', () => { ride?.lose(); seen.lost(); });
    canvas.addEventListener('webglcontextrestored', () => seen.back());
  }

  run(): void {
    if (this.running || !this.near || document.hidden) return;
    this.running = true;
    // The browser may have thrown the picture away while nobody looked.
    this.ride?.wake();
    this.last = performance.now();
    this.next = requestAnimationFrame(this.tick);
  }

  halt(): void {
    this.running = false;
    cancelAnimationFrame(this.next);
    this.seen.rest?.();
  }

  private readonly tick = (now: number): void => {
    if (!this.running) return;
    this.next = requestAnimationFrame(this.tick);
    // The first frame can carry a time from before we asked for it.
    const ms = Math.max(0, now - this.last);
    this.last = now;
    if (this.ride?.shown && !this.ride.still) this.ride.watch(ms);
    // After a long frame the train goes on from where it was. Where nothing moves by itself, time may pass as it is.
    this.seen.paint(Math.min(this.ride?.still ? 0.5 : 0.1, ms / 1000));
  };
}
