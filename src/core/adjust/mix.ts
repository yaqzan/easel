import type { BlackAndWhiteAdjustment, ChannelMixerAdjustment, ChannelMixerChannel, CMYK, Color, GradientMapAdjustment, HueSaturationAdjustment, HueSaturationAdjustmentChannel, PhotoFilterAdjustment, SelectiveColorAdjustment, VibranceAdjustment } from 'ag-psd';
import { psdColor } from '../color';
import { clamp } from '../geom';
import { gradientRamp } from '../gradient';

/**
 * Adjustments where channels affect each other. Each comes as a pair that must stay in step: a CPU
 * kernel (0..1 in, 0..1 out in `o`) and the same maths in GLSL reading the same parameters from uP.
 * As in tone.ts, the shapes are adapted from PhotoCraft (MIT, see public/licenses.txt).
 */
export type Kernel = (r: number, g: number, b: number, o: Float64Array) => void;
export interface Mix { key: string; glsl: string; params: number[]; kernel: Kernel }

const HUE_GLSL = `
float hueOf(vec3 c, float mx, float d) { // 0..6
  float h = mx == c.r ? (c.g - c.b) / d : mx == c.g ? (c.b - c.r) / d + 2.0 : (c.r - c.g) / d + 4.0;
  return h < 0.0 ? h + 6.0 : h;
}
vec3 fromHue(float h, float lo, float hi) {
  return lo + (hi - lo) * clamp(abs(mod(h + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
}
`;
/** Hue 0..6 of a colour that has some (d = max - min > 0). */
const hueOf = (r: number, g: number, b: number, mx: number, d: number) => {
  const h = mx === r ? (g - b) / d : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return h < 0 ? h + 6 : h;
};
/** The colour of hue h with smallest channel lo and largest hi. */
function fromHue(h: number, lo: number, hi: number, o: Float64Array): void {
  for (let i = 0; i < 3; i++) {
    let k = h + (i ? 6 - 2 * i : 0); k -= 6 * Math.floor(k / 6);
    k = Math.abs(k - 3) - 1;
    o[i] = lo + (hi - lo) * (k < 0 ? 0 : k > 1 ? 1 : k);
  }
}
const LUM_GLSL = `
vec3 setLum(vec3 c, float y) {
  const vec3 W = vec3(0.3, 0.59, 0.11);
  c += y - dot(c, W);
  float n = min(c.r, min(c.g, c.b)), x = max(c.r, max(c.g, c.b));
  if (n < 0.0) c = y + (c - y) * y / max(y - n, 1e-6);
  if (x > 1.0) c = y + (c - y) * (1.0 - y) / max(x - y, 1e-6);
  return c;
}
`;
/** The Color blend mode's SetLum on o. */
function setLum(o: Float64Array, y: number): void {
  const d = y - (0.3 * o[0] + 0.59 * o[1] + 0.11 * o[2]);
  o[0] += d; o[1] += d; o[2] += d;
  const n = Math.min(o[0], o[1], o[2]), x = Math.max(o[0], o[1], o[2]);
  if (n < 0) { const k = y / Math.max(y - n, 1e-6); for (let i = 0; i < 3; i++) o[i] = y + (o[i] - y) * k; }
  if (x > 1) { const k = (1 - y) / Math.max(x - y, 1e-6); for (let i = 0; i < 3; i++) o[i] = y + (o[i] - y) * k; }
}
const LINEAR_GLSL = `
vec3 toLin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(max(c, 1e-6), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
`;
const decode = (v: number) => (v < 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const STEPS = 4096;
/** sRGB encode by table: a pow per channel is too slow for whole layers. */
const encodeTable = Float32Array.from({ length: STEPS + 2 }, (_, i) => { const v = Math.min(1, i / STEPS); return v < 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055; });
const encode = (v: number) => { if (v <= 0) return 0; if (v >= 1) return 1; const x = v * STEPS, i = x | 0; return encodeTable[i] + (encodeTable[i + 1] - encodeTable[i]) * (x - i); };
const decodeTable = Float64Array.from({ length: 256 }, (_, i) => decode(i / 255));
/** Kernels only ever see whole 8-bit levels. */
const linear = (v: number) => decodeTable[(v * 255 + 0.5) | 0];

// ---- hue / saturation -------------------------------------------------------------------------------

export const HUE_RANGES = ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'] as const;
export type HueRange = (typeof HUE_RANGES)[number];
/** a..b fades in, b..c is full, c..d fades out (degrees, may wrap past 360). */
export const defaultRange = (i: number): HueSaturationAdjustmentChannel => {
  const at = (d: number) => (i * 60 + d + 360) % 360;
  return { a: at(-45), b: at(-15), c: at(15), d: at(45), hue: 0, saturation: 0, lightness: 0 };
};
const mod360 = (v: number) => ((v % 360) + 360) % 360;
/** Raising saturation divides by 1 - s, lowering multiplies by 1 + s. */
const factor = (s: number, max: number) => (s > 0 ? 1 / Math.max(1 - s, 1 / max) : 1 + s);

/** Hues this close to a range's hard edge count as inside, so both versions land on the same side. */
const EDGE = 0.0001;

export function hueSaturation(a: HueSaturationAdjustment): Mix | null {
  if (a.colorize) {
    const c = a.colorization ?? { hue: 0, saturation: 25, lightness: 0 }, h = mod360(c.hue) / 60, s = clamp(Math.abs(c.saturation) / 100, 0, 1), l = clamp(c.lightness / 100, -1, 1);
    return {
      key: 'colorize', params: [h, s, l],
      glsl: `${HUE_GLSL}
vec3 adjust(vec3 c) {
  float y = (max(c.r, max(c.g, c.b)) + min(c.r, min(c.g, c.b))) * 0.5, l = uP[2];
  y = l > 0.0 ? y + (1.0 - y) * l : y * (1.0 + l);
  float d = uP[1] * min(y, 1.0 - y);
  return fromHue(uP[0], y - d, y + d);
}`,
      kernel: (r, g, b, o) => {
        let y = (Math.max(r, g, b) + Math.min(r, g, b)) / 2;
        y = l > 0 ? y + (1 - y) * l : y * (1 + l);
        const d = s * Math.min(y, 1 - y);
        fromHue(h, y - d, y + d, o);
      },
    };
  }
  const m = a.master ?? { hue: 0, saturation: 0, lightness: 0 }, mh = m.hue / 60, ms = factor(clamp(m.saturation / 100, -1, 1), 512), ml = clamp(m.lightness / 100, -1, 1);
  // Per range: start, fade-in width, end of full, end of fade-out (all relative to start), hue, what it adds to the saturation factor, extra near full cover, lightness.
  const ranges: number[][] = [];
  HUE_RANGES.forEach((k, i) => {
    let c = a[k];
    if (!c || (!c.hue && !c.saturation && !c.lightness)) return;
    if (c.a === c.d) c = { ...c, ...(({ a, b, c, d }) => ({ a, b, c, d }))(defaultRange(i)) };
    const s = clamp(c.saturation / 100, -1, 1), rel = (v: number) => mod360(v - c.a) / 60;
    ranges.push([mod360(c.a) / 60, rel(c.b), rel(c.c), rel(c.d), c.hue / 60, factor(s, 128) - 1, factor(s, 512) - factor(s, 128), clamp(c.lightness / 100, -1, 1)]);
  });
  if (!ranges.length && !m.hue && !m.saturation && !m.lightness) return null;
  const n = ranges.length, flat = ranges.flat();
  return {
    key: 'hue', params: [mh, ms, ml, n, ...flat],
    glsl: `${HUE_GLSL}
#define EDGE ${EDGE}
vec3 adjust(vec3 c) {
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b)), l = uP[2];
  float dh = uP[0], fs = 1.0, dl = 0.0;
  if (mx - mn > 1e-5) {
    float h = hueOf(c, mx, mx - mn);
    for (int i = 0; i < int(uP[3]); i++) {
      int k = 4 + i * 8;
      float t = mod(h - uP[k] + 6.0 + EDGE, 6.0) - EDGE, w = t < uP[k + 1] - EDGE ? max(t, 0.0) / uP[k + 1] : t <= uP[k + 2] + EDGE ? 1.0 : t < uP[k + 3] ? (uP[k + 3] - t) / (uP[k + 3] - uP[k + 2]) : 0.0;
      dh += w * uP[k + 4]; fs += w * uP[k + 5] + max(0.0, w * 10.0 - 9.0) * uP[k + 6]; dl += w * uP[k + 7];
    }
  }
  c = l > 0.0 ? c + (1.0 - c) * l : c * (1.0 + l);
  mx = max(c.r, max(c.g, c.b)); mn = min(c.r, min(c.g, c.b));
  if (mx - mn <= 1e-5) return c;
  dl = clamp(dl, -1.0, 1.0);
  c += ((dl > 0.0 ? mx : mn) - c) * abs(dl);
  mx = max(c.r, max(c.g, c.b)); mn = min(c.r, min(c.g, c.b));
  float d = mx - mn, y = (mx + mn) * 0.5;
  if (d <= 1e-5) return c;
  float half_ = min(d * 0.5 * max(0.0, uP[1] * max(0.0, fs)), min(y, 1.0 - y));
  return fromHue(hueOf(c, mx, d) + dh, y - half_, y + half_);
}`,
    kernel: (r, g, b, o) => {
      let mx = r > g ? (r > b ? r : b) : g > b ? g : b, mn = r < g ? (r < b ? r : b) : g < b ? g : b, dh = mh, fs = 1, dl = 0;
      if (n && mx > mn) {
        const h = hueOf(r, g, b, mx, mx - mn);
        for (let k = 0; k < flat.length; k += 8) {
          let t = h - flat[k]; if (t < -EDGE) t += 6;
          const w = t < flat[k + 1] - EDGE ? Math.max(t, 0) / flat[k + 1] : t <= flat[k + 2] + EDGE ? 1 : t < flat[k + 3] ? (flat[k + 3] - t) / (flat[k + 3] - flat[k + 2]) : 0;
          if (!w) continue;
          dh += w * flat[k + 4]; fs += w * flat[k + 5] + (w > 0.9 ? (w * 10 - 9) * flat[k + 6] : 0); dl += w * flat[k + 7];
        }
      }
      if (ml > 0) { r += (1 - r) * ml; g += (1 - g) * ml; b += (1 - b) * ml; mx += (1 - mx) * ml; mn += (1 - mn) * ml; }
      else if (ml < 0) { const k = 1 + ml; r *= k; g *= k; b *= k; mx *= k; mn *= k; }
      if (dl) {
        // A range's lightness moves towards the pixel's own brightest or darkest channel, not white or black.
        const k = Math.min(1, Math.abs(dl)), to = dl > 0 ? mx : mn;
        r += (to - r) * k; g += (to - g) * k; b += (to - b) * k; mx += (to - mx) * k; mn += (to - mn) * k;
      }
      const d = mx - mn;
      if (d <= 1e-5) { o[0] = r; o[1] = g; o[2] = b; return; }
      const y = (mx + mn) / 2, half = Math.min((d / 2) * ms * Math.max(0, fs), y, 1 - y);
      fromHue(hueOf(r, g, b, mx, d) + dh, y - half, y + half, o);
    },
  };
}

// ---- vibrance -----------------------------------------------------------------------------------------

/** Both sliders work in linear light; positive vibrance goes easy on skin hues and on colours that are already strong. */
export function vibrance(a: VibranceAdjustment): Mix | null {
  const v = clamp((a.vibrance ?? 0) / 100, -1, 1), s = clamp((a.saturation ?? 0) / 100, -1, 1);
  if (!v && !s) return null;
  return {
    key: 'vibrance', params: [v, s],
    glsl: `${HUE_GLSL}${LINEAR_GLSL}
vec3 adjust(vec3 c) {
  float v = uP[0], s = uP[1];
  c = toLin(c);
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
  if (v != 0.0 && mx - mn > 1e-6) {
    float t = 1.0 - mn / mx, x = 1.0 - t, z = 1.0 - mx, shape = t * x * (2.0 - t + t * t) * mx * z, t2, v2;
    if (v < 0.0) {
      float dark = max(0.0, 1.0 - mx * 16.0);
      t2 = t * (1.0 + v * 0.25) * (1.0 + v - v * t * (1.0 + t) * 0.5) * (1.0 + v * dark * dark);
      v2 = mx + v * shape;
    } else {
      float h = hueOf(c, mx, mx - mn) * 60.0, w = h <= 30.0 ? 1.0 : h < 45.0 ? (45.0 - h) / 15.0 : h < 300.0 ? 0.0 : (h - 300.0) / 60.0;
      float plain = 0.85 * t + x * (0.14 + z * (0.17 + v * (1.87 - 1.59 * t + 0.42 * z)));
      float skin = 0.83 * t + x * (t * (1.459 * v - 1.826) + z * (0.626 * v + 0.299 * t));
      t2 = min(1.0, t + v * t * x * max(0.0, mix(plain, skin, w)));
      v2 = mx + v * 0.25 * shape;
    }
    float lo = v2 * (1.0 - t2);
    c = lo + (c - mn) * (v2 - lo) / (mx - mn);
  }
  float y = 0.288 * c.r + 0.712 * c.g;
  return toSrgb(y + (1.0 + s) * (c - y));
}`,
    kernel: (r8, g8, b8, o) => {
      let r = linear(r8), g = linear(g8), b = linear(b8);
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (v && mx > mn) {
        const t = 1 - mn / mx, x = 1 - t, z = 1 - mx, shape = t * x * (2 - t + t * t) * mx * z;
        let t2: number, v2: number;
        if (v < 0) {
          const dark = Math.max(0, 1 - mx * 16);
          t2 = t * (1 + v / 4) * (1 + v - (v * t * (1 + t)) / 2) * (1 + v * dark * dark);
          v2 = mx + v * shape;
        } else {
          const h = hueOf(r, g, b, mx, mx - mn) * 60, w = h <= 30 ? 1 : h < 45 ? (45 - h) / 15 : h < 300 ? 0 : (h - 300) / 60;
          const plain = 0.85 * t + x * (0.14 + z * (0.17 + v * (1.87 - 1.59 * t + 0.42 * z)));
          const skin = 0.83 * t + x * (t * (1.459 * v - 1.826) + z * (0.626 * v + 0.299 * t));
          t2 = Math.min(1, t + v * t * x * Math.max(0, plain + (skin - plain) * w));
          v2 = mx + (v / 4) * shape;
        }
        const lo = v2 * (1 - t2), k = (v2 - lo) / (mx - mn);
        r = lo + (r - mn) * k; g = lo + (g - mn) * k; b = lo + (b - mn) * k;
      }
      const y = 0.288 * r + 0.712 * g, k = 1 + s;
      o[0] = encode(y + k * (r - y)); o[1] = encode(y + k * (g - y)); o[2] = encode(y + k * (b - y));
    },
  };
}

// ---- black & white ---------------------------------------------------------------------------------------

export function blackWhite(a: BlackAndWhiteAdjustment): Mix {
  // In hue order, so a primary sits at 2i and its neighbours' mixes at the odd places.
  const w = [a.reds ?? 40, a.yellows ?? 60, a.greens ?? 40, a.cyans ?? 60, a.blues ?? 20, a.magentas ?? 80].map(v => v / 100), t = psdColor(a.tintColor, { r: 225, g: 211, b: 179 }), tint = !!a.useTint;
  return {
    key: 'bw', params: [...w, tint ? 1 : 0, t.r / 255, t.g / 255, t.b / 255],
    glsl: `${LUM_GLSL}
vec3 adjust(vec3 c) {
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b)), md = c.r + c.g + c.b - mx - mn;
  float p = c.r >= c.g && c.r >= c.b ? uP[0] : c.g >= c.b ? uP[2] : uP[4], q = c.b <= c.r && c.b <= c.g ? uP[1] : c.r <= c.g ? uP[3] : uP[5];
  float y = clamp(mn + (md - mn) * q + (mx - md) * p, 0.0, 1.0);
  return uP[6] > 0.5 ? setLum(vec3(uP[7], uP[8], uP[9]), y) : vec3(y);
}`,
    kernel: (r, g, b, o) => {
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), md = r + g + b - mx - mn;
      const p = r >= g && r >= b ? w[0] : g >= b ? w[2] : w[4], q = b <= r && b <= g ? w[1] : r <= g ? w[3] : w[5];
      const y = clamp(mn + (md - mn) * q + (mx - md) * p, 0, 1);
      if (!tint) { o[0] = o[1] = o[2] = y; return; }
      o[0] = t.r / 255; o[1] = t.g / 255; o[2] = t.b / 255;
      setLum(o, y);
    },
  };
}

