import type { Pixels } from '../tiles';

/**
 * Healing: copy texture from one place, then shift its colour so it meets the surroundings. The shift is
 * the smoothest field (a membrane, Laplace's equation) that equals "destination minus source" all along
 * the rim of the patch, solved coarse to fine so its cost grows with the area, not with the distance.
 */
const HOLE = 0, RIM = 1, OUTSIDE = 2;

function solve(v: Float32Array, state: Uint8Array, w: number, h: number): void {
  const holes: number[] = [];
  let rim = false;
  for (let i = 0; i < state.length; i++) if (state[i] === HOLE) holes.push(i); else if (state[i] === RIM) rim = true;
  if (!holes.length || !rim) return;
  if (w > 6 || h > 6) {
    // Every level keeps an OUTSIDE border, so the sweeps below never need bounds checks.
    const W = Math.ceil(w / 2) + 2, H = Math.ceil(h / 2) + 2, cv = new Float32Array(W * H * 3), cs = new Uint8Array(W * H).fill(OUTSIDE), n = new Uint16Array(W * H);
    const up = (i: number) => (((i / w | 0) >> 1) + 1) * W + ((i % w) >> 1) + 1;
    for (const i of holes) cs[up(i)] = HOLE;
    for (let i = 0; i < state.length; i++) if (state[i] === RIM) { const p = up(i); cs[p] = RIM; n[p]++; for (let c = 0; c < 3; c++) cv[p * 3 + c] += v[i * 3 + c]; }
    for (let p = 0; p < n.length; p++) if (n[p]) for (let c = 0; c < 3; c++) cv[p * 3 + c] /= n[p];
    solve(cv, cs, W, H);
    for (const i of holes) { const p = up(i) * 3; for (let c = 0; c < 3; c++) v[i * 3 + c] = cv[p + c]; }
  }
  const near = [-1, 1, -w, w], sweeps = w > 6 || h > 6 ? 16 : 60, over = 1.6;
  for (let s = 0; s < sweeps; s++) for (let j = 0; j < holes.length; j++) {
    // Alternate direction so nothing drifts towards one corner; end on a plain sweep to settle ripples.
    const i = holes[s & 1 ? holes.length - 1 - j : j];
    let n = 0, r = 0, g = 0, b = 0;
    for (let k = 0; k < 4; k++) { const p = i + near[k]; if (state[p] !== OUTSIDE) { n++; r += v[p * 3]; g += v[p * 3 + 1]; b += v[p * 3 + 2]; } }
    if (!n) continue;
    const o = s === sweeps - 1 ? 1 : over, d = i * 3;
    v[d] += (r / n - v[d]) * o; v[d + 1] += (g / n - v[d + 1]) * o; v[d + 2] += (b / n - v[d + 2]) * o;
  }
}

/**
 * dst and src are flat RGBA of the same w x h area; the outermost ring must lie outside the hole.
 * Returns src recoloured to fit wherever hole is set (elsewhere it is dst).
 */
export function healPatch(dst: Pixels, src: Pixels, hole: Uint8Array, w: number, h: number): Pixels {
  const state = new Uint8Array(w * h).fill(OUTSIDE), v = new Float32Array(w * h * 3), out = dst.slice();
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (!hole[i]) continue;
    state[i] = HOLE;
    for (const p of [i - 1, i + 1, i - w, i + w]) if (!hole[p] && state[p] !== RIM && dst[p * 4 + 3] > 127 && src[p * 4 + 3] > 127) {
      state[p] = RIM;
      for (let c = 0; c < 3; c++) v[p * 3 + c] = dst[p * 4 + c] - src[p * 4 + c];
    }
  }
  solve(v, state, w, h);
  for (let i = 0; i < hole.length; i++) if (hole[i]) { for (let c = 0; c < 3; c++) out[i * 4 + c] = src[i * 4 + c] + v[i * 3 + c]; out[i * 4 + 3] = src[i * 4 + 3]; }
  return out;
}

