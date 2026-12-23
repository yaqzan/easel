import type { Pixels } from '../../core/tiles';

/**
 * Hides the edge of a fill. Models never give the surroundings back exactly: a white page comes back slightly grey,
 * a whole picture a little darker, and that shows as a box around the selection.
 *
 * Tone: the drift (picture sent - picture made) is read in a thin ring around the selection, sorted by brightness, and
 * spread inward over a pyramid. Only what looks like drift counts, so new content that touches the edge stays as it is.
 * Last pixels: where the corrected fill already agrees with the picture underneath, it dissolves into it.
 */

/** Pixels outside the selection that are read (Z-Image redraws 16), and where Qwen's red line may linger. */
const RING = 14, LINE = 6;
/** The evidence grid: cells of 4 px, 9 levels of brightness, and per entry drift R G B, weight, votes, hue R-G B-G. */
const CELL = 4, BINS = 9, CH = 7, ENTRY = BINS * CH;
/** A drift this small (of 255) is ordinary in any fill. Applying it by mistake does no harm. */
const SMALL = 14;
/** Pixels of dissolve at the edge. */
const FEATHER = 8;
const TINY = 1e-20;

/** 1 below a, 0 above b, smooth between. */
const fall = (x: number, a: number, b: number): number => { const t = Math.min(1, Math.max(0, (b - x) / (b - a))); return t * t * (3 - 2 * t); };
const spread = (a: number, b: number, c: number): number => Math.max(a, b, c) - Math.min(a, b, c);
const most = (a: number, b: number, c: number): number => Math.max(Math.abs(a), Math.abs(b), Math.abs(c));
function median(v: Float32Array): number { v.sort(); const n = v.length; return n ? (v[(n - 1) >> 1] + v[n >> 1]) / 2 : 0; }

/** Gaussian over w x h with `ch` values per pixel; edges mirrored. */
function blur(px: Float32Array, w: number, h: number, ch: number, sigma: number): Float32Array {
  const r = Math.floor(3 * sigma + 0.5), k = Float32Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma))), sum = k.reduce((a, b) => a + b, 0);
  const pass = (from: Float32Array, n: number, step: number, lines: number, next: number): Float32Array => {
    const to = new Float32Array(from.length), at = new Int32Array(n + 2 * r);
    for (let i = 0; i < at.length; i++) { const m = (((i - r) % (2 * n)) + 2 * n) % (2 * n); at[i] = (m < n ? m : 2 * n - 1 - m) * step; }
    for (let l = 0; l < lines; l++) for (let c = 0; c < ch; c++) {
      const base = l * next + c;
      for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j <= 2 * r; j++) s += k[j] * from[base + at[i + j]]; to[base + i * step] = s / sum; }
    }
    return to;
  };
  return pass(pass(px, w, ch, h, w * ch), h, w * ch, w, ch);
}

