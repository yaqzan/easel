import { apply, boundsOfTransformed, corners, inflate, integerTranslation, intersect, invert, isAffine, isEmpty, mul, scaling, type Mat3, type Point, type Rect } from './geom';
import { keyX, keyY, TILE, tileKey, TileImage, type Pixels } from './tiles';

export type Interpolation = 'nearest' | 'bilinear' | 'bicubic';
export type ResizeMethod = Interpolation | 'bicubicSmoother' | 'bicubicSharper' | 'lanczos';

const cubic = (b: number, c: number) => (x: number) => {
  x = Math.abs(x);
  return x < 1 ? ((12 - 9 * b - 6 * c) * x * x * x + (-18 + 12 * b + 6 * c) * x * x + 6 - 2 * b) / 6
    : x < 2 ? ((-b - 6 * c) * x * x * x + (6 * b + 30 * c) * x * x + (-12 * b - 48 * c) * x + 8 * b + 24 * c) / 6 : 0;
};
const sinc = (x: number) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
const KERNELS: Record<Exclude<ResizeMethod, 'nearest'>, { r: number; f(x: number): number }> = {
  bilinear: { r: 1, f: x => Math.max(0, 1 - Math.abs(x)) },
  bicubic: { r: 2, f: cubic(0, 0.5) },
  bicubicSharper: { r: 2, f: cubic(0, 0.75) },
  bicubicSmoother: { r: 2, f: cubic(1 / 3, 1 / 3) },
  lanczos: { r: 3, f: x => (Math.abs(x) < 3 ? sinc(x) * sinc(x / 3) : 0) },
};

/**
 * Transform an image by m (document space to document space). Masks (ch 1) keep their fill outside.
 * Colour is extended past the content's edge and cut by exact edge coverage, so a full-bleed layer
 * stays opaque to its border and a rotated one gets a clean antialiased edge.
 * `clip` limits the work to a region of the result (whole-pixel moves ignore it). `b` is the content
 * box when img holds only some of the tiles (the worker pool sends just what a band needs).
 */
export function transformImage(img: TileImage, m: Mat3, q: ResizeMethod = 'bicubic', clip?: Rect, b: Rect | null = img.bounds()): TileImage {
  const t = integerTranslation(m);
  if (t) return img.translate(t.x, t.y);
  if (!b) return img;
  m = m.map(v => v / m[8]) as unknown as Mat3;
  const tiny = (v: number, len: number) => Math.abs(v * len) < 1e-3, unit = (v: number) => Math.abs(v - Math.round(v)) < 1e-6 && Math.abs(v) < 1.5;
  if (isAffine(m)) {
    const [a, k, , d, e] = m;
    if ([a, k, d, e].every(unit) && Math.abs(Math.round(a * e - k * d)) === 1 && (Math.round(a) === 0) !== (Math.round(k) === 0)) return turn(img, m);
    if (tiny(k, b.h) && tiny(d, b.w)) return scaleImage(img, b, m, q, clip);
    if (tiny(a, b.w) && tiny(e, b.h)) { const flip: Mat3 = [0, 1, 0, 1, 0, 0, 0, 0, 1]; return scaleImage(turn(img, flip), { x: b.y, y: b.x, w: b.h, h: b.w }, mul(m, flip), q, clip); }
  }
  return warp(img, b, m, q === 'nearest' || q === 'bilinear' ? q : 'bicubic', clip);
}

/** Resize about the document origin, as Image Size does. */
export const resize = (img: TileImage, sx: number, sy: number, method: ResizeMethod = 'lanczos'): TileImage =>
  transformImage(img, scaling(sx, sy), method);

