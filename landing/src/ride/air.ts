/** The hour: mist, sky, moon, and how bright each kind of light is. It changes with the way travelled, never on its own. */
export type RGB = [number, number, number];

export interface Air {
  /** Colour of the mist under the sky, and what the moon adds to it. */
  fog: RGB;
  moonFog: RGB;
  /** How thick it is near the line, how high it stands, how thick further on. */
  density: RGB;
  /** The sky above the trees and overhead. */
  low: RGB;
  high: RGB;
  /** Tangents of the moon's place in the sky, and its strength. */
  moon: [number, number];
  moonPower: number;
  /** The same for the sun: its place, the colour of its glow in the haze, and its strength; and where the haze is brightest, as seen from the ground. */
  sunAt: [number, number];
  glow: RGB;
  sunPower: number;
  toward: RGB;
  /** Moonlight, even daylight and low sun on things. */
  cold: number;
  day: RGB;
  sun: RGB;
  exposure: number;
  bloom: number;
  /** How much of the snowfall there is, and what the sky alone gives a flake. */
  snow: number;
  flakes: RGB;
  /** Sheets of ground mist: how strong, and their colour. */
  mist: number;
  mistTint: RGB;
  /** Our own lamp in the compartment, and the light the window lets in. */
  lamp: number;
  window: RGB;
  /** How much of that lamp shows in the glass: less where it is bright outside. */
  mirror: number;
  /** How much frost is left on the pane. */
  frost: number;
  /** How much darker the corners of the picture are. */
  corners: number;
}

export const NIGHT: Air = {
  fog: [0.0190, 0.0330, 0.0375], moonFog: [0.020, 0.030, 0.034], density: [0.0135, 7.0, 0.062],
  low: [0.030, 0.050, 0.056], high: [0.0085, 0.0175, 0.0225], moon: [0.50, 0.30], moonPower: 1,
  sunAt: [0.186, -0.06], glow: [1, 0.55, 0.22], sunPower: 0, toward: [0.62, 0.74, -1],
  cold: 1, day: [0, 0, 0], sun: [0, 0, 0], exposure: 1.866, bloom: 0.055, snow: 1, flakes: [0.010, 0.017, 0.020],
  mist: 1, mistTint: [0.030, 0.046, 0.052], lamp: 1, window: [1, 1, 1], mirror: 1, frost: 1, corners: 0.62,
};

/** The blue hour: no moon any more, no sun yet, and the lamps still burn. */
export const BLUE: Air = {
  ...NIGHT, fog: [0.12, 0.18, 0.20], moonFog: [0.02, 0.02, 0.02], low: [0.19, 0.27, 0.29], high: [0.055, 0.115, 0.155], moonPower: 0, cold: 2.2,
  flakes: [0.05, 0.08, 0.09], mistTint: [0.13, 0.18, 0.20], lamp: 0.8, window: [3.4, 3.4, 3.4], mirror: 0.8, corners: 0.5,
};

/** Before the sun: the fog has gone down into the hollows, the sky is light, the snow is still blue. */
export const DAWN: Air = {
  ...NIGHT, fog: [0.60, 0.70, 0.71], moonFog: [0.42, 0.25, 0.14], density: [0.0030, 40, 0.0036], low: [0.78, 0.76, 0.70], high: [0.30, 0.47, 0.54], moonPower: 0,
  sunAt: [0.186, -0.035], sunPower: 0.42, toward: [0.186, 0.02, -1], cold: 0, day: [0.46, 0.60, 0.74], sun: [0, 0, 0],
  exposure: 1.62, bloom: 0.06, snow: 0.05, flakes: [0.5, 0.55, 0.58], mist: 0.35, mistTint: [0.66, 0.70, 0.68], lamp: 0.35, window: [6.6, 7.0, 7.0], frost: 0.5, corners: 0.34,
};

/** Honey only where the sun touches, blue wherever it does not. */
export const SUNRISE: Air = {
  ...DAWN, fog: [0.62, 0.79, 0.91], moonFog: [1.55, 0.88, 0.33], density: [0.0001, 60, 0.0006], low: [1.02, 0.93, 0.80], high: [0.21, 0.43, 0.60],
  sunAt: [0.186, 0.097], sunPower: 1, toward: [0.186, 0.097, -1], day: [0.30, 0.44, 0.62], sun: [12, 8.5, 4.5],
  bloom: 0.06, flakes: [1.6, 1.2, 0.8], mist: 0, mistTint: [1.2, 1.0, 0.8], lamp: 0.25, window: [27, 33, 30], mirror: 0, frost: 0.12, corners: 0.10,
};

const isList = (v: number | number[]): v is number[] => Array.isArray(v);

export function mixAir(a: Air, b: Air, t: number): Air {
  if (t <= 0 || a === b) return a;
  if (t >= 1) return b;
  const out: Record<string, number | number[]> = {};
  for (const key of Object.keys(a) as (keyof Air)[]) {
    const u = a[key] as number | number[];
    const v = b[key] as number | number[];
    out[key] = isList(u) && isList(v) ? u.map((n, i) => n + (v[i]! - n) * t) : (u as number) + ((v as number) - (u as number)) * t;
  }
  return out as unknown as Air;
}
