import type { Pixels } from '../tiles';
import { healPatch } from './heal';

/**
 * Content-aware fill: rebuild a hole from patches of its surroundings (Wexler et al., with PatchMatch
 * to find the patches). Works coarse to fine, so structure is settled small and texture added later.
 */
interface Level { w: number; h: number; rgb: Float32Array; hole: Uint8Array; /** 1 = opaque. */ solid: Uint8Array }

/** Fill `hole` in a flat w x h RGBA window. Null when the surroundings have nothing to copy from. */
export function synthesize(img: Pixels, hole: Uint8Array, w: number, h: number): Pixels | null {
  let count = 0;
  for (const v of hole) count += v;
  if (!count) return img;
  const zero = new Uint8ClampedArray(img.length);
  for (let i = 3; i < zero.length; i += 4) zero[i] = 255;
  const guess = healPatch(img, zero, hole, w, h);
  const top: Level = { w, h, rgb: new Float32Array(w * h * 3), hole, solid: new Uint8Array(w * h) };
  for (let i = 0; i < w * h; i++) { top.solid[i] = img[i * 4 + 3] > 127 ? 1 : 0; for (let c = 0; c < 3; c++) top.rgb[i * 3 + c] = guess[i * 4 + c]; }
  const levels = [top];
  for (let l = top, n = count; n > 220 && Math.min(l.w, l.h) > 40; ) { l = half(l); levels.push(l); n = 0; for (const v of l.hole) n += v; }

  const rnd = random(7);
  let nn: Int32Array | null = null, prev: Level | null = null;
  for (let i = levels.length - 1; i >= 0; i--) {
    const l = levels[i], next = refine(l, prev, nn, rnd);
    if (!next) { if (i === 0) return null; prev = nn = null; continue; }
    nn = next; prev = l;
  }
  const out = img.slice();
  for (let i = 0; i < hole.length; i++) if (hole[i]) { for (let c = 0; c < 3; c++) out[i * 4 + c] = top.rgb[i * 3 + c]; out[i * 4 + 3] = 255; }
  return out;
}

function half(l: Level): Level {
  const w = l.w >> 1, h = l.h >> 1, o: Level = { w, h, rgb: new Float32Array(w * h * 3), hole: new Uint8Array(w * h), solid: new Uint8Array(w * h) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, p = y * 2 * l.w + x * 2, q = [p, p + 1, p + l.w, p + l.w + 1];
    // Any missing child makes the parent missing, so what counts as known is never contaminated.
    o.hole[i] = q.some(k => l.hole[k]) ? 1 : 0; o.solid[i] = q.every(k => l.solid[k]) ? 1 : 0;
    for (let c = 0; c < 3; c++) o.rgb[i * 3 + c] = (l.rgb[q[0] * 3 + c] + l.rgb[q[1] * 3 + c] + l.rgb[q[2] * 3 + c] + l.rgb[q[3] * 3 + c]) / 4;
  }
  return o;
}

