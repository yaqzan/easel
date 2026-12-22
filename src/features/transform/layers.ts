import type { LayerEffectsInfo, LayerTextData } from 'ag-psd';
import { apply, integerTranslation, isAffine, mul, translation, type Mat3, type Rect } from '../../core/geom';
import { locate, mapLayers, walk, type Doc, type Layer, type LayerMask, type Shape } from '../../core/model';
import { shiftOf } from '../../core/psd/losses';
import { transformImage, type ResizeMethod } from '../../core/resample';
import type { TileImage } from '../../core/tiles';
import { renderShape, renderText, textMatrix, transformPaths } from '../../core/vector';
import { isBackground } from '../layers/ops';
import { transformImages } from './pool';

export interface TransformOptions {
  /** Whole-image operations take unlinked masks along too. */
  allMasks?: boolean;
  /** Multiply effect sizes and shape strokes (Image Size > Scale Styles). */
  styles?: number;
  /** Only this part of the result is needed. */
  clip?: Rect;
  /** Supplies already transformed pixels. */
  sample?(img: TileImage): TileImage;
}

/** Transform a layer (groups recursively, linked masks included). Text and shapes stay editable and are redrawn sharp. */
export const transformLayer = (l: Layer, m: Mat3, q: ResizeMethod = 'bicubic', o: TransformOptions = {}): Layer => carry(l, transformed(l, m, q, o), m);
/**
 * What a PSD keeps beside the pixels (a vector mask's outline, a smart object's corners) goes through the same
 * matrix, so saving can still write it. Moves need nothing: saving follows those by itself.
 */
export function carry(was: Layer, now: Layer, m: Mat3): Layer {
  const p = was.psd;
  if (!p || !isAffine(m)) return now;
  const track = (from: TileImage | null | undefined, a: TileImage | null | undefined, b: TileImage | null | undefined) => {
    const by = from && a && b && !shiftOf(from, b) ? shiftOf(from, a) : null;
    return by && mul(m, translation(by.x, by.y));
  };
  const outline = p.raw.vectorMask && track(p.vectorMask, was.vectorMask?.image, now.vectorMask?.image);
  const smart = p.smartObject && p.raw.placedLayer && was.kind === 'raster' && now.kind === 'raster' ? track(p.image, was.image, now.image) : null;
  if (!outline && !smart) return now;
  // The file's own compressed pixels are the old ones.
  const { rawData: _, ...raw } = p.raw, psd = { ...p, raw };
  if (outline) { raw.vectorMask = { ...raw.vectorMask!, paths: transformPaths(raw.vectorMask!.paths, outline) }; psd.vectorMask = now.vectorMask!.image;
    const feather = raw.mask?.vectorMaskFeather;
    if (feather) raw.mask = { ...raw.mask, vectorMaskFeather: feather * Math.sqrt(Math.abs(m[0] * m[4] - m[1] * m[3])) };
  }
  if (smart) {
    const corners = (q: number[]) => q.flatMap((x, i) => { if (i % 2) return []; const r = apply(smart, x, q[i + 1]); return [r.x, r.y]; }), s = raw.placedLayer!;
    raw.placedLayer = { ...s, transform: corners(s.transform), ...(s.nonAffineTransform ? { nonAffineTransform: corners(s.nonAffineTransform) } : {}) };
    if (raw.referencePoint) raw.referencePoint = apply(smart, raw.referencePoint.x, raw.referencePoint.y);
    psd.image = (now as { image: TileImage }).image;
  }
  return { ...now, psd };
}
function transformed(l: Layer, m: Mat3, q: ResizeMethod, o: TransformOptions): Layer {
  const sample = o.sample ?? ((i: TileImage) => transformImage(i, m, q, o.clip));
  const base = {
    mask: l.mask && (l.mask.linked || o.allMasks) ? { ...l.mask, image: sample(l.mask.image) } : l.mask,
    vectorMask: l.vectorMask && { ...l.vectorMask, image: sample(l.vectorMask.image) },
    effects: o.styles && l.effects ? scaleEffects(l.effects, o.styles) : l.effects,
  };
  switch (l.kind) {
    case 'group': return { ...l, ...base, children: l.children.map(c => transformLayer(c, m, q, o)) };
    case 'adjustment': case 'fill': return { ...l, ...base };
    case 'raster': return { ...l, ...base, image: sample(l.image) };
  }
  const moved = integerTranslation(m), redraw = (draw: () => TileImage) => { const i = moved ? null : draw(); return i?.bounds() ? i : transformImage(l.image, m, 'bicubic', o.clip); };
  if (l.kind === 'text') {
    if (isAffine(m)) { const text = transformText(l.text, m); return { ...l, ...base, text, image: redraw(() => renderText(text)) }; }
    const { text: _, ...rest } = l;
    return { ...rest, ...base, kind: 'raster', image: transformImage(l.image, m, 'bicubic', o.clip) };
  }
  const shape = transformShape(l.shape, m, o.styles);
  return { ...l, ...base, shape, image: redraw(() => renderShape(shape)) };
}