/** Flips and quarter turns move whole tiles, so they are exact and fast. Half-pixel centres round. */
function turn(img: TileImage, m: Mat3): TileImage {
  const [a, b, , d, e] = m.map(Math.round);
  const o = apply(m, img.ox, img.oy), ox = Math.round(o.x + (a + b < 0 ? -TILE : 0)), oy = Math.round(o.y + (d + e < 0 ? -TILE : 0));
  const tiles = new Map<number, Pixels>(), done = new Map<Pixels, Pixels>(), last = TILE - 1;
  const start = (a + b < 0 ? last : 0) + (d + e < 0 ? last : 0) * TILE, dx = a + d * TILE, dy = b + e * TILE;
  for (const [k, t] of img.tiles) {
    let n = done.get(t);
    if (!n) {
      done.set(t, (n = new Uint8ClampedArray(t.length)));
      const s = img.ch === 4 ? new Uint32Array(t.buffer, t.byteOffset, TILE * TILE) : t, w = img.ch === 4 ? new Uint32Array(n.buffer) : n;
      for (let y = 0, i = 0; y < TILE; y++) for (let x = 0, j = start + y * dy; x < TILE; x++, j += dx) w[j] = s[i++];
    }
    tiles.set(tileKey(a * keyX(k) + b * keyY(k), d * keyX(k) + e * keyY(k)), n);
  }
  return new TileImage(img.ch, img.fill, tiles, ox, oy);
}

// ---- axis-aligned scaling: separable, filter widened when shrinking ------------------------------

interface Axis { o0: number; n: number; start: Int32Array; count: Int32Array; w: Float32Array; stride: number; cov: Float32Array; lo: number; hi: number }
/** Resampling weights for one axis: out = a*in + c, over source [s0, s0+len). */
function axis(a: number, c: number, s0: number, len: number, method: ResizeMethod, clip0: number, clip1: number, bleed: boolean): Axis {
  const snap = (v: number) => (Math.abs(v - Math.round(v)) < 1e-3 ? Math.round(v) : v);
  const lo = snap(Math.min(a * s0, a * (s0 + len)) + c), hi = snap(Math.max(a * s0, a * (s0 + len)) + c);
  const o0 = Math.max(Math.floor(lo), clip0), n = Math.max(0, Math.min(Math.ceil(hi), clip1) - o0);
  const k = method === 'nearest' ? null : KERNELS[method], fs = Math.max(1, 1 / Math.abs(a)), sup = k ? k.r * fs : 0.5, stride = Math.min(len, Math.ceil(sup * 2) + 2);
  const start = new Int32Array(n), count = new Int32Array(n), w = new Float32Array(n * stride), cov = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = (o0 + i + 0.5 - c) / a - s0, full = Math.min(hi, o0 + i + 1) - Math.max(lo, o0 + i);
    cov[i] = bleed ? 1 : k ? full : full >= 0.5 || hi - lo < 1 ? 1 : 0;
    if (!k) { start[i] = Math.min(len - 1, Math.max(0, Math.floor(p))); count[i] = 1; w[i * stride] = 1; continue; }
    const j0 = Math.ceil(p - sup - 0.5), j1 = Math.floor(p + sup - 0.5), first = Math.min(len - 1, Math.max(0, j0)), last = Math.min(len - 1, Math.max(0, j1));
    let sum = 0;
    for (let j = j0; j <= j1; j++) { const v = k.f((j + 0.5 - p) / fs); w[i * stride + Math.min(last, Math.max(first, j)) - first] += v; sum += v; }
    for (let j = 0; j <= last - first; j++) w[i * stride + j] /= sum;
    start[i] = first; count[i] = last - first + 1;
  }
  return { o0, n, start, count, w, stride, cov, lo, hi };
}

/** Premultiply one source row into floats. False when it is all transparent. */
function loadRow(src: Pixels, s: number, row: Float32Array, ch: number): boolean {
  if (ch === 1) { for (let i = 0; i < row.length; i++) row[i] = src[s + i]; return true; }
  let any = false;
  for (let i = 0; i < row.length; i += 4, s += 4) {
    const a = src[s + 3];
    if (!a) { row[i] = row[i + 1] = row[i + 2] = row[i + 3] = 0; continue; }
    any = true;
    const f = a / 255; row[i] = src[s] * f; row[i + 1] = src[s + 1] * f; row[i + 2] = src[s + 2] * f; row[i + 3] = a;
  }
  return any;
}
function filterRow(row: Float32Array, { n, start, count, w: W, stride }: Axis, out: Float32Array, d: number, ch: number): void {
  for (let x = 0; x < n; x++) {
    let w = x * stride;
    const end = w + count[x];
    if (ch === 4) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let i = start[x] * 4; w < end; w++, i += 4) { const k = W[w]; r += row[i] * k; g += row[i + 1] * k; b += row[i + 2] * k; a += row[i + 3] * k; }
      out[d] = r; out[d + 1] = g; out[d + 2] = b; out[d + 3] = a; d += 4;
    } else { let v = 0; for (let i = start[x]; w < end; w++, i++) v += row[i] * W[w]; out[d++] = v; }
  }
}
function addRow(acc: Float32Array, src: Float32Array, s: number, k: number): void { for (let i = 0; i < acc.length; i++, s++) acc[i] += src[s] * k; }

