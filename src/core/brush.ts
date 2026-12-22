import { clamp, intersect, isEmpty, type Point, type Rect } from './geom';
import { TILE, TileImage, tileKey, type Pixels } from './tiles';

/**
 * The stroke engine. Pointer samples go through StrokePath, which lays evenly spaced dabs along a
 * smooth curve; LiveStroke gathers them as coverage and recombines only the tiles they touched with the
 * ORIGINAL image. So a frame costs what the brush covered since the last one, however long the stroke
 * or large the layer. Pure and deterministic: the same samples give the same pixels.
 */
export interface BrushTip {
  /** Diameter in document pixels, 1..5000. */ size: number;
  /** 0..1 */ hardness: number;
  /** Short axis / long axis, 0..1. */ roundness: number;
  /** Degrees, counter-clockwise. */ angle: number;
  /** Distance between dabs as a fraction of the size. */ spacing: number;
  /** Pencil: whole pixels only. */ aliased?: boolean;
}
export interface StrokeOptions extends BrushTip {
  /** 0..1, builds up where dabs overlap. */ flow: number;
  pressureSize: boolean;
  /** Pressure limits how opaque the stroke can get. */ pressureOpacity: boolean;
  /** 0..1, how far the brush lags behind the pointer to iron out jitter. */ smoothing: number;
}
export const MAX_BRUSH = 5000;

// ---- dab shape ----------------------------------------------------------------------------------

export interface Kernel {
  /** Radius where alpha reaches 0. */ outer: number;
  /** lut[distance * k] = alpha. */ k: number; lut: Float32Array;
  /** Half extents of the bounding box. */ hx: number; hy: number;
  round: boolean; cos: number; sin: number; /** 1 / roundness. */ inv: number;
  /** Radius of a hard edge that needs one-pixel antialiasing across a squashed tip; 0 = not needed. */ edge: number;
}
// Close to a Gaussian, but reaches zero smoothly exactly at the brush outline, and full strength just before
// the centre so a pass with a soft brush leaves no trace of what it covered.
const soft = (t: number) => { const q = 1 - t * t; return Math.min(1, 1.02 * Math.exp(-t * t / 2) * q * Math.sqrt(q)); };
const kernels = new Map<string, Kernel>();

/**
 * Alpha of one dab by distance from its centre. `parts` splits a dab into n weaker ones that add up to
 * the same coverage, which lets hard brushes use tight spacing (no scalloped edges) at an unchanged flow.
 */
export function dabKernel(tip: BrushTip, size = tip.size, flow = 1, parts = 1): Kernel {
  const ratio = Math.min(1, Math.max(tip.roundness, 1 / Math.max(1, size), 0.01));
  const key = [size, tip.hardness, tip.aliased ? 1 : 0, ratio, ratio < 1 ? tip.angle : 0, flow, parts].join();
  const hit = kernels.get(key);
  if (hit) return hit;
  const R = size / 2, w = R * (1 - tip.hardness), band = Math.max(w, 1), mix = Math.min(1, w);
  const outer = tip.aliased ? R : R + Math.max(0, 1 - w) / 2, inner = outer - band;
  const k = Math.min(64, 60000 / outer), lut = new Float32Array(Math.ceil(outer * k) + 2);
  for (let i = 0; i < lut.length; i++) {
    const d = i / k, t = clamp((d - inner) / band, 0, 1);
    const a = (tip.aliased ? (d < R ? 1 : 0) : (1 - mix) * (1 - t) + mix * soft(t)) * flow;
    lut[i] = parts > 1 ? 1 - (1 - a) ** (1 / parts) : a;
  }
  lut[lut.length - 1] = 0;
  const th = (tip.angle * Math.PI) / 180, cos = Math.cos(th), sin = Math.sin(th);
  const kn: Kernel = {
    outer, k, lut, round: ratio === 1, cos, sin, inv: 1 / ratio, edge: !tip.aliased && w < 1 ? R : 0,
    hx: ratio === 1 ? outer : Math.hypot(outer * cos, outer * ratio * sin) + 1, hy: ratio === 1 ? outer : Math.hypot(outer * sin, outer * ratio * cos) + 1,
  };
  if (kernels.size > 96) kernels.clear();
  kernels.set(key, kn);
  return kn;
}
/** Alpha of a dab at an offset from its centre. */
export function kernelAt(K: Kernel, dx: number, dy: number): number {
  let d: number;
  if (K.round) d = Math.sqrt(dx * dx + dy * dy);
  else {
    const u = dx * K.cos - dy * K.sin, v = (dx * K.sin + dy * K.cos) * K.inv;
    d = Math.sqrt(u * u + v * v);
    if (K.edge && d > K.edge * 0.5) d = K.edge + (d - K.edge) * d / Math.sqrt(u * u + v * v * K.inv * K.inv);
  }
  const i = (d * K.k + 0.5) | 0;
  return i < K.lut.length ? K.lut[i] : 0;
}

