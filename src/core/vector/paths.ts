import type { BezierKnot, BezierPath } from 'ag-psd';
import { apply, type Mat3, type Point, type Rect } from '../geom';
import type { Shape } from '../model';

/**
 * Path geometry. A knot is [in.x, in.y, anchor.x, anchor.y, out.x, out.y] in document pixels: PSD files
 * store fractions of the canvas, ag-psd multiplies by the document size on read and divides on write.
 */
export const knot = (x: number, y: number, ix = x, iy = y, ox = x, oy = y, linked = false): BezierKnot => ({ linked, points: [ix, iy, x, y, ox, oy] });
const closed = (knots: BezierKnot[]): BezierPath => ({ open: false, operation: 'combine', knots, fillRule: 'non-zero' });
/** Handle length that makes a cubic follow a quarter circle. */
const K = 0.5522847498;

export function rectPath(r: Rect, radius = 0): BezierPath {
  const { x, y } = r, X = x + r.w, Y = y + r.h, q = Math.min(radius, r.w / 2, r.h / 2), k = q * (1 - K);
  if (q <= 0) return closed([knot(x, y), knot(X, y), knot(X, Y), knot(x, Y)]);
  return closed([
    knot(x + q, y, x + k, y, x + q, y), knot(X - q, y, X - q, y, X - k, y),
    knot(X, y + q, X, y + k, X, y + q), knot(X, Y - q, X, Y - q, X, Y - k),
    knot(X - q, Y, X - k, Y, X - q, Y), knot(x + q, Y, x + q, Y, x + k, Y),
    knot(x, Y - q, x, Y - k, x, Y - q), knot(x, y + q, x, y + q, x, y + k),
  ]);
}
export function ellipsePath(r: Rect): BezierPath {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2, X = r.x + r.w, Y = r.y + r.h, dx = (r.w / 2) * K, dy = (r.h / 2) * K;
  return closed([
    knot(cx, r.y, cx - dx, r.y, cx + dx, r.y, true), knot(X, cy, X, cy - dy, X, cy + dy, true),
    knot(cx, Y, cx + dx, Y, cx - dx, Y, true), knot(r.x, cy, r.x, cy + dy, r.x, cy - dy, true),
  ]);
}
/** Regular polygon inscribed in r's ellipse, first point up. star = inner radius as a fraction of the outer one. */
export function polygonPath(r: Rect, sides: number, star?: number): BezierPath {
  const n = Math.max(3, Math.round(sides)), m = star ? n * 2 : n, cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  return closed(Array.from({ length: m }, (_, i) => {
    const a = (i / m) * 2 * Math.PI - Math.PI / 2, k = star && i % 2 ? star : 1;
    return knot(cx + (Math.cos(a) * r.w * k) / 2, cy + (Math.sin(a) * r.h * k) / 2);
  }));
}
/** A line of the given weight as a filled outline, with optional arrowheads (5 x 3 weights). */
export function linePath(a: Point, b: Point, weight: number, arrows: { start?: boolean; end?: boolean } = {}): BezierPath {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len, h = weight / 2;
  const at = (along: number, side: number) => knot(a.x + ux * along - uy * side, a.y + uy * along + ux * side);
  const head = Math.min(weight * 5, arrows.start && arrows.end ? len / 2 : len), wing = Math.max(weight * 1.5, h);
  const s = arrows.start ? head : 0, e = arrows.end ? len - head : len, k: BezierKnot[] = [];
  if (arrows.start) k.push(at(0, 0), at(s, -wing));
  k.push(at(s, -h), at(e, -h));
  if (arrows.end) k.push(at(e, -wing), at(len, 0), at(e, wing));
  k.push(at(e, h), at(s, h));
  if (arrows.start) k.push(at(s, wing));
  return closed(k);
}

export const transformPaths = (paths: readonly BezierPath[], m: Mat3): BezierPath[] => paths.map(p => ({
  ...p, knots: p.knots.map(k => {
    const q = k.points, a = apply(m, q[0], q[1]), b = apply(m, q[2], q[3]), c = apply(m, q[4], q[5]);
    return { ...k, points: [a.x, a.y, b.x, b.y, c.x, c.y] };
  }),
}));

