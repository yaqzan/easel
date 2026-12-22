import type { BrightnessAdjustment, ColorBalanceAdjustment, ColorBalanceValues, CurvesAdjustment, ExposureAdjustment, LevelsAdjustment, LevelsAdjustmentChannel } from 'ag-psd';
import { clamp } from '../geom';

/**
 * Tone adjustments: everything that is one curve per channel. Each builder returns 256-entry tables.
 * The shapes (Levels gamma toe, modern Brightness knee, Color Balance as levels, Exposure toe) are adapted
 * from PhotoCraft (MIT, see public/licenses.txt), which fitted them to Photoshop's measured output.
 */
export type Table = Uint8Array;
export type Tables = readonly [Table, Table, Table];
export interface CurvePoint { input: number; output: number }

/** Table from a function on 0..1. */
export function table(f: (v: number) => number): Table {
  const t = new Uint8Array(256);
  for (let i = 0; i < 256; i++) t[i] = Math.floor(clamp(f(i / 255), 0, 1) * 255 + 0.5);
  return t;
}
const chain = (first: Table, then: Table): Table => first.map(v => then[v]);
const isIdentity = (t: Table) => t.every((v, i) => v === i);
export const identityTables = (t: Tables) => t.every(isIdentity);

// ---- brightness / contrast ----------------------------------------------------------------------

/** Cubic Hermite from (0, y0) to (h, y1) with slopes m0, m1; t is 0..1 along it. */
const hermite = (t: number, h: number, y0: number, m0: number, y1: number, m1: number) => {
  const t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * h * m0 + (3 * t2 - 2 * t3) * y1 + (t3 - t2) * h * m1;
};
const KNEE = 126 / 255, EASE_FROM = 109.5;
/** Raised brightness b (0..150): a straight line up to a knee, then a roll-off that keeps white white. */
function raised(b: number): (x: number) => number {
  const s = 1.375 ** (b / 50), e = 1 / (1 + 0.084 * b), x0 = Math.min(1, KNEE / s), h = Math.max(1e-6, 1 - x0), secant = (1 - KNEE) / h;
  const smooth = (s / secant) ** 2 + (e / secant) ** 2 <= 9, k = clamp((b - EASE_FROM) / (150 - EASE_FROM), 0, 1);
  return x => {
    const t = (x - x0) / h;
    const y = x <= x0 ? s * x : clamp(smooth ? hermite(t, h, KNEE, s, 1, e) : 1 - (1 - KNEE) * (1 - t) ** (s / secant), 0, 1);
    if (!k) return y;
    const top = at150(x), held = Math.min(y, top);
    return held + k * (top - held);
  };
}
function at150(x: number): number {
  const S = 2.585, C = 0.131, D = 0.4 / 255, x1 = 52 / 255, x2 = 168 / 255, tail = (v: number) => 1 - D * (Math.exp((1 - v) / C) - 1);
  return x <= x1 ? S * x : x >= x2 ? tail(x) : hermite((x - x1) / (x2 - x1), x2 - x1, S * x1, S, tail(x2), (D / C) * Math.exp((1 - x2) / C));
}
/** Lowering brightness is the inverse of raising it. */
function inverse(f: (x: number) => number): (y: number) => number {
  return y => {
    if (y <= 0 || y >= 1) return y;
    let lo = 0, hi = 1;
    for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (f(m) < y) lo = m; else hi = m; }
    return (lo + hi) / 2;
  };
}
/** S-curve through black, middle and white. */
const contrastCurve = (c: number) => (v: number) => {
  const k = c / 128, half = (t: number) => hermite(t, 0.5, 0, 1 - k, 0.5, 1 + k);
  return v <= 0.5 ? half(v * 2) : 1 - half((1 - v) * 2);
};
export function brightnessTables(a: BrightnessAdjustment): Tables {
  const b = a.brightness ?? 0, c = a.contrast ?? 0;
  let t: Table;
  if (a.useLegacy) {
    const mid = a.meanValue ?? 127, cut = Math.trunc((Math.min(100, Math.abs(c)) * 255) / 100), away = (v: number) => Math.sign(v) * Math.floor(Math.abs(v) + 0.5);
    t = new Uint8Array(256).map((_, i) => clamp(
      c >= 100 ? (i + b >= mid ? 255 : 0) : c >= 0 ? mid + away(((i + b - mid) * 255) / (255 - cut)) : mid + away(((i - mid) * (255 - cut)) / 255) + b, 0, 255));
  } else {
    const bright = b > 0 ? raised(Math.min(150, b)) : b < 0 ? inverse(raised(Math.min(150, -b))) : (v: number) => v, con = c ? contrastCurve(clamp(c, -100, 100)) : (v: number) => v;
    t = table(v => con(clamp(bright(v), 0, 1)));
  }
  return [t, t, t];
}

// ---- levels ---------------------------------------------------------------------------------------

