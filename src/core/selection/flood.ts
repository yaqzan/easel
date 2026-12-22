import { intersect, type Rect } from '../geom';
import { TILE, type TileImage, type Pixels } from '../tiles';
import { combine } from './ops';
import { fromPlane, tileAt } from './plane';

/**
 * Where colours come from: straight RGBA for the canvas-aligned tile (tx, ty), always 256x256.
 * Fetched only for tiles a fill reaches, so sampling all layers doesn't composite the whole canvas.
 */
export type TileSource = (tx: number, ty: number) => Pixels;
/** Copy a region of the canvas out of a tile source. Outside the canvas stays transparent. */
export function readSource(src: TileSource, r: Rect, width: number, height: number): Pixels {
  const out = new Uint8ClampedArray(r.w * r.h * 4), c = intersect(r, { x: 0, y: 0, w: width, h: height });
  for (let ty = Math.floor(c.y / TILE); ty * TILE < c.y + c.h; ty++) for (let tx = Math.floor(c.x / TILE); tx * TILE < c.x + c.w; tx++) {
    const t = src(tx, ty), q = intersect(c, { x: tx * TILE, y: ty * TILE, w: TILE, h: TILE });
    for (let y = q.y; y < q.y + q.h; y++) { const s = ((y - ty * TILE) * TILE + q.x - tx * TILE) * 4; out.set(t.subarray(s, s + q.w * 4), ((y - r.y) * r.w + q.x - r.x) * 4); }
  }
  return out;
}

const MATCH = 1, OTHER = 2, TAKEN = 3;
/** Tests n pixels of px from pixel index s, writing MATCH/OTHER to m from index d. */
type RowTest = (px: Pixels, s: number, m: Uint8Array, d: number, n: number) => void;

/** One byte per canvas pixel, filled in tile by tile as it's needed (0 = not looked at yet). */
class Matches {
  readonly m: Uint8Array;
  x0 = Infinity; y0 = Infinity; x1 = -1; y1 = -1;
  constructor(readonly w: number, readonly h: number, private src: TileSource, private test: RowTest) { this.m = new Uint8Array(w * h); }

  look(tx: number, ty: number): void {
    const px = this.src(tx, ty), n = Math.min(TILE, this.w - tx * TILE), rows = Math.min(TILE, this.h - ty * TILE);
    for (let y = 0; y < rows; y++) this.test(px, y * TILE, this.m, (ty * TILE + y) * this.w + tx * TILE, n);
  }
  lookAll(): void { for (let ty = 0; ty * TILE < this.h; ty++) for (let tx = 0; tx * TILE < this.w; tx++) this.look(tx, ty); }

  /** Scanline fill of 4-connected matches from pixel indices on the stack. */
  fill(stack: number[]): void {
    const { m, w, h } = this;
    const get = (i: number) => { const v = m[i]; if (v) return v; this.look((i % w) >> 8, Math.floor(i / w) >> 8); return m[i]; };
    while (stack.length) {
      const i = stack.pop()!;
      if (get(i) !== MATCH) continue;
      const y = Math.floor(i / w), row = y * w;
      let l = i, r = i + 1;
      while (l > row && get(l - 1) === MATCH) l--;
      while (r < row + w && get(r) === MATCH) r++;
      m.fill(TAKEN, l, r);
      if (l - row < this.x0) this.x0 = l - row;
      if (r - row > this.x1) this.x1 = r - row;
      if (y < this.y0) this.y0 = y;
      if (y + 1 > this.y1) this.y1 = y + 1;
      for (const o of [-w, w]) {
        if (o < 0 ? !y : y === h - 1) continue;
        for (let j = l + o, e = r + o, run = false; j < e; j++) { const hit = get(j) === MATCH; if (hit && !run) stack.push(j); run = hit; }
      }
    }
  }
  /** Pixels equal to `value` as a selection. */
  result(value: number, antialias: boolean): TileImage | null {
    const whole = value === MATCH, { w, h } = this;
    if (!whole && this.x1 < 0) return null;
    const x0 = whole ? 0 : Math.max(0, this.x0 - 1), y0 = whole ? 0 : Math.max(0, this.y0 - 1);
    const r = { x: x0, y: y0, w: (whole ? w : Math.min(w, this.x1 + 1)) - x0, h: (whole ? h : Math.min(h, this.y1 + 1)) - y0 };
    const p = new Uint8ClampedArray(r.w * r.h);
    for (let y = 0, o = 0; y < r.h; y++) for (let x = 0, i = (y + y0) * w + x0; x < r.w; x++) p[o++] = this.m[i++] === value ? 255 : 0;
    return fromPlane(antialias ? softenEdges(p, r.w, r.h) : p, r);
  }
}

/** Antialias a hard 0/255 mask. The 50% contour stays exactly where it was. */
export function softenEdges(p: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const out = p.slice();
  for (let y = 0; y < h; y++) {
    const u = y ? -w : 0, d = y < h - 1 ? w : 0;
    for (let x = 0, i = y * w; x < w; x++, i++) {
      const l = x ? -1 : 0, r = x < w - 1 ? 1 : 0, c = p[i];
      if (p[i + l] === c && p[i + r] === c && p[i + u] === c && p[i + d] === c) continue;
      const s = (4 * c + 2 * (p[i + l] + p[i + r] + p[i + u] + p[i + d]) + p[i + u + l] + p[i + u + r] + p[i + d + l] + p[i + d + r]) / 16;
      const v = 127.5 + (s - 127.5) * 1.6;
      out[i] = c ? Math.max(128, v) : Math.min(127, v);
    }
  }
  return out;
}

