import type { EffectContour, EffectNoiseGradient, EffectSolidGradient, GradientStyle, LayerEffectBevel, LayerEffectGradientOverlay, LayerEffectInnerGlow, LayerEffectSatin, LayerEffectShadow, LayerEffectSolidFill, LayerEffectsOuterGlow, LayerEffectStroke, UnitsValue } from 'ag-psd';
import { hsbToRgb, psdColor } from '../color';
import { gauss, hash } from '../filters/kernels';
import { inflate, type Rect } from '../geom';
import { gradientAxis, gradientRamp, paintGradient } from '../gradient';
import type { BlendMode, RGB } from '../model';
import type { Shape } from './shape';

/** One image an effect contributes, renderable region by region so painting on a styled layer stays quick. */
export interface Part {
  where: 'below' | 'inside';
  blend: BlendMode; opacity: number;
  /** Everything it can touch. */
  area: Rect;
  /** How far away a change of the outline still matters. */
  reach: number;
  /** Laid out from the layer's bounds: a change of bounds redraws all of it. */
  anchored?: boolean;
  /** Laid out from the canvas: doesn't travel with the layer. */
  fixed?: boolean;
  /** Blank wherever the layer is solid for `reach` around: big layers skip their middles. */
  hollow?: boolean;
  /** Uses the distance field, up to this far. */
  edge?: number;
  /** Flat RGBA. */
  render(r: Rect): Uint8ClampedArray;
}
export interface Ctx { shape: Shape; /** Layer fill 0..1. */ fill: number; canvas: Rect }

const units = (v: UnitsValue | undefined, d: number) => Math.max(0, v?.value ?? d);
/** Choke and spread are stored as a bare number of percent. */
const choke = (v: UnitsValue | undefined) => Math.min(1, units(v, 0) / 100);
const unit = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const rad = (deg: number) => (deg * Math.PI) / 180;
const blurReach = (sigma: number) => (sigma > 0.05 ? Math.ceil(sigma * 3) + 2 : 0);
const BLACK: RGB = { r: 0, g: 0, b: 0 };

/** Contour as a 256-entry curve, 0..1. null = straight line. */
export function contourCurve(c: EffectContour | undefined): Float32Array | null {
  const p = [...(c?.curve ?? [])].sort((a, b) => a.x - b.x);
  if (p.length < 2 || (p.length === 2 && p[0].x === 0 && p[0].y === 0 && p[1].x === 255 && p[1].y === 255)) return null;
  // Monotone cubic through the smooth points, straight at the corner points.
  const n = p.length, d = p.slice(1).map((q, i) => (q.y - p[i].y) / Math.max(1e-6, q.x - p[i].x));
  const m = p.map((q, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : q.curved === false || d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i])));
  const out = new Float32Array(256);
  for (let x = 0, i = 0; x < 256; x++) {
    while (i < n - 2 && x > p[i + 1].x) i++;
    const a = p[i], b = p[i + 1], h = b.x - a.x, t = h > 0 ? unit((x - a.x) / h) : 1, sharp = a.curved === false || b.curved === false;
    const y = sharp ? a.y + (b.y - a.y) * t : a.y * (1 + 2 * t) * (1 - t) ** 2 + h * m[i] * t * (1 - t) ** 2 + b.y * t * t * (3 - 2 * t) + h * m[i + 1] * t * t * (t - 1);
    out[x] = unit(y / 255);
  }
  return out;
}
const curve = (c: Float32Array | null, v: number) => (c ? c[Math.round(unit(v) * 255)] : v);

