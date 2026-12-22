import type { AdjustmentLayer as Adjustment, BezierPath, BlendMode, LayerColor, LayerEffectsInfo, LayerTextData, VectorContent, Layer as PsdLayer, Psd } from 'ag-psd';
import type { Rect } from './geom';
import { TileImage } from './tiles';

/**
 * The document model. Plain immutable data: every edit builds a new Doc that shares what didn't change.
 * Settings (effects, adjustments, text, vectors) use ag-psd's own types, so PSD files map 1:1.
 * All percentages here are 0..1 (opacity, fill). Colours in effects/adjustments follow ag-psd (0..255 rgb).
 */
export type { Adjustment, BezierPath, BlendMode, LayerColor, LayerEffectsInfo, LayerTextData, VectorContent };
export interface RGB { r: number; g: number; b: number }

export interface LayerMask {
  /** ch 1. `fill` is the value outside the painted area (255 = reveal, 0 = hide). */
  image: TileImage;
  enabled: boolean;
  /** Moves/transforms together with the layer. */
  linked: boolean;
}

/**
 * What a PSD said about this layer beyond what we model. `image` is the pixel store at import:
 * vector/text/smart-object data in `raw` is only still true while layer.image === psd.image
 * (io checks this on save), so pixel tools never need to clear anything.
 */
export interface PsdPassthrough { raw: PsdLayer; image: TileImage | null; smartObject?: boolean; /** Mask pixels at import, same idea as `image`. */ mask?: TileImage; vectorMask?: TileImage }

export interface LayerBase {
  readonly id: number;
  name: string;
  visible: boolean;
  /** 0..1 */ opacity: number;
  /** 0..1; scales pixels but not layer effects. */ fill: number;
  blend: BlendMode;
  /** Clipped to the layer below (clipping mask). */
  clip: boolean;
  lockAlpha: boolean;
  lockPixels: boolean;
  lockPosition: boolean;
  mask: LayerMask | null;
  /** Rasterised vector mask (ch 1), read from PSDs. */
  vectorMask: { image: TileImage; enabled: boolean } | null;
  effects: LayerEffectsInfo | null;
  label: LayerColor;
  psd?: PsdPassthrough;
}
export interface RasterLayer extends LayerBase { kind: 'raster'; image: TileImage }
/** image is a cache of the rendered text; regenerate it whenever `text` changes. */
export interface TextLayer extends LayerBase { kind: 'text'; image: TileImage; text: LayerTextData }
export interface ShapeStroke { color: RGB; width: number; align: 'inside' | 'center' | 'outside'; /** Dash, gap, ... in multiples of the width, as PSD stores them. */ dash?: number[] }
export interface Shape {
  paths: BezierPath[];
  fill: VectorContent | null;
  stroke: ShapeStroke | null;
  /** Parametric source, when the paths came from a shape tool. */
  live?: { type: 'rect' | 'ellipse' | 'polygon' | 'line'; rect: Rect; radius?: number; sides?: number; /** Star: inner radius / outer radius. */ star?: number };
}
export interface ShapeLayer extends LayerBase { kind: 'shape'; image: TileImage; shape: Shape }
/** Solid colour / gradient fill layer. image covers the canvas. */
export interface FillLayer extends LayerBase { kind: 'fill'; image: TileImage; content: VectorContent }
export interface AdjustLayer extends LayerBase { kind: 'adjustment'; adj: Adjustment }
/** children are bottom to top. blend 'pass through' is the default for groups. */
export interface GroupLayer extends LayerBase { kind: 'group'; children: readonly Layer[]; open: boolean }
export type Layer = RasterLayer | TextLayer | ShapeLayer | FillLayer | AdjustLayer | GroupLayer;
export type PixelLayer = RasterLayer | TextLayer | ShapeLayer | FillLayer;
export const hasPixels = (l: Layer): l is PixelLayer => l.kind !== 'group' && l.kind !== 'adjustment';

export interface Doc {
  readonly width: number;
  readonly height: number;
  /** Bottom to top. */
  readonly layers: readonly Layer[];
  /** Selected layer ids. The last one is "the" active layer. */
  readonly active: readonly number[];
  /** ch 1, fill 0. null = nothing selected = no restriction. */
  readonly selection: TileImage | null;
  readonly ppi: number;
  readonly guides: { readonly x: readonly number[]; readonly y: readonly number[] };
  /** Pen tool work path, document pixels. */
  readonly path: readonly BezierPath[] | null;
  /** File-level PSD data kept for saving (image resources, ICC, ...); no layers in it. */
  readonly psd?: Partial<Psd>;
}

