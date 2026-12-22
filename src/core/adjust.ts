import { blackWhite, channelMixer, defaultGrayRow, defaultRange, gradientMapRamp, HUE_RANGES, hueSaturation, identityRow, luma, LUMA_GLSL, type Mix, photoFilter, SELECTIVE_RANGES, selectiveColor, thresholdRamp, vibrance } from './adjust/mix';
import { brightnessTables, colorBalanceTables, curvesTables, defaultLevels, exposureTables, identityTables, invertTables, levelsTables, posterizeTables, type Tables } from './adjust/tone';
import type { Adjustment } from './model';

/** Colour adjustments: one definition, a CPU version and a GLSL version that must agree within 1/255. */
export interface GLAdjust {
  /** Program cache key: same key = same glsl. */
  key: string;
  /** Defines `vec3 adjust(vec3 c)` (0..1 sRGB-encoded). May use `uniform float uP[64]` and `uniform sampler2D uLut` (256x1 RGBA8, sampled with texelFetch); the caller declares both. */
  glsl: string;
  params?: Float32Array;
  /** 256*4 bytes. */
  lut?: Uint8Array;
}

/** Every adjustment is one of: a curve per channel, a colour looked up by luminosity, or a formula mixing channels. */
type Plan = { tables: Tables } | { ramp: Uint8Array } | { mix: Mix } | null;
function plan(a: Adjustment): Plan {
  const tone = (tables: Tables): Plan => (identityTables(tables) ? null : { tables }), mix = (m: Mix | null): Plan => m && { mix: m }, ramp = (r: Uint8Array | null): Plan => r && { ramp: r };
  switch (a.type) {
    case 'brightness/contrast': return tone(brightnessTables(a));
    case 'levels': return tone(levelsTables(a));
    case 'curves': return tone(curvesTables(a));
    case 'exposure': return tone(exposureTables(a));
    case 'color balance': return tone(colorBalanceTables(a));
    case 'posterize': return tone(posterizeTables(a.levels));
    case 'invert': return tone(invertTables());
    case 'threshold': return ramp(thresholdRamp(a.level));
    case 'gradient map': return ramp(gradientMapRamp(a));
    case 'hue/saturation': return mix(hueSaturation(a));
    case 'vibrance': return mix(vibrance(a));
    case 'black & white': return mix(blackWhite(a));
    case 'photo filter': return mix(photoFilter(a));
    case 'channel mixer': return mix(channelMixer(a));
    case 'selective color': return mix(selectiveColor(a));
    // A 3D table doesn't fit this contract's 256 entries: kept in the file, shown unchanged.
    case 'color lookup': return null;
  }
}

/** Returns a function that adjusts flat straight RGBA in place. Alpha is untouched and fully transparent pixels are skipped. */
export function adjuster(a: Adjustment): (data: Uint8ClampedArray) => void {
  const p = plan(a);
  if (!p) return () => {};
  if ('tables' in p) {
    const [r, g, b] = p.tables;
    return d => { for (let i = 0; i < d.length; i += 4) { d[i] = r[d[i]]; d[i + 1] = g[d[i + 1]]; d[i + 2] = b[d[i + 2]]; } };
  }
  if ('ramp' in p) {
    const t = p.ramp;
    return d => { for (let i = 0; i < d.length; i += 4) { if (!d[i + 3]) continue; const k = luma(d[i], d[i + 1], d[i + 2]) * 4; d[i] = t[k]; d[i + 1] = t[k + 1]; d[i + 2] = t[k + 2]; } };
  }
  const { kernel } = p.mix, o = new Float64Array(3);
  return d => {
    // Neighbouring pixels are often equal: reuse the last answer.
    let last = -1, r = 0, g = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (!d[i + 3]) continue;
      const k = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
      if (k !== last) { last = k; kernel(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, o); r = o[0] * 255; g = o[1] * 255; b = o[2] * 255; }
      d[i] = r; d[i + 1] = g; d[i + 2] = b;
    }
  };
}

