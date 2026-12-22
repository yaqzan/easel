import { inflate, type Rect } from '../geom';
import { at } from './detail';
import { boxes, gauss, hash } from './kernels';
import { load, pack, type Env, type Out, type Src, type Values } from './work';

export function clouds(s: Src, out: Rect, _p: Values, e: Env): Out {
  const n = out.w * out.h, sum = new Float32Array(n), f = e.frame, ease = (t: number) => t * t * (3 - 2 * t);
  let amp = 0.5, total = 0;
  for (let o = 0, size = 256; size >= 2; o++, size /= 2, amp /= 2) {
    total += amp;
    const x0 = Math.floor((out.x - f.x) / size), nx = Math.floor((out.x + out.w - f.x) / size) - x0 + 2, top = new Float32Array(nx), bot = new Float32Array(nx);
    for (let y = 0, i = 0; y < out.h; y++) {
      const v = (out.y + y - f.y) / size, y0 = Math.floor(v), fy = ease(v - y0);
      if (!y || !(v - y0)) for (let k = 0; k < nx; k++) { top[k] = hash(x0 + k, y0, e.seed + o); bot[k] = hash(x0 + k, y0 + 1, e.seed + o); }
      for (let x = 0; x < out.w; x++, i++) {
        const u = (out.x + x - f.x) / size, xi = Math.floor(u), fx = ease(u - xi), k = xi - x0;
        const a = top[k] + (top[k + 1] - top[k]) * fx, b = bot[k] + (bot[k + 1] - bot[k]) * fx;
        sum[i] += amp * (a + (b - a) * fy);
      }
    }
  }
  const { ch } = s, d = new Uint8ClampedArray(n * ch), lum = (c: Env['fg']) => 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
  const from = ch === 1 ? [lum(e.bg)] : [e.bg.r, e.bg.g, e.bg.b], to = ch === 1 ? [lum(e.fg)] : [e.fg.r, e.fg.g, e.fg.b];
  for (let i = 0; i < n; i++) {
    // Summed octaves bunch up around the middle; stretch them so both colours really show.
    const t = Math.min(1, Math.max(0, (sum[i] / total - 0.5) * 1.8 + 0.5));
    for (let c = 0; c < from.length; c++) d[i * ch + c] = from[c] + (to[c] - from[c]) * t;
    if (ch === 4) d[i * 4 + 3] = 255;
  }
  return d;
}
/** Darken (or lighten) towards the corners. Roundness goes from the frame's own shape (-100, boxy) to a circle (+100). */
export function vignette(s: Src, out: Rect, p: Values, { frame: f }: Env): Out {
  const res = load(s, out, false), amount = (p.amount as number) / 100, round = (p.roundness as number) / 100, cx = f.x + f.w / 2, cy = f.y + f.h / 2;
  const small = Math.min(f.w, f.h) / 2, k = Math.max(0, round), hw = (f.w / 2) * (1 - k) + small * k, hh = (f.h / 2) * (1 - k) + small * k, pow = 2 + 6 * Math.max(0, -round);
  const start = 0.2 + (p.midpoint as number) / 100 * 1.1, width = 0.02 + (p.feather as number) / 100 * 1.2, lo = start - width / 2;
  for (let y = 0, o = 0; y < out.h; y++) {
    const v = Math.abs(out.y + y + 0.5 - cy) / hh;
    for (let x = 0; x < out.w; x++, o++) {
      const u = Math.abs(out.x + x + 0.5 - cx) / hw, r = pow === 2 ? Math.sqrt(u * u + v * v) : (u ** pow + v ** pow) ** (1 / pow), q = Math.min(1, Math.max(0, (r - lo) / width)), t = q * q * (3 - 2 * q) * Math.abs(amount);
      for (const c of res.c) c[o] = amount < 0 ? c[o] * (1 - t) : c[o] + (255 - c[o]) * t;
    }
  }
  return pack(res, out, false);
}
/** Grey relief: each channel minus a shifted copy of itself. */
export function emboss(s: Src, out: Rect, p: Values): Out {
  const h = p.height as number, k = (p.amount as number) / 100, t = ((p.angle as number) * Math.PI) / 180, m = Math.ceil(h / 2) + 2;
  const src = load(s, inflate(out, m), false), { w } = src.r, res = load(s, out, false), dx = (Math.cos(t) * h) / 2, dy = (-Math.sin(t) * h) / 2;
  const x0 = Math.floor(dx), y0 = Math.floor(dy), fx = dx - x0, fy = dy - y0, x1 = Math.floor(-dx), y1 = Math.floor(-dy), gx = -dx - x1, gy = -dy - y1;
  // Outside the layer there is no colour to compare with, so use the pixel itself (flat grey).
  const tap = (c: Float32Array, i: number, q: number) => (src.a && !src.a[q] ? c[i] : c[q]);
  const mix = (c: Float32Array, i: number, d: number, a: number, b: number) => (tap(c, i, i + d) * (1 - a) + tap(c, i, i + d + 1) * a) * (1 - b) + (tap(c, i, i + d + w) * (1 - a) + tap(c, i, i + d + w + 1) * a) * b;
  res.c.forEach((c, n) => {
    const q = src.c[n];
    for (let y = 0, o = 0; y < out.h; y++) for (let x = 0, i = at(src, out.x, out.y + y); x < out.w; x++, i++, o++)
      c[o] = 128 + k * (mix(q, i, y1 * w + x1, gx, gy) - mix(q, i, y0 * w + x0, fx, fy));
  });
  return pack(res, out, false);
}
export function findEdges(s: Src, out: Rect): Out {
  const src = load(s, inflate(out, 1), false), { w } = src.r, res = load(s, out, false);
  res.c.forEach((c, n) => {
    const q = src.c[n], t = (i: number, j: number) => (src.a && !src.a[j] ? q[i] : q[j]);
    for (let y = 0, o = 0; y < out.h; y++) for (let x = 0, i = at(src, out.x, out.y + y); x < out.w; x++, i++, o++) {
      const a = t(i, i - w - 1), b = t(i, i - w), d = t(i, i - w + 1), e = t(i, i - 1), f = t(i, i + 1), g = t(i, i + w - 1), h = t(i, i + w), k = t(i, i + w + 1);
      const gx = d + 2 * f + k - a - 2 * e - g, gy = g + 2 * h + k - a - 2 * b - d;
      c[o] = 255 - Math.sqrt(gx * gx + gy * gy);
    }
  });
  return pack(res, out, false);
}

