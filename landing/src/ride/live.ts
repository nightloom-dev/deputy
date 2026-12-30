/** What the page draws itself among the pictures: halos, powder, smoke, breath. Shared by all places. */
import { Vector2, Vector3, Vector4 } from 'three';
import { QUAD, blended } from './gl.ts';
import * as glsl from './glsl.ts';
import { BREATHS, type Frame, Live } from './piece.ts';
import { type Stage, flakes } from './stage.ts';
import type { Lamp } from './world.ts';

/** How a lamp shows in the mist: strength of the glow, size of the light itself, reach and shift of the glow. */
export interface Glow { halo: number; core: number; size: [number, number]; shift: [number, number]; /** How high the ground is that cuts it off, metres; most places lie level with the line. */ floor?: number }

const FLOOR = 0.45;

/** `move`: where it hangs now and what colour it has; it returns how strongly it glows. */
export function halo(stage: Stage, key: number, lamp: Lamp, glow: Glow, move?: (f: Frame, at: Vector3, colour: Vector3) => number | void): Live {
  const c = lamp.cone;
  const k = Math.hypot(c[0], c[1], c[2]) || 1;
  const at = new Vector3(...lamp.at);
  const colour = new Vector3(...lamp.colour);
  return new Live(key, QUAD, blended(glsl.haloVertex, glsl.haloFragment, {
    ...stage.air(), uLamp: { value: at }, uColour: { value: colour }, uPower: { value: 0.030 * glow.halo }, uCore: { value: glow.core }, uDisc: { value: new Vector2(1e-4, 0) },
    uCone: { value: new Vector4(c[0] / k, c[1] / k, c[2] / k, c[3]) }, uSize: { value: new Vector2(...glow.size) }, uShift: { value: new Vector2(...glow.shift) }, uFloor: { value: glow.floor ?? FLOOR },
  }), (f, x, u) => {
    at.set(x + lamp.at[0], lamp.at[1], lamp.at[2]);
    const power = move?.(f, at, colour) ?? 1;
    u.uPower!.value = 0.030 * glow.halo * power;
    return power > 0.001 && Math.abs(at.x) - glow.size[0] < f.half * -at.z;
  });
}

/** The hands of a clock on a wall. `time`: what they show, as 02:14. */
export function hands(stage: Stage, key: number, at: [number, number, number], radius: number, time: string): Live {
  const [hours = 0, minutes = 0] = time.split(':').map(Number);
  const p = new Vector3();
  const way = (turns: number): [number, number] => [Math.sin(turns * 2 * Math.PI), Math.cos(turns * 2 * Math.PI)];
  return new Live(key, QUAD, blended(glsl.haloVertex, glsl.handsFragment, {
    ...stage.air(), uLamp: { value: p }, uSize: { value: new Vector2(radius, radius) }, uShift: { value: new Vector2() },
    uRadius: { value: radius }, uHands: { value: new Vector4(...way((hours + minutes / 60) / 12), ...way(minutes / 60)) },
  }), (f, x) => { p.set(x + at[0], at[1], at[2]); return Math.abs(p.x) - radius < f.half * -at[2]; });
}

/** A lens of a signal that looks at us. */
export function lens(stage: Stage, key: number, at: [number, number, number], colour: () => [number, number, number]): Live {
  const p = new Vector3();
  const c = new Vector3();
  return new Live(key, QUAD, blended(glsl.haloVertex, glsl.haloFragment, {
    ...stage.air(), uLamp: { value: p }, uColour: { value: c }, uPower: { value: 0.0085 }, uCore: { value: 0.07 }, uDisc: { value: new Vector2(0.085, 2.6) },
    uCone: { value: new Vector4(0, 0, 1, -1) }, uSize: { value: new Vector2(1.1, 1.1) }, uShift: { value: new Vector2() }, uFloor: { value: FLOOR },
  }), (f, x) => {
    p.set(x + at[0], at[1], at[2]);
    c.set(...colour());
    return Math.abs(p.x) - 1.2 < f.half * -at[2];
  });
}

/** Snow shaken off an edge: left end, height, length, -distance. `age`: seconds since the blow. */
export function powder(stage: Stage, key: number, from: [number, number, number, number], count: number, size: number, seed: number, age: () => number): Live {
  const u = stage.uniforms;
  const where = new Vector4();
  return new Live(key, flakes(count, seed), blended(glsl.powderVertex, glsl.flakeFragment, {
    uViewProj: u.uViewProj!, ...stage.lit(), uLens: u.uFarLens!, uPixel: u.uPixel!, uEye: u.uEye!, uFrom: { value: where }, uAge: { value: -1 }, uSize: { value: size },
  }), (f, x, own) => {
    const t = age();
    if (f.calm || t <= 0 || t >= 3.4) return false;
    where.set(x + from[0], from[1], from[2], from[3]);
    own.uAge!.value = t;
    return true;
  });
}

export function smoke(stage: Stage, key: number, foot: [number, number, number], size: [number, number], warm: [number, number, number], cold: [number, number, number]): Live {
  const p = new Vector3();
  return new Live(key, QUAD, blended(glsl.smokeVertex, glsl.smokeFragment, {
    ...stage.air(), uFoot: { value: p }, uSize: { value: new Vector2(...size) }, uWarm: { value: new Vector3(...warm) }, uCold: { value: new Vector3(...cold) },
  }), (f, x) => { p.set(x + foot[0], foot[1], foot[2]); return p.x + size[0] > -f.half * -foot[2] && p.x - size[0] < f.half * -foot[2]; });
}

export function breath(stage: Stage, key: number, mouth: [number, number, number], colour: [number, number, number] = [0.24, 0.26, 0.25]): Live {
  const p = new Vector3();
  return new Live(key, QUAD, blended(glsl.breathVertex, glsl.breathFragment, { uViewProj: stage.uniforms.uViewProj!, uTime: stage.uniforms.uTime!, uMouth: { value: p }, uAge: { value: 0 }, uColour: { value: new Vector3(...colour) } }), (f, x, u) => {
    p.set(x + mouth[0], mouth[1], mouth[2]);
    const cycle = f.calm ? 0.35 : (f.time * BREATHS) % 1;
    u.uAge!.value = Math.min(1, cycle * 1.7);
    return Math.abs(p.x) - 1 < f.half * -mouth[2];
  });
}
