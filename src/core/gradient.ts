import type { ColorStop, EffectSolidGradient, GradientStyle, OpacityStop } from 'ag-psd';
import { psdColor } from './color';
import type { Point, Rect } from './geom';
import type { RGB } from './model';

/** Stops use ag-psd's shape: location 0..1, midpoint 0..1 (0.5 = centred), opacity 0..1. */
export const solidGradient = (name: string, a: RGB, b: RGB, oa = 1, ob = 1): EffectSolidGradient => ({
  name, type: 'solid', smoothness: 1,
  colorStops: [{ color: a, location: 0, midpoint: 0.5 }, { color: b, location: 1, midpoint: 0.5 }],
  opacityStops: [{ opacity: oa, location: 0, midpoint: 0.5 }, { opacity: ob, location: 1, midpoint: 0.5 }],
});

/** n straight-alpha RGBA entries sampled along the gradient. */
export function gradientRamp(g: { colorStops?: ColorStop[]; opacityStops?: OpacityStop[] }, n = 1024, reverse = false): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(n * 4);
  const cs = [...(g.colorStops ?? [])].sort((a, b) => a.location - b.location).map(s => ({ ...s, rgb: psdColor(s.color) }));
  const os = [...(g.opacityStops ?? [])].sort((a, b) => a.location - b.location);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), o = (reverse ? n - 1 - i : i) * 4;
    const [a, b, f] = span(cs, t);
    if (a && b) { out[o] = a.rgb.r + (b.rgb.r - a.rgb.r) * f; out[o + 1] = a.rgb.g + (b.rgb.g - a.rgb.g) * f; out[o + 2] = a.rgb.b + (b.rgb.b - a.rgb.b) * f; }
    const [p, q, k] = span(os, t);
    out[o + 3] = p && q ? 255 * (p.opacity + (q.opacity - p.opacity) * k) : 255;
  }
  return out;
}
function span<T extends { location: number; midpoint: number }>(s: T[], t: number): [T | undefined, T | undefined, number] {
  if (!s.length) return [undefined, undefined, 0];
  if (t <= s[0].location) return [s[0], s[0], 0];
  for (let i = 1; i < s.length; i++) if (t <= s[i].location) {
    const a = s[i - 1], b = s[i], f = (t - a.location) / Math.max(1e-6, b.location - a.location), m = Math.min(0.99, Math.max(0.01, b.midpoint ?? 0.5));
    return [a, b, f < m ? 0.5 * f / m : 0.5 + 0.5 * (f - m) / (1 - m)];
  }
  const l = s[s.length - 1];
  return [l, l, 0];
}

/** Paint a ramp over r, the gradient axis running a -> b in document space. Returns flat RGBA. */
export function paintGradient(r: Rect, style: GradientStyle, a: Point, b: Point, ramp: Uint8ClampedArray, dither = false): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(r.w * r.h * 4), n = ramp.length / 4;
  const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy || 1e-9, len = Math.sqrt(len2), a0 = Math.atan2(dy, dx);
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    const px = r.x + x + 0.5 - a.x, py = r.y + y + 0.5 - a.y;
    const u = (px * dx + py * dy) / len2, v = (py * dx - px * dy) / len2;
    let t: number;
    switch (style) {
      case 'radial': case 'shape burst': t = Math.sqrt(px * px + py * py) / len; break;
      case 'angle': t = ((a0 - Math.atan2(py, px)) / (2 * Math.PI) + 2) % 1; break;
      case 'reflected': t = Math.abs(u); break;
      case 'diamond': t = Math.abs(u) + Math.abs(v); break;
      default: t = u;
    }
    const i = Math.round((t < 0 ? 0 : t > 1 ? 1 : t) * (n - 1)) * 4, o = (y * r.w + x) * 4;
    const d = dither ? ((((x * 0.06711056 + y * 0.00583715) % 1) * 52.9829189) % 1) - 0.5 : 0;
    out[o] = ramp[i] + d; out[o + 1] = ramp[i + 1] + d; out[o + 2] = ramp[i + 2] + d; out[o + 3] = ramp[i + 3];
  }
  return out;
}
/** Axis for a gradient that fills a box at an angle (degrees, counter-clockwise, 90 = bottom to top), PSD style. */
export function gradientAxis(box: Rect, angle: number, scale = 1, offset: Point = { x: 0, y: 0 }, style: GradientStyle = 'linear'): [Point, Point] {
  const t = (angle * Math.PI) / 180, c = Math.cos(t), s = -Math.sin(t);
  const cx = box.x + box.w * (0.5 + offset.x), cy = box.y + box.h * (0.5 + offset.y);
  const half = (scale * Math.min(Math.abs(c) > 1e-6 ? box.w / Math.abs(c) : Infinity, Math.abs(s) > 1e-6 ? box.h / Math.abs(s) : Infinity)) / 2;
  const centre = style !== 'linear';
  return [centre ? { x: cx, y: cy } : { x: cx - c * half, y: cy - s * half }, { x: cx + c * half, y: cy + s * half }];
}
