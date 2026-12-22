import { blurPlane } from '../blur';
import { clamp } from '../geom';
import { TILE, type TileImage } from '../tiles';

/** Shadows/Highlights: lifts or lowers a pixel by how dark or light its neighbourhood is. Percentages 0..100, colour and midtone -100..100. */
export interface ShadowsHighlights { shadows: number; shadowTone: number; shadowRadius: number; highlights: number; highlightTone: number; highlightRadius: number; color: number; midtone: number }
export const defaultShadowsHighlights = (): ShadowsHighlights => ({ shadows: 35, shadowTone: 50, shadowRadius: 30, highlights: 0, highlightTone: 50, highlightRadius: 30, color: 20, midtone: 0 });

/** Neighbourhood brightness (0..1), one value per BLOCK px square, for both radii. */
export interface ToneMap { x: number; y: number; w: number; h: number; dark: Float32Array; light: Float32Array }
const BLOCK = 8;

/** Block averages of brightness and coverage; the slow part that doesn't depend on any setting. */
export interface ToneBase { x: number; y: number; w: number; h: number; lum: Float32Array; cover: Float32Array; /** Blurred results by radius; only one slider moves at a time. */ blurred: Map<number, Float32Array> }
export function toneBase(img: TileImage): ToneBase {
  const b = img.tileBounds() ?? { x: 0, y: 0, w: TILE, h: TILE }, w = b.w / BLOCK, h = b.h / BLOCK, lum = new Float32Array(w * h), cover = new Float32Array(w * h);
  for (const [k, t] of img.tiles) {
    const r = img.tileRect(k), o = ((r.y - b.y) / BLOCK) * w + (r.x - b.x) / BLOCK;
    for (let i = 0, p = 0; i < t.length; i += 4, p++) {
      const a = t[i + 3];
      if (!a) continue;
      const j = o + ((p >> 11) * w + ((p & 255) >> 3));
      lum[j] += (0.3 * t[i] + 0.59 * t[i + 1] + 0.11 * t[i + 2]) * a; cover[j] += a * 255;
    }
  }
  return { x: b.x, y: b.y, w, h, lum, cover, blurred: new Map() };
}
export function toneMap(b: ToneBase, p: ShadowsHighlights): ToneMap {
  const at = (radius: number) => {
    const had = b.blurred.get(radius);
    if (had) return had;
    const s = Math.max(0.6, radius / BLOCK), l = blurPlane(b.lum, b.w, b.h, s), c = blurPlane(b.cover, b.w, b.h, s);
    for (let i = 0; i < l.length; i++) l[i] = c[i] > 0 ? l[i] / c[i] : 0.5;
    b.blurred.set(radius, l);
    return l;
  };
  const dark = at(p.shadowRadius), light = at(p.highlightRadius);
  for (const k of b.blurred.keys()) if (k !== p.shadowRadius && k !== p.highlightRadius) b.blurred.delete(k);
  return { x: b.x, y: b.y, w: b.w, h: b.h, dark, light };
}

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** Adjust one tile whose top left pixel is at (x, y). */
export function applyShadows(t: Uint8ClampedArray, x: number, y: number, p: ShadowsHighlights, m: ToneMap): void {
  const as = (p.shadows / 100) * 3, ah = (p.highlights / 100) * 3, ts = Math.max(0.01, p.shadowTone / 100), th = Math.max(0.01, p.highlightTone / 100), col = p.color / 100, mid = p.midtone / 100;
  const bx = (x - m.x) / BLOCK, by = (y - m.y) / BLOCK;
  for (let v = 0; v < TILE; v++) {
    const fy = clamp(by + (v + 0.5) / BLOCK - 0.5, 0, m.h - 1), y0 = Math.min(fy | 0, Math.max(0, m.h - 2)), ky = fy - y0, r0 = y0 * m.w, r1 = Math.min(m.h - 1, y0 + 1) * m.w;
    for (let u = 0; u < TILE; u++) {
      const i = (v * TILE + u) * 4;
      if (!t[i + 3]) continue;
      const fx = clamp(bx + (u + 0.5) / BLOCK - 0.5, 0, m.w - 1), x0 = Math.min(fx | 0, Math.max(0, m.w - 2)), kx = fx - x0, x1 = Math.min(m.w - 1, x0 + 1);
      const near = (q: Float32Array) => (q[r0 + x0] * (1 - kx) + q[r0 + x1] * kx) * (1 - ky) + (q[r1 + x0] * (1 - kx) + q[r1 + x1] * kx) * ky;
      const ws = as ? as * smooth(1 - near(m.dark) / ts) : 0, wh = ah ? ah * smooth((near(m.light) - 1 + th) / th) : 0;
      if (!ws && !wh && !mid) continue;
      const r = t[i] / 255, g = t[i + 1] / 255, b = t[i + 2] / 255, l = 0.3 * r + 0.59 * g + 0.11 * b;
      let n = l;
      if (ws) n = 1 - (1 - n) ** (1 + ws);
      if (wh) n **= 1 + wh;
      if (mid) n = clamp(n + mid * 2 * (n - 0.5) * 4 * n * (1 - n), 0, 1);
      const k = l > 0 ? (n / l) * Math.max(0, 1 + (col * Math.min(3, ws + wh)) / 3) : 0;
      t[i] = (n + (r - l) * k) * 255; t[i + 1] = (n + (g - l) * k) * 255; t[i + 2] = (n + (b - l) * k) * 255;
    }
  }
}
