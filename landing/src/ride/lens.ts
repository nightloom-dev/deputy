/**
 * One lens for everything: the picture was taken from the stop by a 1440 x 900 camera with its optical centre
 * at (720, 405). The live camera is the same one, moved along the track and by the sleeper's head.
 */
import { Matrix4 } from 'three';

export const SHOT = { f: 1236, xc: 720, yc: 405, eye: 2.5 };
/** The same for the compartment as a phone sees it. */
export const SHOT_TALL = { f: 780, xc: 195, yc: 400, eye: 2.5 };

export interface Lens {
  tall: boolean;
  /** CSS pixels per picture pixel. */
  scale: number;
  /** Focal length in picture pixels: the compartment, and the country behind the glass. */
  f: number;
  far: number;
  /** Optical centre on the screen, CSS pixels. */
  cx: number;
  cy: number;
  /** How far the sides of the window move apart, picture pixels. */
  spread: number;
  /** Where the train stands at the stop, metres along the track. */
  stop: number;
  /** How much of the picture's sides a wide window lacks: 0 nothing, 1 what is missing at 4 : 3. */
  narrow: number;
}

/** The whole view hangs this much lower than it was taken, picture pixels: room for the bar. */
export const LOW = { wide: 10, tall: 12 };
/** So far to the right of its middle a place is painted, picture pixels. */
const PAINTED = 1035;
/** The glass shows so much less than half the screen: the frame taken off, the room for the head added. */
const FRAME = 43;

/** `safe`: height a phone never covers with its bars. The table goes on below it, but not much further. */
export function lensFor(w: number, h: number, safe = h): Lens {
  if (w / h < 1.2) {
    const scale = Math.max(safe / 844, h / 900);
    const wide = w / scale;
    // The board and the deputy both fit; a wider screen shows more of the clearing.
    const f = Math.min(780, (780 * wide) / 390);
    // An almost square one comes a little closer: from where the train stands for it, one would see round the end of the platform.
    return { tall: true, scale, f, far: f * 0.9 * Math.max(1, wide / 960), cx: w / 2, cy: (SHOT_TALL.yc + LOW.tall) * scale, spread: Math.max(-12, (wide - 390) / 2), stop: 1.46 - Math.min(0.5, Math.max(0, wide - 390) / 260), narrow: 0 };
  }
  const scale = Math.max(safe / 900, h / 950);
  // Through a very wide window one would see past the end of the picture: there the country is a little closer.
  const close = Math.max(1, (w / scale / 2 - FRAME) / PAINTED);
  return { tall: false, scale, f: SHOT.f, far: SHOT.f * close, cx: w / 2, cy: (SHOT.yc + LOW.wide) * scale, spread: Math.max(-140, (w / scale - 1440) / 2), stop: 0, narrow: Math.min(1, Math.max(0, 1440 - w / scale) / 240) };
}

/** A low window without its compartment, for a page that has a table of its own: from the lamps over the board down to the snow by the track. */
export function lowLens(w: number, h: number): Lens {
  if (w / h < 1.05) {
    const scale = Math.max(w / 390, h / 470);
    return { tall: true, scale, f: 780, far: 702, cx: w / 2, cy: h * 0.485, spread: 0, stop: 1.46 - Math.min(0.5, Math.max(0, w / scale - 390) / 260), narrow: 0 };
  }
  // The middle of the board stands at 0.47 of the height. Where the deputy would be cut off, the train stops nearer to him.
  const scale = Math.max(h / 522, w / 2 / PAINTED);
  return { tall: false, scale, f: SHOT.f, far: SHOT.f, cx: w / 2, cy: h * 0.446, spread: 0, stop: 1.06 * Math.min(1, Math.max(0, (1080 - w / scale) / 320)), narrow: 0 };
}

/** View-projection for eyes at (x, y, z); no rotation, so verticals stay vertical. */
export function viewProjection(out: Matrix4, lens: Lens, w: number, h: number, x: number, y: number, z: number, inside = false): Matrix4 {
  const f = (inside ? lens.f : lens.far) * lens.scale;
  const near = 0.2;
  const far = 200;
  const a = (2 * f) / w;
  const b = (2 * f) / h;
  const c = 1 - (2 * lens.cx) / w;
  const d = (2 * lens.cy) / h - 1;
  const p = (far + near) / (near - far);
  const q = (2 * far * near) / (near - far);
  // clip = P * translate(-eye)
  return out.set(
    a, 0, c, -a * x - c * z,
    0, b, d, -b * y - d * z,
    0, 0, p, -p * z + q,
    0, 0, -1, z,
  );
}
