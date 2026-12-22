import type { Shader } from '../brush';
import { blendIndex, blendRGB, dissolves } from '../blend';
import { lum } from '../color';
import type { Rect } from '../geom';
import type { BlendMode, RGB } from '../model';
import { TILE, type Pixels, type TileImage } from '../tiles';

/** What each painting tool does to a pixel, given how much brush coverage it got. */

/** Source pixels for one target tile: flat RGBA, TILE x TILE. Asked for once per tile. */
export type Source = (tr: Rect) => Pixels;
export const cachedSource = (f: Source): Source => {
  const seen = new Map<string, Pixels>();
  return tr => { const k = `${tr.x},${tr.y}`; let t = seen.get(k); if (!t) seen.set(k, (t = f(tr))); return t; };
};
/** Any image as RGBA: coverage images become opaque greys. */
export function readRGBA(im: TileImage, r: Rect): Pixels {
  const d = im.read(r);
  if (im.ch === 4) return d;
  const o = new Uint8ClampedArray(d.length * 4);
  for (let i = 0; i < d.length; i++) { o[i * 4] = o[i * 4 + 1] = o[i * 4 + 2] = d[i]; o[i * 4 + 3] = 255; }
  return o;
}
export interface PaintOptions { mode?: BlendMode; /** 0..1 */ opacity?: number; lockAlpha?: boolean }

/** Put a colour or source pixels over the image. On coverage images the source's luminance is the paint. */
export function paint(src: RGB | Source, { mode = 'normal', opacity = 1, lockAlpha = false }: PaintOptions = {}): Shader {
  const source = typeof src === 'function' ? src : null, solid = source ? null : (src as RGB);
  const m = blendIndex(mode), dissolve = mode === 'dissolve', plain = m === 0 || dissolve, tmp = new Float64Array(3);
  return (base, cov, sel, out, tr, x0, y0, x1, y1) => {
    const s = source?.(tr), one = base.length === TILE * TILE;
    let sr = solid?.r ?? 0, sg = solid?.g ?? 0, sb = solid?.b ?? 0, sa = 1;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * TILE + x, d = i * 4;
      let a = cov[i] * opacity;
      if (sel) a *= sel[i] / 255;
      if (s) { sa = s[d + 3] / 255; sr = s[d]; sg = s[d + 1]; sb = s[d + 2]; a *= sa; }
      if (dissolve && a > 0) a = dissolves(a, tr.x + x, tr.y + y) ? 1 : 0;
      if (one) {
        const b = base[i];
        let v = lum(sr, sg, sb);
        if (!plain && a > 0) { blendRGB(m, b / 255, b / 255, b / 255, v / 255, v / 255, v / 255, 1, tmp); v = tmp[0] * 255; }
        out[i] = b + (v - b) * a;
        continue;
      }
      const ba = base[d + 3];
      if (a <= 0 || (lockAlpha && !ba)) { out[d] = base[d]; out[d + 1] = base[d + 1]; out[d + 2] = base[d + 2]; out[d + 3] = ba; continue; }
      let r = sr, g = sg, b = sb;
      if (!plain && ba) {
        blendRGB(m, base[d] / 255, base[d + 1] / 255, base[d + 2] / 255, sr / 255, sg / 255, sb / 255, 1, tmp);
        // Where the layer is transparent there is nothing to blend with: the plain colour shows.
        const k = lockAlpha ? 1 : ba / 255;
        r += (tmp[0] * 255 - r) * k; g += (tmp[1] * 255 - g) * k; b += (tmp[2] * 255 - b) * k;
      }
      if (lockAlpha || ba === 255) {
        out[d] = base[d] + (r - base[d]) * a; out[d + 1] = base[d + 1] + (g - base[d + 1]) * a; out[d + 2] = base[d + 2] + (b - base[d + 2]) * a; out[d + 3] = ba;
      } else {
        const wb = (ba / 255) * (1 - a), n = a + wb;
        out[d] = (r * a + base[d] * wb) / n; out[d + 1] = (g * a + base[d + 1] * wb) / n; out[d + 2] = (b * a + base[d + 2] * wb) / n; out[d + 3] = n * 255;
      }
    }
  };
}

