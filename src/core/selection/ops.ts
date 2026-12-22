import { blurPlane } from '../blur';
import { inflate, intersect, type Rect, union } from '../geom';
import type { RGB } from '../model';
import { TILE, TileImage, type Pixels } from '../tiles';
import { eachDistanceRow } from './distance';
import { buildTiles, FULL, fromPlane, rectMask, tileAt } from './plane';

export type CombineMode = 'new' | 'add' | 'subtract' | 'intersect';

/**
 * Combine a new selection with the existing one. Null when nothing ends up selected.
 * With no existing selection every mode starts a new one, like the tools do.
 * Soft edges: add = screen, subtract = a(1-b), intersect = ab, so repeated soft adds build up.
 */
export function combine(old: TileImage | null, add: TileImage, mode: CombineMode): TileImage | null {
  if (mode === 'new' || !old) return add.bounds() ? add : null;
  const ra = old.tileBounds(), rb = add.tileBounds();
  if (!rb) return mode === 'intersect' || !ra ? null : old;
  const region = mode === 'add' ? union(ra, rb)! : mode === 'subtract' ? ra : ra && intersect(ra, rb);
  if (!region) return null;
  return buildTiles(region, tr => {
    const a = tileAt(old, tr), b = tileAt(add, tr);
    if (mode === 'add') { if (!a || b === FULL) return b; if (!b || a === FULL) return a; }
    else if (mode === 'subtract') { if (!a || b === FULL) return null; if (!b) return a; }
    else { if (!a || !b) return null; if (a === FULL) return b; if (b === FULL) return a; }
    const o = new Uint8ClampedArray(TILE * TILE);
    if (mode === 'add') for (let i = 0; i < o.length; i++) o[i] = a[i] + b[i] - a[i] * b[i] / 255;
    else if (mode === 'subtract') for (let i = 0; i < o.length; i++) o[i] = a[i] * (255 - b[i]) / 255;
    else for (let i = 0; i < o.length; i++) o[i] = a[i] * b[i] / 255;
    return o;
  });
}

export const all = (width: number, height: number): TileImage => rectMask({ x: 0, y: 0, w: width, h: height }, width, height)!;

export function inverse(sel: TileImage | null, width: number, height: number): TileImage | null {
  const full = all(width, height);
  return sel ? combine(full, sel, 'subtract') : full;
}

/** Drop everything outside the canvas; null when nothing is left. */
export function clipToCanvas(sel: TileImage | null, width: number, height: number): TileImage | null {
  if (!sel) return null;
  const b = sel.bounds();
  if (!b) return null;
  if (b.x >= 0 && b.y >= 0 && b.x + b.w <= width && b.y + b.h <= height) return sel;
  const c = sel.crop({ x: 0, y: 0, w: width, h: height });
  return c.bounds() ? c : null;
}

/** The 50% contour exists: otherwise a selection is active but shows no outline. */
export function hasVisibleEdge(sel: TileImage): boolean {
  for (const t of sel.tiles.values()) for (let i = 0; i < t.length; i++) if (t[i] >= 128) return true;
  return false;
}

/**
 * The part of the canvas an operation reaching `pad` pixels can change. Where it stops at the canvas edge
 * the edge isn't treated as a selection edge, unless `atBounds` ("apply effect at canvas bounds").
 */
function reach(sel: TileImage, pad: number, width: number, height: number, atBounds: boolean): Rect | null {
  const b = sel.bounds();
  return b && (atBounds ? inflate(b, pad) : intersect(inflate(b, pad), { x: 0, y: 0, w: width, h: height }));
}

/** Gaussian soften; radius is the standard deviation, as in Gaussian Blur. */
export function feather(sel: TileImage, radius: number, width: number, height: number, atBounds = false): TileImage | null {
  const r = reach(sel, Math.ceil(radius * 3) + 1, width, height, atBounds);
  if (!r) return null;
  const canvas = { x: 0, y: 0, w: width, h: height };
  if (radius >= 6) return fromPlane(blurCoverage(sel.read(r), r.w, r.h, radius), r, canvas);
  // A narrow blur only changes tiles near an edge: skip the solid and empty ones.
  const pad = Math.ceil(radius * 3) + 1, seen = new Map<string, Pixels | null>();
  const near = (x: number, y: number) => { const k = `${x},${y}`; let t = seen.get(k); if (t === undefined) seen.set(k, (t = tileAt(sel, { x, y, w: TILE, h: TILE }))); return t; };
  return buildTiles(intersect(r, canvas), tr => {
    const mid = near(tr.x, tr.y); let flat = !mid || mid === FULL;
    for (let j = -1; flat && j <= 1; j++) for (let i = -1; i <= 1; i++) if (near(tr.x + i * TILE, tr.y + j * TILE) !== mid) flat = false;
    if (flat) return mid;
    const a = atBounds ? inflate(tr, pad) : intersect(inflate(tr, pad), canvas), b = blurCoverage(sel.read(a), a.w, a.h, radius), o = new Uint8ClampedArray(TILE * TILE), q = intersect(tr, canvas);
    for (let y = q.y; y < q.y + q.h; y++) { const s = (y - a.y) * a.w + q.x - a.x; o.set(b.subarray(s, s + q.w), (y - tr.y) * TILE + q.x - tr.x); }
    return o;
  });
}