export interface WandOptions { /** 0..255 per channel. */ tolerance: number; contiguous: boolean; antialias: boolean; /** Average this many pixels square around the click. */ sampleSize?: number }

/** Magic wand from pixel (x, y). */
export function magicWand(width: number, height: number, src: TileSource, x: number, y: number, o: WandOptions): TileImage | null {
  x = Math.floor(x); y = Math.floor(y);
  if (x < 0 || y < 0 || x >= width || y >= height) return null;
  const n = (o.sampleSize ?? 1) >> 1, [R, G, B, A] = averageColor(readSource(src, { x: x - n, y: y - n, w: 2 * n + 1, h: 2 * n + 1 }, width, height)), T = o.tolerance;
  const mt = new Matches(width, height, src, (px, s, m, d, count) => {
    for (let i = s * 4, e = d + count; d < e; d++, i += 4) {
      const a = px[i + 3], v = Math.max(Math.abs(px[i] - R), Math.abs(px[i + 1] - G), Math.abs(px[i + 2] - B));
      // Colour matters less the more transparent both pixels are.
      m[d] = Math.abs(a - A) <= T && v * Math.min(a, A) <= T * 255 ? MATCH : OTHER;
    }
  });
  if (!o.contiguous) { mt.lookAll(); return mt.result(MATCH, o.antialias); }
  const i = y * width + x;
  mt.look(x >> 8, y >> 8);
  mt.m[i] = MATCH; // with an averaged sample the clicked pixel itself might not match
  mt.fill([i]);
  return mt.result(TAKEN, o.antialias);
}
export function averageColor(p: Pixels): [number, number, number, number] {
  let r = 0, g = 0, b = 0, a = 0;
  for (let i = 0; i < p.length; i += 4) { const k = p[i + 3]; r += p[i] * k; g += p[i + 1] * k; b += p[i + 2] * k; a += k; }
  return a ? [r / a, g / a, b / a, a * 4 / p.length] : [0, 0, 0, 0];
}

/** Grow (contiguous) or Similar (anywhere): add pixels within tolerance of any colour already selected. */
export function growSimilar(sel: TileImage, width: number, height: number, src: TileSource, tolerance: number, contiguous: boolean, antialias = true): TileImage | null {
  const canvas = { x: 0, y: 0, w: width, h: height }, b = intersect(sel.bounds() ?? { x: 0, y: 0, w: 0, h: 0 }, canvas);
  // The selected colours as a 128^3 set, widened by the tolerance one axis at a time.
  const set = new Uint8Array(1 << 21), seeds: number[] = [];
  let clear = false;
  for (let ty = Math.floor(b.y / TILE); ty * TILE < b.y + b.h; ty++) for (let tx = Math.floor(b.x / TILE); tx * TILE < b.x + b.w; tx++) {
    const c = tileAt(sel, { x: tx * TILE, y: ty * TILE, w: TILE, h: TILE });
    if (!c) continue;
    const px = src(tx, ty);
    for (let i = 0; i < c.length; i++) if (c[i] >= 128) { if (px[i * 4 + 3] < 128) clear = true; else set[(px[i * 4] >> 1) << 14 | (px[i * 4 + 1] >> 1) << 7 | px[i * 4 + 2] >> 1] = 1; }
  }
  const reach = Math.round(tolerance / 2);
  if (reach) for (const step of [1, 128, 16384]) for (let i = 0; i < set.length; i++) {
    if ((i / step & 127) !== 0) continue;
    for (const dir of [1, -1]) {
      let left = 0;
      for (let k = 0, j = dir > 0 ? i : i + 127 * step; k < 128; k++, j += dir * step) { if (set[j] & 1) left = reach + 1; if (left > 0) { left--; set[j] |= 2; } }
    }
    for (let k = 0, j = i; k < 128; k++, j += step) if (set[j]) set[j] = 1;
  }
  const mt = new Matches(width, height, src, (px, s, m, d, count) => {
    for (let i = s * 4, e = d + count; d < e; d++, i += 4)
      m[d] = (px[i + 3] < 128 ? clear : set[(px[i] >> 1) << 14 | (px[i + 1] >> 1) << 7 | px[i + 2] >> 1] === 1) ? MATCH : OTHER;
  });
  if (!contiguous) { mt.lookAll(); const f = mt.result(MATCH, antialias); return f && combine(sel, f, 'add'); }
  const cov = sel.read(b);
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
    const i = y * b.w + x;
    if (cov[i] < 128) continue;
    if (x && x < b.w - 1 && y && y < b.h - 1 && cov[i - 1] >= 128 && cov[i + 1] >= 128 && cov[i - b.w] >= 128 && cov[i + b.w] >= 128) continue;
    seeds.push((y + b.y) * width + x + b.x);
  }
  mt.fill(seeds);
  const f = mt.result(TAKEN, antialias);
  return f ? combine(sel, f, 'add') : sel;
}