/** Lower alpha. (Coverage images and locked layers are erased with paint(background) instead.) */
export const erase = (opacity: number): Shader => (base, cov, sel, out, _tr, x0, y0, x1, y1) => {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * TILE + x, d = i * 4, a = cov[i] * opacity * (sel ? sel[i] / 255 : 1);
    out[d] = base[d]; out[d + 1] = base[d + 1]; out[d + 2] = base[d + 2]; out[d + 3] = base[d + 3] * (1 - a);
  }
};

/** Fade towards another state of the image, transparency included. */
export const restore = (source: Source, opacity: number, lockAlpha: boolean): Shader => (base, cov, sel, out, tr, x0, y0, x1, y1) => {
  const s = source(tr), one = base.length === TILE * TILE;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * TILE + x, d = i * 4, k = cov[i] * opacity * (sel ? sel[i] / 255 : 1);
    if (one) { out[i] = base[i] + (s[d] - base[i]) * k; continue; }
    const ba = base[d + 3], wa = ba * (1 - k), wb = (lockAlpha ? ba : s[d + 3]) * k, a = wa + wb;
    for (let c = 0; c < 3; c++) out[d + c] = a > 0 ? (base[d + c] * wa + s[d + c] * wb) / a : base[d + c];
    out[d + 3] = lockAlpha ? ba : a;
  }
};

export type ToneRange = 'shadows' | 'midtones' | 'highlights';
/** Dodge (amount > 0) and burn (amount < 0). Coverage scales the exposure, so it never exceeds `amount`. */
export function tone(range: ToneRange, amount: number): Shader {
  // One curve per coverage step: the powers are too slow to take per pixel.
  const N = 64, lut = new Float32Array((N + 1) * 256);
  for (let n = 0; n <= N; n++) for (let i = 0; i < 256; i++) {
    const e = (amount * n) / N, v = i / 255, f = e / 3;
    lut[n * 256 + i] = 255 * (range === 'shadows' ? (e >= 0 ? f + v - f * v : Math.max(0, v + f) / (1 + f)) : range === 'highlights' ? v * (1 + f) : v ** (e >= 0 ? 1 / (1 + e) : 1 - e));
  }
  return (base, cov, sel, out, _tr, x0, y0, x1, y1) => {
    const ch = base.length / (TILE * TILE);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * TILE + x, d = i * ch, q = cov[i] * N * (sel ? sel[i] / 255 : 1), n = Math.min(N - 1, q | 0), f = q - n, o = n * 256;
      for (let c = 0; c < (ch === 4 ? 3 : 1); c++) { const b = base[d + c], v = lut[o + b]; out[d + c] = v + (lut[o + 256 + b] - v) * f; }
      if (ch === 4) out[d + 3] = base[d + 3];
    }
  };
}

/** Sponge: scale saturation. amount -1 = grey, +1 = twice as saturated. */
export const saturate = (amount: number, vibrance: boolean): Shader => (base, cov, sel, out, _tr, x0, y0, x1, y1) => {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * TILE + x, d = i * 4, r = base[d], g = base[d + 1], b = base[d + 2], l = lum(r, g, b);
    let e = amount * cov[i] * (sel ? sel[i] / 255 : 1);
    // Vibrance goes easy on what is already colourful (saturating) or nearly grey (desaturating).
    if (vibrance) { const mx = Math.max(r, g, b), s = mx ? (mx - Math.min(r, g, b)) / mx : 0; e *= amount > 0 ? 1 - s : s; }
    // Never push a channel past its limit, or the hue would shift.
    if (e > 0) for (const v of [r, g, b]) { const dv = v - l; if (dv > 0) e = Math.min(e, (255 - l) / dv - 1); else if (dv < 0) e = Math.min(e, -l / dv - 1); }
    const k = 1 + e;
    out[d] = l + (r - l) * k; out[d + 1] = l + (g - l) * k; out[d + 2] = l + (b - l) * k; out[d + 3] = base[d + 3];
  }
};
/** Grey veil shown while a spot healing stroke is being drawn. */
export const veil = paint({ r: 40, g: 40, b: 40 }, { opacity: 0.45 });