/** `bleed` leaves border pixels fully covered. */
function scaleImage(img: TileImage, b: Rect, m: Mat3, method: ResizeMethod, clip?: Rect, bleed = false): TileImage {
  const { ch, fill } = img, inf = Infinity;
  const X = axis(m[0], m[2], b.x, b.w, method, clip?.x ?? -inf, clip ? clip.x + clip.w : inf, bleed);
  const Y = axis(m[4], m[5], b.y, b.h, method, clip?.y ?? -inf, clip ? clip.y + clip.h : inf, bleed);
  if (!X.n || !Y.n) return TileImage.empty(ch, fill);
  const tiles = new Map<number, Pixels>(), row = new Float32Array(b.w * ch), acc = new Float32Array(X.n * ch), alpha = ch === 4;
  for (let ty = 0; ty * TILE < Y.n; ty++) {
    const y0 = ty * TILE, y1 = Math.min(Y.n, y0 + TILE);
    let s0 = inf, s1 = -inf;
    for (let y = y0; y < y1; y++) { s0 = Math.min(s0, Y.start[y]); s1 = Math.max(s1, Y.start[y] + Y.count[y]); }
    // Horizontal pass over just the source rows this band needs (premultiplied floats).
    const src = img.read({ x: b.x, y: b.y + s0, w: b.w, h: s1 - s0 }), tmp = new Float32Array((s1 - s0) * X.n * ch), empty = new Uint8Array(s1 - s0);
    for (let y = s0; y < s1; y++) {
      if (!loadRow(src, (y - s0) * b.w * ch, row, ch)) { empty[y - s0] = 1; continue; }
      filterRow(row, X, tmp, (y - s0) * X.n * ch, ch);
    }
    const band: (Pixels | undefined)[] = [];
    for (let y = y0; y < y1; y++) {
      acc.fill(0);
      let any = false;
      for (let j = 0; j < Y.count[y]; j++) {
        const sy = Y.start[y] + j - s0, k = Y.w[y * Y.stride + j];
        if (empty[sy]) continue;
        any = true;
        addRow(acc, tmp, sy * X.n * ch, k);
      }
      if (!any) continue;
      for (let tx = 0; tx * TILE < X.n; tx++) {
        let t = band[tx];
        const x0 = tx * TILE, x1 = Math.min(X.n, x0 + TILE);
        let d = (y - y0) * TILE * ch;
        if (!t) {
          let used = !alpha;
          for (let x = x0; x < x1 && !used; x++) used = acc[x * 4 + 3] > 0.4;
          if (!used) continue;
          band[tx] = t = new Uint8ClampedArray(TILE * TILE * ch);
          if (fill) t.fill(fill);
        }
        for (let x = x0; x < x1; x++, d += ch) {
          const cov = X.cov[x] * Y.cov[y];
          if (!alpha) { t[d] = fill + (acc[x] - fill) * cov; continue; }
          const s = x * 4, a = acc[s + 3];
          if (a <= 0.4) continue;
          const f = 255 / a;
          t[d] = acc[s] * f; t[d + 1] = acc[s + 1] * f; t[d + 2] = acc[s + 2] * f; t[d + 3] = a * cov;
        }
      }
    }
    band.forEach((t, tx) => { if (t && used(t, ch, fill)) tiles.set(tileKey(tx, ty), t); });
  }
  return new TileImage(ch, fill, tiles, X.o0, Y.o0);
}
function used(t: Pixels, ch: number, fill: number): boolean {
  if (ch === 4) { for (let i = 3; i < t.length; i += 4) if (t[i]) return true; return false; }
  for (let i = 0; i < t.length; i++) if (t[i] !== fill) return true;
  return false;
}

