/** Small pieces every pass uses. */
import {
  AddEquation, BufferAttribute, BufferGeometry, CustomBlending, Data3DTexture, DoubleSide, GLSL3, HalfFloatType, type IUniform, LinearFilter, NoBlending, OneFactor,
  OneMinusSrcAlphaFactor, RawShaderMaterial, RedFormat, RepeatWrapping, RGBAFormat, WebGLRenderTarget,
} from 'three';
import type { Part } from './compartment.ts';

export type U = Record<string, IUniform>;

/** Even noise in a box of 32 cells a side, the same on every visit. */
function noiseBox(): Data3DTexture {
  const cells = new Uint8Array(32 ** 3);
  let a = 214;
  for (let i = 0; i < cells.length; i++) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    cells[i] = (t ^ (t >>> 14)) >>> 24;
  }
  const box = new Data3DTexture(cells, 32, 32, 32);
  box.format = RedFormat;
  box.minFilter = box.magFilter = LinearFilter;
  box.wrapS = box.wrapT = box.wrapR = RepeatWrapping;
  box.unpackAlignment = 1;
  box.needsUpdate = true;
  return box;
}
const noise: IUniform<Data3DTexture> = { value: noiseBox() };
const withNoise = (fragment: string, uniforms: U): U => (fragment.includes('tNoise') ? { ...uniforms, tNoise: noise } : uniforms);

/** Colour arrives already multiplied by its cover; cover 0 adds pure light. */
export function blended(vertex: string, fragment: string, uniforms: U, defines: Record<string, string> = {}): RawShaderMaterial {
  return new RawShaderMaterial({
    glslVersion: GLSL3, vertexShader: vertex, fragmentShader: fragment, uniforms: withNoise(fragment, uniforms), defines,
    transparent: true, depthTest: false, depthWrite: false, side: DoubleSide,
    blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
  });
}

export function opaque(vertex: string, fragment: string, uniforms: U): RawShaderMaterial {
  return new RawShaderMaterial({ glslVersion: GLSL3, vertexShader: vertex, fragmentShader: fragment, uniforms: withNoise(fragment, uniforms), depthTest: false, depthWrite: false, blending: NoBlending, side: DoubleSide });
}

export const QUAD = new BufferGeometry();
QUAD.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3));
QUAD.setIndex([0, 1, 2, 2, 1, 3]);

export function reliefGeometry(part: Part): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(part.points, 3));
  g.setIndex(new BufferAttribute(part.faces, 1));
  return g;
}

export function target(w: number, h: number): WebGLRenderTarget {
  return new WebGLRenderTarget(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)), {
    type: HalfFloatType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
  });
}

/** A ladder of ever smaller pictures; going back up spreads the bright places. */
export class Blur {
  readonly down: WebGLRenderTarget[] = [];
  readonly up: WebGLRenderTarget[] = [];
  private readonly levels: number;
  constructor(levels: number) { this.levels = levels; }
  resize(w: number, h: number): void {
    this.dispose();
    for (let i = 1; i <= this.levels; i++) {
      this.down.push(target(w / 2 ** i, h / 2 ** i));
      if (i < this.levels) this.up.push(target(w / 2 ** i, h / 2 ** i));
    }
  }
  dispose(): void {
    for (const t of [...this.down, ...this.up]) t.dispose();
    this.down.length = this.up.length = 0;
  }
}