export const oilReach = (p: Values) => Math.ceil((p.stylization as number) * 3) + 2 * oilRadius(p) + 26;
const oilRadius = (p: Values) => 1 + Math.round((p.cleanliness as number) * 0.7);
/**
 * Paint strokes: flatten detail into patches (Kuwahara: each pixel takes the calmest of four
 * neighbouring squares), smear along the direction the picture flows in, then light the bristles.
 */
export function oil(s: Src, out: Rect, p: Values): Out {
  const m = oilReach(p), src = load(s, inflate(out, m), true), { w, h } = src.r, n = w * h, r = oilRadius(p), mono = src.c.length === 1;
  const lum = mono ? src.c[0].slice() : new Float32Array(n);
  if (!mono) for (let i = 0; i < n; i++) lum[i] = 0.3 * src.c[0][i] + 0.59 * src.c[1][i] + 0.11 * src.c[2][i];
  const W = w + 1, table = (v: (i: number) => number) => { const t = new Float64Array(W * (h + 1)); for (let y = 0; y < h; y++) for (let x = 0, a = 0; x < w; x++) { a += v(y * w + x); t[(y + 1) * W + x + 1] = t[y * W + x + 1] + a; } return t; };
  const sum = table(i => lum[i]), sq = table(i => lum[i] * lum[i]), planes = src.a ? [...src.c, src.a] : src.c, tabs = planes.map(c => table(i => c[i]));
  const flat = planes.map(() => new Float32Array(n)), area = (r + 1) ** 2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let best = Infinity, a = 0, b = 0, c = 0, d = 0;
    for (let q = 0; q < 4; q++) {
      const x0 = q & 1 ? x : x - r, y0 = q >> 1 ? y : y - r;
      if (x0 < 0 || y0 < 0 || x0 + r >= w || y0 + r >= h) continue;
      const A = y0 * W + x0, B = A + r + 1, C = A + (r + 1) * W, D = C + r + 1, mean = (sum[D] - sum[B] - sum[C] + sum[A]) / area, v = (sq[D] - sq[B] - sq[C] + sq[A]) / area - mean * mean;
      if (v < best) { best = v; a = A; b = B; c = C; d = D; }
    }
    const o = y * w + x;
    if (best < Infinity) for (let k = 0; k < flat.length; k++) { const t = tabs[k]; flat[k][o] = (t[d] - t[b] - t[c] + t[a]) / area; }
    else for (let k = 0; k < flat.length; k++) flat[k][o] = planes[k][o];
  }
  // Flow direction: the smoothed structure tensor's quiet axis.
  let xx: Float32Array = new Float32Array(n), xy: Float32Array = new Float32Array(n), yy: Float32Array = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x, gx = lum[i + 1] - lum[i - 1], gy = lum[i + w] - lum[i - w]; xx[i] = gx * gx; xy[i] = gx * gy; yy[i] = gy * gy; }
  xx = gauss(xx, w, h, 4); xy = gauss(xy, w, h, 4); yy = gauss(yy, w, h, 4);
  const tx = new Float32Array(n), ty = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = 0.5 * Math.atan2(2 * xy[i], xx[i] - yy[i]) + Math.PI / 2; tx[i] = Math.cos(t); ty[i] = Math.sin(t); }
  const bristle = new Float32Array(n), size = Math.max(1, p.scale as number), depth = (p.shine as number) * (0.15 + (p.bristle as number) * 0.085) * 12;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) bristle[y * w + x] = hash(Math.floor((src.r.x + x) / size), Math.floor((src.r.y + y) / size), 3);
  const bs = size > 1 ? boxes(bristle, w, h, Math.round(size / 2), 0, 1) : bristle, steps = Math.max(1, Math.round((p.stylization as number) * 3)), e = Math.ceil((p.stylization as number) * 3) + 2;
  const done = flat.map(() => new Float32Array(n)), streak = new Float32Array(n), acc = new Float64Array(flat.length + 1);
  for (let y = e; y < h - e; y++) for (let x = e; x < w - e; x++) {
    const o = y * w + x;
    acc.fill(0);
    let count = 0;
    for (const dir of [1, -1]) {
      let px = x + 0.5, py = y + 0.5, vx = tx[o] * dir, vy = ty[o] * dir;
      for (let k = dir > 0 ? 0 : 1; k <= steps; k++) {
        if (k) { px += vx; py += vy; }
        const i = Math.floor(py) * w + Math.floor(px), side = tx[i] * vx + ty[i] * vy < 0 ? -1 : 1;
        for (let c = 0; c < flat.length; c++) acc[c] += flat[c][i];
        acc[flat.length] += bs[i]; count++;
        vx = tx[i] * side; vy = ty[i] * side;
      }
    }
    for (let c = 0; c < flat.length; c++) done[c][o] = acc[c] / count;
    streak[o] = acc[flat.length] / count;
  }
  const t = ((p.angle as number) * Math.PI) / 180, lx = Math.cos(t), ly = -Math.sin(t), k = depth * Math.sqrt(steps * 2 + 1);
  if (depth) for (let y = e + 1; y < h - e - 1; y++) for (let x = e + 1; x < w - e - 1; x++) {
    const i = y * w + x, light = Math.max(-40, Math.min(40, k * ((streak[i - 1] - streak[i + 1]) * lx + (streak[i - w] - streak[i + w]) * ly))), a = src.a ? done[3][i] / 255 : 1;
    for (let c = 0; c < src.c.length; c++) done[c][i] = Math.min(255 * a, Math.max(0, done[c][i] + light * a));
  }
  return pack({ r: src.r, c: done.slice(0, src.c.length), a: src.a ? done[3] : null }, out, true);
}
