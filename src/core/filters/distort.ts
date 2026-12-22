import type { Rect } from '../geom';
import { hash } from './kernels';
import { warp, type Env, type Out, type Src, type Values } from './work';

/** Position relative to the frame's inscribed ellipse: calls fn with offsets scaled to -1..1. */
const mid = (f: Rect) => ({ cx: f.x + f.w / 2, cy: f.y + f.h / 2, hw: f.w / 2, hh: f.h / 2 });

export function twirl(s: Src, out: Rect, p: Values, e: Env): Out {
  const { cx, cy, hw, hh } = mid(e.frame), turn = ((p.angle as number) * Math.PI) / 180;
  return warp(s, out, (x, y, q) => {
    const u = (x - cx) / hw, v = (y - cy) / hh, r = Math.sqrt(u * u + v * v);
    if (r >= 1) { q[0] = x; q[1] = y; return; }
    const t = -turn * (1 - r) * (1 - r), c = Math.cos(t), n = Math.sin(t);
    q[0] = cx + (u * c - v * n) * hw; q[1] = cy + (u * n + v * c) * hh;
  });
}
export function pinch(s: Src, out: Rect, p: Values, e: Env): Out {
  const { cx, cy, hw, hh } = mid(e.frame), k = -(p.amount as number) / 100;
  return warp(s, out, (x, y, q) => {
    const u = (x - cx) / hw, v = (y - cy) / hh, r = Math.sqrt(u * u + v * v), f = r >= 1 || r === 0 ? 1 : Math.sin((Math.PI / 2) * r) ** k;
    q[0] = cx + u * f * hw; q[1] = cy + v * f * hh;
  });
}
export function polar(s: Src, out: Rect, p: Values, { frame: f }: Env): Out {
  const { cx, cy, hw, hh } = mid(f), T = 2 * Math.PI;
  const lim = (v: number, o: number, n: number) => Math.min(o + n - 0.5, Math.max(o + 0.5, v));
  return warp(s, out, p.mode === 'toPolar' ? (x, y, q) => {
    const u = (x - cx) / hw, v = (y - cy) / hh, a = Math.atan2(-u, -v);
    q[0] = lim(f.x + ((a + T) % T) / T * f.w, f.x, f.w); q[1] = lim(f.y + Math.sqrt(u * u + v * v) * f.h, f.y, f.h);
  } : (x, y, q) => {
    const a = ((x - f.x) / f.w) * T, r = (y - f.y) / f.h;
    q[0] = lim(cx - Math.sin(a) * r * hw, f.x, f.w); q[1] = lim(cy - Math.cos(a) * r * hh, f.y, f.h);
  });
}
/** A sum of random waves: rows shift sideways, columns shift up and down. */
export function wave(s: Src, out: Rect, p: Values, e: Env): Out {
  const f = e.frame, n = p.generators as number, dx = new Float64Array(out.h), dy = new Float64Array(out.w);
  const shape = (t: number) => { const u = t - Math.floor(t); return p.type === 'sine' ? Math.sin(2 * Math.PI * u) : p.type === 'square' ? (u < 0.5 ? 1 : -1) : u < 0.25 ? 4 * u : u < 0.75 ? 2 - 4 * u : 4 * u - 4; };
  const between = (a: unknown, b: unknown, t: number) => { const lo = Math.min(a as number, b as number), hi = Math.max(a as number, b as number); return lo + (hi - lo) * t; };
  for (let i = 0; i < n; i++) {
    const len = Math.max(1, between(p.lmin, p.lmax, hash(i, 1, e.seed))), amp = between(p.amin, p.amax, hash(i, 2, e.seed)), a = hash(i, 3, e.seed), b = hash(i, 4, e.seed);
    const sx = (amp * (p.sx as number)) / 100, sy = (amp * (p.sy as number)) / 100;
    for (let y = 0; y < out.h; y++) dx[y] += sx * shape((out.y + y - f.y) / len + a);
    for (let x = 0; x < out.w; x++) dy[x] += sy * shape((out.x + x - f.x) / len + b);
  }
  const wrap = p.edges === 'wrap', mod = (v: number, o: number, m: number) => o + ((((v - o) % m) + m) % m), lim = (v: number, o: number, m: number) => Math.min(o + m - 0.5, Math.max(o + 0.5, v)), fit = wrap ? mod : lim;
  return warp(s, out, (x, y, q) => { q[0] = fit(x + dx[Math.floor(y) - out.y], f.x, f.w); q[1] = fit(y + dy[Math.floor(x) - out.x], f.y, f.h); });
}