let nextId = 1;
export const newId = () => nextId++;
export const docRect = (d: { width: number; height: number }): Rect => ({ x: 0, y: 0, w: d.width, h: d.height });

export function layerBase(name: string): LayerBase {
  return {
    id: newId(), name, visible: true, opacity: 1, fill: 1, blend: 'normal', clip: false, lockAlpha: false, lockPixels: false,
    lockPosition: false, mask: null, vectorMask: null, effects: null, label: 'none',
  };
}
export const rasterLayer = (name: string, image = TileImage.empty(4)): RasterLayer => ({ ...layerBase(name), kind: 'raster', image });
export const groupLayer = (name: string, children: readonly Layer[] = []): GroupLayer => ({ ...layerBase(name), kind: 'group', blend: 'pass through', children, open: true });
export const adjustLayer = (name: string, adj: Adjustment): AdjustLayer => ({ ...layerBase(name), kind: 'adjustment', adj });

export function newDoc(width: number, height: number, background: RGB | null, ppi = 72): Doc {
  const image = background ? TileImage.solid({ x: 0, y: 0, w: width, h: height }, [background.r, background.g, background.b, 255]) : undefined;
  const l = rasterLayer(background ? 'Background' : 'Layer 1', image);
  if (background) { l.lockAlpha = true; l.lockPosition = true; }
  return { width, height, layers: [l], active: [l.id], selection: null, ppi, guides: { x: [], y: [] }, path: null };
}

// ---- tree -------------------------------------------------------------------------------------

/** Depth first, bottom to top, groups before their children. Return false from fn to stop. */
export function walk(layers: readonly Layer[], fn: (l: Layer, parent: GroupLayer | null, siblings: readonly Layer[], index: number) => void | false, parent: GroupLayer | null = null): boolean {
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (fn(l, parent, layers, i) === false) return false;
    if (l.kind === 'group' && !walk(l.children, fn, l)) return false;
  }
  return true;
}
export interface Located { layer: Layer; parent: GroupLayer | null; siblings: readonly Layer[]; index: number }
export function locate(d: Doc, id: number): Located | null {
  let hit: Located | null = null;
  walk(d.layers, (layer, parent, siblings, index) => { if (layer.id === id) { hit = { layer, parent, siblings, index }; return false; } return; });
  return hit;
}
export const findLayer = (d: Doc, id: number): Layer | null => locate(d, id)?.layer ?? null;
export const activeLayer = (d: Doc): Layer | null => (d.active.length ? findLayer(d, d.active[d.active.length - 1]) : null);
/** Selected layers in stacking order (bottom to top), without layers whose ancestor is also selected. */
export function activeLayers(d: Doc): Layer[] {
  const ids = new Set(d.active), out: Layer[] = [];
  const go = (ls: readonly Layer[]) => { for (const l of ls) if (ids.has(l.id)) out.push(l); else if (l.kind === 'group') go(l.children); };
  go(d.layers);
  return out;
}
/** Map one layer (fn may return null to delete it, or an array to replace it with several). */
export function mapLayers(layers: readonly Layer[], id: number, fn: (l: Layer) => Layer | readonly Layer[] | null): readonly Layer[] {
  let changed = false;
  const out: Layer[] = [];
  for (const l of layers) {
    if (l.id === id) { const r = fn(l); changed ||= r !== l; if (Array.isArray(r)) out.push(...r); else if (r) out.push(r as Layer); continue; }
    if (l.kind === 'group') { const c = mapLayers(l.children, id, fn); if (c !== l.children) { changed = true; out.push({ ...l, children: c }); continue; } }
    out.push(l);
  }
  return changed ? out : layers;
}
export const updateLayer = <T extends Layer = Layer>(d: Doc, id: number, patch: Partial<T> | ((l: T) => T)): Doc =>
  ({ ...d, layers: mapLayers(d.layers, id, l => (typeof patch === 'function' ? patch(l as T) : { ...l, ...patch }) as Layer) });
