import type { Rect } from '../geom';
import { boxes, gauss, hash } from './kernels';
import { load, mapPlanes, mapReduced, pack, straighten, warp, type Env, type Out, type Planes, type Src, type Values } from './work';

/** From this size on, blurs work on a reduced copy: the result is too smooth to tell, and cost and memory stop growing. */
const WIDE_GAUSS = 24, WIDE_BOX = 64;
/** How far a Gaussian spreads. */
export const gaussSpread = (sigma: number) => Math.ceil(sigma * 3) + 2;
/** Full-size context a Gaussian needs around a work tile. */
export const gaussReach = (sigma: number) => (sigma >= WIDE_GAUSS ? 0 : gaussSpread(sigma));
export const boxReach = (r: number) => (r >= WIDE_BOX ? 0 : r + 1);
/** Premultiplied Gaussian blur of region `out`. */
function gaussed(s: Src, out: Rect, sigma: number): Planes {
  if (sigma < WIDE_GAUSS) return mapPlanes(s, out, gaussReach(sigma), (p, w, h) => gauss(p, w, h, sigma));
  const k = Math.floor(sigma / 8), small = Math.sqrt(sigma * sigma - (k * k) / 4) / k;
  return mapReduced(s, out, k, gaussSpread(sigma), (p, w, h) => gauss(p, w, h, small));
}
/** Gaussian-blurred colour (straight) and alpha. */
export const softened = (s: Src, out: Rect, sigma: number): Planes => straighten(gaussed(s, out, sigma));

export const gaussian = (s: Src, out: Rect, p: Values): Out => pack(gaussed(s, out, p.radius as number), out, true);
export function box(s: Src, out: Rect, p: Values): Out {
  const r = p.radius as number;
  if (r < WIDE_BOX) return pack(mapPlanes(s, out, r + 1, (c, w, h) => boxes(c, w, h, r, 0, 1)), out, true);
  const k = Math.floor(r / 24), half = ((2 * r + 1) / k - 1) / 2, n = Math.floor(half);
  return pack(mapReduced(s, out, k, r + 1, (c, w, h) => boxes(c, w, h, n, half - n, 1)), out, true);
}

/** Average along a straight line. Short lines sample directly; long ones use running sums along sheared rows. */
export function motion(s: Src, out: Rect, p: Values): Out {
  const len = p.distance as number, t = ((p.angle as number) * Math.PI) / 180, dx = Math.cos(t), dy = -Math.sin(t), n = Math.round(len);
  if (len <= 16) {
    const m = Math.ceil(len / 2) + 2;
    return pack(mapPlanes(s, out, m, (c, w, h) => {
      const o = new Float32Array(c.length);
      for (let i = 0; i < n; i++) {
        const k = i - (n - 1) / 2, x = dx * k, y = dy * k, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, d = y0 * w + x0;
        const a = (1 - fx) * (1 - fy) / n, b = fx * (1 - fy) / n, e = (1 - fx) * fy / n, f = fx * fy / n;
        for (let yy = m; yy < h - m; yy++) for (let j = yy * w + m, end = (yy + 1) * w - m; j < end; j++) o[j] += a * c[j + d] + b * c[j + d + 1] + e * c[j + d + w] + f * c[j + d + w + 1];
      }
      return o;
    }), out, true);
  }
  return pack(mapPlanes(s, out, Math.ceil(len / 2) + 2, (c, w, h) => {
    const wide = Math.abs(dx) >= Math.abs(dy), n1 = wide ? w : h, n2 = wide ? h : w, s1 = wide ? 1 : w, s2 = wide ? w : 1;
    const slope = wide ? dy / dx : dx / dy, half = Math.max(0.5, (len / 2) * Math.abs(wide ? dx : dy));
    const o = new Float32Array(c.length), sum = new Float64Array(n1 + 1);
    let cur = new Float32Array(n1), prev = new Float32Array(n1);
    const skew = slope * (n1 - 1), first = Math.floor(Math.min(0, -skew)) - 1, last = Math.ceil(n2 - 1 + Math.max(0, -skew)) + 1;
    const upto = (v: number) => { const q = v <= 0 ? 0 : v >= n1 ? n1 : v, i = Math.floor(q); return i >= n1 ? sum[n1] : sum[i] + (sum[i + 1] - sum[i]) * (q - i); };
    for (let k = first; k <= last; k++) {
      for (let i = 0; i < n1; i++) {
        const m = k + slope * i, m0 = Math.floor(m), f = m - m0;
        const u = m0 >= 0 && m0 < n2 ? c[m0 * s2 + i * s1] : 0, v = m0 + 1 >= 0 && m0 + 1 < n2 ? c[(m0 + 1) * s2 + i * s1] : 0;
        sum[i + 1] = sum[i] + u + (v - u) * f;
      }
      [prev, cur] = [cur, prev];
      for (let i = 0; i < n1; i++) cur[i] = (upto(i + 0.5 + half) - upto(i + 0.5 - half)) / (2 * half);
      // prev is line k-1, cur is line k: fill the output pixels that lie between them.
      if (k > first) for (let i = 0; i < n1; i++) {
        const at = k - 1 + slope * i, m = Math.ceil(at);
        if (m >= 0 && m < n2) { const f = m - at; o[m * s2 + i * s1] = prev[i] * (1 - f) + cur[i] * f; }
      }
    }
    return o;
  }), out, true);
}