// ---- photo filter ------------------------------------------------------------------------------------------

const TO_XYZ = [0.4360747, 0.3850649, 0.1430804, 0.2225045, 0.7168786, 0.0606169, 0.0139322, 0.0971045, 0.7141733];
const FROM_XYZ = [3.1338561, -1.6168667, -0.4906146, -0.9787684, 1.9161415, 0.033454, 0.0719453, -0.2289914, 1.4052427];
/** A colour's D50 XYZ as fractions of white. */
function xyzOfWhite(c: Color | undefined): number[] {
  if (c && 'l' in c) {
    const fy = (c.l * 100 + 16) / 116, g = (t: number) => (t > 6 / 29 ? t ** 3 : 3 * (6 / 29) ** 2 * (t - 4 / 29));
    return [g(fy + (c.a * 127) / 500), g(fy), g(fy - (c.b * 127) / 200)];
  }
  const p = psdColor(c, { r: 236, g: 138, b: 0 }), l = [p.r, p.g, p.b].map(v => decode(v / 255));
  return [0, 1, 2].map(i => { const m = TO_XYZ.slice(i * 3, i * 3 + 3); return (m[0] * l[0] + m[1] * l[1] + m[2] * l[2]) / (m[0] + m[1] + m[2]); });
}
/** Light through coloured glass: XYZ is multiplied by the filter's, which folds into one matrix in linear light. */
export function photoFilter(a: PhotoFilterAdjustment): Mix | null {
  const d = clamp((a.density ?? 25) / 100, 0, 1), keep = a.preserveLuminosity !== false, s = xyzOfWhite(a.color).map(v => 1 - d + d * v);
  if (!d) return null;
  const m = Array.from({ length: 9 }, (_, i) => { const r = Math.floor(i / 3), c = i % 3; let v = 0; for (let k = 0; k < 3; k++) v += FROM_XYZ[r * 3 + k] * s[k] * TO_XYZ[k * 3 + c]; return v; });
  return {
    key: 'filter', params: [...m, keep ? 1 : 0],
    glsl: `${LINEAR_GLSL}${LUM_GLSL}
vec3 adjust(vec3 c) {
  vec3 l = toLin(c);
  l = toSrgb(vec3(dot(l, vec3(uP[0], uP[1], uP[2])), dot(l, vec3(uP[3], uP[4], uP[5])), dot(l, vec3(uP[6], uP[7], uP[8]))));
  return uP[9] > 0.5 ? setLum(l, dot(c, vec3(0.3, 0.59, 0.11))) : l;
}`,
    kernel: (r, g, b, o) => {
      const x = linear(r), y = linear(g), z = linear(b);
      o[0] = encode(m[0] * x + m[1] * y + m[2] * z); o[1] = encode(m[3] * x + m[4] * y + m[5] * z); o[2] = encode(m[6] * x + m[7] * y + m[8] * z);
      if (keep) setLum(o, 0.3 * r + 0.59 * g + 0.11 * b);
    },
  };
}