/** 1024 RGBA entries for either kind of gradient. */
export function ramp(g: EffectSolidGradient | EffectNoiseGradient | undefined, reverse = false): Uint8ClampedArray<ArrayBuffer> {
  if (!g || g.type !== 'noise') return gradientRamp((g ?? {}) as EffectSolidGradient, 1024, reverse);
  const out = new Uint8ClampedArray(4096), rough = g.roughness ?? 0.5, seed = g.randomSeed ?? 0;
  for (let i = 0; i < 1024; i++) {
    const v = [0, 1, 2, 3].map(c => {
      let s = 0, tot = 0;
      for (let f = 4, a = 1; f <= 256; f *= 2, a *= rough) { const u = (i / 1024) * f, k = Math.floor(u), t = u - k; s += a * (hash(k, f + c * 7, seed) * (1 - t) + hash(k + 1, f + c * 7, seed) * t); tot += a; }
      const lo = g.min[c] ?? 0, hi = g.max[c] ?? 1;
      return lo + (hi - lo) * unit((s / tot - 0.5) * 1.6 + 0.5);
    });
    const rgb = g.colorModel === 'hsb' || g.colorModel === 'hsl' ? hsbToRgb(v[0] * 360, v[1], v[2]) : g.colorModel === 'lab' ? psdColor({ l: v[0], a: v[1] * 2 - 1, b: v[2] * 2 - 1 }) : { r: v[0] * 255, g: v[1] * 255, b: v[2] * 255 };
    const o = (reverse ? 1023 - i : i) * 4;
    out[o] = rgb.r; out[o + 1] = rgb.g; out[o + 2] = rgb.b; out[o + 3] = g.addTransparency ? v[3] * 255 : 255;
  }
  return out;
}

/** Coverage (0..1) in one colour. */
function tint(cov: Float32Array, c: RGB): Uint8ClampedArray {
  const out = new Uint8ClampedArray(cov.length * 4), { r, g, b } = c;
  for (let i = 0, o = 0; i < cov.length; i++, o += 4) { const a = cov[i]; if (a > 0) { out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a * 255; } }
  return out;
}
/**
 * How much of a pixel's share under the layer an outside effect should fill. Nothing under solid pixels,
 * so effects don't show through a faded layer; at soft edges just enough that layer and effect add up to
 * full cover instead of leaving a pale seam.
 */
function underlay(cov: Float32Array, { shape }: Ctx, r: Rect, fill: number): Float32Array {
  const a = shape.alpha(r);
  for (let i = 0; i < cov.length; i++) { const v = a[i]; if (v === 255) cov[i] = 0; else if (v) cov[i] *= (1 - v / 255) / (1 - (v / 255) * fill); }
  return cov;
}

/** Blurred outline (or its inverse) as 0..1, grown by choke first. dx,dy move it. */
function halo(shape: Shape, r: Rect, size: number, grow: number, dx: number, dy: number, inverse: boolean): Float32Array {
  const hard = size * grow, sigma = (size - hard) / 2, m = blurReach(sigma), q = { x: r.x - m - dx, y: r.y - m - dy, w: r.w + 2 * m, h: r.h + 2 * m };
  const p = new Float32Array(q.w * q.h);
  if (hard >= 0.5) { const e = shape.edge(q, hard + 1); for (let i = 0; i < p.length; i++) p[i] = unit(hard + 0.5 + (inverse ? e[i] : -e[i])); }
  else { const a = shape.alpha(q); for (let i = 0; i < p.length; i++) p[i] = (inverse ? 255 - a[i] : a[i]) / 255; }
  if (!m) return p;
  const b = gauss(p, q.w, q.h, sigma), out = new Float32Array(r.w * r.h);
  for (let y = 0; y < r.h; y++) out.set(b.subarray((y + m) * q.w + m, (y + m) * q.w + m + r.w), y * r.w);
  return out;
}
function speckle(cov: Float32Array, r: Rect, amount: number, c: Float32Array | null): Float32Array {
  if (c) for (let i = 0; i < cov.length; i++) cov[i] = curve(c, cov[i]);
  if (amount > 0) for (let y = 0, i = 0; y < r.h; y++) for (let x = 0; x < r.w; x++, i++) cov[i] *= 1 - amount * hash(r.x + x, r.y + y, 11);
  return cov;
}