// ---- rotation, skew, perspective -----------------------------------------------------------------

const PHASES = 1024, luts = new Map<string, Float32Array>();
/** `taps` weights per sub-pixel phase. */
function lut(q: 'bilinear' | 'bicubic', taps: number): Float32Array {
  let l = luts.get(q);
  if (!l) {
    luts.set(q, (l = new Float32Array((PHASES + 1) * taps)));
    for (let p = 0; p <= PHASES; p++) for (let i = 0; i < taps; i++) l[p * taps + i] = KERNELS[q].f(i - (taps / 2 - 1) - p / PHASES);
  }
  return l;
}
const PAD = 2;

function warp(img: TileImage, b: Rect, m: Mat3, q: Interpolation, clip?: Rect): TileImage {
  const quad = corners(b).map(p => apply(m, p.x, p.y)), { ch, fill } = img;
  let out = boundsOfTransformed(m, b);
  if (clip) out = intersect(out, clip);
  if (isEmpty(out)) return TileImage.empty(ch, fill);
  // Shrink along the source axes first (properly filtered), so the warp itself never skips pixels.
  let src = img, sr = b;
  if (q !== 'nearest') {
    const scales = corners(b).map(p => localScale(m, p)), kx = Math.min(1, Math.max(...scales.map(s => s.x))), ky = Math.min(1, Math.max(...scales.map(s => s.y)));
    if (kx < 0.98 || ky < 0.98) {
      const pre = scaling(Math.max(kx, 0.5 / b.w), Math.max(ky, 0.5 / b.h));
      const back = sourceOf(m, out);
      src = scaleImage(img, b, pre, q, back ? intersect(inflate(boundsOfTransformed(pre, back), 4), boundsOfTransformed(pre, b)) : undefined, true);
      sr = boundsOfTransformed(pre, b);
      m = mul(m, invert(pre)!);
    }
  }
  const inv = invert(m);
  if (!inv) return TileImage.empty(ch, fill);
  // Only the part of the source this piece of the result looks at.
  const back = sourceOf(m, out), all = inflate(sr, PAD), r = back ? intersect(inflate(back, PAD + 2), all) : all;
  if (isEmpty(r)) return TileImage.empty(ch, fill);
  const W = r.w, H = r.h, px = src.read(r);
  extend(px, W, H, ch, sr.x - r.x, sr.y - r.y, r.x + r.w - sr.x - sr.w, r.y + r.h - sr.y - sr.h);
  const edges = quadEdges(quad), tiles = new Map<number, Pixels>(), taps = q === 'bicubic' ? 4 : 2, affine = isAffine(inv);
  const c: Warp = { px, W, ch, fill, inv, edges, taps, lut: q === 'nearest' ? null : lut(q, taps), u0: -r.x, v0: -r.y, uMin: sr.x - r.x - 0.5, vMin: sr.y - r.y - 0.5, uMax: sr.x - r.x + sr.w - 0.5, vMax: sr.y - r.y + sr.h - 0.5 };
  for (let ty = 0; ty * TILE < out.h; ty++) for (let tx = 0; tx * TILE < out.w; tx++) {
    const tr = { x: out.x + tx * TILE, y: out.y + ty * TILE, w: TILE, h: TILE };
    if (ch === 4 && affine) {
      const back = inflate(boundsOfTransformed(inv, tr), 3);
      let hit = false;
      src.eachTile(back, () => { hit = true; });
      if (!hit) continue;
    }
    // Perspective still shrinks unevenly across the image: average several samples where it does.
    const steps = corners(tr).map(p => localScale(inv, p)), n = (k: 'x' | 'y') => (q === 'nearest' ? 1 : Math.min(8, Math.max(1, Math.ceil(Math.max(...steps.map(s => s[k])) - 0.5))));
    const t = warpTile(c, tr, intersect(tr, out), n('x'), n('y'));
    if (t) tiles.set(tileKey(tx, ty), t);
  }
  return new TileImage(ch, fill, tiles, out.x, out.y);
}
/** Bounds of what m sends into `out`. Null when part of `out` lies past the horizon, where bounds mean nothing. */
export function sourceOf(m: Mat3, out: Rect): Rect | null {
  const v = invert(m), w = v && corners(out).map(p => v[6] * p.x + v[7] * p.y + v[8]);
  return w && (w.every(x => x > 1e-9) || w.every(x => x < -1e-9)) ? boundsOfTransformed(v, out) : null;
}

