import type { Adjustment } from './model';

/** Colour adjustments: one definition, a CPU version and a GLSL version that must agree within 1/255. STUB. */
export interface GLAdjust {
  /** Program cache key: same key = same glsl. */
  key: string;
  /** Defines `vec3 adjust(vec3 c)` (0..1 sRGB-encoded). May use `uniform float uP[64]` and `uniform sampler2D uLut` (256x1 RGBA8, sampled with texelFetch). */
  glsl: string;
  params?: Float32Array;
  /** 256*4 bytes. */
  lut?: Uint8Array;
}
/** Returns a function that adjusts flat straight RGBA in place (alpha untouched). */
export const adjuster = (_a: Adjustment): ((data: Uint8ClampedArray) => void) => () => {};
/** null = this adjustment does nothing. */
export const adjustGL = (_a: Adjustment): GLAdjust | null => null;
