import { apply, corners, IDENTITY, invert, isAffine, mul, rectToQuad, rotation, scaling, translation, type Mat3, type Point, type Rect } from '../../core/geom';

/**
 * Free transform arithmetic, no UI. The transform is A after Q: Q bends the box into a quad in its
 * own space (distort, perspective), A places, scales, rotates and skews the result. Keeping them
 * apart lets the options bar show sensible numbers and lets scaling still work after a distort.
 */
export interface Shape { A: Mat3; Q: Mat3; /** Reference point, in the space between Q and A. */ ref: Point; /** Vertical skew the user typed; the rest is derived. */ skv: number; /** Which of the two equivalent readings of a flip to show. */ angle: number }
export const start = (box: Rect): Shape => ({ A: IDENTITY, Q: IDENTITY, ref: { x: box.x + box.w / 2, y: box.y + box.h / 2 }, skv: 0, angle: 0 });
export const full = (t: Shape): Mat3 => mul(t.A, t.Q);
export const localCorners = (t: Shape, box: Rect): Point[] => corners(box).map(p => apply(t.Q, p.x, p.y));
export const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
/** 0-3 corners from the top left clockwise, 4-7 the sides after each corner. */
export const handlePoints = (t: Shape, box: Rect): Point[] => { const c = localCorners(t, box); return [...c, ...c.map((p, i) => mid(p, c[(i + 1) % 4]))]; };
export const refDoc = (t: Shape): Point => apply(t.A, t.ref.x, t.ref.y);
const linear = (m: Mat3): Mat3 => [m[0], m[1], 0, m[3], m[4], 0, 0, 0, 1];
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** What the options bar shows. w/h are factors, angles radians. */
export interface Params { x: number; y: number; w: number; h: number; angle: number; skh: number; skv: number }
export function params(t: Shape): Params {
  const [a, b, , d, e] = t.A, p = refDoc(t), a0 = Math.atan2(d, a) - t.skv;
  const flipped = Math.abs(wrap(a0 + Math.PI - t.angle)) < Math.abs(wrap(a0 - t.angle)) - 1e-9, angle = wrap(flipped ? a0 + Math.PI : a0);
  const c = Math.cos(angle), s = Math.sin(angle), w = (flipped ? -1 : 1) * Math.hypot(a, d) * Math.cos(t.skv), h = -s * b + c * e;
  return { x: p.x, y: p.y, w, h, angle, skh: Math.atan2((c * b + s * e) * Math.sign(h || 1), Math.abs(h)), skv: t.skv };
}
export function withParams(t: Shape, p: Params): Shape {
  const L = mul(rotation(p.angle), mul([1, Math.tan(p.skh), 0, Math.tan(p.skv), 1, 0, 0, 0, 1], scaling(p.w, p.h))), q = apply(L, t.ref.x, t.ref.y);
  return { ...t, A: mul(translation(p.x - q.x, p.y - q.y), L), skv: p.skv, angle: p.angle };
}
const settle = (t: Shape): Shape => ({ ...t, angle: params(t).angle });
export const moved = (t: Shape, dx: number, dy: number): Shape => ({ ...t, A: mul(translation(dx, dy), t.A) });
export const rotated = (t: Shape, a: number): Shape => { const p = refDoc(t); return { ...t, A: mul(rotation(a, p.x, p.y), t.A), angle: wrap(params(t).angle + a) }; };
/** Mirror on screen about the reference point. */
export const mirrored = (t: Shape, h: boolean): Shape => { const p = refDoc(t); return settle({ ...t, A: mul(scaling(h ? -1 : 1, h ? 1 : -1, p.x, p.y), t.A) }); };
export function moveRef(t: Shape, doc: Point): Shape { const i = invert(t.A); return i ? { ...t, ref: apply(i, doc.x, doc.y) } : t; }