// ---- channel mixer --------------------------------------------------------------------------------------------

export const identityRow = (i: number): ChannelMixerChannel => ({ red: i === 0 ? 100 : 0, green: i === 1 ? 100 : 0, blue: i === 2 ? 100 : 0, constant: 0 });
export const defaultGrayRow = (): ChannelMixerChannel => ({ red: 40, green: 40, blue: 20, constant: 0 });
export function channelMixer(a: ChannelMixerAdjustment): Mix {
  const gray = a.gray ?? defaultGrayRow(), rows = a.monochrome ? [gray, gray, gray] : [a.red ?? identityRow(0), a.green ?? identityRow(1), a.blue ?? identityRow(2)];
  const p = rows.flatMap(r => [r.red, r.green, r.blue, r.constant].map(v => (v || 0) / 100));
  return {
    key: 'mixer', params: p,
    glsl: `vec3 adjust(vec3 c) {
  vec4 v = vec4(c, 1.0);
  return vec3(dot(v, vec4(uP[0], uP[1], uP[2], uP[3])), dot(v, vec4(uP[4], uP[5], uP[6], uP[7])), dot(v, vec4(uP[8], uP[9], uP[10], uP[11])));
}`,
    kernel: (r, g, b, o) => {
      o[0] = p[0] * r + p[1] * g + p[2] * b + p[3]; o[1] = p[4] * r + p[5] * g + p[6] * b + p[7]; o[2] = p[8] * r + p[9] * g + p[10] * b + p[11];
    },
  };
}