// ---- path ---------------------------------------------------------------------------------------

export interface Dab { x: number; y: number; /** Diameter after pressure. */ size: number; /** Most coverage this dab may build up to (pressure). */ cap: number; /** How many of these make one full dab. */ parts: number }
interface Sample { x: number; y: number; p: number }

/** Smooths pointer samples into a curve through all of them (centripetal Catmull-Rom) and emits dabs along it. */
export class StrokePath {
  private raw: Sample | null = null;
  private a: Sample | null = null;
  private b: Sample | null = null;
  private va: Point | null = null;
  private left = 0;
  private readonly parts: number;
  constructor(private readonly o: StrokeOptions, private readonly emit: (d: Dab) => void, tight = true) {
    // Finer steps where a hard edge would show the gaps between dabs; not when wide spacing is wanted.
    const R = o.size / 2, need = Math.sqrt(8 * R * (0.25 + R * (1 - o.hardness) * 0.015));
    this.parts = !tight || o.aliased || o.spacing > 0.3 ? 1 : clamp(Math.ceil(this.nominal(o.size) / need), 1, o.size > 1200 ? 3 : 8);
  }
  private nominal(size: number) { return Math.max(1, this.o.spacing * size * Math.max(this.o.roundness, 0.05)); }
  private sizeAt(p: number) {
    if (!this.o.pressureSize) return this.o.size;
    const s = Math.max(1, this.o.size * p), q = Math.max(0.125, s * 0.01);
    return Math.round(s / q) * q;
  }
  private dab(x: number, y: number, p: number, parts: number) {
    const size = this.sizeAt(p);
    // Pencil tips sit on whole pixels (odd sizes on pixel centres, even ones on pixel corners).
    if (this.o.aliased) { const odd = Math.round(size) % 2; x = odd ? Math.floor(x) + 0.5 : Math.round(x); y = odd ? Math.floor(y) + 0.5 : Math.round(y); }
    this.emit({ x, y, size, cap: this.o.pressureOpacity ? p : 1, parts });
  }

  add(x: number, y: number, p = 1): void {
    if (!this.raw) { this.raw = this.a = { x, y, p }; this.dab(x, y, p, 1); this.left = this.step(p, 1, 0); return; }
    const k = 1 - 0.95 * this.o.smoothing;
    this.raw = { x: this.raw.x + (x - this.raw.x) * k, y: this.raw.y + (y - this.raw.y) * k, p: this.raw.p + (p - this.raw.p) * k };
    this.point(this.raw);
  }
  /** Draw up to the last sample. With a target, let a lagging brush catch up with the pointer first. */
  settle(to?: Sample): void {
    if (to && this.raw && this.o.smoothing > 0) { this.raw = to; this.point(to); }
    if (!this.b) return;
    this.curve(this.a!, this.b, this.va, null);
    this.a = this.b; this.b = null; this.va = null;
  }
  private point(c: Sample) {
    const last = this.b ?? this.a!;
    if (Math.hypot(c.x - last.x, c.y - last.y) < 0.02) return;
    if (!this.b) { this.b = c; return; }
    const a = this.a!, b = this.b;
    const t1 = Math.sqrt(Math.hypot(b.x - a.x, b.y - a.y)), t2 = Math.sqrt(Math.hypot(c.x - b.x, c.y - b.y));
    const f = (p: number, q: number, r: number) => ((q - p) / t1 * t2 + (r - q) / t2 * t1) / (t1 + t2);
    const vb = { x: f(a.x, b.x, c.x), y: f(a.y, b.y, c.y) };
    this.curve(a, b, this.va, vb);
    this.a = b; this.b = c; this.va = vb;
  }
  private step(p: number, dx: number, dy: number): number {
    const size = this.sizeAt(p);
    if (!this.o.aliased) return this.nominal(size) / this.parts;
    // One pixel along the main axis at a time, so thin pencil lines are clean staircases.
    const n = this.o.spacing > 0.3 ? this.nominal(size) : Math.max(1, Math.floor(size * 0.05));
    return n * Math.hypot(dx, dy) / Math.max(Math.abs(dx), Math.abs(dy), 1e-9);
  }
  private curve(a: Sample, b: Sample, va: Point | null, vb: Point | null) {
    const len = Math.hypot(b.x - a.x, b.y - a.y), t = Math.sqrt(len);
    let c1 = va && { x: a.x + va.x * t / 3, y: a.y + va.y * t / 3 }, c2 = vb && { x: b.x - vb.x * t / 3, y: b.y - vb.y * t / 3 };
    c1 ??= c2 ? { x: (a.x + c2.x) / 2, y: (a.y + c2.y) / 2 } : a;
    c2 ??= { x: (c1.x + b.x) / 2, y: (c1.y + b.y) / 2 };
    const n = va || vb ? clamp(Math.ceil(len / 3), 1, 64) : 1;
    let px = a.x, py = a.y, pp = a.p;
    for (let i = 1; i <= n; i++) {
      const s = i / n, r = 1 - s, A = r * r * r, B = 3 * r * r * s, C = 3 * r * s * s, D = s * s * s;
      const x = A * a.x + B * c1.x + C * c2.x + D * b.x, y = A * a.y + B * c1.y + C * c2.y + D * b.y, p = a.p + (b.p - a.p) * s;
      const dx = x - px, dy = y - py, l = Math.hypot(dx, dy);
      if (!l) continue;
      let d = this.left;
      while (d <= l) {
        const f = l ? d / l : 0, q = pp + (p - pp) * f;
        this.dab(px + dx * f, py + dy * f, q, this.parts);
        d += this.step(q, dx, dy);
      }
      this.left = d - l; px = x; py = y; pp = p;
    }
  }
}