/** Cubic segments as [x0,y0, x1,y1, x2,y2, x3,y3]. `close` adds the closing segment of open paths too (filling does). */
export function segments(p: BezierPath, close = !p.open): number[][] {
  const n = p.knots.length, out: number[][] = [];
  for (let i = 0; i < (close && n > 1 ? n : n - 1); i++) {
    const a = p.knots[i].points, b = p.knots[(i + 1) % n].points, straight = p.open && i === n - 1;
    out.push(straight ? [a[2], a[3], a[2], a[3], b[2], b[3], b[2], b[3]] : [a[2], a[3], a[4], a[5], b[0], b[1], b[2], b[3]]);
  }
  return out;
}
export const cubicAt = (s: readonly number[], t: number): Point => {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return { x: a * s[0] + b * s[2] + c * s[4] + d * s[6], y: a * s[1] + b * s[3] + c * s[5] + d * s[7] };
};
/** Exact bounds of the drawn outline; null when there is nothing in it. */
export function pathBounds(paths: readonly BezierPath[]): Rect | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x: number, y: number) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
  for (const p of paths) {
    for (const k of p.knots) add(k.points[2], k.points[3]);
    for (const s of segments(p)) for (let c = 0; c < 2; c++) for (const t of extrema(s[c], s[c + 2], s[c + 4], s[c + 6])) { const q = cubicAt(s, t); add(q.x, q.y); }
  }
  return x1 >= x0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}
/** Parameters in (0,1) where one coordinate of a cubic turns around. */
function extrema(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = -p0 + 3 * p1 - 3 * p2 + p3, b = 2 * (p0 - 2 * p1 + p2), c = p1 - p0, d = b * b - 4 * a * c;
  const r = Math.abs(a) < 1e-9 ? (Math.abs(b) < 1e-9 ? [] : [-c / b]) : d < 0 ? [] : [(-b + Math.sqrt(d)) / (2 * a), (-b - Math.sqrt(d)) / (2 * a)];
  return r.filter(t => t > 0 && t < 1);
}

/** Closest point on the paths: which path, which segment (by its first knot), where along it and how far away. */
export function nearestOnPaths(paths: readonly BezierPath[], x: number, y: number): { path: number; seg: number; t: number; dist: number } | null {
  let best: { path: number; seg: number; t: number; dist: number } | null = null;
  paths.forEach((p, path) => segments(p).forEach((s, seg) => {
    const d = (t: number) => { const q = cubicAt(s, t); return Math.hypot(q.x - x, q.y - y); };
    let t = 0, m = Infinity;
    for (let i = 0; i <= 24; i++) { const v = d(i / 24); if (v < m) { m = v; t = i / 24; } }
    for (let h = 1 / 48; h > 1e-4; h /= 2) for (const q of [t - h, t + h]) if (q >= 0 && q <= 1) { const v = d(q); if (v < m) { m = v; t = q; } }
    if (!best || m < best.dist) best = { path, seg, t, dist: m };
  }));
  return best;
}
/** Add a knot at t on segment seg without changing the outline. */
export function insertKnot(p: BezierPath, seg: number, t: number): BezierPath {
  const n = p.knots.length, j = (seg + 1) % n, s = segments(p)[seg], mix = (a: number[], b: number[]) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const pts = [0, 2, 4, 6].map(i => [s[i], s[i + 1]]), ab = mix(pts[0], pts[1]), bc = mix(pts[1], pts[2]), cd = mix(pts[2], pts[3]), l = mix(ab, bc), r = mix(bc, cd), m = mix(l, r);
  const straight = s[0] === s[2] && s[1] === s[3] && s[4] === s[6] && s[5] === s[7], knots = p.knots.slice();
  const with2 = (k: BezierKnot, at: number, v: number[]): BezierKnot => { const q = k.points.slice(); q[at] = v[0]; q[at + 1] = v[1]; return { ...k, points: q }; };
  if (!straight) { knots[seg] = with2(knots[seg], 4, ab); knots[j] = with2(knots[j], 0, cd); }
  knots.splice(seg + 1, 0, straight ? knot(m[0], m[1]) : knot(m[0], m[1], l[0], l[1], r[0], r[1], true));
  return { ...p, knots };
}

/** Rebuild paths from a parametric shape. Lines keep only their outline, so they have no live form. */
export function livePaths(l: NonNullable<Shape['live']>): BezierPath[] | null {
  return l.type === 'rect' ? [rectPath(l.rect, l.radius)] : l.type === 'ellipse' ? [ellipsePath(l.rect)] : l.type === 'polygon' ? [polygonPath(l.rect, l.sides ?? 5, l.star)] : null;
}
/** The parametric source if the paths still match it (moving is fine, scaling or editing points is not), with its rect where the paths are now. */
export function liveShape(s: Shape): NonNullable<Shape['live']> | null {
  const want = s.live && livePaths(s.live);
  if (!want || want.length !== s.paths.length || want[0].knots.length !== s.paths[0].knots.length) return null;
  const a = want[0].knots, b = s.paths[0].knots, dx = b[0].points[2] - a[0].points[2], dy = b[0].points[3] - a[0].points[3];
  for (let i = 0; i < a.length; i++) for (let c = 0; c < 6; c++) if (Math.abs(a[i].points[c] + (c % 2 ? dy : dx) - b[i].points[c]) > 0.5) return null;
  const { rect } = s.live!;
  return { ...s.live!, rect: { ...rect, x: rect.x + dx, y: rect.y + dy } };
}
