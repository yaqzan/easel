import { inflate, type Rect } from '../geom';
import type { RGB } from '../model';
import { enlarge } from './kernels';

/** Pixels handed to a filter: straight RGBA (ch 4) or coverage (ch 1). Outside r is transparent, or repeats an edge. */
export interface Src { ch: 1 | 4; r: Rect; data: Uint8ClampedArray; /** Repeat the left, top, right, bottom edge. */ rep: readonly [boolean, boolean, boolean, boolean] }
export interface Env {
  /** What "the whole image" means for distortions: the selection's box, else the canvas. */
  frame: Rect;
  fg: RGB; bg: RGB; seed: number;
  /** Selection coverage over src.r, for filters that measure the selected area. */
  sel?: Uint8ClampedArray;
}
export type Values = Record<string, number | string | boolean>;
export type Out = Uint8ClampedArray<ArrayBuffer>;

/** Colour planes (3, or 1 for masks) and alpha, 0..255. a = null means opaque everywhere. */
export interface Planes { r: Rect; c: Float32Array[]; a: Float32Array | null }

/** For each column/row of r: the source index, or -1 where the source is transparent. */
function index(from: number, n: number, s0: number, sn: number, lo: boolean, hi: boolean): Int32Array {
  const out = new Int32Array(n);
  for (let i = 0; i < n; i++) { const p = from + i - s0; out[i] = p < 0 ? (lo ? 0 : -1) : p >= sn ? (hi ? sn - 1 : -1) : p; }
  return out;
}
/** Read region r. premul multiplies colour by alpha, which is what every averaging filter needs. */
export function load(s: Src, r: Rect, premul: boolean): Planes {
  const n = r.w * r.h, xi = index(r.x, r.w, s.r.x, s.r.w, s.rep[0], s.rep[2]), yi = index(r.y, r.h, s.r.y, s.r.h, s.rep[1], s.rep[3]);
  if (s.ch === 1) {
    const c = new Float32Array(n);
    for (let y = 0, o = 0; y < r.h; y++) for (let x = 0, row = yi[y] * s.r.w; x < r.w; x++) c[o++] = s.data[row + xi[x]];
    return { r, c: [c], a: null };
  }
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n), A = new Float32Array(n), d = s.data;
  let opaque = true;
  for (let y = 0; y < r.h; y++) {
    if (yi[y] < 0) { opaque = false; continue; }
    for (let x = 0, o = y * r.w, row = yi[y] * s.r.w; x < r.w; x++, o++) {
      if (xi[x] < 0) { opaque = false; continue; }
      const i = (row + xi[x]) * 4, a = d[i + 3];
      if (a === 255) { R[o] = d[i]; G[o] = d[i + 1]; B[o] = d[i + 2]; A[o] = 255; continue; }
      opaque = false;
      if (!a) continue;
      const k = premul ? a / 255 : 1;
      R[o] = d[i] * k; G[o] = d[i + 1] * k; B[o] = d[i + 2] * k; A[o] = a;
    }
  }
  return { r, c: [R, G, B], a: opaque ? null : A };
}
/** Flat pixels of `out` from planes that cover it. */
export function pack(p: Planes, out: Rect, premul: boolean): Out {
  const ch = p.c.length === 1 ? 1 : 4, d = new Uint8ClampedArray(out.w * out.h * ch), { w } = p.r, [R, G, B] = p.c, A = p.a;
  for (let y = 0, o = 0; y < out.h; y++) for (let x = 0, i = (out.y + y - p.r.y) * w + out.x - p.r.x; x < out.w; x++, i++, o += ch) {
    if (ch === 1) { d[o] = R[i]; continue; }
    const a = A ? A[i] : 255;
    if (a < 0.5) continue;
    const k = premul ? 255 / a : 1;
    d[o] = R[i] * k; d[o + 1] = G[i] * k; d[o + 2] = B[i] * k; d[o + 3] = a;
  }
  return d;
}
/** Run fn over every plane of a premultiplied read with `m` pixels of context. */
export function mapPlanes(s: Src, out: Rect, m: number, fn: (p: Float32Array, w: number, h: number) => Float32Array): Planes {
  const p = load(s, inflate(out, m), true), { w, h } = p.r;
  return { r: p.r, c: p.c.map(c => fn(c, w, h)), a: p.a && fn(p.a, w, h) };
}