// ---- live stroke --------------------------------------------------------------------------------

/**
 * Combines coverage with the original pixels of one tile: for every pixel in x0..x1, y0..y1 (tile
 * coordinates) write out = f(base, cov * sel). `base` and `out` may be the same array.
 */
export type Shader = (base: Pixels, cov: Float32Array, sel: Pixels | null, out: Pixels, tr: Rect, x0: number, y0: number, x1: number, y1: number) => void;
interface Dirty { x0: number; y0: number; x1: number; y1: number }

export class LiveStroke {
  /** Sparse 0..1 coverage on the base image's tile grid. */
  readonly cov = new Map<number, Float32Array>();
  private dirty = new Map<number, Dirty>();
  private readonly out: Map<number, Pixels>;
  private readonly sel = new Map<number, Pixels | null>();
  private readonly blank: Pixels;
  readonly clip: Rect;
  /** Bounding box of everything stamped so far. */
  bounds: Rect | null = null;

  constructor(readonly base: TileImage, clip: Rect, readonly selection: TileImage | null, private shade: Shader) {
    this.out = new Map(base.tiles);
    this.blank = new Uint8ClampedArray(TILE * TILE * base.ch).fill(base.fill);
    this.clip = selection ? intersect(clip, selection.bounds() ?? { x: 0, y: 0, w: 0, h: 0 }) : clip;
  }

