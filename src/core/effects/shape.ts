import { inflate, intersect, isEmpty, rectEq, union, type Rect } from '../geom';
import { effectiveMask, layerBounds, type GroupLayer, type Layer } from '../model';
import { TILE, TileImage, type Pixels } from '../tiles';
import { gauss, nearest } from '../filters/kernels';
import type { Change } from './change';
import { writeCoverage } from './coverage';

/** What a layer style is built from: the layer's outline as coverage, read in pieces. */
export class Shape {
  private readonly fields = new Map<string, Field>();
  /** `image` gives the pixels or, for a group, its coverage; null until something needs it. */
  constructor(readonly bounds: Rect, private made: TileImage | null, private readonly make: () => TileImage, private readonly mask: TileImage | null) {}
  private get image() { return (this.made ??= this.make()); }
  /** 0 = nothing of the layer in r, 2 = solid all over, 1 = something in between. */
  cover(r: Rect): 0 | 1 | 2 {
    if (isEmpty(intersect(r, this.bounds))) return 0;
    const a = coverOf(this.image, r), b = a && this.mask ? coverOf(this.mask, r) : 2;
    return a && b ? (a === 2 && b === 2 ? 2 : 1) : 0;
  }
  /** Coverage 0..255 over r; 0 outside the layer. */
  alpha(r: Rect): Uint8ClampedArray {
    const { image, mask } = this, px = image.read(r), { ch } = image, n = r.w * r.h, a = ch === 1 ? px : new Uint8ClampedArray(n);
    if (ch === 4) for (let i = 0; i < n; i++) a[i] = px[i * 4 + 3];
    if (mask) { const m = mask.read(r); for (let i = 0; i < n; i++) if (m[i] !== 255) a[i] = (a[i] * m[i] + 127) / 255; }
    return a;
  }
  /**
   * Distance to the outline in pixels, accurate up to `reach`: positive outside, negative inside. Partly
   * covered pixels place the edge inside themselves, so strokes come out antialiased.
   */
  edge(r: Rect, reach: number): Float32Array {
    // Worked out further than asked, so dragging a size slider mostly re-thresholds what is there.
    const far = Math.max(32, 2 ** Math.ceil(Math.log2(reach)));
    return this.field(`edge ${far}`, far + 2, 1e6, -1e6, q => this.distance(q, far + 2)).read(this, r);
  }
  /** Values over the plane that are kept in blocks. `reach`: how far away a change of the outline matters. */
  field(key: string, reach: number, outside: number, inside: number, make: (r: Rect) => Float32Array): Field {
    let f = this.fields.get(key);
    if (!f) this.fields.set(key, (f = new Field(reach, outside, inside, this.image.ox, this.image.oy)));
    f.make = make;
    return f;
  }
  /** The shape after a change, taking along whatever is still true. */
  next(l: Layer, c: Change, canvas?: Rect): Shape | null {
    const s = shapeOf(l, canvas), { bounds: b } = this;
    if (!s) return null;
    if (l.kind === 'group' && this.made) {
      const same = rectEq({ ...b, x: b.x + c.x, y: b.y + c.y }, s.bounds);
      const moved = this.made.translate(c.x, c.y), old = same ? moved : moved.crop(s.bounds), r = c.dirty && intersect(c.dirty, s.bounds);
      s.made = r ? writeCoverage(old, l.children, r, canvas) : old;
    }
    for (const [k, f] of this.fields) { f.follow(c); s.fields.set(k, f); }
    this.fields.clear();
    return s;
  }

  /** Give up the kept blocks. */
  release(): void { for (const f of this.fields.values()) f.drop(); this.fields.clear(); }

  private distance(r: Rect, need: number): Float32Array {
    const q = inflate(r, need), a = this.alpha(q), n = a.length, out = new Float32Array(r.w * r.h), some = new Uint8Array(n), gap = new Uint8Array(n);
    for (let i = 0; i < n; i++) { some[i] = a[i] ? 1 : 0; gap[i] = a[i] < 255 ? 1 : 0; }
    const near = nearest(some, q.w, q.h), open = nearest(gap, q.w, q.h);
    for (let y = 0, o = 0; y < r.h; y++) for (let x = 0, i = (y + need) * q.w + need; x < r.w; x++, i++, o++) {
      const v = a[i];
      if (v && v < 255) { out[o] = 0.5 - v / 255; continue; }
      const k = v ? open[i] : near[i];
      if (k < 0) { out[o] = v ? -1e6 : 1e6; continue; }
      const ky = (k / q.w) | 0, dx = Math.abs(k - ky * q.w - x - need), dy = Math.abs(ky - y - need), d = Math.sqrt(dx * dx + dy * dy), t = d + within(dx / d, dy / d, v ? 1 - a[k] / 255 : a[k] / 255);
      out[o] = v ? -t : t;
    }
    return out;
  }
}
/** From a pixel's centre to the edge crossing it, along direction (gx, gy), given how much of it is covered. */
function within(gx: number, gy: number, a: number): number {
  if (gx < gy) { const t = gx; gx = gy; gy = t; }
  const c = (0.5 * gy) / gx;
  return a < c ? 0.5 * (gx + gy) - Math.sqrt(2 * gx * gy * a) : a < 1 - c ? (0.5 - a) * gx : -0.5 * (gx + gy) + Math.sqrt(2 * gx * gy * (1 - a));
}