const small = new WeakMap<Src, Map<number, { w: number; h: number; planes: Float32Array[] }>>();
/** The source shrunk k times (premultiplied averages), kept with it: wide blurs of any part start from here. */
function reduced(s: Src, k: number) {
  let m = small.get(s);
  if (!m) small.set(s, (m = new Map()));
  let q = m.get(k);
  if (q) return q;
  m.clear();
  const { ch, data: d } = s, W = s.r.w, H = s.r.h, w = Math.ceil(W / k), h = Math.ceil(H / k), planes = Array.from({ length: ch }, () => new Float32Array(w * h));
  for (let y = 0, i = 0; y < H; y++) for (let x = 0, row = ((y / k) | 0) * w; x < W; x++, i += ch) {
    const o = row + ((x / k) | 0);
    if (ch === 1) { planes[0][o] += d[i]; continue; }
    const a = d[i + 3];
    if (a) { const t = a / 255; planes[0][o] += d[i] * t; planes[1][o] += d[i + 1] * t; planes[2][o] += d[i + 2] * t; planes[3][o] += a; }
  }
  // A cell hanging over the last edge is part transparent there, unless that edge repeats.
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const n = (s.rep[2] ? Math.min(k, W - x * k) : k) * (s.rep[3] ? Math.min(k, H - y * k) : k);
    for (const p of planes) p[y * w + x] /= n;
  }
  m.set(k, (q = { w, h, planes }));
  return q;
}
/** A wide blur of region `out`, computed at 1/k size. fn blurs one small plane; m = its reach in full-size pixels. */
export function mapReduced(s: Src, out: Rect, k: number, m: number, fn: (p: Float32Array, w: number, h: number) => Float32Array): Planes {
  const q = reduced(s, k), x0 = Math.floor((out.x - m - s.r.x) / k) - 1, y0 = Math.floor((out.y - m - s.r.y) / k) - 1, w = Math.ceil((out.x + out.w + m - s.r.x) / k) + 1 - x0, h = Math.ceil((out.y + out.h + m - s.r.y) / k) + 1 - y0;
  const xi = index(x0, w, 0, q.w, s.rep[0], s.rep[2]), yi = index(y0, h, 0, q.h, s.rep[1], s.rep[3]);
  const planes = q.planes.map(p => {
    const c = new Float32Array(w * h);
    for (let y = 0; y < h; y++) if (yi[y] >= 0) for (let x = 0, o = y * w; x < w; x++, o++) if (xi[x] >= 0) c[o] = p[yi[y] * q.w + xi[x]];
    return enlarge(fn(c, w, h), w, h, k, out.w, out.h, out.x - s.r.x - x0 * k, out.y - s.r.y - y0 * k);
  });
  return { r: out, c: planes.slice(0, s.ch === 1 ? 1 : 3), a: s.ch === 1 ? null : planes[3] };
}
/** Turn premultiplied planes straight, in place. */
export function straighten(p: Planes): Planes {
  if (p.a) for (let i = 0; i < p.a.length; i++) { const k = p.a[i] > 0.01 ? 255 / p.a[i] : 0; for (const c of p.c) c[i] *= k; }
  return p;
}

/** Remap: `at` writes the source position (document coordinates, pixel centres at .5) of an output pixel into q. Bilinear. */
export function warp(s: Src, out: Rect, at: (x: number, y: number, q: Float64Array) => void): Out {
  const { ch, data: d } = s, { w, h } = s.r, o = new Uint8ClampedArray(out.w * out.h * ch), q = new Float64Array(2), [rl, rt, rr, rb] = s.rep;
  for (let y = 0, j = 0; y < out.h; y++) for (let x = 0; x < out.w; x++, j += ch) {
    at(out.x + x + 0.5, out.y + y + 0.5, q);
    const u = q[0] - s.r.x - 0.5, v = q[1] - s.r.y - 0.5;
    const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
    let r = 0, g = 0, b = 0, a = 0;
    for (let k = 0; k < 4; k++) {
      let xx = x0 + (k & 1), yy = y0 + (k >> 1);
      const t = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy);
      if (!t) continue;
      if (xx < 0) { if (!rl) continue; xx = 0; } else if (xx >= w) { if (!rr) continue; xx = w - 1; }
      if (yy < 0) { if (!rt) continue; yy = 0; } else if (yy >= h) { if (!rb) continue; yy = h - 1; }
      const i = (yy * w + xx) * ch;
      if (ch === 1) { r += d[i] * t; continue; }
      const m = d[i + 3] * t;
      r += d[i] * m; g += d[i + 1] * m; b += d[i + 2] * m; a += m;
    }
    if (ch === 1) o[j] = r;
    else if (a > 0) { o[j] = r / a; o[j + 1] = g / a; o[j + 2] = b / a; o[j + 3] = a; }
  }
  return o;
}
