/** Fast building blocks for filters and layer styles. Planes are row-major Float32, usually 0..255. */

/** Box of radius r with fractional end weight f (0 = plain box of 2r+1 pixels), `passes` times in x then y. Edges repeat. */
export function boxes(src: Float32Array, w: number, h: number, r: number, f: number, passes: number): Float32Array {
  const out = new Float32Array(src.length), k = 1 / (2 * r + 1 + 2 * f), pad = passes * (r + 1);
  let a = new Float32Array(w + 2 * pad), b = new Float32Array(w + 2 * pad);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    a.fill(src[o], 0, pad); a.set(src.subarray(o, o + w), pad); a.fill(src[o + w - 1], pad + w);
    for (let p = 0, lo = r + 1, hi = w + 2 * pad - r - 1; p < passes; p++, lo += r + 1, hi -= r + 1) {
      let s = 0;
      for (let i = lo - r; i < lo + r; i++) s += a[i];
      for (let i = lo; i < hi; i++) { s += a[i + r]; b[i] = (s + f * (a[i - r - 1] + a[i + r + 1])) * k; s -= a[i - r]; }
      [a, b] = [b, a];
    }
    out.set(a.subarray(pad, pad + w), o);
  }
  // Vertical: running column sums, whole rows at a time, so memory is walked in order.
  let s = out, d = new Float32Array(src.length);
  const sum = new Float64Array(w), row = (y: number) => (y < 0 ? 0 : y >= h ? h - 1 : y) * w;
  for (let p = 0; p < passes; p++) {
    sum.fill(0);
    for (let y = -r; y < r; y++) { const o = row(y); for (let x = 0; x < w; x++) sum[x] += s[o + x]; }
    for (let y = 0; y < h; y++) {
      const o = y * w, add = row(y + r), sub = row(y - r), e0 = row(y - r - 1), e1 = row(y + r + 1);
      for (let x = 0; x < w; x++) { const t = sum[x] + s[add + x]; d[o + x] = (t + f * (s[e0 + x] + s[e1 + x])) * k; sum[x] = t - s[sub + x]; }
    }
    [s, d] = [d, s];
  }
  return s;
}

/** Gaussian blur, edges repeat. Exact for small sigma, three fractional boxes above, on a reduced copy for large ones. */
export function gauss(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma < 0.05 || !w || !h) return src;
  if (sigma < 2.5) return convolve(src, w, h, sigma);
  const k = Math.floor(sigma / 8);
  if (k >= 3 && w > 2 * k && h > 2 * k) {
    const sw = Math.ceil(w / k), sh = Math.ceil(h / k);
    return enlarge(gauss(reduce(src, w, h, k, sw, sh), sw, sh, Math.sqrt(sigma * sigma - (k * k) / 4) / k), sw, sh, k, w, h);
  }
  const v = (sigma * sigma) / 3, r = Math.floor((Math.sqrt(12 * v + 1) - 1) / 2);
  const f = (v * (2 * r + 1) - (r * (r + 1) * (2 * r + 1)) / 3) / (2 * ((r + 1) ** 2 - v));
  return boxes(src, w, h, r, f, 3);
}
function convolve(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const n = Math.max(1, Math.ceil(sigma * 3)), k = new Float32Array(n + 1);
  let total = 0;
  for (let i = 0; i <= n; i++) { k[i] = Math.exp(-(i * i) / (2 * sigma * sigma)); total += i ? 2 * k[i] : k[i]; }
  for (let i = 0; i <= n; i++) k[i] /= total;
  const mid = new Float32Array(src.length), out = new Float32Array(src.length), a = new Float32Array(w + 2 * n);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    a.fill(src[o], 0, n); a.set(src.subarray(o, o + w), n); a.fill(src[o + w - 1], n + w);
    for (let x = 0; x < w; x++) { let v = a[x + n] * k[0]; for (let j = 1; j <= n; j++) v += k[j] * (a[x + n - j] + a[x + n + j]); mid[o + x] = v; }
  }
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) out[o + x] = mid[o + x] * k[0];
    for (let j = 1; j <= n; j++) {
      const p = Math.max(0, y - j) * w, q = Math.min(h - 1, y + j) * w, c = k[j];
      for (let x = 0; x < w; x++) out[o + x] += c * (mid[p + x] + mid[q + x]);
    }
  }
  return out;
}
function reduce(s: Float32Array, w: number, h: number, k: number, sw: number, sh: number): Float32Array {
  const out = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    const y1 = Math.min(h, (y + 1) * k), n = y1 - y * k;
    for (let yy = y * k; yy < y1; yy++) for (let x = 0, i = yy * w; x < sw; x++) {
      const m = Math.min(k, w - x * k);
      let v = 0;
      for (let j = 0; j < m; j++) v += s[i++];
      out[y * sw + x] += v / (m * n);
    }
  }
  return out;
}
/** Bilinear enlargement by k of the part of s starting (dx, dy) full-size pixels in. */
export function enlarge(s: Float32Array, sw: number, sh: number, k: number, w: number, h: number, dx = 0, dy = 0): Float32Array {
  const out = new Float32Array(w * h), line = new Float32Array(sw), xi = new Int32Array(w), xf = new Float32Array(w);
  for (let x = 0; x < w; x++) { const u = Math.min(sw - 1, Math.max(0, (x + dx + 0.5) / k - 0.5)); xi[x] = Math.min(sw - 2, Math.floor(u)); xf[x] = u - xi[x]; }
  for (let y = 0; y < h; y++) {
    const v = Math.min(sh - 1, Math.max(0, (y + dy + 0.5) / k - 0.5)), y0 = Math.min(sh - 2, Math.floor(v)), f = v - y0, a = y0 * sw, o = y * w;
    for (let i = 0; i < sw; i++) line[i] = s[a + i] + (s[a + sw + i] - s[a + i]) * f;
    for (let x = 0; x < w; x++) { const i = xi[x]; out[o + x] = line[i] + (line[i + 1] - line[i]) * xf[x]; }
  }
  return out;
}