interface Warp { px: Pixels; W: number; ch: 1 | 4; fill: number; inv: Mat3; edges: Edges; taps: number; lut: Float32Array | null; u0: number; v0: number; uMin: number; vMin: number; uMax: number; vMax: number }
function warpTile({ px, W, ch, fill, inv, edges, taps, lut: L, u0, v0, uMin, vMin, uMax, vMax }: Warp, tr: Rect, part: Rect, nx: number, ny: number): Pixels | null {
  const [ia, ib, ic, id, ie, ig, ip, iq, ir] = inv, half = taps / 2 - 1, ns = nx * ny, nn = 1 / ns;
  const t = new Uint8ClampedArray(TILE * TILE * ch);
  if (fill) t.fill(fill);
  let any = false;
  for (let y = part.y; y < part.y + part.h; y++) {
    const span = rowSpan(edges, y + 0.5, part.x, part.x + part.w);
    if (!span) continue;
    let d = ((y - tr.y) * TILE + span[0] - tr.x) * ch;
    for (let x = span[0]; x < span[1]; x++, d += ch) {
      let cov = 1;
      if (x < span[2] || x >= span[3]) { cov = coverage(edges, x + 0.5, y + 0.5); if (!L) cov = cov >= 0.5 ? 1 : 0; if (cov <= 0) continue; }
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < ns; k++) {
        const X = x + (k % nx + 0.5) / nx, Y = y + (Math.floor(k / nx) + 0.5) / ny, w = ip * X + iq * Y + ir;
        let u = (ia * X + ib * Y + ic) / w + u0 - 0.5, v = (id * X + ie * Y + ig) / w + v0 - 0.5;
        u = u < uMin ? uMin : u > uMax ? uMax : u; v = v < vMin ? vMin : v > vMax ? vMax : v;
        if (!L) {
          const s = (Math.min(vMax - 0.5, Math.round(v)) * W + Math.min(uMax - 0.5, Math.round(u))) * ch;
          if (ch === 4) { a = px[s + 3]; r = px[s] * a; g = px[s + 1] * a; b = px[s + 2] * a; } else a = px[s];
          continue;
        }
        const iu = Math.floor(u), iv = Math.floor(v), pu = Math.round((u - iu) * PHASES) * taps, pv = Math.round((v - iv) * PHASES) * taps;
        let s = ((iv - half) * W + iu - half) * ch;
        if (ch === 1) { for (let j = 0; j < taps; j++, s += W - taps) for (let i = 0; i < taps; i++, s++) a += px[s] * L[pu + i] * L[pv + j]; continue; }
        if (taps === 2) { for (let j = 0; j < 2; j++, s += (W - 2) * 4) for (let i = 0; i < 2; i++, s += 4) { const pa = px[s + 3]; if (pa) { const f = L[pu + i] * L[pv + j] * pa; r += px[s] * f; g += px[s + 1] * f; b += px[s + 2] * f; a += f; } } continue; }
        const w0 = L[pu], w1 = L[pu + 1], w2 = L[pu + 2], w3 = L[pu + 3];
        for (let j = 0; j < 4; j++, s += W * 4) {
          const wy = L[pv + j], a0 = px[s + 3], a1 = px[s + 7], a2 = px[s + 11], a3 = px[s + 15];
          if (!(a0 | a1 | a2 | a3)) continue;
          const f0 = w0 * wy * a0, f1 = w1 * wy * a1, f2 = w2 * wy * a2, f3 = w3 * wy * a3;
          r += px[s] * f0 + px[s + 4] * f1 + px[s + 8] * f2 + px[s + 12] * f3;
          g += px[s + 1] * f0 + px[s + 5] * f1 + px[s + 9] * f2 + px[s + 13] * f3;
          b += px[s + 2] * f0 + px[s + 6] * f1 + px[s + 10] * f2 + px[s + 14] * f3;
          a += f0 + f1 + f2 + f3;
        }
      }
      a *= nn;
      if (ch === 1) { t[d] = fill + (a - fill) * cov; any ||= t[d] !== fill; continue; }
      if (a <= 0.4) continue;
      const f = nn / a;
      t[d] = r * f; t[d + 1] = g * f; t[d + 2] = b * f; t[d + 3] = a * cov; any = true;
    }
  }
  return any ? t : null;
}