  stamp(x: number, y: number, K: Kernel, cap = 1): void {
    const { clip } = this, { ox, oy } = this.base;
    const X0 = Math.max(clip.x, Math.floor(x - K.hx)), X1 = Math.min(clip.x + clip.w, Math.ceil(x + K.hx));
    const Y0 = Math.max(clip.y, Math.floor(y - K.hy)), Y1 = Math.min(clip.y + clip.h, Math.ceil(y + K.hy));
    if (X0 >= X1 || Y0 >= Y1) return;
    const { lut, k, round, outer } = K, o2 = outer * outer;
    let hit = false;
    for (let ty = Math.floor((Y0 - oy) / TILE); ty * TILE + oy < Y1; ty++) for (let tx = Math.floor((X0 - ox) / TILE); tx * TILE + ox < X1; tx++) {
      const L = ox + tx * TILE, T = oy + ty * TILE;
      const x0 = Math.max(X0, L), x1 = Math.min(X1, L + TILE), y0 = Math.max(Y0, T), y1 = Math.min(Y1, T + TILE);
      if (round && (clamp(x, x0, x1) - x) ** 2 + (clamp(y, y0, y1) - y) ** 2 >= o2) continue;
      const key = tileKey(tx, ty);
      let t = this.cov.get(key);
      if (!t) this.cov.set(key, (t = new Float32Array(TILE * TILE)));
      for (let py = y0; py < y1; py++) {
        const dy = py + 0.5 - y, row = (py - T) * TILE - L;
        if (!round) {
          for (let px = x0; px < x1; px++) { const c = t[row + px]; if (c < cap) t[row + px] = c + (cap - c) * kernelAt(K, px + 0.5 - x, dy); }
          continue;
        }
        const dy2 = dy * dy, h2 = o2 - dy2;
        if (h2 <= 0) continue;
        const h = Math.sqrt(h2), a = Math.max(x0, Math.ceil(x - h - 0.5)), b = Math.min(x1, Math.floor(x + h - 0.5) + 1);
        for (let px = a; px < b; px++) {
          const c = t[row + px], dx = px + 0.5 - x;
          if (c < cap) t[row + px] = c + (cap - c) * lut[(Math.sqrt(dx * dx + dy2) * k + 0.5) | 0];
        }
      }
      this.touch(key, x0 - L, y0 - T, x1 - L, y1 - T);
      hit = true;
    }
    if (hit) {
      const b = this.bounds, nx = b ? Math.min(b.x, X0) : X0, ny = b ? Math.min(b.y, Y0) : Y0;
      this.bounds = { x: nx, y: ny, w: Math.max(b ? b.x + b.w : X1, X1) - nx, h: Math.max(b ? b.y + b.h : Y1, Y1) - ny };
    }
  }
  private touch(key: number, x0: number, y0: number, x1: number, y1: number) {
    const d = this.dirty.get(key);
    if (!d) this.dirty.set(key, { x0, y0, x1, y1 });
    else { if (x0 < d.x0) d.x0 = x0; if (y0 < d.y0) d.y0 = y0; if (x1 > d.x1) d.x1 = x1; if (y1 > d.y1) d.y1 = y1; }
  }

  /** The image with the stroke so far. Tiles that didn't change since the last call keep their identity. */
  frame(): TileImage {
    const { base } = this;
    for (const [key, d] of this.dirty) {
      const tr = base.tileRect(key);
      let sel = this.sel.get(key);
      if (sel === undefined) this.sel.set(key, (sel = this.selection ? this.selection.read(tr) : null));
      const t = (this.out.get(key) ?? this.blank).slice();
      this.shade(base.tiles.get(key) ?? this.blank, this.cov.get(key)!, sel, t, tr, d.x0, d.y0, d.x1, d.y1);
      this.out.set(key, t);
    }
    this.dirty.clear();
    return new TileImage(base.ch, base.fill, new Map(this.out), base.ox, base.oy);
  }
  /** Redo the whole stroke with another shader (healing previews one way and finishes another). */
  reshade(shade: Shader): void {
    this.shade = shade;
    for (const key of this.cov.keys()) {
      const old = this.base.tiles.get(key);
      if (old) this.out.set(key, old); else this.out.delete(key);
      this.dirty.set(key, { x0: 0, y0: 0, x1: TILE, y1: TILE });
    }
  }
  /** Final image, without tiles the stroke emptied. Null when the stroke touched nothing. */
  finish(): TileImage | null {
    if (!this.cov.size) return null;
    const im = this.frame();
    return dropEmpty(im, this.cov.keys());
  }
}

/** Remove tiles among `keys` that only hold the fill value. */
export function dropEmpty(im: TileImage, keys: Iterable<number>): TileImage {
  const tiles = new Map(im.tiles), step = im.ch, from = im.ch - 1;
  for (const k of keys) {
    const t = tiles.get(k);
    if (!t) continue;
    let i = from;
    while (i < t.length && t[i] === im.fill) i += step;
    if (i >= t.length) tiles.delete(k);
  }
  return new TileImage(im.ch, im.fill, tiles, im.ox, im.oy);
}

/** Run a shader over a region at once: coverage null = everywhere. For fills, gradients and buckets. */
export function shadeRegion(img: TileImage, r: Rect, selection: TileImage | null, coverage: TileImage | null, shade: Shader): TileImage {
  for (const m of [selection, coverage]) if (m) r = intersect(r, m.bounds() ?? { x: 0, y: 0, w: 0, h: 0 });
  if (isEmpty(r)) return img;
  const cov = new Float32Array(TILE * TILE).fill(1);
  return img.edit(r, (t, tr, p) => {
    if (coverage) { const c = coverage.read(tr); for (let i = 0; i < c.length; i++) cov[i] = c[i] / 255; }
    shade(t, cov, selection ? selection.read(tr) : null, t, tr, p.x - tr.x, p.y - tr.y, p.x + p.w - tr.x, p.y + p.h - tr.y);
  });
}