/** Wide blurs run on a reduced copy: indistinguishable at this smoothness and many times faster. */
function blurCoverage(p: Pixels, w: number, h: number, sigma: number): Pixels {
  const k = Math.min(32, Math.floor(sigma / 3));
  if (k < 2) return new Uint8ClampedArray(blurPlane(Float32Array.from(p), w, h, sigma));
  const cw = Math.ceil(w / k), ch = Math.ceil(h / k), small = new Float32Array(cw * ch);
  for (let y = 0; y < h; y++) {
    const row = Math.floor(y / k) * cw;
    for (let x = 0, c = 0, i = y * w; x < w; c++) { let s = 0; const e = Math.min(w, x + k); for (; x < e; x++) s += p[i++]; small[row + c] += s; }
  }
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) small[y * cw + x] /= Math.min(k, w - x * k) * Math.min(k, h - y * k);
  // The reduction and the bilinear enlargement blur a little themselves: take that off.
  const b = blurPlane(small, cw, ch, Math.sqrt(sigma * sigma - k * k / 4) / k);
  const out = new Uint8ClampedArray(w * h), row = new Float32Array(cw + 1);
  const x0 = new Uint32Array(w), fx = new Float32Array(w);
  for (let x = 0; x < w; x++) { const u = Math.min(cw - 1, Math.max(0, (x + 0.5) / k - 0.5)); x0[x] = u; fx[x] = u - x0[x]; }
  for (let y = 0; y < h; y++) {
    const v = Math.min(ch - 1, Math.max(0, (y + 0.5) / k - 0.5)), y0 = Math.floor(v), f = v - y0, a = y0 * cw, c = Math.min(ch - 1, y0 + 1) * cw;
    for (let x = 0; x < cw; x++) row[x] = b[a + x] + (b[c + x] - b[a + x]) * f;
    row[cw] = row[cw - 1];
    for (let x = 0, i = y * w; x < w; x++, i++) { const j = x0[x]; out[i] = row[j] + (row[j + 1] - row[j]) * fx[x]; }
  }
  return out;
}

export function expand(sel: TileImage, radius: number, width: number, height: number): TileImage | null {
  const r = reach(sel, Math.ceil(radius) + 1, width, height, false);
  if (!r) return null;
  const p = sel.read(r), out = new Uint8ClampedArray(p);
  eachDistanceRow(p, r.w, r.h, true, (y, d2) => {
    for (let x = 0, i = y * r.w; x < r.w; x++, i++) { const v = 255 * (radius + 1 - Math.sqrt(d2[x])); if (v > out[i]) out[i] = v; }
  });
  return fromPlane(out, r);
}

export function contract(sel: TileImage, radius: number, width: number, height: number, atBounds = false): TileImage | null {
  const r = reach(sel, 1, width, height, atBounds);
  if (!r) return null;
  const p = sel.read(r), out = new Uint8ClampedArray(p);
  eachDistanceRow(p, r.w, r.h, false, (y, d2) => {
    for (let x = 0, i = y * r.w; x < r.w; x++, i++) { const v = 255 * (Math.sqrt(d2[x]) - radius); if (v < out[i]) out[i] = v; }
  });
  return fromPlane(out, r, { x: 0, y: 0, w: width, h: height });
}

/** A band `size` pixels wide centred on the outline. */
export function border(sel: TileImage, size: number, width: number, height: number): TileImage | null {
  const r = reach(sel, Math.ceil(size / 2) + 1, width, height, false);
  if (!r) return null;
  const p = sel.read(r), out = new Uint8ClampedArray(p.length);
  // Pixel centres sit half a pixel from the edge they touch.
  for (const inside of [true, false]) eachDistanceRow(p, r.w, r.h, inside, (y, d2) => {
    for (let x = 0, i = y * r.w; x < r.w; x++, i++) if (d2[x] > 0) out[i] = 255 * (size / 2 + 1 - Math.sqrt(d2[x]));
  });
  return fromPlane(out, r);
}