/** Spin or zoom around a point, sampling along each pixel's own arc or ray. */
export function radial(s: Src, out: Rect, p: Values, e: Env): Out {
  const { ch, data: d } = s, { w, h } = s.r, o = new Uint8ClampedArray(out.w * out.h * ch), [rl, rt, rr, rb] = s.rep;
  const cx = e.frame.x + (e.frame.w * (p.cx as number)) / 100 - s.r.x, cy = e.frame.y + (e.frame.h * (p.cy as number)) / 100 - s.r.y;
  const spin = p.method === 'spin', amount = spin ? ((p.amount as number) * Math.PI) / 180 : (p.amount as number) / 100;
  const cap = p.quality === 'draft' ? 16 : p.quality === 'good' ? 48 : 128;
  for (let y = 0, j = 0; y < out.h; y++) for (let x = 0; x < out.w; x++, j += ch) {
    const px = out.x + x + 0.5 - s.r.x - cx, py = out.y + y + 0.5 - s.r.y - cy, reach = Math.hypot(px, py) * amount;
    const n = Math.max(1, Math.min(cap, Math.ceil(reach))), jitter = n > 1 ? hash(out.x + x, out.y + y, 7) - 0.5 : 0;
    let vx = px, vy = py, c = 1, k = 0;
    const t0 = n > 1 ? ((0.5 + jitter) / n - 0.5) * amount : 0, dt = amount / n;
    if (spin) { const a = Math.cos(t0), b = Math.sin(t0); vx = px * a - py * b; vy = px * b + py * a; c = Math.cos(dt); k = Math.sin(dt); }
    let r = 0, g = 0, b = 0, a = 0;
    for (let i = 0; i < n; i++) {
      let xx: number, yy: number;
      if (spin) { xx = Math.floor(cx + vx); yy = Math.floor(cy + vy); const t = vx * c - vy * k; vy = vx * k + vy * c; vx = t; }
      else { const q = 1 + t0 + dt * i; xx = Math.floor(cx + px * q); yy = Math.floor(cy + py * q); }
      if (xx < 0) { if (!rl) continue; xx = 0; } else if (xx >= w) { if (!rr) continue; xx = w - 1; }
      if (yy < 0) { if (!rt) continue; yy = 0; } else if (yy >= h) { if (!rb) continue; yy = h - 1; }
      const q = (yy * w + xx) * ch;
      if (ch === 1) { r += d[q]; continue; }
      const m = d[q + 3];
      r += d[q] * m; g += d[q + 1] * m; b += d[q + 2] * m; a += m;
    }
    if (ch === 1) o[j] = r / n;
    else if (a > 0) { o[j] = r / a; o[j + 1] = g / a; o[j + 2] = b / a; o[j + 3] = a / n; }
  }
  return o;
}

/**
 * Edge-preserving blur: a pixel only averages neighbours within about 2.5 x threshold of its own value.
 * Small radii look at every neighbour; larger ones use a bilateral grid (space x value), whose cost
 * doesn't depend on the radius.
 */
