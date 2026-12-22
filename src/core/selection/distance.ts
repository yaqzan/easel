/**
 * Exact Euclidean distance transform (Meijster / Felzenszwalb), one row at a time.
 * Calls fn(y, d2) with the squared distance from each pixel centre to the nearest pixel that is
 * selected (inside = true, coverage >= 50%) or not selected (inside = false). Infinity when there is none.
 */
export function eachDistanceRow(p: Uint8Array | Uint8ClampedArray, w: number, h: number, inside: boolean, fn: (y: number, d2: Float64Array) => void): void {
  const FAR = 65535, g = new Uint16Array(w * h);
  // Vertical distance to the nearest seed in the same column: one sweep down, one up.
  for (let y = 0; y < h; y++) for (let x = 0, i = y * w; x < w; x++, i++) {
    if (p[i] >= 128 === inside) g[i] = 0;
    else { const up = y ? g[i - w] : FAR; g[i] = up === FAR ? FAR : up + 1; }
  }
  for (let y = h - 2; y >= 0; y--) for (let x = 0, i = y * w; x < w; x++, i++) { const dn = g[i + w]; if (dn !== FAR && dn + 1 < g[i]) g[i] = dn + 1; }
  // Across the row the distance is the lower envelope of one parabola per column.
  const d2 = new Float64Array(w), v = new Int32Array(w), z = new Float64Array(w + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w; let n = 0;
    for (let x = 0; x < w; x++) {
      const gx = g[o + x];
      if (gx === FAR) continue;
      const f = gx * gx + x * x; let s = -Infinity;
      while (n) { const q = v[n - 1], gq = g[o + q]; s = (f - gq * gq - q * q) / (2 * (x - q)); if (s > z[n - 1]) break; n--; s = -Infinity; }
      v[n] = x; z[n++] = s;
    }
    if (!n) d2.fill(Infinity);
    else { z[n] = Infinity; for (let x = 0, k = 0; x < w; x++) { while (z[k + 1] < x) k++; const gq = g[o + v[k]], dx = x - v[k]; d2[x] = dx * dx + gq * gq; } }
    fn(y, d2);
  }
}