export const defaultLevels = (): LevelsAdjustmentChannel => ({ shadowInput: 0, highlightInput: 255, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1 });
/** u^(1/g), except that brightening gammas leave black along a finite slope of 2^g. */
export function levelsGamma(u: number, g: number): number {
  const c = 1 / g;
  if (g <= 1) return u ** c;
  const a = 2 ** g, q = 2.2, u1 = ((1 - c / q) / (a * (1 - 1 / q))) ** (1 / (1 - c));
  if (u >= u1 || u1 <= 0) return u ** c;
  const b = (a * u1 - u1 ** c) / u1 ** q;
  return Number.isFinite(b) ? a * u - b * u ** q : u ** c;
}
/** Works on whole levels: input stretch, gamma and output range each round. */
export function levelsTable(c: LevelsAdjustmentChannel): Table {
  const { shadowInput: lo, highlightInput: hi, shadowOutput: o0, highlightOutput: o1 } = c, g = clamp(c.midtoneInput || 1, 0.01, 9.99), up = (v: number) => Math.floor(v + 0.5 + 1e-6);
  return new Uint8Array(256).map((_, i) => {
    const u = hi > lo ? up(clamp((i - lo) / (hi - lo), 0, 1) * 255) : i > lo ? 255 : 0;
    return up(o0 + (up(levelsGamma(u / 255, g) * 255) / 255) * (o1 - o0));
  });
}
export function levelsTables(a: LevelsAdjustment): Tables {
  const ch = a.channels ?? [], t = [0, 1, 2, 3].map(i => levelsTable(ch[i] ?? defaultLevels()));
  return [chain(t[1], t[0]), chain(t[2], t[0]), chain(t[3], t[0])];
}

// ---- curves ---------------------------------------------------------------------------------------

/** Natural cubic spline through the points at 0..255, flat outside the end points. Unrounded. */
export function curveValues(points: readonly CurvePoint[]): Float64Array {
  const p = [...points].sort((a, b) => a.input - b.input).filter((q, i, all) => !i || q.input > all[i - 1].input), n = p.length, out = new Float64Array(256);
  if (n < 2) return out.map((_, i) => (n ? p[0].output : i));
  const m = new Float64Array(n), c = new Float64Array(n), d = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) {
    const h0 = p[i].input - p[i - 1].input, h1 = p[i + 1].input - p[i].input, w = 2 * (h0 + h1) - h0 * c[i - 1];
    c[i] = h1 / w;
    d[i] = (6 * ((p[i + 1].output - p[i].output) / h1 - (p[i].output - p[i - 1].output) / h0) - h0 * d[i - 1]) / w;
  }
  for (let i = n - 2; i > 0; i--) m[i] = d[i] - c[i] * m[i + 1];
  for (let x = 0, k = 0; x < 256; x++) {
    if (x <= p[0].input) { out[x] = p[0].output; continue; }
    if (x >= p[n - 1].input) { out[x] = p[n - 1].output; continue; }
    while (p[k + 1].input < x) k++;
    const h = p[k + 1].input - p[k].input, a = (p[k + 1].input - x) / h, b = 1 - a;
    out[x] = clamp(a * p[k].output + b * p[k + 1].output + (((a ** 3 - a) * m[k] + (b ** 3 - b) * m[k + 1]) * h * h) / 6, 0, 255);
  }
  return out;
}
export function curvesTables(a: CurvesAdjustment): Tables {
  const t = [0, 1, 2, 3].map(i => {
    // `values` are pencil-drawn maps: one output per input, no points.
    const v = a.values ? a.values[i] : curveValues(a.channels?.[i] ?? []);
    return new Uint8Array(256).map((_, x) => clamp(Math.floor((v?.[x] ?? x) + 0.5), 0, 255));
  });
  return [chain(t[1], t[0]), chain(t[2], t[0]), chain(t[3], t[0])];
}

// ---- exposure, color balance, posterize -------------------------------------------------------------

export function exposureTables(a: ExposureAdjustment): Tables {
  const m = 2 ** (a.exposure ?? 0), off = a.offset ?? 0, g = Math.max(0.01, a.gamma ?? 1);
  const t = table(m === 1 && !off && g === 1 ? v => v : v => {
    const lin = Math.max(0, v ** 2.2 * m + off) ** (1 / g);
    return lin < 2.44e-4 ? lin * 93.4 : lin ** (1 / 2.2);
  });
  return [t, t, t];
}

const NONE: ColorBalanceValues = { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 };
/** The three tones fold into one Levels per channel: shadows move the black point, highlights the white point, midtones the gamma. */
export function colorBalanceTables(a: ColorBalanceAdjustment): Tables {
  const triple = (v = NONE) => [v.cyanRed, v.magentaGreen, v.yellowBlue], s = triple(a.shadows), m = triple(a.midtones), h = triple(a.highlights);
  const one = (i: number): Table => {
    const keep = a.preserveLuminosity;
    const lo = (keep ? Math.max(...s) - s[i] : Math.max(0, -s[i])) / 255, hi = 1 - (keep ? h[i] - Math.min(...h) : Math.max(0, h[i])) / 255;
    const g = 2 ** ((keep ? m[i] - (Math.max(...m) + Math.min(...m)) / 2 : m[i] + (s[i] + h[i]) / 2) / 100), e = 1 / g;
    const s0 = 2 ** g, u0 = g > 1 ? Math.min(1, 2 * s0 ** (1 / (e - 1))) : 0;
    return table(v => {
      if (v >= hi) return 1;
      if (v <= lo) return 0;
      const u = (v - lo) / (hi - lo);
      return u < u0 ? hermite(u / u0, u0, 0, s0, u0 ** e, e * u0 ** (e - 1)) : u ** e;
    });
  };
  return [one(0), one(1), one(2)];
}
export function posterizeTables(levels = 4): Tables {
  const n = clamp(Math.round(levels), 2, 255), t = new Uint8Array(256).map((_, i) => Math.floor((Math.floor((i * n) / 256) * 255) / (n - 1)));
  return [t, t, t];
}
export const invertTables = (): Tables => { const t = new Uint8Array(256).map((_, i) => 255 - i); return [t, t, t]; };