/** Distance of every pixel to the nearest one where `to` is set. */
function distance(to: Uint8Array, w: number, h: number): Float32Array {
  const d = Float32Array.from(to, v => (v ? 0 : 1e12)), n = Math.max(w, h), f = new Float64Array(n), at = new Int32Array(n), z = new Float64Array(n + 1);
  // Lower envelope of parabolas, one axis at a time (Felzenszwalb and Huttenlocher).
  const line = (start: number, step: number, len: number): void => {
    for (let i = 0; i < len; i++) f[i] = d[start + i * step];
    let k = 0; at[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < len; q++) {
      let s = 0;
      for (;;) { const v = at[k]; s = (f[q] + q * q - f[v] - v * v) / (2 * (q - v)); if (s > z[k]) break; k--; }
      at[++k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; d[start + q * step] = (q - at[k]) ** 2 + f[at[k]]; }
  };
  for (let x = 0; x < w; x++) line(x, w, h);
  for (let y = 0; y < h; y++) line(y * w, 1, w);
  for (let i = 0; i < d.length; i++) d[i] = Math.sqrt(d[i]);
  return d;
}

interface Grid { a: Float32Array; nx: number; ny: number }
/** Share evidence with the neighbouring brightness levels. */
function leak({ a, nx, ny }: Grid, m: number): Grid {
  const out = new Float32Array(a.length);
  for (let o = 0; o < a.length; o += ENTRY) for (let b = 0; b < BINS; b++) {
    const at = o + b * CH, lo = o + Math.max(0, b - 1) * CH, hi = o + Math.min(BINS - 1, b + 1) * CH;
    for (let c = 0; c < CH; c++) out[at + c] = a[at + c] * (1 - 2 * m) + (a[lo + c] + a[hi + c]) * m;
  }
  return { a: out, nx, ny };
}
function halve(g: Grid): Grid {
  const nx = Math.max(1, g.nx >> 1), ny = Math.max(1, g.ny >> 1), out = new Float32Array(nx * ny * ENTRY), sx = g.nx > 1 ? 1 : 0, sy = g.ny > 1 ? 1 : 0;
  for (let y = 0; y < g.ny; y++) for (let x = 0; x < g.nx; x++) {
    const from = (y * g.nx + x) * ENTRY, to = ((y >> sy) * nx + (x >> sx)) * ENTRY;
    for (let i = 0; i < ENTRY; i++) out[to + i] += g.a[from + i] / 4;
  }
  return leak({ a: out, nx, ny }, 0.3);
}
/** fine += half of coarse, enlarged smoothly. */
function addCoarse(fine: Grid, coarse: Grid): void {
  // Each fine cell takes 3/4 of the cell it lies in and 1/4 of the nearest neighbour, on each axis.
  const near = (i: number, n: number, half: boolean): [number, number] => (half ? [i >> 1, Math.min(n - 1, Math.max(0, (i >> 1) + (i & 1 ? 1 : -1)))] : [i, i]);
  for (let y = 0; y < fine.ny; y++) {
    const [y0, y1] = near(y, coarse.ny, fine.ny > coarse.ny);
    for (let x = 0; x < fine.nx; x++) {
      const [x0, x1] = near(x, coarse.nx, fine.nx > coarse.nx), to = (y * fine.nx + x) * ENTRY;
      const a = (y0 * coarse.nx + x0) * ENTRY, b = (y0 * coarse.nx + x1) * ENTRY, c = (y1 * coarse.nx + x0) * ENTRY, d = (y1 * coarse.nx + x1) * ENTRY, k = coarse.a;
      for (let i = 0; i < ENTRY; i++) fine.a[to + i] += 0.5 * (0.5625 * k[a + i] + 0.1875 * (k[b + i] + k[c + i]) + 0.0625 * k[d + i]);
    }
  }
}

/** How far the model shifted the picture as a whole, well away from the selection: brightness and colour cast. */
function shift(src: Pixels, raw: Pixels, w: number, h: number, near: { x0: number; y0: number; x1: number; y1: number }): [number, number] {
  const bw = w >> 2, bh = h >> 2, light = new Float32Array(bw * bh), cast = new Float32Array(bw * bh);
  let n = 0;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    if (y >= near.y0 >> 2 && y < (near.y1 + 3) >> 2 && x >= near.x0 >> 2 && x < (near.x1 + 3) >> 2) continue;
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < 4; j++) for (let i = ((y * 4 + j) * w + x * 4) * 4, e = i + 16; i < e; i += 4) { r += src[i] - raw[i]; g += src[i + 1] - raw[i + 1]; b += src[i + 2] - raw[i + 2]; }
    light[n] = Math.abs(r + g + b) / 48; cast[n++] = spread(r, g, b) / 16;
  }
  return n > 200 ? [median(light.subarray(0, n)), median(cast.subarray(0, n))] : [0, 0];
}

