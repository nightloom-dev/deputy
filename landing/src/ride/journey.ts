/**
 * The page's side of the ride. The sections of the page decide how long each part of the night is; scrolling through them
 * picks the place, and the train goes there by itself. Nothing here takes the scroll away from the reader.
 */
import { clockText, minutesFrom } from '../ui/clock.ts';
import { clamp } from './cue.ts';
import { night } from './night.ts';
import { Player } from './player.ts';
import { Clock, type Hour, type Place, type Span, Story, placeAt } from './reading.ts';
import { Ride } from './ride.ts';

interface Leg {
  el: HTMLElement;
  /** When it is out there. */
  hour: Hour;
  marks: number[];
  /** Its words follow the hand at once, or wait until the train is there. */
  waits: boolean;
  story: Story;
  lines: { el: HTMLElement; from: number; to: number }[];
}

/** From this minute on it is light outside, minutes since 23:40. */
const DAYLIGHT = 322;
/** Shares of the last part: when the head begins to go out of the window, and when it is outside. */
const OUTSIDE = [0.36, 0.84] as const;
/** The compartment has left the picture when the head is this far out. */
const BARE = 0.72;
/** Milliseconds until a window that changes its shape has come to rest. */
const REST = 600;

export class Journey {
  readonly ride: Ride | null;
  private readonly root: HTMLElement;
  private readonly page = document.documentElement;
  private readonly clockFace: HTMLElement | null;
  private readonly legs: Leg[];
  private readonly clock: Clock;
  private readonly pictures: [HTMLImageElement, HTMLImageElement] | null;
  /** The finished picture that is there or on its way. */
  private wanted = '';
  private readonly player: Player;
  private spans: Span[] = [];
  /** Where the night begins on the page, pixels. */
  private top = 0;
  /** Height that no bar of the browser ever covers, and how far down the words of the header lie. */
  private safe = 1;
  private bar = 0;
  private place: Place = { part: 0, at: 0, step: 0 };
  /** The window has just changed its shape. A turned phone does so in steps, some of them half done: until it is at rest the reader stays at these words, unless they scroll. */
  private held: { place: Place; y: number; until: number } | null = null;
  /** The reader has left the night behind them. */
  private past = false;
  private open = false;
  /** The night is told in finished pictures, for good or for a while. */
  private book = false;
  private said = '';
  private out = '';
  /** What lies at the top of the window in the day part, and how much of its height has gone by. */
  private anchor: { el: Element; gone: number } | null = null;