/** Index of the closest seed (non-zero) to every pixel, exact; -1 when there are none. */
export function nearest(seed: Uint8Array, w: number, h: number): Int32Array {
  // Along each row first: the closest seed in the same row, by x.
  const inRow = new Int32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let last = -1;
    for (let x = 0; x < w; x++) { if (seed[o + x]) last = x; inRow[o + x] = last; }
    if (last < 0) continue;
    for (let x = w - 1, next = -1; x >= 0; x--) { if (seed[o + x]) next = x; const l = inRow[o + x]; if (next >= 0 && (l < 0 || next - x < x - l)) inRow[o + x] = next; }
  }
  // Then down each column: lower envelope of one parabola per row. Columns go in blocks of 16, since
  // gathering them one at a time would miss the cache on every read.
  const B = 16, col = new Int32Array(B * h), v = new Int32Array(h), g = new Float64Array(h), z = new Float64Array(h + 1);
  for (let x0 = 0; x0 < w; x0 += B) {
    const m = Math.min(B, w - x0);
    for (let y = 0, o = x0; y < h; y++, o += w) for (let i = 0; i < m; i++) col[i * h + y] = inRow[o + i];
    for (let i = 0; i < m; i++) {
      const c = i * h, x = x0 + i;
      let k = -1;
      for (let q = 0; q < h; q++) {
        const n = col[c + q];
        if (n < 0) continue;
        const f = (g[q] = (n - x) ** 2);
        let s = -Infinity;
        while (k >= 0) { const p = v[k]; s = (f + q * q - g[p] - p * p) / (2 * (q - p)); if (s > z[k]) break; k--; }
        v[++k] = q; z[k] = k ? s : -Infinity;
      }
      const top = k;
      k = 0;
      for (let q = 0, o = x; q < h; q++, o += w) { while (k < top && z[k + 1] < q) k++; inRow[o] = top < 0 ? -1 : v[k] * w + col[c + v[k]]; }
    }
  }
  return inRow;
}

/** Running max (or min) over 2r+1 samples along every line. start/step/len describe the lines. */
function extreme(p: Float32Array, starts: Iterable<readonly [start: number, step: number, len: number]>, r: number, max: boolean, longest: number): void {
  const n = 2 * r + 1, size = longest + 2 * r, a = new Float32Array(size), fw = new Float32Array(size), bw = new Float32Array(size);
  for (const [o, step, len] of starts) {
    const m = len + 2 * r;
    a.fill(p[o], 0, r); for (let i = 0; i < len; i++) a[r + i] = p[o + i * step]; a.fill(p[o + (len - 1) * step], r + len, m);
    if (max) {
      for (let i = 0; i < m; i++) fw[i] = i % n && fw[i - 1] > a[i] ? fw[i - 1] : a[i];
      for (let i = m - 1; i >= 0; i--) bw[i] = (i + 1) % n && i + 1 < m && bw[i + 1] > a[i] ? bw[i + 1] : a[i];
      for (let i = 0; i < len; i++) { const u = bw[i], v = fw[i + 2 * r]; p[o + i * step] = u > v ? u : v; }
    } else {
      for (let i = 0; i < m; i++) fw[i] = i % n && fw[i - 1] < a[i] ? fw[i - 1] : a[i];
      for (let i = m - 1; i >= 0; i--) bw[i] = (i + 1) % n && i + 1 < m && bw[i + 1] < a[i] ? bw[i + 1] : a[i];
      for (let i = 0; i < len; i++) { const u = bw[i], v = fw[i + 2 * r]; p[o + i * step] = u < v ? u : v; }
    }
  }
}
/** Dilate (max) or erode a plane in place by a square, or by an octagon close to a disc. */
export function spread(p: Float32Array, w: number, h: number, r: number, max: boolean, round: boolean): Float32Array {
  const d = round && r > 1 ? Math.round(r / (2 + Math.SQRT2)) : 0, s = r - 2 * d, big = Math.max(w, h);
  if (s > 0) {
    extreme(p, (function* () { for (let y = 0; y < h; y++) yield [y * w, 1, w] as const; })(), s, max, big);
    extreme(p, (function* () { for (let x = 0; x < w; x++) yield [x, w, h] as const; })(), s, max, big);
  }
  if (d > 0) for (const dir of [1, -1]) extreme(p, (function* () {
    const x0 = dir > 0 ? 0 : w - 1;
    for (let x = 0; x < w; x++) yield [x, w + dir, Math.min(h, dir > 0 ? w - x : x + 1)] as const;
    for (let y = 1; y < h; y++) yield [y * w + x0, w + dir, Math.min(h - y, w)] as const;
  })(), d, max, big);
  return p;
}

/** Repeatable noise: the same pixel always gets the same value (0..1), so tiles and previews line up. */
export function hash(x: number, y: number, s: number): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(s, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