/** `src` is the picture the model got, `raw` what it made (both RGBA), `mask` the selection at that size. Returns raw, corrected where it is selected. */
export function hideSeam(src: Pixels, raw: Pixels, mask: Pixels, width: number, height: number): Pixels {
  const full = new Uint8ClampedArray(raw);
  let x0 = width, y0 = height, x1 = 0, y1 = 0, top = 0;
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) if (mask[i]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); top = Math.max(top, mask[i]); }
  if (!top) return full;
  const box = (p: number) => ({ x0: Math.max(0, x0 - p), y0: Math.max(0, y0 - p), x1: Math.min(width, x1 + p), y1: Math.min(height, y1 + p) });
  // Drift near the edge runs up to about twice the usual one.
  const [l, c0] = shift(src, raw, width, height, box(28));
  // Models shift a picture by up to 19 on their own. This much was asked for, like "make it night".
  if (l > 35) return full;
  const light = SMALL + 2.5 * l, cast = SMALL + 2 * c0;

  // 1. The ring starts at the half-selected line: further out on a soft edge the model was hardly allowed to redraw.
  const cut = box(RING + 6), w = cut.x1 - cut.x0, h = cut.y1 - cut.y0, size = w * h, home = (i: number) => ((cut.y0 + Math.floor(i / w)) * width + cut.x0 + (i % w));
  const at = Int32Array.from({ length: size }, (_, i) => home(i)), out = Uint8Array.from(at, p => (mask[p] < top / 2 ? 1 : 0)), dist = distance(out.map(v => 1 - v), w, h);
  const d = new Float32Array(size * 4), reds = new Float32Array(size), redness = (i: number) => (d[i * 4 + 1] + d[i * 4 + 2]) / 2 - d[i * 4];
  let n = 0;
  for (let i = 0; i < size; i++) {
    const p = at[i] * 4;
    for (let c = 0; c < 3; c++) d[i * 4 + c] = src[p + c] - raw[p + c];
    d[i * 4 + 3] = out[i];
    if (out[i] && dist[i] > LINE && dist[i] <= RING) reds[n++] = redness(i);
  }
  const usual = n ? median(reds.subarray(0, n)) : NaN, soft = new Float32Array(size * 4);
  for (let i = 0; i < size; i++) {
    // Redder than the rest: a leftover of the line, no vote.
    if (n && out[i] && dist[i] <= LINE) d[i * 4 + 3] = fall(redness(i) - usual, 12, 24);
    for (let c = 0; c < 3; c++) soft[i * 4 + c] = d[i * 4 + c] * d[i * 4 + 3];
    soft[i * 4 + 3] = d[i * 4 + 3];
  }
  const mean = blur(soft, w, h, 4, 2);

  // 2. Evidence into the grid.
  const cells = (len: number) => 2 ** Math.ceil(Math.log2(Math.max(1, len / CELL))), nx = cells(w), ny = cells(h);
  let g: Grid = { a: new Float32Array(nx * ny * ENTRY), nx, ny }, votes = 0, sum = 0;
  const level = (p: number) => Math.min(BINS - 1.001, (raw[p] + raw[p + 1] + raw[p + 2]) / 765 * (BINS - 1));
  for (let i = 0; i < size; i++) {
    if (!out[i] || dist[i] > RING) continue;
    const q = i * 4, m = mean[q + 3] + 1e-6, r = mean[q] / m, gr = mean[q + 1] / m, b = mean[q + 2] / m;
    // Nearest counts most, outlines little.
    const same = fall(most(d[q] - r, d[q + 1] - gr, d[q + 2] - b), 14, 40), vote = d[q + 3] * Math.exp(-dist[i] / 6) * (0.2 + 0.8 * same);
    if (vote <= 1e-4) continue;
    const weight = vote * same * fall(Math.abs(r + gr + b) / 3, light, 1.5 * light) * fall(spread(r, gr, b), cast, 1.5 * cast);
    votes += vote; sum += weight;
    const p = at[i] * 4, lv = level(p), k = Math.floor(lv), f = lv - k, o = ((Math.floor(i / w) >> 2) * nx + ((i % w) >> 2)) * ENTRY + k * CH;
    const e = [d[q] * weight, d[q + 1] * weight, d[q + 2] * weight, weight, vote, (raw[p] - raw[p + 1]) * weight, (raw[p + 2] - raw[p + 1]) * weight];
    for (let c = 0; c < CH; c++) { g.a[o + c] += e[c] * (1 - f); g.a[o + CH + c] += e[c] * f; }
  }
  if (!(sum > 0)) return full;
  /** How much of the edge looks like plain drift. */
  const share = sum / votes;

  // 3. Spread inward: add up all scales, each half as strong as the next finer, then normalise.
  const levels = [leak(g, 0.1)];
  while (levels.at(-1)!.nx > 1 || levels.at(-1)!.ny > 1) levels.push(halve(levels.at(-1)!));
  g = levels.pop()!;
  while (levels.length) { const fine = levels.pop()!; addCoarse(fine, g); g = fine; }
  const entries = nx * ny * BINS, a = g.a, both = new Float32Array(entries * 2);
  for (let i = 0; i < entries; i++) { both[i * 2] = a[i * CH + 3]; both[i * 2 + 1] = a[i * CH + 4]; }
  const around = blur(both, nx, ny, BINS * 2, 2.5), everywhere = SMALL / light * (1 - fall(share, 0.3, 0.5));
  for (let i = 0; i < entries; i++) {
    const o = i * CH, s = Math.max(a[o + 3], TINY);
    for (const c of [0, 1, 2, 5, 6]) a[o + c] /= s;
    // The neighbourhood's share of drift-like votes. A small drift goes everywhere, or a pale object cut by the edge gets two tones.
    const trust = fall(1 - around[i * 2] / Math.max(around[i * 2 + 1], TINY), 0.1, 0.8), small = fall(most(a[o], a[o + 1], a[o + 2]), SMALL, 2 * SMALL) * everywhere;
    for (let c = 0; c < 3; c++) a[o + c] *= Math.max(trust, small);
  }

  // 4. Read the grid back at every selected pixel and correct it.
  const deep = distance(out, w, h), fill = new Float32Array(size * 3), left = new Float32Array(size * 3), v = new Float64Array(CH);
  for (let i = 0; i < size; i++) {
    const p = at[i] * 4;
    for (let c = 0; c < 3; c++) fill[i * 3 + c] = raw[p + c];
    if (mask[at[i]]) {
      const place = (q: number, len: number) => Math.min(Math.max(0, len - 1.001), Math.max(0, (q + 0.5) / CELL - 0.5));
      const gy = place(Math.floor(i / w), ny), gx = place(i % w, nx), lv = level(p), iy = Math.floor(gy), ix = Math.floor(gx), k = Math.floor(lv), fy = gy - iy, fx = gx - ix, fk = lv - k;
      v.fill(0);
      for (let q = 0; q < 8; q++) {
        const f = (q & 1 ? fy : 1 - fy) * (q & 2 ? fx : 1 - fx) * (q & 4 ? fk : 1 - fk);
        if (!f) continue;
        const o = ((iy + (q & 1)) * nx + ix + ((q >> 1) & 1)) * ENTRY + (k + (q >> 2)) * CH;
        for (let c = 0; c < CH; c++) v[c] += a[o + c] * f;
      }
      // Only colours like those in the ring. If much of the edge is new content, a large drift fades out 24 to 96 px in.
      const hue = Math.hypot(raw[p] - raw[p + 1] - v[5], raw[p + 2] - raw[p + 1] - v[6]);
      const amount = fall(hue, 20, 45) * Math.max(fall(deep[i], 24, 96), 1 - fall(share, 0.72, 0.85), fall(most(v[0], v[1], v[2]), SMALL, 2 * SMALL));
      for (let c = 0; c < 3; c++) fill[i * 3 + c] = Math.min(255, Math.max(0, raw[p + c] + v[c] * amount));
    }
    for (let c = 0; c < 3; c++) left[i * 3 + c] = src[p + c] - fill[i * 3 + c];
  }

  // 5. The last pixels dissolve into the picture where both already show the same thing.
  const apart = blur(left, w, h, 3, 2);
  for (let i = 0; i < size; i++) {
    if (!mask[at[i]]) continue;
    const q = i * 3, t = deep[i] < FEATHER ? fall(deep[i], 0, FEATHER) * fall(most(apart[q], apart[q + 1], apart[q + 2]), 5, 14) : 0;
    for (let c = 0; c < 3; c++) full[at[i] * 4 + c] = fill[q + c] + t * left[q + c];
  }
  return full;
}