  constructor(root: HTMLElement, clockFace: HTMLElement | null) {
    this.root = root;
    this.clockFace = clockFace;
    this.legs = [...root.querySelectorAll<HTMLElement>('[data-leg]')].map(read);
    const canvas = root.querySelector('canvas')!;
    const stills = [...root.querySelectorAll<HTMLImageElement>('[data-still]')];
    this.pictures = stills.length === 2 ? [stills[0]!, stills[1]!] : null;
    this.measure();
    this.place = placeAt(this.spans, this.scroll);
    this.clock = new Clock(this.leg.hour.from);
    this.ride = Ride.on(canvas);
    this.words(0);
    this.player = new Player(this.root, canvas, this.ride, {
      paint: (seconds) => this.paint(seconds),
      measure: () => this.measure(),
      rest: () => {
        // The page is left in the right hour even if the reader jumped past the night.
        this.past = this.scroll >= this.spans[this.spans.length - 1]!.to;
        if (this.past) this.clock.minute = this.legs[this.legs.length - 1]!.hour.from;
        this.header();
      },
      // A phone may take the scene's memory away and give it back later: until then a finished picture stands in.
      lost: () => { this.book = true; this.page.dataset['lost'] = ''; this.paint(0); },
      back: () => void this.ride?.restore(this.place.part).then(() => { this.book = false; this.paint(0); delete this.page.dataset['lost']; }, (error: unknown) => this.fail(error)),
    });
    // The links of the opening words can be reached with the keyboard from anywhere: then the train goes back to them.
    // Somebody who comes back from another window did not go there with it.
    let back = false;
    addEventListener('blur', () => { back = true; });
    addEventListener('focus', () => setTimeout(() => { back = false; }));
    this.legs[0]!.el.addEventListener('focusin', () => { if (this.place.part !== 0 && !back) scrollTo({ top: 0 }); });
    let quiet = 0;
    addEventListener('scroll', () => { clearTimeout(quiet); quiet = window.setTimeout(() => this.remember(), 120); }, { passive: true });
    if (!this.ride) { this.fail(new Error('no WebGL 2')); return; }
    // Whoever comes for the day does not fetch the night, until they scroll up to it.
    const near = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      near.disconnect();
      this.place = placeAt(this.spans, this.scroll);
      void this.start(this.ride!);
    }, { rootMargin: '60% 0px' });
    near.observe(this.root);
  }

  private async start(ride: Ride): Promise<void> {
    try {
      await ride.open(night, this.place.part, this.safe);
      this.open = true;
      this.legs.forEach(({ el }, i) => el.toggleAttribute('data-bright', ride.bright(i)));
      this.measure();
      this.paint(0);
      this.page.dataset['ready'] = this.page.dataset['seen'] = '';
    } catch (error) { this.fail(error); }
  }

  /** Without the graphics card the night is a picture book: the same places, the same words. */
  private fail(error: unknown): void {
    console.warn('the ride is shown in pictures', error);
    this.open = false;
    this.book = true;
    this.page.dataset['failed'] = '';
    this.paint(0);
  }

  get paused(): boolean { return this.ride?.paused ?? true; }
  set paused(on: boolean) { if (this.ride) this.ride.paused = on; }

  /** Still in the night: the header keeps its way to the morning. */
  get riding(): boolean { return scrollY < this.arrival - 1; }

  /** Scroll offset at which the last stop is being read. */
  get arrival(): number {
    const { from, to } = this.spans[this.spans.length - 1]!;
    return this.top + from + (to - from) * 0.12;
  }

  private get scroll(): number { return Math.max(0, scrollY - this.top); }
  private get leg(): Leg { return this.legs[this.place.part]!; }
  /** The ride, while there is a picture of it. */
  private get seen(): Ride | null { return this.open && this.ride!.shown ? this.ride : null; }

  /** In the day part nothing but the page itself knows where the reader is. */
  private remember(): void {
    this.anchor = null;
    if (this.scroll < this.spans[this.spans.length - 1]!.to) return;
    for (const el of document.querySelectorAll('.day :is(h2, p, li, tr, img), .foot')) {
      const { top, bottom, height } = el.getBoundingClientRect();
      if (bottom > 0 && height > 0) { this.anchor = { el, gone: -top / height }; return; }
    }
  }

  /** Reads the layout: it changes with the size of the window, never while scrolling. Whoever turns their phone stays at the same words. */
  private measure(): void {
    const { spans: before } = this;
    const view = this.root.querySelector<HTMLElement>('.window')!.clientHeight;
    // The opening may be longer than a low window; every later part is as high as one.
    this.safe = this.legs[1]!.el.querySelector<HTMLElement>('.leg__view')!.clientHeight;
    this.bar = this.root.querySelector<HTMLElement>('.bar')!.clientHeight / 2;
    this.top = this.root.getBoundingClientRect().top + scrollY;
    const tops = this.legs.map(({ el }) => el.offsetTop);
    this.spans = this.legs.map(({ marks }, i) => ({ from: tops[i]!, to: tops[i + 1] ?? this.root.offsetHeight - view, marks }));
    if (before.length && before.some((s, i) => s.to !== this.spans[i]!.to)) {
      const place = this.held?.place ?? this.place;
      const { from, to } = this.spans[place.part]!;
      if (!this.past) scrollTo({ top: this.top + from + (to - from) * place.at, behavior: 'instant' });
      else if (this.anchor) {
        const { top, height } = this.anchor.el.getBoundingClientRect();
        scrollTo({ top: scrollY + top + this.anchor.gone * height, behavior: 'instant' });
      }
      this.held = { place, y: scrollY, until: performance.now() + REST };
    }
    if (!this.open) return;
    this.ride!.resize(this.safe);
    if (!this.player.running) this.paint(0);
  }

  /** For the checks: runs on by hand, frame by frame, tells of every frame and draws only the last one, or none. */
  skip(seconds: number, each?: () => void, hz = 60, draw = true): void {
    this.player.running = false;
    const frames = Math.max(1, Math.round(seconds * hz));
    for (let i = 1; i <= frames; i++) {
      if (i === frames) this.ride?.wake();
      this.paint(1 / hz, draw && i === frames);
      each?.();
    }
  }

  private paint(seconds: number, draw = true): void {
    if (this.held && (performance.now() > this.held.until || Math.abs(scrollY - this.held.y) > 1)) this.held = null;
    this.place = this.held?.place ?? placeAt(this.spans, this.scroll, this.place.part);
    if (!this.held) this.past = this.scroll >= this.spans[this.spans.length - 1]!.to;
    const { seen: ride, leg } = this;
    const { part, at } = this.place;
    const told = this.words(seconds);
    if (ride) {
      // Whoever is far into a part whose train is still coming would like it to come faster.
      ride.tell(part, told, 1.25 + 0.75 * at);
      ride.leave = part === this.legs.length - 1 ? clamp((at - OUTSIDE[0]) / (OUTSIDE[1] - OUTSIDE[0])) : 0;
      ride.step(seconds);
      const { driver } = ride;
      if (ride.still) this.clock.minute = leg.hour.from;
      else this.clock.step(seconds, leg.hour, driver.train.v, driver.tunnel && !driver.tunnel.through ? undefined : driver.away(part));
      if (draw) ride.refresh();
    } else {
      this.clock.minute = leg.hour.from;
      if (this.book) this.picture();
    }
    this.header();
  }

  /** Says the lines of this part and hushes all others. Returns how far the things at the stop should be. */
  private words(seconds: number): number {
    const { part, step } = this.place;
    const { seen: ride } = this;
    // Until the ride has heard of another part it speaks of the last one.
    const there = !ride || (ride.part === part && ride.there);
    let told = step;
    const said = this.legs.map((leg, i) => {
      if (i !== part) { leg.story.line = 0; return 0; }
      if (!leg.waits) return step;
      // While the frame of the window goes by, nothing is said: words lie on the glass or on the sky, never on brass.
      if (this.passing) return 0;
      if (leg.hour.from !== leg.hour.to) return there ? step : 0;
      told = leg.story.tell(step, there, seconds);
      return leg.story.line;
    });
    const key = `${part}:${said.join()}`;
    if (key === this.said) return told;
    this.said = key;
    this.legs.forEach((leg, i) => {
      for (const line of leg.lines) line.el.classList.toggle('is-off', i !== part || said[i]! < line.from || said[i]! > line.to);
    });
    return told;
  }

  /** Whether the head is on its way through the window. */
  private get passing(): boolean { const left = this.seen?.left ?? 0; return left > 0.05 && left < BARE; }

  private header(): void {
    const { minute } = this.clock;
    const time = clockText(minute);
    if (this.clockFace && this.clockFace.textContent !== time) this.clockFace.textContent = time;
    const hour = minute > DAYLIGHT ? 'day' : 'night';
    if (this.page.dataset['hour'] !== hour) this.page.dataset['hour'] = hour;
    this.page.toggleAttribute('data-riding', this.riding);
    const { seen: ride } = this;
    const out = ride ? ride.left : clamp((this.place.at - OUTSIDE[0]) / (OUTSIDE[1] - OUTSIDE[0])) * Number(this.place.part === this.legs.length - 1);
    // The header lies on the wood above the glass. Once that has gone by, with the rubber the glass sits in, it lies on the sky.
    this.root.toggleAttribute('data-bare', !!ride && out > 0 && ride.brow < this.bar * 1.6 && this.leg.el.hasAttribute('data-bright'));
    if (this.out !== out.toFixed(3)) this.root.style.setProperty('--out', this.out = out.toFixed(3));
  }

  /** The finished picture of this part, faded in over the one before it. */
  private picture(): void {
    if (!this.pictures) return;
    const name = `/landing/ride/stills/${this.place.part}-${innerWidth / innerHeight > 1.2 ? 'l' : 's'}.webp`;
    if (this.wanted === name) return;
    this.wanted = name;
    const [front, back] = this.pictures;
    back.src = name;
    void back.decode().then(() => {
      if (this.wanted !== name) return;
      this.pictures!.reverse();
      back.classList.add('is-on');
      front.classList.remove('is-on');
      this.page.dataset['seen'] = '';
    }, () => setTimeout(() => { if (this.wanted === name) this.wanted = ''; }, 2000));
  }
}

function read(el: HTMLElement): Leg {
  const [from = 0, to = from] = (el.dataset['at'] ?? '').split(' ').filter(Boolean).map(minutesFrom);
  return {
    el,
    hour: { from, to },
    marks: (el.dataset['steps'] ?? '').split(' ').filter(Boolean).map(Number),
    waits: el.hasAttribute('data-waits'),
    story: new Story(),
    lines: [...el.querySelectorAll<HTMLElement>('[data-on]')].map((line) => {
      const [first = 0, last = first] = line.dataset['on']!.split('-').map(Number);
      return { el: line, from: first, to: last };
    }),
  };
}