/** Repeat the content's border into the padding: that many columns or rows on each side, none where it is negative. */
function extend(px: Pixels, W: number, H: number, ch: number, left: number, top: number, right: number, bottom: number): void {
  const copy = (to: number, from: number, n: number) => px.copyWithin(to * ch, from * ch, (from + n) * ch);
  for (let y = 0; y < H; y++) {
    for (let p = 0; p < left; p++) copy(y * W + p, y * W + left, 1);
    for (let p = 0; p < right; p++) copy(y * W + W - 1 - p, y * W + W - 1 - right, 1);
  }
  for (let p = 0; p < top; p++) copy(p * W, top * W, W);
  for (let p = 0; p < bottom; p++) copy((H - 1 - p) * W, (H - 1 - bottom) * W, W);
}
/** How long a one-pixel step along x and along y becomes at a point. */
export function localScale(m: Mat3, p: Point): Point {
  const w = m[6] * p.x + m[7] * p.y + m[8], q = apply(m, p.x, p.y);
  return { x: Math.hypot(m[0] - q.x * m[6], m[3] - q.y * m[6]) / Math.abs(w), y: Math.hypot(m[1] - q.x * m[7], m[4] - q.y * m[7]) / Math.abs(w) };
}

/** Unit-normal line equations, positive inside; opposite edges are 0/2 and 1/3. */
type Edges = readonly (readonly [number, number, number])[];
function quadEdges(q: readonly Point[]): Edges {
  let area = 0;
  for (let i = 0; i < 4; i++) { const p = q[i], n = q[(i + 1) % 4]; area += p.x * n.y - n.x * p.y; }
  const s = area < 0 ? -1 : 1;
  return q.map((p, i) => {
    const n = q[(i + 1) % 4], dx = n.x - p.x, dy = n.y - p.y, l = Math.hypot(dx, dy) || 1, A = (-dy / l) * s, B = (dx / l) * s;
    return [A, B, -(A * p.x + B * p.y)] as const;
  });
}
function coverage(e: Edges, x: number, y: number): number {
  const c = (i: number) => { const d = e[i][0] * x + e[i][1] * y + e[i][2] + 0.5; return d < 0 ? 0 : d > 1 ? 1 : d; };
  return Math.max(0, c(0) + c(2) - 1) * Math.max(0, c(1) + c(3) - 1);
}
/** [first, end, firstFull, endFull): pixels the quad touches on this row, and those it covers entirely. */
function rowSpan(e: Edges, y: number, x0: number, x1: number): [number, number, number, number] | null {
  let a = x0, b = x1, c = x0, d = x1;
  for (const [A, B, C] of e) {
    const k = B * y + C;
    if (Math.abs(A) < 1e-9) { if (k <= -0.5) return null; if (k < 0.5) d = c; continue; }
    const touch = (-0.5 - k) / A - 0.5, full = (0.5 - k) / A - 0.5;
    if (A > 0) { a = Math.max(a, Math.floor(touch)); c = Math.max(c, Math.ceil(full)); } else { b = Math.min(b, Math.ceil(touch) + 1); d = Math.min(d, Math.floor(full) + 1); }
  }
  return a < b ? [a, b, c < d ? c : b, c < d ? d : b] : null;
}