/** Same as transformLayer for many layers, with the resampling spread over threads. */
export async function transformLayers(layers: readonly Layer[], m: Mat3, q: ResizeMethod, o: TransformOptions = {}): Promise<Layer[]> {
  const imgs = new Set<TileImage>();
  walk(layers, l => {
    if (l.kind === 'raster') imgs.add(l.image);
    if (l.mask && (l.mask.linked || o.allMasks)) imgs.add(l.mask.image);
    if (l.vectorMask) imgs.add(l.vectorMask.image);
  });
  const list = [...imgs], done = await transformImages(list.map(img => ({ img, m, q, clip: o.clip }))), map = new Map(list.map((img, i) => [img, done[i]]));
  return layers.map(l => transformLayer(l, m, q, { ...o, sample: i => map.get(i)! }));
}

export function transformText(t: LayerTextData, m: Mat3): LayerTextData {
  const n = mul(m, textMatrix(t)), k = n[8];
  return { ...t, transform: [n[0] / k, n[3] / k, n[1] / k, n[4] / k, n[2] / k, n[5] / k] };
}
function transformShape(s: Shape, m: Mat3, styles?: number): Shape {
  const out: Shape = { ...s, paths: transformPaths(s.paths, m), stroke: s.stroke && styles ? { ...s.stroke, width: s.stroke.width * styles, dash: s.stroke.dash } : s.stroke };
  if (!s.live) return out;
  const { live, ...rest } = out;
  // Still a rectangle/ellipse after moving or stretching; anything else is just a path from here on.
  if (!isAffine(m) || Math.abs(m[1]) > 1e-9 || Math.abs(m[3]) > 1e-9 || m[0] <= 0 || m[4] <= 0) return rest;
  const p = apply(m, live!.rect.x, live!.rect.y), even = Math.abs(m[0] - m[4]) < 1e-9;
  if (live!.radius && !even) return rest;
  return { ...rest, live: { ...live!, rect: { x: p.x, y: p.y, w: live!.rect.w * m[0], h: live!.rect.h * m[4] }, radius: live!.radius && live!.radius * m[0] } };
}
/** Every pixel measurement inside a layer style, whatever the effect. */
export function scaleEffects(e: LayerEffectsInfo, k: number): LayerEffectsInfo {
  const go = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(go);
    if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return v;
    const u = v as { units?: string; value?: number };
    if (u.units === 'Pixels' && typeof u.value === 'number') return { ...u, value: u.value >= 1 ? Math.max(1, Math.round(u.value * k)) : u.value * k };
    return Object.fromEntries(Object.entries(v).map(([key, x]) => [key, go(x)]));
  };
  return go(e) as LayerEffectsInfo;
}

/** Why these layers can't be moved, or null. Locks on a parent group and on anything inside count too. */
export function lockReason(d: Doc, layers: readonly Layer[]): string | null {
  for (const l of layers) {
    let hit: Layer | null = null;
    walk([l], c => { if (c.lockPosition) { hit = c; return false; } return; });
    for (let p = locate(d, l.id)?.parent ?? null; p && !hit; p = locate(d, p.id)?.parent ?? null) if (p.lockPosition) hit = p;
    if (hit) return isBackground(d, hit) ? 'The Background is locked. Turn it into a layer first (Layer > Layer from Background).' : `"${(hit as Layer).name}" is locked. Unlock its position in the Layers panel first.`;
  }
  return null;
}
/** Bounds of what a transform would act on; adjustment and fill layers only have their mask. */
export function transformBounds(l: Layer): Rect | null {
  if (l.kind === 'group') return l.children.reduce<Rect | null>((r, c) => join(r, transformBounds(c)), null);
  return l.kind === 'adjustment' || l.kind === 'fill' ? l.mask?.image.bounds() ?? null : l.image.bounds();
}
export function join(a: Rect | null, b: Rect | null): Rect | null {
  if (!a || !b) return a ?? b;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}
/** Swap in new versions of layers, matched by id. */
export function replaceLayers(d: Doc, next: readonly Layer[]): Doc {
  let layers = d.layers;
  for (const n of next) layers = mapLayers(layers, n.id, () => n);
  return { ...d, layers };
}
/** `next` was worked out from `was`, but the document has moved on to `now` (another layer clicked, an eye): the same changes on top of that. */
export function rebase(was: Doc, now: Doc, next: Doc): Doc {
  if (now === was) return next;
  const before = new Map<number, Layer>(), after = new Map<number, Layer>();
  walk(was.layers, l => { before.set(l.id, l); });
  walk(next.layers, l => { after.set(l.id, l); });
  const onto = <T extends object>(n: T, b: T, a: T): T => ({ ...n, ...Object.fromEntries(Object.entries(a).filter(([k, v]) => v !== b[k as keyof T])) });
  const go = (ls: readonly Layer[]): Layer[] => ls.map(n => {
    const b = before.get(n.id), a = after.get(n.id), l = a && b && a !== b ? onto(n, b, a) : n;
    return n.kind === 'group' && l.kind === 'group' ? { ...l, children: go(n.children) } : l;
  });
  return { ...onto(now, was, next), layers: go(now.layers) };
}
export const setMask = (d: Doc, id: number, patch: Partial<LayerMask>): Doc => ({ ...d, layers: mapLayers(d.layers, id, l => (l.mask ? { ...l, mask: { ...l.mask, ...patch } } : l) as Layer) });
