/** Separable Gaussian blur. Exact kernel for small sigma, three box passes above that. */
export function blurPlane(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma < 0.05 || !w || !h) return src;
  const tmp = new Float32Array(src.length);
  let a = src.slice(), b = tmp;
  if (sigma < 2.5) {
    const n = Math.ceil(sigma * 3), k = new Float32Array(n + 1);
    let sum = 0;
    for (let i = 0; i <= n; i++) { k[i] = Math.exp(-(i * i) / (2 * sigma * sigma)); sum += i ? 2 * k[i] : k[i]; }
    for (let i = 0; i <= n; i++) k[i] /= sum;
    conv(a, b, w, h, k, 1, w); [a, b] = [b, a];
    conv(a, b, h, w, k, w, 1); return b;
  }
  for (const r of boxRadii(sigma)) {
    box(a, b, w, h, r, 1, w); [a, b] = [b, a];
    box(a, b, h, w, r, w, 1); [a, b] = [b, a];
  }
  return a;
}
function boxRadii(sigma: number): number[] {
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let lo = Math.floor(ideal); if (lo % 2 === 0) lo--;
  const m = Math.round((12 * sigma * sigma - 3 * lo * lo - 12 * lo - 9) / (-4 * lo - 4));
  return [0, 1, 2].map(i => ((i < m ? lo : lo + 2) - 1) / 2);
}
// len = samples per line, lines = number of lines, step = distance between samples, stride = between lines. Edges repeat.
function box(s: Float32Array, d: Float32Array, len: number, lines: number, r: number, step: number, stride: number) {
  const k = 1 / (2 * r + 1);
  for (let l = 0; l < lines; l++) {
    const o = l * stride, first = s[o], last = s[o + (len - 1) * step];
    let sum = first * (r + 1);
    for (let i = 0; i < r; i++) sum += i < len ? s[o + i * step] : last;
    for (let i = 0; i < len; i++) {
      sum += i + r < len ? s[o + (i + r) * step] : last;
      d[o + i * step] = sum * k;
      sum -= i - r >= 0 ? s[o + (i - r) * step] : first;
    }
  }
}
function conv(s: Float32Array, d: Float32Array, len: number, lines: number, k: Float32Array, step: number, stride: number) {
  const n = k.length - 1;
  for (let l = 0; l < lines; l++) {
    const o = l * stride;
    for (let i = 0; i < len; i++) {
      let v = s[o + i * step] * k[0];
      for (let j = 1; j <= n; j++) v += k[j] * (s[o + Math.max(0, i - j) * step] + s[o + Math.min(len - 1, i + j) * step]);
      d[o + i * step] = v;
    }
  }
}
/** Blur a coverage buffer (0..255). Edges repeat, so pad with the background value first when it matters. */
export function blurMask(data: ArrayLike<number>, w: number, h: number, sigma: number): Uint8ClampedArray<ArrayBuffer> {
  return new Uint8ClampedArray(blurPlane(Float32Array.from(data), w, h, sigma));
}
/** Blur straight RGBA correctly (premultiplies internally). */
export function blurRGBA(data: Uint8ClampedArray, w: number, h: number, sigma: number): Uint8ClampedArray<ArrayBuffer> {
  const n = w * h, out = new Uint8ClampedArray(n * 4), p = [0, 1, 2, 3].map(() => new Float32Array(n));
  for (let i = 0; i < n; i++) { const a = data[i * 4 + 3]; p[3][i] = a; for (let c = 0; c < 3; c++) p[c][i] = data[i * 4 + c] * a; }
  const b = p.map(x => blurPlane(x, w, h, sigma));
  for (let i = 0; i < n; i++) { const a = b[3][i]; if (a > 0.001) for (let c = 0; c < 3; c++) out[i * 4 + c] = b[c][i] / a; out[i * 4 + 3] = a; }
  return out;
}