// ---- selective color --------------------------------------------------------------------------------------------

export const SELECTIVE_RANGES = ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas', 'whites', 'neutrals', 'blacks'] as const;
export type SelectiveRange = (typeof SELECTIVE_RANGES)[number];
/** Shifts each ink (1 - channel) by a range's percentages, weighted by how much the colour belongs to that range. */
export function selectiveColor(a: SelectiveColorAdjustment): Mix | null {
  const relative = a.mode !== 'absolute';
  // Black compounds with each ink: shift = a + k + a*k.
  const p = SELECTIVE_RANGES.flatMap(k => { const c: CMYK = a[k] ?? { c: 0, m: 0, y: 0, k: 0 }, black = (c.k || 0) / 100; return [c.c, c.m, c.y].map(v => { const x = (v || 0) / 100; return x + black + x * black; }); });
  if (p.every(v => !v)) return null;
  return {
    key: 'selective', params: [relative ? 1 : 0, ...p],
    glsl: `vec3 adjust(vec3 c) {
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b)), md = c.r + c.g + c.b - mx - mn, hi = mx - md, lo = md - mn, w[9];
  w[0] = c.r >= mx ? hi : 0.0; w[1] = c.b <= mn ? lo : 0.0; w[2] = c.g >= mx ? hi : 0.0; w[3] = c.r <= mn ? lo : 0.0; w[4] = c.b >= mx ? hi : 0.0; w[5] = c.g <= mn ? lo : 0.0;
  w[6] = max(0.0, mn * 2.0 - 1.0); w[7] = clamp(1.0 - abs(mx - 0.5) - abs(mn - 0.5), 0.0, 1.0); w[8] = max(0.0, 1.0 - mx * 2.0);
  vec3 sum = vec3(0.0), ink = 1.0 - c;
  for (int i = 0; i < 9; i++) {
    vec3 d = vec3(uP[1 + i * 3], uP[2 + i * 3], uP[3 + i * 3]);
    sum += clamp(uP[0] > 0.5 ? d * ink : d, -ink, c) * w[i];
  }
  return c - sum;
}`,
    kernel: (r, g, b, o) => {
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), md = r + g + b - mx - mn, hi = mx - md, lo = md - mn;
      o[0] = r; o[1] = g; o[2] = b;
      const add = (i: number, w: number) => {
        if (w <= 0) return;
        for (let j = 0; j < 3; j++) {
          const c = j === 0 ? r : j === 1 ? g : b, ink = 1 - c, d = p[i * 3 + j] * (relative ? ink : 1);
          o[j] -= (d < -ink ? -ink : d > c ? c : d) * w;
        }
      };
      if (hi > 0) add(r >= mx ? 0 : g >= mx ? 2 : 4, hi);
      if (lo > 0) add(b <= mn ? 1 : r <= mn ? 3 : 5, lo);
      add(6, mn * 2 - 1); add(7, 1 - Math.abs(mx - 0.5) - Math.abs(mn - 0.5)); add(8, 1 - mx * 2);
    },
  };
}

// ---- driven by luminosity: threshold, gradient map -----------------------------------------------------------------

/** 8-bit luminosity as Photoshop rounds it (14-bit weights). */
export const luma = (r: number, g: number, b: number) => (4915 * r + 9667 * g + 1802 * b + 8192) >> 14;
export const LUMA_GLSL = 'int luma(vec3 c) { return int(floor((dot(floor(c * 255.0 + 0.5), vec3(4915.0, 9667.0, 1802.0)) + 8192.0) / 16384.0)); }';
/** RGBA by luminosity. */
export function thresholdRamp(level = 128): Uint8Array {
  const t = new Uint8Array(1024).fill(255);
  for (let i = 0; i < 256; i++) if (i < level) t.fill(0, i * 4, i * 4 + 3);
  return t;
}
export function gradientMapRamp(a: GradientMapAdjustment): Uint8Array | null {
  // Noise gradients are kept in the file but not drawn.
  if (a.gradientType === 'noise' || !a.colorStops?.length) return null;
  const t = new Uint8Array(gradientRamp({ colorStops: a.colorStops }, 256, a.reverse));
  for (let i = 3; i < 1024; i += 4) t[i] = 255;
  return t;
}
