/** Geometry shared by everything. Document space: x right, y down, integer = pixel edge. */
export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }
/** Row-major 3x3: [a b c / d e f / g h i]. Point p maps to ((ax+by+c)/w, (dx+ey+f)/w), w = gx+hy+i. */
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

export const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
export const isEmpty = (r: Rect | null | undefined): boolean => !r || r.w <= 0 || r.h <= 0;
export const rectEq = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

export function intersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.w, b.x + b.w), bt = Math.min(a.y + a.h, b.y + b.h);
  return { x, y, w: Math.max(0, r - x), h: Math.max(0, bt - y) };
}
export function union(a: Rect | null, b: Rect | null): Rect | null {
  if (isEmpty(a)) return isEmpty(b) ? null : b;
  if (isEmpty(b)) return a;
  const x = Math.min(a!.x, b!.x), y = Math.min(a!.y, b!.y);
  return { x, y, w: Math.max(a!.x + a!.w, b!.x + b!.w) - x, h: Math.max(a!.y + a!.h, b!.y + b!.h) - y };
}
export const inflate = (r: Rect, d: number): Rect => ({ x: r.x - d, y: r.y - d, w: r.w + 2 * d, h: r.h + 2 * d });
export const contains = (r: Rect, x: number, y: number) => x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
/** Smallest integer rect covering r. */
export function outset(r: Rect): Rect {
  const x = Math.floor(r.x), y = Math.floor(r.y);
  return { x, y, w: Math.ceil(r.x + r.w) - x, h: Math.ceil(r.y + r.h) - y };
}
export function rectOfPoints(ps: readonly Point[]): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of ps) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return ps.length ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 };
}
/** Corners in order: top-left, top-right, bottom-right, bottom-left. */
export const corners = (r: Rect): [Point, Point, Point, Point] => [
  { x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h },
];

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
export const translation = (x: number, y: number): Mat3 => [1, 0, x, 0, 1, y, 0, 0, 1];
export const scaling = (sx: number, sy: number, cx = 0, cy = 0): Mat3 => [sx, 0, cx - sx * cx, 0, sy, cy - sy * cy, 0, 0, 1];
export function rotation(rad: number, cx = 0, cy = 0): Mat3 {
  const c = Math.cos(rad), s = Math.sin(rad);
  return [c, -s, cx - c * cx + s * cy, s, c, cy - s * cx - c * cy, 0, 0, 1];
}
/** a*b: applies b first, then a. */
export function mul(a: Mat3, b: Mat3): Mat3 {
  const o: number[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++)
    o.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[c + 3] + a[r * 3 + 2] * b[c + 6]);
  return o as unknown as Mat3;
}
export function invert(m: Mat3): Mat3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!isFinite(det) || Math.abs(det) < 1e-12) return null;
  const k = 1 / det;
  return [A * k, (c * h - b * i) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, (c * d - a * f) * k, C * k, (b * g - a * h) * k, (a * e - b * d) * k];
}
export function apply(m: Mat3, x: number, y: number): Point {
  const w = m[6] * x + m[7] * y + m[8];
  return { x: (m[0] * x + m[1] * y + m[2]) / w, y: (m[3] * x + m[4] * y + m[5]) / w };
}
export const isAffine = (m: Mat3) => Math.abs(m[6]) < 1e-12 && Math.abs(m[7]) < 1e-12;
/** Non-null when m only moves by whole pixels. */
export function integerTranslation(m: Mat3): Point | null {
  const e = 1e-6;
  if (!isAffine(m) || Math.abs(m[0] - 1) > e || Math.abs(m[4] - 1) > e || Math.abs(m[1]) > e || Math.abs(m[3]) > e) return null;
  const x = Math.round(m[2]), y = Math.round(m[5]);
  return Math.abs(m[2] - x) < 1e-3 && Math.abs(m[5] - y) < 1e-3 ? { x, y } : null;
}
export const boundsOfTransformed = (m: Mat3, r: Rect): Rect => outset(rectOfPoints(corners(r).map(p => apply(m, p.x, p.y))));
/** Homography sending rect corners (TL,TR,BR,BL) to the quad q. Null if degenerate. */
export function rectToQuad(r: Rect, q: readonly Point[]): Mat3 | null {
  const [p0, p1, p2, p3] = q;
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
  let g = 0, h = 0;
  if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
    const det = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(det) < 1e-12) return null;
    g = (dx3 * dy2 - dx2 * dy3) / det;
    h = (dx1 * dy3 - dx3 * dy1) / det;
  }
  const unit: Mat3 = [p1.x - p0.x + g * p1.x, p3.x - p0.x + h * p3.x, p0.x, p1.y - p0.y + g * p1.y, p3.y - p0.y + h * p3.y, p0.y, g, h, 1];
  return mul(unit, [1 / r.w, 0, -r.x / r.w, 0, 1 / r.h, -r.y / r.h, 0, 0, 1]);
}
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