function shadow(e: LayerEffectShadow, k: Ctx, inner: boolean): Part[] {
  const size = units(e.size, 5), dist = units(e.distance, 5), a = rad(e.angle ?? 120), dx = Math.round(-Math.cos(a) * dist), dy = Math.round(Math.sin(a) * dist), c = contourCurve(e.contour), g = choke(e.choke), colour = psdColor(e.color, BLACK);
  const pad = Math.ceil(size * g) + blurReach((size * (1 - g)) / 2) + 1, { bounds } = k.shape, out = inflate(bounds, pad);
  return [{
    where: inner ? 'inside' : 'below', blend: e.blendMode ?? 'multiply', opacity: e.opacity ?? 0.75, reach: pad + Math.max(Math.abs(dx), Math.abs(dy)),
    area: inner ? bounds : { ...out, x: out.x + dx, y: out.y + dy }, hollow: inner ? !c?.[0] : e.layerConceals !== false, edge: size * g >= 0.5 ? size * g + 1 : undefined,
    render: r => { const cov = speckle(halo(k.shape, r, size, g, dx, dy, inner), r, 0, c); return tint(inner || e.layerConceals === false ? cov : underlay(cov, k, r, k.fill), colour); },
  }];
}
function glow(e: LayerEffectsOuterGlow & LayerEffectInnerGlow, k: Ctx, inner: boolean): Part[] {
  const size = units(e.size, 5), g = choke(e.choke), c = contourCurve(e.contour), colour = psdColor(e.color, { r: 255, g: 255, b: 190 }), precise = e.technique === 'precise', gain = 1 / (2 * Math.max(0.01, e.range ?? 0.5));
  const pad = (precise ? Math.ceil(size) + 1 : Math.ceil(size * g) + blurReach((size * (1 - g)) / 2)) + 1, table = e.gradient ? ramp(e.gradient) : null, centre = inner && e.source === 'center';
  return [{
    where: inner ? 'inside' : 'below', blend: e.blendMode ?? 'screen', opacity: e.opacity ?? 0.35, reach: pad, area: inner ? k.shape.bounds : inflate(k.shape.bounds, pad), hollow: !centre && !(inner && c?.[0]), edge: precise ? size + 1 : size * g >= 0.5 ? size * g + 1 : undefined,
    render: r => {
      let cov: Float32Array;
      if (precise) {
        cov = k.shape.edge(r, size + 1);
        const hard = size * g, soft = Math.max(0.5, size - hard);
        for (let i = 0; i < cov.length; i++) cov[i] = unit(1 - ((inner ? -cov[i] : cov[i]) - hard) / soft);
      } else cov = halo(k.shape, r, size, g, 0, 0, inner);
      for (let i = 0; i < cov.length; i++) cov[i] = unit((centre ? 1 - cov[i] : cov[i]) * gain);
      speckle(cov, r, e.noise ?? 0, c);
      if (!table) return tint(inner ? cov : underlay(cov, k, r, k.fill), colour);
      const t = cov.slice(), out = new Uint8ClampedArray(cov.length * 4);
      if (!inner) underlay(cov, k, r, k.fill);
      for (let i = 0, o = 0; i < cov.length; i++, o += 4) {
        if (cov[i] < 0.002) continue;
        const s = Math.round((1 - t[i]) * 1023) * 4;
        out[o] = table[s]; out[o + 1] = table[s + 1]; out[o + 2] = table[s + 2]; out[o + 3] = table[s + 3] * (cov[i] / t[i]);
      }
      return out;
    },
  }];
}
function solid(e: LayerEffectSolidFill, k: Ctx): Part[] {
  const c = psdColor(e.color, { r: 255, g: 0, b: 0 });
  return [{ where: 'inside', blend: e.blendMode ?? 'normal', opacity: e.opacity ?? 1, reach: 0, area: k.shape.bounds, anchored: true, render: r => tint(new Float32Array(r.w * r.h).fill(1), c) }];
}
function gradientOverlay(e: LayerEffectGradientOverlay, k: Ctx): Part[] {
  const aligned = e.align !== false, box = aligned ? k.shape.bounds : k.canvas, style = (e.type ?? 'linear') as GradientStyle, [a, b] = gradientAxis(box, e.angle ?? 90, e.scale ?? 1, e.offset, style), table = ramp(e.gradient, e.reverse);
  return [{ where: 'inside', blend: (e.blendMode ?? 'normal') as BlendMode, opacity: e.opacity ?? 1, reach: 0, area: k.shape.bounds, anchored: true, fixed: !aligned, render: r => paintGradient(r, style, a, b, table, e.dither) }];
}
function satin(e: LayerEffectSatin, k: Ctx): Part[] {
  const size = units(e.size, 14), dist = units(e.distance, 11), a = rad(e.angle ?? 19), dx = Math.round(-Math.cos(a) * dist), dy = Math.round(Math.sin(a) * dist), c = contourCurve(e.contour), colour = psdColor(e.color, BLACK), m = blurReach(size / 2) + 1;
  return [{
    where: 'inside', blend: e.blendMode ?? 'multiply', opacity: e.opacity ?? 0.5, reach: m + Math.max(Math.abs(dx), Math.abs(dy)), area: k.shape.bounds,
    render: r => {
      // One blur, read at two opposite offsets.
      const mx = Math.abs(dx), my = Math.abs(dy), q = { x: r.x - mx, y: r.y - my, w: r.w + 2 * mx, h: r.h + 2 * my }, b = halo(k.shape, q, size, 0, 0, 0, false), p = new Float32Array(r.w * r.h), d = dy * q.w + dx;
      for (let y = 0, o = 0; y < r.h; y++) for (let x = 0, i = (y + my) * q.w + mx; x < r.w; x++, i++, o++) { const v = curve(c, Math.abs(b[i - d] - b[i + d])); p[o] = e.invert ? 1 - v : v; }
      return tint(p, colour);
    },
  }];
}
function stroke(e: LayerEffectStroke, k: Ctx): Part[] {
  if (e.fillType === 'pattern') return [];
  const size = units(e.size, 3), pos = e.position ?? 'outside', outer = pos === 'outside' ? size : pos === 'center' ? size / 2 : 0, inner = size - outer, { shape } = k, colour = psdColor(e.color, BLACK);
  if (!size) return [];
  const g = e.fillType === 'gradient' ? e.gradient : undefined, table = g && ramp(g, g.reverse), style = g?.style ?? 'linear', box = g?.align === false ? k.canvas : inflate(shape.bounds, Math.ceil(outer));
  const axis = g && gradientAxis(box, g.angle ?? 90, g.scale ?? 1, g.offset, style);
  const paint = (cov: Float32Array, d: Float32Array, r: Rect) => {
    if (!table) return tint(cov, colour);
    let px: Uint8ClampedArray;
    if (style === 'shape burst') { px = new Uint8ClampedArray(cov.length * 4); for (let i = 0; i < cov.length; i++) { if (!cov[i]) continue; const s = Math.round(unit((outer - d[i]) / size) * 1023) * 4, o = i * 4; px[o] = table[s]; px[o + 1] = table[s + 1]; px[o + 2] = table[s + 2]; px[o + 3] = table[s + 3]; } }
    else px = paintGradient(r, style, axis![0], axis![1], table, g!.dither);
    for (let i = 0; i < cov.length; i++) px[i * 4 + 3] *= cov[i];
    return px;
  };
  const base = { blend: e.blendMode ?? 'normal', opacity: e.opacity ?? 1, reach: Math.ceil(size) + 2, hollow: true, edge: size + 1, anchored: !!g, fixed: g?.align === false } as const, out: Part[] = [];
  if (outer) out.push({ ...base, where: 'below', area: inflate(shape.bounds, Math.ceil(outer) + 1), render: r => {
    const d = shape.edge(r, outer + 1), cov = new Float32Array(d.length);
    for (let i = 0; i < d.length; i++) cov[i] = unit(outer + 0.5 - d[i]);
    // With an inside half the edge pixels are covered on both sides, whatever the layer's fill.
    return paint(underlay(cov, k, r, inner ? 1 : k.fill), d, r);
  } });
  if (inner) out.push({ ...base, where: 'inside', area: shape.bounds, render: r => { const d = shape.edge(r, inner + 1), cov = new Float32Array(d.length); for (let i = 0; i < d.length; i++) cov[i] = unit(inner + 0.5 + d[i]); return paint(cov, d, r); } });
  return out;
}