/**
 * Where to copy from: the offset whose surroundings look most like the ones around the hole. `img` is a
 * flat w x h window around it. Null when nothing nearby is usable.
 */
export function findPatch(img: Pixels, hole: Uint8Array, w: number, h: number): { dx: number; dy: number } | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (hole[y * w + x]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < 0) return null;
  // Sample points: a band around the hole (to match) and the hole itself (must land on clean, calm pixels).
  const near = new Uint8Array(w * h), ring: number[] = [], inner: number[] = [], pad = Math.max(3, Math.round(Math.min(x1 - x0, y1 - y0) * 0.15));
  const sums = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0, r = 0; x < w; x++) { r += hole[y * w + x]; sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + r; }
  for (let y = Math.max(0, y0 - pad); y <= Math.min(h - 1, y1 + pad); y++) for (let x = Math.max(0, x0 - pad); x <= Math.min(w - 1, x1 + pad); x++) {
    const i = y * w + x;
    if (hole[i]) { inner.push(i); continue; }
    const l = Math.max(0, x - pad), r = Math.min(w, x + pad + 1), t = Math.max(0, y - pad), b = Math.min(h, y + pad + 1), W = w + 1;
    if (sums[b * W + r] - sums[t * W + r] - sums[b * W + l] + sums[t * W + l] > 0) { near[i] = 1; if (img[i * 4 + 3] > 127) ring.push(i); }
  }
  const thin = (a: number[], n: number) => { const s = Math.max(1, a.length / n), o: number[] = []; for (let i = 0; i < a.length; i += s) o.push(a[i | 0]); return o; };
  const R = thin(ring, 220), I = thin(inner, 160);
  if (!R.length) return null;
  const spread = (p: number[], o: number) => {
    let s = 0;
    for (let c = 0; c < 3; c++) { let m = 0, q = 0; for (const i of p) { const v = img[(i + o) * 4 + c]; m += v; q += v * v; } m /= p.length; s += q / p.length - m * m; }
    return s;
  };
  const calm = spread(R, 0), size = Math.max(x1 - x0, y1 - y0) + 1;
  const cost = (dx: number, dy: number, best: number): number => {
    if (x0 + dx < 1 || y0 + dy < 1 || x1 + dx > w - 2 || y1 + dy > h - 2) return Infinity;
    const o = dy * w + dx;
    for (const i of I) if (hole[i + o] || near[i + o] || img[(i + o) * 4 + 3] < 128) return Infinity;
    let e = 0, n = 0; const m = [0, 0, 0];
    for (const i of R) {
      const x = i % w + dx, y = (i / w | 0) + dy;
      if (x < 0 || y < 0 || x >= w || y >= h || hole[i + o] || img[(i + o) * 4 + 3] < 128) continue;
      for (let c = 0; c < 3; c++) { const d = img[(i + o) * 4 + c] - img[i * 4 + c]; e += d * d; m[c] += d; }
      n++;
    }
    if (n < R.length * 0.5) return Infinity;
    // The membrane evens out an overall colour difference, so that part of the mismatch counts less.
    const mean = (m[0] * m[0] + m[1] * m[1] + m[2] * m[2]) / n / n;
    let v = e / n - 0.75 * mean + 0.02 * calm * Math.hypot(dx, dy) / size;
    if (v < best) v += Math.max(0, spread(I, o) - 1.2 * calm);
    return v;
  };
  const reach = Math.max(w, h), step = Math.max(1, Math.round(size / 10));
  let best = Infinity, bx = 0, by = 0;
  const probe = (dx: number, dy: number) => { const c = cost(dx, dy, best); if (c < best) { best = c; bx = dx; by = dy; } };
  for (let dy = -reach; dy <= reach; dy += step) for (let dx = -reach; dx <= reach; dx += step) probe(dx, dy);
  for (let s = step >> 1; s >= 1 && best < Infinity; s >>= 1) { const x = bx, y = by; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) probe(x + i * s, y + j * s); }
  return best < Infinity ? { dx: bx, dy: by } : null;
}
