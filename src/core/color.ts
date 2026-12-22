import type { Color } from 'ag-psd';
import type { RGB } from './model';
/** Colour helpers. RGB 0..255; HSB/HSL h 0..360, s/b/l 0..1. */
export const lum = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b;
export function rgbToHsb({ r, g, b }: RGB) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: mx ? d / mx : 0, b: mx / 255 };
}
export function hsbToRgb(h: number, s: number, b: number): RGB {
  const f = (n: number) => { const k = (n + h / 60) % 6; return Math.round(255 * (b - b * s * Math.max(0, Math.min(k, 4 - k, 1)))); };
  return { r: f(5), g: f(3), b: f(1) };
}
export const toHex = ({ r, g, b }: RGB) => [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
export function fromHex(s: string): RGB | null {
  let h = s.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(h)) h = [...h].map(c => c + c).join('');
  return /^[0-9a-f]{6}$/i.test(h) ? { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) } : null;
}
export const css = (c: RGB, a = 1) => `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${a})`;
/** Any ag-psd colour to RGB. */
export function psdColor(c: Color | undefined, fallback: RGB = { r: 0, g: 0, b: 0 }): RGB {
  if (!c) return fallback;
  if ('r' in c) return { r: c.r, g: c.g, b: c.b };
  if ('fr' in c) return { r: c.fr * 255, g: c.fg * 255, b: c.fb * 255 };
  if ('h' in c) return hsbToRgb(c.h * 360 % 360, c.s, c.b);
  if ('c' in c) { const f = (v: number) => 255 * (1 - v / 255) * (1 - c.k / 255); return { r: f(c.c), g: f(c.m), b: f(c.y) }; }
  if ('l' in c) {
    const fy = (c.l * 100 + 16) / 116, fx = fy + c.a * 127 / 500, fz = fy - c.b * 127 / 200;
    const g = (t: number) => (t > 6 / 29 ? t ** 3 : 3 * (6 / 29) ** 2 * (t - 4 / 29));
    const X = 0.9505 * g(fx), Y = g(fy), Z = 1.089 * g(fz);
    const e = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055);
    return { r: e(3.2406 * X - 1.5372 * Y - 0.4986 * Z), g: e(-0.9689 * X + 1.8758 * Y + 0.0415 * Z), b: e(0.0557 * X - 0.204 * Y + 1.057 * Z) };
  }
  const v = 255 * (1 - c.k / 255);
  return { r: v, g: v, b: v };
}
