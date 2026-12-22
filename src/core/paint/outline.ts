/** For every pixel, the squared distance to the nearest seed (d = 0) and that seed's index (Felzenszwalb, one line at a time). */
function nearestSeeds(d: Float32Array, at: Int32Array, w: number, h: number) {
  const m = Math.max(w, h), f = new Float64Array(m), g = new Int32Array(m), v = new Int32Array(m), z = new Float64Array(m + 1);
  const line = (o: number, step: number, n: number) => {
    let k = -1;
    for (let i = 0; i < n; i++) {
      f[i] = d[o + i * step]; g[i] = at[o + i * step];
      if (f[i] === Infinity) continue;
      let s = -Infinity;
      while (k >= 0) { const q = v[k]; s = (f[i] - f[q] + i * i - q * q) / (2 * (i - q)); if (s > z[k]) break; k--; s = -Infinity; }
      v[++k] = i; z[k] = s;
    }
    if (k < 0) return;
    z[k + 1] = Infinity;
    for (let i = 0, j = 0; i < n; i++) { while (z[j + 1] < i) j++; const q = v[j]; d[o + i * step] = f[q] + (i - q) * (i - q); at[o + i * step] = g[q]; }
  };
  for (let x = 0; x < w; x++) line(x, w, h);
  for (let y = 0; y < h; y++) line(y * w, 1, w);
}

export type StrokeAlign = 'inside' | 'center' | 'outside';
/** Coverage of a band `width` pixels wide along the 50% edge of a flat coverage buffer. Partial coverage places the edge between pixels, so soft and antialiased shapes get smooth strokes. */
export function outlineMask(cov: ArrayLike<number>, w: number, h: number, width: number, align: StrokeAlign): Uint8ClampedArray<ArrayBuffer> {
  const n = w * h, m = new Uint8ClampedArray(n), edge = new Float32Array(n);
  for (const inside of [true, false]) {
    const d = new Float32Array(n), at = new Int32Array(n);
    for (let i = 0; i < n; i++) { const seed = cov[i] >= 128 === inside; d[i] = seed ? 0 : Infinity; at[i] = i; }
    nearestSeeds(d, at, w, h);
    for (let i = 0; i < n; i++) if (d[i]) { const a = cov[at[i]] / 255; edge[i] = inside ? Math.sqrt(d[i]) + 0.5 - a : 0.5 - a - Math.sqrt(d[i]); }
  }
  // The band runs from lo to hi, measured outwards from the edge.
  const hi = align === 'inside' ? 0 : align === 'outside' ? width : width / 2, lo = hi - width;
  for (let i = 0; i < n; i++) {
    const d = cov[i] > 0 && cov[i] < 255 ? 0.5 - cov[i] / 255 : edge[i];
    m[i] = 255 * Math.min(1, Math.max(0, hi - d + 0.5)) * Math.min(1, Math.max(0, d - lo + 0.5));
  }
  return m;
}