/** Replace a layer's pixels. */
export const setImage = (d: Doc, id: number, image: TileImage): Doc => updateLayer(d, id, l => ({ ...l, image }) as Layer);
export function removeLayers(d: Doc, ids: readonly number[]): Doc {
  let layers = d.layers;
  for (const id of ids) layers = mapLayers(layers, id, () => null);
  return { ...d, layers, active: d.active.filter(a => !ids.includes(a)) };
}
/** Insert above layer `refId` (same parent), or at the top when refId is null/unknown. Makes them active. */
export function insertAbove(d: Doc, refId: number | null, added: readonly Layer[]): Doc {
  const active = added.map(l => l.id);
  if (refId == null || !findLayer(d, refId)) return { ...d, layers: [...d.layers, ...added], active };
  return { ...d, layers: mapLayers(d.layers, refId, l => [l, ...added]), active };
}
/** Insert at `index` among the children of group `parentId` (null = top level). Index counts from the bottom. */
export function insertAt(d: Doc, parentId: number | null, index: number, added: readonly Layer[]): Doc {
  const put = (ls: readonly Layer[]) => [...ls.slice(0, index), ...added, ...ls.slice(index)];
  return { ...d, layers: parentId == null ? put(d.layers) : mapLayers(d.layers, parentId, g => ({ ...(g as GroupLayer), children: put((g as GroupLayer).children) })) };
}
/** Deep copy with fresh ids; pixels are shared. */
export function cloneLayer(l: Layer, name = l.name): Layer {
  const c = { ...l, id: newId(), name } as Layer;
  return c.kind === 'group' ? { ...c, children: c.children.map(k => cloneLayer(k)) } : c;
}
/** "Layer 7": the next unused number for a prefix. */
export function nextName(d: Doc, prefix: string): string {
  let n = 0;
  walk(d.layers, l => { const m = l.name.startsWith(prefix + ' ') ? parseInt(l.name.slice(prefix.length + 1), 10) : NaN; if (m > n) n = m; });
  return `${prefix} ${n + 1}`;
}
/** Is the layer and every ancestor visible? */
export function isShown(d: Doc, id: number): boolean {
  let l = locate(d, id);
  while (l) { if (!l.layer.visible) return false; if (!l.parent) return true; l = locate(d, l.parent.id); }
  return false;
}
/** Union of content bounds of a layer (recursing into groups). */
export function layerBounds(l: Layer): Rect | null {
  if (l.kind === 'adjustment') return null;
  if (l.kind !== 'group') return l.image.bounds();
  let r: Rect | null = null;
  for (const c of l.children) {
    const b = layerBounds(c);
    if (b) r = r ? { x: Math.min(r.x, b.x), y: Math.min(r.y, b.y), w: Math.max(r.x + r.w, b.x + b.w) - Math.min(r.x, b.x), h: Math.max(r.y + r.h, b.y + b.h) - Math.min(r.y, b.y) } : b;
  }
  return r;
}

const maskCache = new WeakMap<TileImage, WeakMap<TileImage, TileImage>>();
/** User mask x vector mask, whichever are enabled. null = unmasked. */
export function effectiveMask(l: Layer): TileImage | null {
  const a = l.mask?.enabled ? l.mask.image : null, b = l.vectorMask?.enabled ? l.vectorMask.image : null;
  if (!a || !b) return a ?? b;
  let m = maskCache.get(a); if (!m) maskCache.set(a, (m = new WeakMap()));
  let r = m.get(b);
  if (!r) m.set(b, (r = multiplyMasks(a, b)));
  return r;
}
export function multiplyMasks(a: TileImage, b: TileImage): TileImage {
  const fill = Math.round(a.fill * b.fill / 255), ra = a.tileBounds(), rb = b.tileBounds();
  if (!ra && !rb) return TileImage.empty(1, fill);
  const x0 = Math.min(ra?.x ?? Infinity, rb?.x ?? Infinity), y0 = Math.min(ra?.y ?? Infinity, rb?.y ?? Infinity);
  const x1 = Math.max(ra ? ra.x + ra.w : -Infinity, rb ? rb.x + rb.w : -Infinity), y1 = Math.max(ra ? ra.y + ra.h : -Infinity, rb ? rb.y + rb.h : -Infinity);
  const r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, da = a.read(r), db = b.read(r);
  for (let i = 0; i < da.length; i++) da[i] = (da[i] * db[i] + 127) / 255;
  return TileImage.from(1, r, da, fill);
}
