import type { BlendMode } from './model';

/**
 * Layer blend modes, once in JS and once in GLSL: keep the two side by side and in step.
 * b = backdrop, s = source, both 0..1 straight colour. The epsilons keep exact limits (white under
 * colour burn, a sum of exactly 255 in hard mix) on the same side in double and in 32-bit float.
 */
export const BLEND_MODES = [
  'normal', 'dissolve', 'darken', 'multiply', 'color burn', 'linear burn', 'darker color',
  'lighten', 'screen', 'color dodge', 'linear dodge', 'lighter color',
  'overlay', 'soft light', 'hard light', 'vivid light', 'linear light', 'pin light', 'hard mix',
  'difference', 'exclusion', 'subtract', 'divide', 'hue', 'saturation', 'color', 'luminosity',
] as const satisfies readonly BlendMode[];
const INDEX = new Map<BlendMode, number>(BLEND_MODES.map((m, i) => [m, i]));
INDEX.set('subtraction', INDEX.get('subtract')!);
/** Position in BLEND_MODES. Anything that isn't a layer mode ('pass through', bump-only modes) counts as normal. */
export const blendIndex = (m: BlendMode) => INDEX.get(m) ?? 0;

/**
 * In these eight modes Fill fades the source towards the mode's neutral colour inside the formula
 * instead of fading the result. (Hard mix instead softens its threshold: see hardMix.)
 */
const SPECIAL = new Set<BlendMode>(['color burn', 'linear burn', 'color dodge', 'linear dodge', 'vivid light', 'linear light', 'hard mix', 'difference']);
export const fillIsSpecial = (m: BlendMode) => SPECIAL.has(m);

const E = 1e-5, T = 5e-4;
const min = Math.min, max = Math.max;
const burn = (b: number, s: number) => (b >= 1 - E ? 1 : s <= E ? 0 : max(0, 1 - (1 - b) / s));
const dodge = (b: number, s: number) => (b <= E ? 0 : s >= 1 - E ? 1 : min(1, b / (1 - s)));
const hard = (b: number, s: number) => (s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s));
/** Fill below 100% turns the hard threshold into a contrast ramp around the same crossing point. */
const hardMix = (b: number, s: number, f: number) => (f > 1 - T ? (b + s >= 1 - T ? 1 : 0) : min(1, max(0, (b - f * (1 - s)) / (1 - f))));

type Channel = (b: number, s: number, f: number) => number;
const CHANNEL: (Channel | null)[] = [
  (_b, s) => s, (_b, s) => s, (b, s) => min(b, s), (b, s) => b * s,
  (b, s, f) => burn(b, 1 - f * (1 - s)), (b, s, f) => max(0, b - f * (1 - s)), null,
  (b, s) => max(b, s), (b, s) => b + s - b * s, (b, s, f) => dodge(b, f * s), (b, s, f) => min(1, b + f * s), null,
  (b, s) => hard(s, b),
  (b, s) => (s <= 0.5 ? 2 * b * s + b * b * (1 - 2 * s) : 2 * b * (1 - s) + Math.sqrt(b) * (2 * s - 1)),
  hard,
  (b, s, f) => { const v = 0.5 + f * (s - 0.5); return v <= 0.5 ? burn(b, 2 * v) : dodge(b, 2 * v - 1); },
  (b, s, f) => min(1, max(0, b + f * (2 * s - 1))),
  (b, s) => (s <= 0.5 ? min(b, 2 * s) : max(b, 2 * s - 1)),
  hardMix,
  (b, s, f) => Math.abs(b - f * s), (b, s) => b + s - 2 * b * s, (b, s) => max(0, b - s),
  (b, s) => (b <= E ? 0 : s <= E ? 1 : min(1, b / s)),
  null, null, null, null,
];

const lum = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b;
/** Give (r,g,b) luminosity l, pulling out-of-range colours back towards grey. */
function setLum(o: Float64Array, r: number, g: number, b: number, l: number): void {
  const d = l - lum(r, g, b);
  r += d; g += d; b += d;
  const n = min(r, g, b), x = max(r, g, b);
  if (n < 0) { const k = l / max(E, l - n); r = l + (r - l) * k; g = l + (g - l) * k; b = l + (b - l) * k; }
  if (x > 1) { const k = (1 - l) / max(E, x - l); r = l + (r - l) * k; g = l + (g - l) * k; b = l + (b - l) * k; }
  o[0] = min(1, max(0, r)); o[1] = min(1, max(0, g)); o[2] = min(1, max(0, b));
}