/** Blur a plane made by `read` and cut it back to r. */
export function blurred(r: Rect, sigma: number, margin: number, read: (q: Rect) => Float32Array): Float32Array {
  const q = inflate(r, margin), p = read(q);
  if (!margin) return p;
  const b = gauss(p, q.w, q.h, sigma), out = new Float32Array(r.w * r.h);
  for (let y = 0; y < r.h; y++) { const s = (y + margin) * q.w + margin; out.set(b.subarray(s, s + r.w), y * r.w); }
  return out;
}

/** Bytes of blocks all fields together may keep, least recently used fields first to go. */
const KEEP = 3e8;
const used = new Set<Field>();
let held = 0;
/**
 * A plane worked out from the outline and kept in blocks: distances, blurred coverage, heights. Blocks the
 * outline doesn't come near are one number, so big layers cost what their outline is long.
 */
class Field {
  make!: (r: Rect) => Float32Array;
  private blocks = new Map<string, Float32Array | number>();
  /** Parts of blocks that are out of date, from the block's corner. */
  private stale = new Map<string, Rect>();
  private bytes = 0;
  private readonly step: number;
  constructor(readonly reach: number, private readonly outside: number, private readonly inside: number, private ox: number, private oy: number) {
    // Every block is worked out with its surroundings: bigger ones waste less on those.
    this.step = Math.min(8, Math.max(2, Math.ceil((2 * reach) / TILE))) * TILE;
  }
  read(s: Shape, r: Rect): Float32Array {
    const { step, ox, oy } = this, out = new Float32Array(r.w * r.h);
    used.delete(this); used.add(this);
    for (let ty = Math.floor((r.y - oy) / step); ty * step + oy < r.y + r.h; ty++) for (let tx = Math.floor((r.x - ox) / step); tx * step + ox < r.x + r.w; tx++) {
      const b = { x: tx * step + ox, y: ty * step + oy, w: step, h: step }, q = intersect(b, r), v = this.block(s, `${tx},${ty}`, b);
      for (let y = q.y - r.y; y < q.y - r.y + q.h; y++) {
        const o = y * r.w + q.x - r.x;
        if (typeof v === 'number') out.fill(v, o, o + q.w);
        else { const i = (y + r.y - b.y) * step + q.x - b.x; out.set(v.subarray(i, i + q.w), o); }
      }
    }
    return out;
  }
  private block(s: Shape, k: string, b: Rect): Float32Array | number {
    const old = this.blocks.get(k), stale = this.stale.get(k);
    if (old !== undefined && !stale) return old;
    const kind = s.cover(inflate(b, this.reach));
    let v: Float32Array | number = kind ? this.inside : this.outside;
    if (kind === 1) {
      if (typeof old === 'object') v = old;
      else {
        v = new Float32Array(b.w * b.h).fill(old ?? this.outside);
        this.count(v.byteLength);
        for (const f of used) { if (held <= KEEP) break; if (f !== this) f.drop(); }
      }
      // Beyond reach of the layer's box everything is `outside`.
      const area = old === undefined ? b : { ...stale!, x: stale!.x + b.x, y: stale!.y + b.y }, q = intersect(area, inflate(s.bounds, this.reach));
      if (old !== undefined) fill(v, b, area, this.outside);
      if (!isEmpty(q)) { const d = this.make(q); for (let y = 0; y < q.h; y++) v.set(d.subarray(y * q.w, (y + 1) * q.w), (y + q.y - b.y) * b.w + q.x - b.x); }
    } else if (typeof old === 'object') this.count(-old.byteLength);
    this.blocks.set(k, v); this.stale.delete(k);
    return v;
  }
  private count(n: number) { this.bytes += n; held += n; }
  /** The outline changed: only the parts of the blocks it touches are worked out again, when they are next read. */
  follow({ x, y, dirty }: Change) {
    this.ox += x; this.oy += y;
    if (dirty) for (const k of this.blocks.keys()) {
      const [tx, ty] = k.split(',').map(Number), { step } = this, b = { x: tx * step + this.ox, y: ty * step + this.oy, w: step, h: step }, q = intersect(inflate(dirty, this.reach), b);
      if (!isEmpty(q)) this.stale.set(k, union(this.stale.get(k) ?? null, { ...q, x: q.x - b.x, y: q.y - b.y })!);
    }
  }
  drop() { this.blocks.clear(); this.stale.clear(); this.count(-this.bytes); used.delete(this); }
}

function fill(d: Float32Array, b: Rect, r: Rect, v: number) { for (let y = r.y - b.y; y < r.y - b.y + r.h; y++) d.fill(v, y * b.w + r.x - b.x, y * b.w + r.x - b.x + r.w); }

/** null = nothing visible to style. */
export function shapeOf(l: Layer, canvas?: Rect): Shape | null {
  if (l.kind === 'adjustment') return null;
  const mask = effectiveMask(l), m = mask && mask.fill === 0 ? mask.bounds() : undefined;
  let b = layerBounds(l);
  if (b && m !== undefined) b = m && intersect(b, m);
  if (!b || isEmpty(b)) return null;
  const { x, y } = b, all = b;
  return new Shape(b, l.kind === 'group' ? null : l.image, () => writeCoverage(new TileImage(1, 0, new Map(), x, y), (l as GroupLayer).children, all, canvas), mask);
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