/** Majority vote in a (2r+1) square: rounds corners, removes specks, fills pinholes. Straight edges stay sharp. */
export function smooth(sel: TileImage, radius: number, width: number, height: number, atBounds = false): TileImage | null {
  const n = Math.round(radius), r = reach(sel, n + 1, width, height, atBounds);
  if (!r) return null;
  const { w, h } = r, p = sel.read(r), sums = new Uint32Array(w * h), col = new Uint32Array(w), size = 2 * n + 1;
  for (let y = 0; y < h; y++) {
    const o = y * w; let s = 0;
    for (let x = -n; x <= n; x++) s += p[o + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) { sums[o + x] = s; s += p[o + Math.min(w - 1, x + n + 1)] - p[o + Math.max(0, x - n)]; }
  }
  const line = (y: number) => Math.min(h - 1, Math.max(0, y)) * w;
  for (let y = -n; y <= n; y++) { const o = line(y); for (let x = 0; x < w; x++) col[x] += sums[o + x]; }
  for (let y = 0; y < h; y++) {
    const o = y * w, a = line(y + n + 1), b = line(y - n);
    for (let x = 0; x < w; x++) { p[o + x] = 127.5 + (col[x] / (size * size) - 127.5) * size; col[x] += sums[a + x] - sums[b + x]; }
  }
  return fromPlane(p, r, { x: 0, y: 0, w: width, h: height });
}

/** Selection from a layer's transparency. Works tile by tile, so a full-size layer takes milliseconds. */
export function fromAlpha(img: TileImage, width: number, height: number): TileImage | null {
  const tiles = new Map<number, Pixels>();
  for (const [k, t] of img.tiles) {
    const o = new Uint8ClampedArray(TILE * TILE);
    for (let i = 0, j = 3; i < o.length; i++, j += 4) o[i] = t[j];
    tiles.set(k, o);
  }
  return clipToCanvas(new TileImage(1, 0, tiles, img.ox, img.oy), width, height);
}
/** Selection from a layer mask or any coverage image, whatever its fill. */
export function fromMask(mask: TileImage, width: number, height: number): TileImage | null {
  if (!mask.fill) return clipToCanvas(mask, width, height);
  const r = { x: 0, y: 0, w: width, h: height };
  return fromPlane(mask.read(r), r);
}

/** How strongly a colour belongs to a colour range, 0..1. */
export function rangeValue(r: number, g: number, b: number, plus: readonly RGB[], minus: readonly RGB[], fuzziness: number): number {
  const near = (list: readonly RGB[]) => { let d = Infinity; for (const c of list) d = Math.min(d, (r - c.r) ** 2 + (g - c.g) ** 2 + (b - c.b) ** 2); return Math.max(0, 1 - Math.sqrt(d) / (fuzziness + 1)); };
  const v = near(plus);
  return v && minus.length ? v * (1 - near(minus)) : v;
}
/** Every pixel close to the sampled colours. `within` limits the result to an existing selection. */
export function colorRange(width: number, height: number, src: (tx: number, ty: number) => Pixels, plus: readonly RGB[], minus: readonly RGB[], fuzziness: number, invert = false, within: TileImage | null = null): TileImage | null {
  const canvas = { x: 0, y: 0, w: width, h: height };
  // Images reuse colours heavily: remember each one (7 bits a channel) instead of measuring 11M pixels.
  const memo = new Int16Array(1 << 21).fill(-1);
  return buildTiles(canvas, tr => {
    const lim = within && tileAt(within, tr);
    if (within && !lim) return null;
    const px = src(tr.x / TILE, tr.y / TILE), q = intersect(tr, canvas), o = new Uint8ClampedArray(TILE * TILE);
    for (let y = 0; y < q.h; y++) for (let i = y * TILE, e = i + q.w; i < e; i++) {
      const s = i * 4, a = px[s + 3];
      if (!a) continue;
      const r = px[s], g = px[s + 1], b = px[s + 2], k = (r >> 1) << 14 | (g >> 1) << 7 | b >> 1;
      let v = memo[k];
      if (v < 0) { v = Math.round(255 * rangeValue(r, g, b, plus, minus, fuzziness)); if (invert) v = 255 - v; memo[k] = v; }
      o[i] = v * a / 255 * (lim ? lim[i] / 255 : 1);
    }
    return o;
  });
}