/** out = blend of source over backdrop. `f` is the fill, used only by the eight special modes (pass 1 otherwise). */
export function blendRGB(mode: number, br: number, bg: number, bb: number, sr: number, sg: number, sb: number, f: number, out: Float64Array): void {
  const c = CHANNEL[mode];
  if (c) { out[0] = c(br, sr, f); out[1] = c(bg, sg, f); out[2] = c(bb, sb, f); return; }
  const lb = lum(br, bg, bb), ls = lum(sr, sg, sb);
  switch (BLEND_MODES[mode]) {
    case 'darker color': case 'lighter color': {
      const src = BLEND_MODES[mode] === 'darker color' ? ls < lb - E : ls > lb + E;
      out[0] = src ? sr : br; out[1] = src ? sg : bg; out[2] = src ? sb : bb; return;
    }
    case 'color': setLum(out, sr, sg, sb, lb); return;
    case 'luminosity': setLum(out, br, bg, bb, ls); return;
    default: {
      const hue = BLEND_MODES[mode] === 'hue';
      const r = hue ? sr : br, g = hue ? sg : bg, b = hue ? sb : bb;
      const sat = hue ? max(br, bg, bb) - min(br, bg, bb) : max(sr, sg, sb) - min(sr, sg, sb);
      const n = min(r, g, b), d = max(r, g, b) - n, k = d > E ? sat / d : 0;
      setLum(out, (r - n) * k, (g - n) * k, (b - n) * k, lb);
    }
  }
}

/** Dissolve: does a pixel with coverage a (0..1) show at document position (x, y)? Stable per position. */
export function dissolves(a: number, x: number, y: number): boolean {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return Math.floor(a * 255 + 0.501) > (h >>> 0) % 255;
}

/** GLSL twin: `vec3 blendRGB(int mode, vec3 b, vec3 s, float f)` and `bool dissolves(float a, ivec2 p)`. */
export const BLEND_GLSL = /* glsl */ `
const float bE = 1e-5, bT = 5e-4;
float bBurn(float b, float s) { return b >= 1. - bE ? 1. : s <= bE ? 0. : max(0., 1. - (1. - b) / s); }
float bDodge(float b, float s) { return b <= bE ? 0. : s >= 1. - bE ? 1. : min(1., b / (1. - s)); }
float bHard(float b, float s) { return s <= .5 ? 2. * b * s : 1. - 2. * (1. - b) * (1. - s); }
float bLum(vec3 c) { return dot(c, vec3(.3, .59, .11)); }
float bMin(vec3 c) { return min(c.r, min(c.g, c.b)); }
float bMax(vec3 c) { return max(c.r, max(c.g, c.b)); }
vec3 bSetLum(vec3 c, float l) {
  c += l - bLum(c);
  float n = bMin(c), x = bMax(c);
  if (n < 0.) c = l + (c - l) * (l / max(bE, l - n));
  if (x > 1.) c = l + (c - l) * ((1. - l) / max(bE, x - l));
  return clamp(c, 0., 1.);
}
vec3 bSetSat(vec3 c, float s) { float n = bMin(c), d = bMax(c) - n; return d > bE ? (c - n) * (s / d) : vec3(0.); }
float bChannel(int mode, float b, float s, float f) {
  switch (mode) {
    case 2: return min(b, s);
    case 3: return b * s;
    case 4: return bBurn(b, 1. - f * (1. - s));
    case 5: return max(0., b - f * (1. - s));
    case 7: return max(b, s);
    case 8: return b + s - b * s;
    case 9: return bDodge(b, f * s);
    case 10: return min(1., b + f * s);
    case 12: return bHard(s, b);
    case 13: return s <= .5 ? 2. * b * s + b * b * (1. - 2. * s) : 2. * b * (1. - s) + sqrt(b) * (2. * s - 1.);
    case 14: return bHard(b, s);
    case 15: { float v = .5 + f * (s - .5); return v <= .5 ? bBurn(b, 2. * v) : bDodge(b, 2. * v - 1.); }
    case 16: return clamp(b + f * (2. * s - 1.), 0., 1.);
    case 17: return s <= .5 ? min(b, 2. * s) : max(b, 2. * s - 1.);
    case 18: return f > 1. - bT ? (b + s >= 1. - bT ? 1. : 0.) : clamp((b - f * (1. - s)) / (1. - f), 0., 1.);
    case 19: return abs(b - f * s);
    case 20: return b + s - 2. * b * s;
    case 21: return max(0., b - s);
    case 22: return b <= bE ? 0. : s <= bE ? 1. : min(1., b / s);
  }
  return s;
}
vec3 blendRGB(int mode, vec3 b, vec3 s, float f) {
  switch (mode) {
    case 6: return bLum(s) < bLum(b) - bE ? s : b;
    case 11: return bLum(s) > bLum(b) + bE ? s : b;
    case 23: return bSetLum(bSetSat(s, bMax(b) - bMin(b)), bLum(b));
    case 24: return bSetLum(bSetSat(b, bMax(s) - bMin(s)), bLum(b));
    case 25: return bSetLum(s, bLum(b));
    case 26: return bSetLum(b, bLum(s));
  }
  return vec3(bChannel(mode, b.r, s.r, f), bChannel(mode, b.g, s.g, f), bChannel(mode, b.b, s.b, f));
}
bool dissolves(float a, ivec2 p) {
  uint h = uint(p.x) * 374761393u + uint(p.y) * 668265263u;
  h = (h ^ (h >> 13)) * 1274126177u;
  h ^= h >> 16;
  return floor(a * 255. + .501) > float(h % 255u);
}`;