/** Improve one level in place. Returns, per pixel, the centre of its best matching source patch (-1 = not needed). */
function refine(l: Level, parent: Level | null, parentNN: Int32Array | null, rnd: () => number): Int32Array | null {
  const { w, h, rgb, hole, solid } = l;
  let count = 0;
  for (const v of hole) count += v;
  const P = count > 12000 ? 2 : 3;
  // ok[i]: the whole patch around i is real picture.
  const bad = new Int32Array((w + 1) * (h + 1)), W = w + 1, ok = new Uint8Array(w * h), sources: number[] = [], targets: number[] = [];
  const holes = new Int32Array(W * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0, r = 0, q = 0; x < w; x++) {
    const i = y * w + x; r += hole[i] || !solid[i] ? 1 : 0; q += hole[i];
    bad[(y + 1) * W + x + 1] = bad[y * W + x + 1] + r; holes[(y + 1) * W + x + 1] = holes[y * W + x + 1] + q;
  }
  const sum = (s: Int32Array, x: number, y: number) => { const a = Math.max(0, x - P), b = Math.min(w, x + P + 1), c = Math.max(0, y - P), d = Math.min(h, y + P + 1); return s[d * W + b] - s[c * W + b] - s[d * W + a] + s[c * W + a]; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (sum(holes, x, y)) targets.push(i);
    else if (x >= P && y >= P && x < w - P && y < h - P && !sum(bad, x, y)) { ok[i] = 1; sources.push(i); }
  }
  if (sources.length < 20) return null;

  const nn = new Int32Array(w * h).fill(-1), cost = new Float32Array(w * h);
  const dist = (t: number, s: number, best: number) => {
    const tx = t % w, ty = (t / w) | 0;
    let e = 0;
    for (let j = -P; j <= P; j++) {
      const y = ty + j;
      if (y < 0 || y >= h) continue;
      for (let i = -P; i <= P; i++) {
        const x = tx + i;
        if (x < 0 || x >= w) continue;
        const a = (y * w + x) * 3, b = (s + j * w + i) * 3, r = rgb[a] - rgb[b], g = rgb[a + 1] - rgb[b + 1], u = rgb[a + 2] - rgb[b + 2];
        // Real pixels count more than guessed ones.
        e += (r * r + g * g + u * u) * (hole[y * w + x] ? 1 : 2);
      }
      if (e >= best) return e;
    }
    return e;
  };
  for (const t of targets) {
    let s = -1;
    if (parent && parentNN) {
      const x = t % w, y = (t / w) | 0, px = Math.min(parent.w - 1, x >> 1), py = Math.min(parent.h - 1, y >> 1), q = parentNN[py * parent.w + px];
      if (q >= 0) { const sx = (q % parent.w - px) * 2 + x, sy = (((q / parent.w) | 0) - py) * 2 + y; if (sx >= 0 && sy >= 0 && sx < w && sy < h && ok[sy * w + sx]) s = sy * w + sx; }
    }
    nn[t] = s >= 0 ? s : sources[(rnd() * sources.length) | 0];
  }
  const big = count > 60000, rounds = big ? 1 : parent ? 3 : 10;
  const vote = (sharp: number) => {
    let mean = 0;
    for (const t of targets) { cost[t] = dist(t, nn[t], Infinity); mean += cost[t]; }
    mean = mean / targets.length * sharp + 1;
    const next = new Float32Array(count * 3); let n = 0;
    for (let p = 0; p < hole.length; p++) if (hole[p]) {
      const px = p % w, py = (p / w) | 0; let r = 0, g = 0, b = 0, k = 0;
      for (let j = Math.max(-P, -py); j <= P && py + j < h; j++) for (let i = Math.max(-P, -px); i <= P && px + i < w; i++) {
        const t = p + j * w + i, s = (nn[t] - j * w - i) * 3, m = Math.exp(-cost[t] / mean) + 1e-9;
        r += rgb[s] * m; g += rgb[s + 1] * m; b += rgb[s + 2] * m; k += m;
      }
      next[n++] = r / k; next[n++] = g / k; next[n++] = b / k;
    }
    n = 0;
    for (let p = 0; p < hole.length; p++) if (hole[p]) { rgb[p * 3] = next[n++]; rgb[p * 3 + 1] = next[n++]; rgb[p * 3 + 2] = next[n++]; }
  };
  if (parent) vote(0.5);
  for (let round = 0; round < rounds; round++) {
    for (const t of targets) cost[t] = dist(t, nn[t], Infinity);
    for (let pass = 0; pass < (big ? 1 : 3); pass++) {
      const back = pass & 1, d = back ? 1 : -1;
      for (let q = 0; q < targets.length; q++) {
        const t = targets[back ? targets.length - 1 - q : q], x = t % w;
        const attempt = (s: number) => { if (s < 0 || s >= ok.length || !ok[s] || s === nn[t]) return; const e = dist(t, s, cost[t]); if (e < cost[t]) { cost[t] = e; nn[t] = s; } };
        if (x + d >= 0 && x + d < w && nn[t + d] >= 0) attempt(nn[t + d] - d);
        const v = t + d * w;
        if (v >= 0 && v < nn.length && nn[v] >= 0) attempt(nn[v] - d * w);
        for (let r = big ? 8 : Math.max(w, h); r >= 1; r >>= 1) {
          const sx = nn[t] % w + Math.round((rnd() * 2 - 1) * r), sy = ((nn[t] / w) | 0) + Math.round((rnd() * 2 - 1) * r);
          if (sx >= 0 && sy >= 0 && sx < w && sy < h) attempt(sy * w + sx);
        }
      }
    }
    vote(round === rounds - 1 ? 0.15 : 0.5);
  }
  return nn;
}
/** Seeded, so the same fill always gives the same result. */
function random(seed: number) { let s = seed; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