export function surface(s: Src, out: Rect, p: Values): Out {
  const r = p.radius as number, range = 2.5 * (p.threshold as number), m = 2 * r + 2;
  const src = load(s, { x: out.x - m, y: out.y - m, w: out.w + 2 * m, h: out.h + 2 * m }, false), { w, h } = src.r, A = src.a;
  const run = (c: Float32Array): Float32Array => {
    const o = new Float32Array(c.length);
    if (r <= 3) {
      for (let y = m; y < h - m; y++) for (let x = m; x < w - m; x++) {
        const i = y * w + x, v = c[i];
        let sum = 0, tot = 0;
        for (let yy = -r; yy <= r; yy++) for (let q = i + yy * w - r, end = q + 2 * r; q <= end; q++) {
          let k = 1 - Math.abs(c[q] - v) / range;
          if (k <= 0) continue;
          if (A) k *= A[q];
          sum += k * c[q]; tot += k;
        }
        o[i] = tot > 0 ? sum / tot : v;
      }
      return o;
    }
    const cs = r * 0.7, cr = range / 2, ax = src.r.x / cs - Math.floor(src.r.x / cs), ay = src.r.y / cs - Math.floor(src.r.y / cs);
    const gz = Math.floor(255 / cr) + 2, gw = Math.floor(w / cs + ax) + 2, gh = Math.floor(h / cs + ay) + 2;
    const val = new Float32Array(gw * gh * gz), wt = new Float32Array(val.length), sy = gw * gz;
    const xi = new Int32Array(w), xf = new Float32Array(w);
    for (let x = 0; x < w; x++) { const u = x / cs + ax; xi[x] = Math.floor(u); xf[x] = u - xi[x]; }
    for (let y = 0; y < h; y++) {
      const v = y / cs + ay, y0 = Math.floor(v), fy = v - y0;
      for (let x = 0, i = y * w; x < w; x++, i++) {
        const a = A ? A[i] / 255 : 1;
        if (!a) continue;
        const z = c[i] / cr, z0 = Math.floor(z), fz = z - z0, b = y0 * sy + xi[x] * gz + z0, fx = xf[x];
        const p0 = (1 - fx) * (1 - fy) * a, p1 = fx * (1 - fy) * a, p2 = (1 - fx) * fy * a, p3 = fx * fy * a, u = c[i];
        const put = (k: number, q: number) => { const n = q * (1 - fz), f = q * fz; wt[k] += n; wt[k + 1] += f; val[k] += n * u; val[k + 1] += f * u; };
        put(b, p0); put(b + gz, p1); put(b + sy, p2); put(b + sy + gz, p3);
      }
    }
    for (let y = m; y < h - m; y++) {
      const v = y / cs + ay, y0 = Math.floor(v), fy = v - y0;
      for (let x = m, i = y * w + m; x < w - m; x++, i++) {
        const z = c[i] / cr, z0 = Math.floor(z), fz = z - z0, b = y0 * sy + xi[x] * gz + z0, fx = xf[x];
        let sum = 0, tot = 0;
        for (let q = 0; q < 4; q++) {
          const k = b + (q & 1) * gz + (q >> 1) * sy, t = (q & 1 ? fx : 1 - fx) * (q >> 1 ? fy : 1 - fy);
          sum += t * (val[k] * (1 - fz) + val[k + 1] * fz); tot += t * (wt[k] * (1 - fz) + wt[k + 1] * fz);
        }
        o[i] = tot > 1e-6 ? sum / tot : c[i];
      }
    }
    return o;
  };
  return pack({ r: src.r, c: src.c.map(run), a: A }, out, false);
}

/** The selected area's mean colour; alpha stays. */
export function average(s: Src, out: Rect, _p: Values, e: Env): Out {
  const { ch, data: d } = s, n = s.r.w * s.r.h, sum = [0, 0, 0];
  let tot = 0;
  for (let i = 0; i < n; i++) { const k = (e.sel ? e.sel[i] : 255) * (ch === 4 ? d[i * 4 + 3] : 1); if (!k) continue; tot += k; for (let c = 0; c < (ch === 4 ? 3 : 1); c++) sum[c] += d[i * ch + c] * k; }
  const p = load(s, out, false);
  p.c.forEach((c, i) => c.fill(tot ? sum[i] / tot : 0));
  return pack(p, out, false);
}

export const shift = (s: Src, out: Rect, p: Values, { frame: f }: Env): Out => {
  const dx = p.x as number, dy = p.y as number, mod = (v: number, o: number, n: number) => o + ((((v - o) % n) + n) % n), lim = (v: number, o: number, n: number) => Math.min(o + n - 0.5, Math.max(o + 0.5, v));
  return warp(s, out, p.edges === 'wrap' ? (x, y, q) => { q[0] = mod(x - dx, f.x, f.w); q[1] = mod(y - dy, f.y, f.h); }
    : p.edges === 'repeat' ? (x, y, q) => { q[0] = lim(x - dx, f.x, f.w); q[1] = lim(y - dy, f.y, f.h); }
    : (x, y, q) => { q[0] = x - dx; q[1] = y - dy; });
};