/** Drag a scale handle to document point `to`. */
export function scaled(t: Shape, box: Rect, i: number, to: Point, o: { keep: boolean; centre: boolean }): Shape {
  const h = handlePoints(t, box), c = h[i], an = o.centre ? t.ref : h[i < 4 ? (i + 2) % 4 : 4 + ((i - 2) % 4)], inv = invert(t.A);
  if (!inv) return t;
  const u = apply(inv, to.x, to.y), ratio = (n: number, d: number) => (Math.abs(d) < 1e-6 ? 1 : n / d), least = (k: number) => (Math.abs(k) < 1e-3 ? (k < 0 ? -1e-3 : 1e-3) : k);
  let sx = i < 4 || i === 5 || i === 7 ? ratio(u.x - an.x, c.x - an.x) : 1, sy = i < 4 || i === 4 || i === 6 ? ratio(u.y - an.y, c.y - an.y) : 1;
  if (o.keep) {
    const a = apply(t.A, an.x, an.y), b = apply(t.A, c.x, c.y), dx = b.x - a.x, dy = b.y - a.y;
    sx = sy = ratio((to.x - a.x) * dx + (to.y - a.y) * dy, dx * dx + dy * dy);
  }
  return settle({ ...t, A: mul(t.A, scaling(least(sx), least(sy), an.x, an.y)) });
}

/** Convex and not collapsed: the only quads a projective transform can reach sensibly. */
function sound(q: readonly Point[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4], k = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(k) < 0.5 || (sign && Math.sign(k) !== sign)) return false;
    sign = Math.sign(k);
  }
  return true;
}
/** Bend the box to new local corners. Null when that shape is impossible. */
export function bent(t: Shape, box: Rect, q: readonly Point[]): Shape | null {
  const Q = sound(q) ? rectToQuad(box, q) : null, inv = invert(t.Q);
  if (!Q || !inv) return null;
  const home = apply(inv, t.ref.x, t.ref.y), n = Q.map(v => v / Q[8]) as unknown as Mat3;
  if (Math.abs(n[6] * box.w) > 1e-7 || Math.abs(n[7] * box.h) > 1e-7) return settle({ ...t, Q: n, ref: apply(n, home.x, home.y) });
  return settle({ ...t, A: mul(t.A, [n[0], n[1], n[2], n[3], n[4], n[5], 0, 0, 1]), Q: IDENTITY, ref: home });
}
/** `by` is the drag in document space. */
export type Bend = 'distort' | 'skew' | 'perspective';
export function bend(t: Shape, box: Rect, i: number, by: Point, how: Bend, o: { straight: boolean; mirror: boolean }): Shape | null {
  const inv = invert(linear(t.A)), c = localCorners(t, box);
  if (!inv) return null;
  let d = apply(inv, by.x, by.y);
  const add = (k: number, x: number, y: number) => { c[k] = { x: c[k].x + x, y: c[k].y + y }; };
  if (i >= 4) {
    const a = i - 4, b = (a + 1) % 4;
    if (o.straight) { const ex = c[b].x - c[a].x, ey = c[b].y - c[a].y, l = Math.hypot(ex, ey) || 1, k = (d.x * ex + d.y * ey) / l; d = { x: (ex / l) * k, y: (ey / l) * k }; }
    add(a, d.x, d.y); add(b, d.x, d.y);
    if (o.mirror) { add((a + 2) % 4, -d.x, -d.y); add((a + 3) % 4, -d.x, -d.y); }
    return bent(t, box, c);
  }
  const across = Math.abs(d.x) >= Math.abs(d.y);
  if (how !== 'distort' || o.straight) d = across ? { x: d.x, y: 0 } : { x: 0, y: d.y };
  add(i, d.x, d.y);
  if (how === 'perspective') add(across ? i ^ 1 : 3 - i, -d.x, -d.y);
  else if (o.mirror) add((i + 2) % 4, -d.x, -d.y);
  return bent(t, box, c);
}
export const isIdentity = (m: Mat3) => m.every((v, i) => Math.abs(v / m[8] - IDENTITY[i]) < 1e-9);
export const projective = (t: Shape) => !isAffine(t.Q);
