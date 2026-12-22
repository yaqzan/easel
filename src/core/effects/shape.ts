import { compositeLayers } from '../composite';
import { inflate, intersect, isEmpty, type Rect } from '../geom';
import { effectiveMask, layerBounds, type Layer } from '../model';
import { TILE, type Pixels, type TileImage } from '../tiles';
import { nearest } from '../filters/kernels';

/** What a layer style is built from: the layer's outline as coverage, read in pieces. */
export class Shape {
  private field: { r: Rect; d: Float32Array; reach: number } | null = null;
  /** Shapes holding a field, newest last. Fields are big, so only a few live at once. */
  private static holders: Shape[] = [];
  constructor(readonly bounds: Rect, private readonly readAlpha: (r: Rect) => Uint8ClampedArray, private readonly images: readonly TileImage[]) {}
  /** 0 = nothing of the layer in r, 2 = solid all over, 1 = something in between (or not known). */
  cover(r: Rect): 0 | 1 | 2 {
    if (isEmpty(intersect(r, this.bounds))) return 0;
    if (!this.images.length) return 1;
    let full = true;
    for (const im of this.images) { const c = coverOf(im, r); if (!c) return 0; full &&= c === 2; }
    return full ? 2 : 1;
  }
  /** Coverage 0..255 over r; 0 outside the layer. */
  alpha(r: Rect): Uint8ClampedArray {
    const q = intersect(r, this.bounds);
    if (!isEmpty(q) && q.w === r.w && q.h === r.h) return this.readAlpha(r);
    const out = new Uint8ClampedArray(r.w * r.h);
    if (isEmpty(q)) return out;
    const a = this.readAlpha(q);
    for (let y = 0; y < q.h; y++) out.set(a.subarray(y * q.w, (y + 1) * q.w), (y + q.y - r.y) * r.w + q.x - r.x);
    return out;
  }
  /** Work out the whole layer's distance field now, unless it is so big that doing it piece by piece is better. */
  measure(reach: number): void { if (this.bounds.w * this.bounds.h < 4e6 && !(this.field && this.field.reach >= reach)) this.edge(this.bounds, reach); }
  /**
   * Distance to the outline in pixels, accurate up to `reach`: positive outside, negative inside. Partly
   * covered pixels place the edge inside themselves, so strokes come out antialiased. The last whole-layer
   * fields are kept: dragging a size slider only re-thresholds them.
   */
  edge(r: Rect, reach: number): Float32Array {
    if (this.field && this.field.reach >= reach) return crop(this.field.d, this.field.r, r);
    const whole = r.w >= this.bounds.w && r.h >= this.bounds.h, need = Math.ceil(reach * (whole ? 1.5 : 1)) + 2, q = whole ? inflate(this.bounds, need) : inflate(r, need);
    const a = this.alpha(q), n = a.length, out = new Float32Array(n), some = new Uint8Array(n), gap = new Uint8Array(n);
    for (let i = 0; i < n; i++) { some[i] = a[i] ? 1 : 0; gap[i] = a[i] < 255 ? 1 : 0; }
    const near = nearest(some, q.w, q.h), open = nearest(gap, q.w, q.h);
    for (let y = 0, i = 0; y < q.h; y++) for (let x = 0; x < q.w; x++, i++) {
      const v = a[i];
      if (v && v < 255) { out[i] = 0.5 - v / 255; continue; }
      const k = v ? open[i] : near[i];
      if (k < 0) { out[i] = v ? -1e6 : 1e6; continue; }
      const ky = (k / q.w) | 0, dx = Math.abs(k - ky * q.w - x), dy = Math.abs(ky - y), d = Math.sqrt(dx * dx + dy * dy), t = d + within(dx / d, dy / d, v ? 1 - a[k] / 255 : a[k] / 255);
      out[i] = v ? -t : t;
    }
    if (whole) {
      this.field = { r: q, d: out, reach: need };
      const h = Shape.holders = [...Shape.holders.filter(x => x !== this), this];
      if (h.length > 3) h.shift()!.field = null;
    }
    return crop(out, q, r);
  }
}
/** From a pixel's centre to the edge crossing it, along direction (gx, gy), given how much of it is covered. */
function within(gx: number, gy: number, a: number): number {
  if (gx < gy) { const t = gx; gx = gy; gy = t; }
  const c = (0.5 * gy) / gx;
  return a < c ? 0.5 * (gx + gy) - Math.sqrt(2 * gx * gy * a) : a < 1 - c ? (0.5 - a) * gx : -0.5 * (gx + gy) + Math.sqrt(2 * gx * gy * (1 - a));
}
/** Outside the known field counts as far outside. */
function crop(d: Float32Array, from: Rect, r: Rect): Float32Array {
  const q = intersect(from, r), out = new Float32Array(r.w * r.h);
  if (q.w !== r.w || q.h !== r.h) out.fill(1e6);
  for (let y = 0; y < q.h; y++) { const s = (y + q.y - from.y) * from.w + q.x - from.x; out.set(d.subarray(s, s + q.w), (y + q.y - r.y) * r.w + q.x - r.x); }
  return out;
}

/** null = nothing visible to style. */
export function shapeOf(l: Layer): Shape | null {
  const mask = effectiveMask(l);
  let b: Rect | null, read: (r: Rect) => Uint8ClampedArray;
  if (l.kind === 'adjustment') return null;
  if (l.kind === 'group') {
    b = layerBounds(l);
    const { children } = l;
    read = r => channel(compositeLayers(children, r));
  } else {
    const { image } = l;
    b = image.bounds();
    read = r => channel(image.read(r));
  }
  if (b && mask && mask.fill === 0) { const m = mask.bounds(); b = m && intersect(b, m); }
  if (!b || isEmpty(b)) return null;
  return new Shape(b, mask ? r => times(read(r), mask, r) : read, l.kind === 'group' ? [] : mask ? [l.image, mask] : [l.image]);
}
const solidTiles = new WeakMap<Pixels, 1 | 2>();
function coverOf(im: TileImage, r: Rect): 0 | 1 | 2 {
  const { ch, fill } = im, a = ch === 4 ? 3 : 0;
  let solid = 0, some = fill > 0, left = r.w * r.h;
  im.eachTile(r, (t, tr, p) => {
    left -= p.w * p.h;
    let kind = solidTiles.get(t);
    if (!kind) { kind = 2; for (let i = a; i < t.length; i += ch) if (t[i] !== 255) { kind = 1; break; } solidTiles.set(t, kind); }
    if (kind === 2) { solid += p.w * p.h; some = true; return; }
    let lo = 255, hi = 0;
    for (let y = p.y - tr.y; y < p.y - tr.y + p.h && !(lo < 255 && hi > 0); y++) for (let i = (y * TILE + p.x - tr.x) * ch + a, end = i + p.w * ch; i < end; i += ch) { const v = t[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
    if (hi) some = true;
    if (lo === 255) solid += p.w * p.h;
  });
  if (fill === 255) solid += left;
  return !some ? 0 : solid === r.w * r.h ? 2 : 1;
}
function channel(px: Uint8ClampedArray): Uint8ClampedArray { const n = px.length / 4, a = new Uint8ClampedArray(n); for (let i = 0; i < n; i++) a[i] = px[i * 4 + 3]; return a; }
function times(a: Uint8ClampedArray, mask: TileImage, r: Rect): Uint8ClampedArray { const m = mask.read(r); for (let i = 0; i < a.length; i++) if (m[i] !== 255) a[i] = (a[i] * m[i] + 127) / 255; return a; }