const LUT_GLSL = `vec3 adjust(vec3 c) {
  ivec3 i = ivec3(clamp(c, 0.0, 1.0) * 255.0 + 0.5);
  return vec3(texelFetch(uLut, ivec2(i.r, 0), 0).r, texelFetch(uLut, ivec2(i.g, 0), 0).g, texelFetch(uLut, ivec2(i.b, 0), 0).b);
}`;
const RAMP_GLSL = `${LUMA_GLSL}
vec3 adjust(vec3 c) { return texelFetch(uLut, ivec2(clamp(luma(c), 0, 255), 0), 0).rgb; }`;
/** null = this adjustment does nothing. */
export function adjustGL(a: Adjustment): GLAdjust | null {
  const p = plan(a);
  if (!p) return null;
  if ('ramp' in p) return { key: 'ramp', glsl: RAMP_GLSL, lut: p.ramp };
  if ('mix' in p) return { key: p.mix.key, glsl: p.mix.glsl, params: Float32Array.from(p.mix.params) };
  const lut = new Uint8Array(1024);
  for (let i = 0; i < 256; i++) { for (let c = 0; c < 3; c++) lut[i * 4 + c] = p.tables[c][i]; lut[i * 4 + 3] = 255; }
  return { key: 'lut', glsl: LUT_GLSL, lut };
}

/** A fresh adjustment with Photoshop's starting values. All fields are filled in, so editors and the PSD writer never meet a hole. */
export function defaultAdjustment<T extends Adjustment['type']>(type: T): Extract<Adjustment, { type: T }> {
  const zero = () => ({ cyanRed: 0, magentaGreen: 0, yellowBlue: 0 });
  const make = (): Adjustment => {
    switch (type as Adjustment['type']) {
      case 'brightness/contrast': return { type: 'brightness/contrast', brightness: 0, contrast: 0, meanValue: 127, useLegacy: false, labColorOnly: false };
      case 'levels': return { type: 'levels', channels: [0, 1, 2, 3].map(defaultLevels) };
      case 'curves': return { type: 'curves', channels: [0, 1, 2, 3].map(() => [{ input: 0, output: 0 }, { input: 255, output: 255 }]) };
      case 'exposure': return { type: 'exposure', exposure: 0, offset: 0, gamma: 1 };
      case 'vibrance': return { type: 'vibrance', vibrance: 0, saturation: 0 };
      case 'hue/saturation': return {
        type: 'hue/saturation', colorize: false, colorization: { hue: 0, saturation: 25, lightness: 0 }, master: { hue: 0, saturation: 0, lightness: 0 },
        ...Object.fromEntries(HUE_RANGES.map((k, i) => [k, defaultRange(i)])),
      };
      case 'color balance': return { type: 'color balance', shadows: zero(), midtones: zero(), highlights: zero(), preserveLuminosity: true };
      case 'black & white': return { type: 'black & white', reds: 40, yellows: 60, greens: 40, cyans: 60, blues: 20, magentas: 80, useTint: false, tintColor: { r: 225, g: 211, b: 179 } };
      case 'photo filter': return { type: 'photo filter', color: { r: 236, g: 138, b: 0 }, density: 25, preserveLuminosity: true };
      case 'channel mixer': return { type: 'channel mixer', monochrome: false, red: identityRow(0), green: identityRow(1), blue: identityRow(2), gray: defaultGrayRow() };
      case 'color lookup': return { type: 'color lookup' };
      case 'invert': return { type: 'invert' };
      case 'posterize': return { type: 'posterize', levels: 4 };
      case 'threshold': return { type: 'threshold', level: 128 };
      case 'gradient map': return {
        type: 'gradient map', gradientType: 'solid', name: 'Black, White', reverse: false, dither: false, smoothness: 1,
        colorStops: [{ color: { r: 0, g: 0, b: 0 }, location: 0, midpoint: 0.5 }, { color: { r: 255, g: 255, b: 255 }, location: 1, midpoint: 0.5 }],
        opacityStops: [{ opacity: 1, location: 0, midpoint: 0.5 }, { opacity: 1, location: 1, midpoint: 0.5 }],
      };
      case 'selective color': return { type: 'selective color', mode: 'relative', ...Object.fromEntries(SELECTIVE_RANGES.map(k => [k, { c: 0, m: 0, y: 0, k: 0 }])) };
    }
  };
  return make() as Extract<Adjustment, { type: T }>;
}
