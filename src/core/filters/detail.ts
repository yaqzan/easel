import { inflate, type Rect } from '../geom';
import { softened } from './blur';
import { hash, spread } from './kernels';
import { load, pack, type Env, type Out, type Planes, type Src, type Values } from './work';

/** Sharpening, noise and rank filters. Colour is judged straight; alpha stays unless noted. */
export const at = (p: Planes, x: number, y: number) => (y - p.r.y) * p.r.w + x - p.r.x;

export function sharpen(s: Src, out: Rect): Out {
  const p = load(s, inflate(out, 1), false), { w } = p.r, res = load(s, out, false);
  p.c.forEach((c, k) => {
    for (let y = 0, o = 0; y < out.h; y++) for (let x = 0; x < out.w; x++, o++) {
      const i = (y + 1) * w + x + 1, v = c[i];
      let sum = 0, tot = 0;
      for (const j of [i - w - 1, i - w, i - w + 1, i - 1, i + 1, i + w - 1, i + w, i + w + 1]) { const a = p.a ? p.a[j] : 255; sum += c[j] * a; tot += a; }
      res.c[k][o] = tot ? v + (v - sum / tot) : v;
    }
  });
  return pack(res, out, false);
}
export function unsharp(s: Src, out: Rect, p: Values): Out {
  const k = (p.amount as number) / 100, t = p.threshold as number, soft = softened(s, out, p.radius as number), res = load(s, out, false);
  res.c.forEach((c, n) => {
    const b = soft.c[n];
    for (let y = 0, o = 0; y < out.h; y++) for (let x = 0, i = at(soft, out.x, out.y + y); x < out.w; x++, i++, o++) { const d = c[o] - b[i]; if (Math.abs(d) >= t) c[o] += d * k; }
  });
  return pack(res, out, false);
}
export function highPass(s: Src, out: Rect, p: Values): Out {
  const soft = softened(s, out, p.radius as number), res = load(s, out, false);
  res.c.forEach((c, n) => { for (let y = 0, o = 0; y < out.h; y++) for (let x = 0, i = at(soft, out.x, out.y + y); x < out.w; x++, i++, o++) c[o] += 128 - soft.c[n][i]; });
  return pack(res, out, false);
}
export function noise(s: Src, out: Rect, p: Values, e: Env): Out {
  const res = load(s, out, false), k = (p.amount as number) * 1.275, gaussian = p.dist === 'gaussian';
  const one = (x: number, y: number, c: number) => {
    const u = hash(x, y, e.seed + c);
    return k * (gaussian ? Math.sqrt(-2 * Math.log(1 - u)) * Math.cos(2 * Math.PI * hash(x, y, e.seed + c + 8)) : 2 * u - 1);
  };
  for (let y = 0, o = 0; y < out.h; y++) for (let x = 0; x < out.w; x++, o++) {
    if (p.mono) { const v = one(out.x + x, out.y + y, 0); for (const c of res.c) c[o] += v; }
    else for (let c = 0; c < res.c.length; c++) res.c[c][o] += one(out.x + x, out.y + y, c);
  }
  return pack(res, out, false);
}

/**
 * Median in constant time per pixel whatever the radius (Perreault & Hebert): one histogram per column,
 * a coarse 16-bin one to find the right group, fine bins brought up to date only for the group needed.
 * `skip` leaves out transparent pixels.
 */
function median(c: Float32Array, w: number, h: number, r: number, skip: Float32Array | null): Float32Array {
  const out = new Float32Array(c.length), v = Uint8ClampedArray.from(c), coarse = new Uint16Array(w * 16), fine = new Uint16Array(w * 256), count = new Int32Array(w);
  const put = (x: number, i: number, d: number) => { if (skip && !skip[i]) return; const k = v[i]; coarse[x * 16 + (k >> 4)] += d; fine[x * 256 + k] += d; count[x] += d; };
  for (let y = 0; y < 2 * r; y++) for (let x = 0; x < w; x++) put(x, y * w + x, 1);
  const C = new Int32Array(16), F = new Int32Array(256), seen = new Int32Array(16);
  for (let y = r; y < h - r; y++) {
    for (let x = 0, i = (y + r) * w; x < w; x++) put(x, i + x, 1);
    C.fill(0); F.fill(0); seen.fill(-1);
    let n = 0;
    for (let x = 0; x < 2 * r; x++) { for (let b = 0; b < 16; b++) C[b] += coarse[x * 16 + b]; n += count[x]; }
    for (let x = r; x < w - r; x++) {
      const add = (x + r) * 16;
      for (let b = 0; b < 16; b++) C[b] += coarse[add + b];
      n += count[x + r];
      if (n) {
        const half = n >> 1;
        let b = 0, sum = 0;
        while (sum + C[b] <= half) sum += C[b++];
        // Columns whose fine bins of group b are counted: seen[b]-2r .. seen[b]. Slide, or start over if too far behind.
        const g = b * 16, to = x + r;
        let from = seen[b];
        if (from < 0 || to - from > r) { for (let k = g; k < g + 16; k++) F[k] = 0; for (let q = x - r; q <= to; q++) for (let k = 0, o = q * 256 + g; k < 16; k++) F[g + k] += fine[o + k]; }
        else while (from < to) { from++; for (let k = 0, o = from * 256 + g, z = (from - 2 * r - 1) * 256 + g; k < 16; k++) F[g + k] += fine[o + k] - fine[z + k]; }
        seen[b] = to;
        let k = g;
        while (sum + F[k] <= half) sum += F[k++];
        out[y * w + x] = k;
      }
      const sub = (x - r) * 16;
      for (let q = 0; q < 16; q++) C[q] -= coarse[sub + q];
      n -= count[x - r];
    }
    for (let x = 0, i = (y - r) * w; x < w; x++) put(x, i + x, -1);
  }
  return out;
}
export function medianFilter(s: Src, out: Rect, p: Values): Out {
  const r = p.radius as number, m = load(s, inflate(out, r), false), { w, h } = m.r;
  return pack({ r: m.r, c: m.c.map(c => median(c, w, h, r, m.a)), a: m.a && median(m.a, w, h, r, null) }, out, false);
}
export function dust(s: Src, out: Rect, p: Values): Out {
  const r = p.radius as number, t = p.threshold as number, m = load(s, inflate(out, r), false), { w, h } = m.r, res = load(s, out, false);
  const med = m.c.map(c => median(c, w, h, r, m.a));
  for (let y = 0, o = 0; y < out.h; y++) for (let x = 0, i = (y + r) * w + r; x < out.w; x++, i++, o++)
    if (res.c.some((c, k) => Math.abs(c[o] - med[k][i]) > t)) res.c.forEach((c, k) => { c[o] = med[k][i]; });
  return pack(res, out, false);
}
export const rank = (max: boolean) => (s: Src, out: Rect, p: Values): Out => {
  const r = Math.max(1, Math.round(p.radius as number)), m = load(s, inflate(out, r), false), { w, h } = m.r, round = p.shape === 'round';
  // Transparent pixels must never win the colour contest.
  if (m.a && !max) for (let i = 0; i < m.a.length; i++) if (!m.a[i]) for (const c of m.c) c[i] = 255;
  for (const c of m.a ? [...m.c, m.a] : m.c) spread(c, w, h, r, max, round);
  return pack(m, out, false);
};