/** Light a height field made from the distance to the outline. */
function bevel(e: LayerEffectBevel, k: Ctx): Part[] {
  const size = Math.max(1, units(e.size, 5)), style = e.style ?? 'inner bevel', depth = (e.strength ?? 1) * (e.direction === 'down' ? -1 : 1), half = size / 2, a = rad(e.angle ?? 120), h = rad(e.altitude ?? 30), { shape } = k;
  const sigma = e.technique === 'chisel hard' ? 0.6 : e.technique === 'chisel soft' ? Math.max(0.7, size * 0.08) : size / 4, soften = units(e.soften, 0) / 2, gloss = contourCurve(e.contour), profile = e.useShape ? contourCurve(e.shapeContour) : null;
  const lx = Math.cos(a) * Math.cos(h), ly = -Math.sin(a) * Math.cos(h), lz = Math.sin(h), m = blurReach(sigma) + blurReach(soften) + 2;
  const rise = style === 'inner bevel' ? (d: number) => -d / size : style === 'outer bevel' ? (d: number) => 1 - d / size : style === 'pillow emboss' ? (d: number) => Math.abs(d) / half : (d: number) => 0.5 - d / size;
  const tall = (style === 'pillow emboss' ? half : size) * depth;
  /** Light minus the light on flat ground: > 0 highlight, < 0 shadow, both scaled to 1. */
  const shade = (r: Rect): Float32Array => {
    const q = inflate(r, m), d = shape.edge(q, size + 1);
    for (let i = 0; i < d.length; i++) d[i] = curve(profile, unit(rise(d[i]))) * tall;
    const z = gauss(d, q.w, q.h, sigma), { w } = q;
    let v: Float32Array = new Float32Array(z.length);
    v.fill(curve(gloss, lz));
    for (let y = 1; y < q.h - 1; y++) for (let i = y * w + 1, end = (y + 1) * w - 1; i < end; i++) {
      const gx = (z[i + 1] - z[i - 1]) / 2, gy = (z[i + w] - z[i - w]) / 2;
      if (gx || gy) v[i] = curve(gloss, unit((lz - gx * lx - gy * ly) / Math.sqrt(1 + gx * gx + gy * gy)));
    }
    if (soften > 0) v = gauss(v, q.w, q.h, soften);
    const out = new Float32Array(r.w * r.h);
    for (let y = 0, o = 0; y < r.h; y++) for (let x = 0, i = (y + m) * w + m; x < r.w; x++, i++, o++) { const u = v[i] - lz; out[o] = Math.abs(u) < 1e-4 ? 0 : u > 0 ? u / Math.max(0.05, 1 - lz) : u / Math.max(0.05, lz); }
    return out;
  };
  // Highlight and shadow of one side share a rendering.
  const both = (where: Part['where'], area: Rect): Part[] => {
    const kept = new Map<string, Float32Array>();
    const get = (r: Rect) => { const n = `${r.x},${r.y},${r.w},${r.h}`; let v = kept.get(n); if (v) kept.delete(n); else kept.set(n, (v = shade(r))); return v; };
    const one = (sign: number, c: RGB, blend: BlendMode, opacity: number): Part => ({
      where, blend, opacity, area, reach: Math.ceil(size) + m, hollow: where === 'below' || !gloss, edge: size + 1, render: r => {
        const s = get(r), cov = new Float32Array(s.length);
        for (let i = 0; i < s.length; i++) cov[i] = unit(s[i] * sign);
        return tint(where === 'below' ? underlay(cov, k, r, k.fill) : cov, c);
      },
    });
    return [one(-1, psdColor(e.shadowColor, BLACK), e.shadowBlendMode ?? 'multiply', e.shadowOpacity ?? 0.75), one(1, psdColor(e.highlightColor, { r: 255, g: 255, b: 255 }), e.highlightBlendMode ?? 'screen', e.highlightOpacity ?? 0.75)];
  };
  const out: Part[] = [];
  if (style !== 'inner bevel') out.push(...both('below', inflate(shape.bounds, Math.ceil(size) + m)));
  if (style !== 'outer bevel') out.push(...both('inside', shape.bounds));
  return out;
}

export type Kind = 'dropShadow' | 'innerShadow' | 'outerGlow' | 'innerGlow' | 'bevel' | 'solidFill' | 'satin' | 'stroke' | 'gradientOverlay';
/** Bottom to top within `below` and within `inside`. Pattern overlay is kept in the file but not drawn. */
export const ORDER: readonly Kind[] = ['dropShadow', 'outerGlow', 'gradientOverlay', 'solidFill', 'satin', 'innerGlow', 'innerShadow', 'stroke', 'bevel'];
export function partsOf(kind: Kind, e: object, k: Ctx): Part[] {
  switch (kind) {
    case 'dropShadow': return shadow(e, k, false);
    case 'innerShadow': return shadow(e, k, true);
    case 'outerGlow': return glow(e, k, false);
    case 'innerGlow': return glow(e, k, true);
    case 'bevel': return bevel(e, k);
    case 'solidFill': return solid(e, k);
    case 'satin': return satin(e, k);
    case 'stroke': return stroke(e, k);
    case 'gradientOverlay': return gradientOverlay(e, k);
  }
}
