import { getLayerMaskImageData, getLayerRealMaskImageData, writePsd, type ImageResources, type KeyDescriptorItem, type Layer as PsdLayer, type LayerMaskData, type LayerTextData, type PixelData, type PlacedLayer, type Psd } from 'ag-psd';
import { compositeDoc } from '../composite';
import { globalLight, lit } from '../effects/light';
import { type Point, rectEq, type Rect, rectOfPoints, union } from '../geom';
import { type BezierPath, docRect, type Doc, effectiveMask, hasPixels, type Layer, type LayerMask, type Shape, type ShapeLayer, walk } from '../model';
import { TileImage } from '../tiles';
import { shiftOf } from './losses';
import { hasChannel, liveOf, strokeOf, ZERO } from './shared';

export interface PsdExportOptions {
  /** Large document format. Forced when a side is over 30000 px. */
  psb?: boolean;
  /** Ready-made flattened RGBA of the whole canvas, to avoid compositing twice. */
  composite?: Uint8ClampedArray;
  /** JPEG for file browsers. Without it any old thumbnail is dropped rather than left stale. */
  thumbnail?: { width: number; height: number; data: Uint8Array };
}

/**
 * Every layer starts from what the file said (psd.raw) and gets what our model owns written over it.
 * Untouched pixels go back as the file's own compressed bytes.
 */
export function psdFromDoc(d: Doc, o: PsdExportOptions = {}): ArrayBuffer {
  const ids = new Ids(d), canvas = docRect(d);
  const bg = isBackground(d.layers[0], canvas);
  const children = d.layers.map((l, i) => writeLayer(l, { d, ids, canvas, bg: bg && i === 0 }));
  const { width: w0, height: h0, imageResources: was = {}, ...rest } = d.psd ?? {};
  const res: ImageResources = {
    ...was,
    resolutionInfo: { widthUnit: 'Inches', heightUnit: 'Inches', ...was.resolutionInfo, horizontalResolution: d.ppi, verticalResolution: d.ppi, horizontalResolutionUnit: 'PPI', verticalResolutionUnit: 'PPI' },
    versionInfo: { writerName: 'Easel', readerName: 'Easel', fileVersion: 1, ...was.versionInfo, hasRealMergedData: true },
    layerSelectionIds: d.active.map(id => ids.of.get(id)!).filter(id => id != null),
    idsSeedNumber: ids.max,
    gridAndGuidesInformation: { ...was.gridAndGuidesInformation, guides: guides(d, was) },
  };
  delete res.thumbnail; delete res.thumbnailRaw; delete res.layerState; delete res.workPath;
  if (o.thumbnail) res.thumbnailRaw = o.thumbnail;
  if (d.path?.length) res.workPath = { ...was.workPath, paths: d.path as BezierPath[] };
  if (w0 && (w0 !== d.width || h0 !== d.height)) delete res.slices;
  const psd: Psd = {
    ...rest, width: d.width, height: d.height, children, imageResources: res,
    imageData: { width: d.width, height: d.height, data: o.composite ?? compositeDoc(d) },
  };
  // The file-wide text engine block only matches text that hasn't changed; without it each layer's own data counts.
  let textChanged = false;
  walk(d.layers, l => { if (l.kind === 'text' && (l.text !== l.psd?.raw.text || ids.text.get(l.id) !== l.text.index)) textChanged = true; });
  return writePsd(psd, { psb: o.psb || d.width > 30000 || d.height > 30000, noBackground: !bg, invalidateTextLayers: textChanged });
}

function guides(d: Doc, was: ImageResources) {
  const old = was.gridAndGuidesInformation?.guides ?? [];
  const put = (direction: 'horizontal' | 'vertical', at: readonly number[]) => at.map(location => old.find(g => g.direction === direction && g.location === location) ?? { location, direction });
  return [...put('vertical', d.guides.x), ...put('horizontal', d.guides.y)];
}

/** File layer ids and text slots must be unique; copies of a layer share its raw data and so its old ones. */
class Ids {
  readonly of = new Map<number, number>();
  readonly text = new Map<number, number>();
  max = 0;
  constructor(d: Doc) {
    const used = new Set<number>(), later: number[] = [], slots = new Set<number>(), newText: number[] = [];
    this.max = d.psd?.imageResources?.idsSeedNumber ?? 0;
    walk(d.layers, l => {
      if (l.kind === 'text') { const i = l.text.index; if (i == null || slots.has(i)) newText.push(l.id); else { slots.add(i); this.text.set(l.id, i); } }
      const id = l.psd?.raw.id;
      if (id == null || used.has(id)) { later.push(l.id); return; }
      used.add(id); this.of.set(l.id, id); this.max = Math.max(this.max, id);
    });
    for (const id of later) this.of.set(id, ++this.max);
    let slot = 0;
    for (const id of newText) { while (slots.has(slot)) slot++; slots.add(slot); this.text.set(id, slot); }
  }
}

/** A locked, opaque, canvas-covering bottom layer called Background is stored as a real Background. */
function isBackground(l: Layer | undefined, canvas: Rect): boolean {
  if (l?.kind !== 'raster' || !l.lockAlpha || !l.lockPosition || l.mask || l.vectorMask || l.effects || l.clip || l.opacity < 1 || l.fill < 1 || l.blend !== 'normal') return false;
  if (l.name !== 'Background' && l.psd?.raw.nameSource !== 'bgnd') return false;
  const px = l.image.read(canvas);
  for (let i = 3; i < px.length; i += 4) if (px[i] !== 255) return false;
  return true;
}

/** The effects writer goes by which keys exist, and trips over one that is there but undefined. */
function defined<T>(v: T): T {
  if (Array.isArray(v)) return v.map(defined) as T;
  if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return v;
  return Object.fromEntries(Object.entries(v).filter(e => e[1] !== undefined).map(([k, x]) => [k, defined(x)])) as T;
}

interface Ctx { d: Doc; ids: Ids; canvas: Rect; bg: boolean }

function writeLayer(l: Layer, ctx: Ctx): PsdLayer {
  const raw = l.psd?.raw;
  const { rawData: _r, mask: _m, realMask: _rm, text: _t, adjustment: _a, vectorFill: _vf, vectorStroke: _vs, vectorOrigination: _vo, vectorMask: _vm, placedLayer: _p, sectionDivider: _s, ...kept } = raw ?? {};
  const id = ctx.ids.of.get(l.id)!;
  const out: PsdLayer = {
    ...kept, id, name: l.name, hidden: !l.visible, opacity: l.opacity, blendMode: l.kind !== 'group' && l.blend === 'pass through' ? 'normal' : l.blend, clipping: l.clip,
    transparencyProtected: l.lockAlpha,
    protected: { ...raw?.protected, transparency: l.lockAlpha, composite: l.lockPixels, position: l.lockPosition, all: (raw?.protected?.all ?? true) && l.lockAlpha && l.lockPixels && l.lockPosition },
    layerColor: l.label,
  };
  if (l.fill < 1 || raw?.fillOpacity !== undefined) out.fillOpacity = l.fill;
  // Import pointed effects at the document's light; if that is all that changed, the file's own go back.
  if (l.effects) out.effects = defined(raw?.effects && JSON.stringify(lit(raw.effects, globalLight(ctx.d))) === JSON.stringify(l.effects) ? raw.effects : l.effects); else { delete out.effects; delete out.effectsOpen; }
  if (ctx.bg) out.nameSource = 'bgnd'; else if (out.nameSource === 'bgnd') out.nameSource = 'layr';

  // How far things moved since import; null = the pixels were edited.
  const src = l.psd?.image, moved = !hasPixels(l) ? ZERO : shiftOf(src, l.image);
  switch (l.kind) {
    case 'group': {
      const g = { ...out, opened: l.open, children: l.children.map(c => writeLayer(c, { ...ctx, bg: false })) };
      writeMasks(g, l, raw, ctx.canvas);
      return g;
    }
    case 'adjustment': out.adjustment = l.adj; break;
    case 'fill': out.vectorFill = l.content; break;
    case 'text': out.text = { ...(l.text === raw?.text && moved ? shiftText(l.text, moved) : l.text), index: ctx.ids.text.get(l.id) }; break;
    case 'shape': writeShape(out, l, raw, moved, ctx.d.ppi); break;
    case 'raster': if (raw?.placedLayer && l.psd?.smartObject && moved) out.placedLayer = shiftPlaced(raw.placedLayer, moved, id === raw.id); break;
  }
  if (raw?.referencePoint && moved) out.referencePoint = { x: raw.referencePoint.x + moved.x, y: raw.referencePoint.y + moved.y };

  if (reuse(out, l, raw, moved, ctx.bg)) return out;
  writeMasks(out, l, raw, ctx.canvas);
  if (hasPixels(l)) {
    const b = ctx.bg ? ctx.canvas : l.kind === 'fill' ? ctx.canvas : l.image.bounds();
    if (b) Object.assign(out, box(b), { imageData: { width: b.w, height: b.h, data: l.image.read(b) } });
    else Object.assign(out, box({ x: 0, y: 0, w: 0, h: 0 }));
  }
  return out;
}

/** Put the file's own compressed channels back when neither the pixels nor the masks changed. */
function reuse(out: PsdLayer, l: Layer, raw: PsdLayer | undefined, moved: Point | null, bg: boolean): boolean {
  if (!raw?.rawData || !moved || hasChannel(raw, -1) === bg) return false;
  if (l.kind === 'fill' && l.content !== raw.vectorFill) return false;
  const p = l.psd!, um = l.mask ? shiftOf(p.mask, l.mask.image) : p.mask ? null : ZERO;
  const vm = l.kind === 'shape' ? (l.shape.paths === raw.vectorMask?.paths ? moved : null) : l.vectorMask ? shiftOf(p.vectorMask, l.vectorMask.image) : p.vectorMask ? null : ZERO;
  if (!um || !vm) return false;
  // With two masks the file also stores them multiplied together, which is only right if they moved together.
  if (raw.realMask && (um.x !== vm.x || um.y !== vm.y)) return false;
  const flags = l.mask && { disabled: !l.mask.enabled, positionRelativeToLayer: !l.mask.linked };
  out.rawData = raw.rawData;
  Object.assign(out, shiftBox({ top: raw.top, left: raw.left, bottom: raw.bottom, right: raw.right }, moved));
  if (raw.mask) out.mask = { ...shiftBox(raw.mask, raw.mask.fromVectorData ? vm : um), ...(raw.realMask ? {} : flags) };
  if (raw.realMask) out.realMask = { ...shiftBox(raw.realMask, um), ...flags };
  if (l.kind !== 'shape' && raw.vectorMask) out.vectorMask = { ...raw.vectorMask, paths: shiftPaths(raw.vectorMask.paths, vm), ...(l.vectorMask ? { disable: !l.vectorMask.enabled } : {}) };
  return true;
}

function writeMasks(out: PsdLayer, l: Layer, raw: PsdLayer | undefined, canvas: Rect): void {
  const p = l.psd;
  let user: LayerMask | null = l.mask;
  if (l.kind !== 'shape' && raw?.vectorMask && (l.vectorMask || !p?.vectorMask)) {
    const vm = l.vectorMask ? shiftOf(p?.vectorMask, l.vectorMask.image) : ZERO;
    if (vm) {
      out.vectorMask = { ...raw.vectorMask, paths: shiftPaths(raw.vectorMask.paths, vm), ...(l.vectorMask ? { disable: !l.vectorMask.enabled } : {}) };
      const { vectorMaskDensity, vectorMaskFeather } = raw.mask ?? {};
      if (!user && (vectorMaskDensity !== undefined || vectorMaskFeather !== undefined)) out.mask = { fromVectorData: true, vectorMaskDensity, vectorMaskFeather };
    }
  }
  // The outline no longer matches its picture (it was scaled, say): keep the look as a pixel mask. See lossesIn.
  const v = l.vectorMask;
  if (v && !out.vectorMask && (v.enabled || !user)) user = { image: v.enabled ? effectiveMask(l)! : v.image, enabled: v.enabled, linked: true };
  if (!user) return;
  const flags = { disabled: !user.enabled, positionRelativeToLayer: !user.linked };
  const same = shiftOf(p?.mask, user.image), old = raw?.realMask ?? raw?.mask;
  if (same && old && raw?.rawData && (raw.mask?.userMaskDensity !== undefined || raw.mask?.userMaskFeather !== undefined)) {
    // Density and Feather are baked into our copy; put the original mask back with its settings.
    const px = raw.realMask ? getLayerRealMaskImageData(raw) : getLayerMaskImageData(raw), { userMaskDensity, userMaskFeather } = raw.mask!;
    out.mask = { ...shiftBox(old, same), ...flags, fromVectorData: false, imageData: px, userMaskDensity, userMaskFeather };
    return;
  }
  const { image } = user, solid = image.fill === 0 || image.fill === 255;
  // Files only allow black or white outside the mask's box, so a grey surround has to be spelled out.
  const b = solid ? image.bounds() : union(image.bounds(), canvas);
  const m: LayerMaskData = { ...box(b ?? { x: 0, y: 0, w: 0, h: 0 }), defaultColor: solid ? image.fill : 255, ...flags };
  if (b) m.imageData = grey(image, b);
  out.mask = m;
}
function grey(m: TileImage, b: Rect): PixelData {
  const s = m.read(b), data = new Uint8ClampedArray(s.length * 4);
  for (let i = 0, j = 0; i < s.length; i++, j += 4) { data[j] = data[j + 1] = data[j + 2] = s[i]; data[j + 3] = 255; }
  return { width: b.w, height: b.h, data };
}

function writeShape(out: PsdLayer, l: ShapeLayer, raw: PsdLayer | undefined, moved: Point | null, ppi: number): void {
  const { shape } = l, vm = raw?.vectorMask, samePaths = !!vm && shape.paths === vm.paths;
  const by = samePaths && moved ? moved : ZERO;
  out.vectorMask = { ...(samePaths ? vm : {}), paths: shiftPaths(shape.paths, by) };
  const live = shape.live && rectEq(pathBox(shape.paths), shape.live.rect) ? shape.live : null;
  if (samePaths && raw?.vectorOrigination) { const keys = shiftKeys(raw.vectorOrigination.keyDescriptorList, by); if (keys) out.vectorOrigination = { keyDescriptorList: keys }; }
  else if (live) { const keys = liveKeys(live, ppi); if (keys) out.vectorOrigination = { keyDescriptorList: keys }; }

  const s = shape.stroke, old = raw?.vectorStroke, oldFill = old?.fillEnabled === false ? null : raw?.vectorFill;
  out.vectorFill = shape.fill ?? raw?.vectorFill ?? { type: 'color', color: { r: 0, g: 0, b: 0 } };
  const strokeSame = !!raw && JSON.stringify(strokeOf(raw, ppi)) === JSON.stringify(s);
  if (raw?.vectorFill && strokeSame && shape.fill === (oldFill ?? null)) { if (old) out.vectorStroke = old; return; }
  out.vectorStroke = {
    lineCapType: 'butt', lineJoinType: 'miter', miterLimit: 100, blendMode: 'normal', opacity: 1, scaleLock: false, strokeAdjust: false, resolution: ppi, lineDashOffset: { units: 'Points', value: 0 },
    ...old, fillEnabled: !!shape.fill, strokeEnabled: !!s,
    ...(s && !strokeSame ? { lineWidth: { units: 'Pixels', value: s.width }, lineAlignment: s.align, lineDashSet: (s.dash ?? []).map(value => ({ units: 'None', value })), content: { type: 'color', color: s.color } } : {}),
  };
}
const knots = (paths: readonly BezierPath[]) => paths.flatMap(p => p.knots.map(k => ({ x: k.points[2], y: k.points[3] })));
/** Box through the anchors, on the 1/100 px so float noise doesn't matter. */
function pathBox(paths: readonly BezierPath[]): Rect {
  const r = rectOfPoints(knots(paths)), f = (v: number) => Math.round(v * 100) / 100;
  return { x: f(r.x), y: f(r.y), w: f(r.w), h: f(r.h) };
}
function liveKeys(live: NonNullable<Shape['live']>, ppi: number): KeyDescriptorItem[] | null {
  if (live.type !== 'rect' && live.type !== 'ellipse') return null;
  const px = (value: number) => ({ units: 'Pixels' as const, value }), { x, y, w, h } = live.rect, r = live.radius ?? 0;
  return [{
    keyOriginType: live.type === 'ellipse' ? 5 : r ? 2 : 1, keyOriginResolution: ppi,
    keyOriginShapeBoundingBox: { top: px(y), left: px(x), bottom: px(y + h), right: px(x + w) },
    ...(r ? { keyOriginRRectRadii: { topRight: px(r), topLeft: px(r), bottomLeft: px(r), bottomRight: px(r) } } : {}),
    transform: [1, 0, 0, 1, 0, 0],
  }];
}

// ---- moving vector data along with its pixels ---------------------------------------------------

const box = (b: Rect) => ({ left: b.x, top: b.y, right: b.x + b.w, bottom: b.y + b.h });
const shiftBox = <T extends { top?: number; left?: number; bottom?: number; right?: number }>(b: T, by: Point): T =>
  ({ ...b, left: (b.left ?? 0) + by.x, right: (b.right ?? 0) + by.x, top: (b.top ?? 0) + by.y, bottom: (b.bottom ?? 0) + by.y });
const shiftPaths = (paths: readonly BezierPath[], by: Point): BezierPath[] =>
  (!by.x && !by.y ? [...paths] : paths.map(p => ({ ...p, knots: p.knots.map(k => ({ ...k, points: k.points.map((v, i) => v + (i % 2 ? by.y : by.x)) })) })));
function shiftText(t: LayerTextData, by: Point): LayerTextData {
  if (!by.x && !by.y) return t;
  const [a, b, c, d, x, y] = t.transform ?? [1, 0, 0, 1, 0, 0];
  return { ...t, transform: [a, b, c, d, x + by.x, y + by.y] };
}
function shiftPlaced(p: PlacedLayer, by: Point, original: boolean): PlacedLayer {
  const move = (q: number[]) => q.map((v, i) => v + (i % 2 ? by.y : by.x));
  // `placed` names this one instance, so a copied layer needs its own.
  return { ...p, transform: move(p.transform), ...(p.nonAffineTransform ? { nonAffineTransform: move(p.nonAffineTransform) } : {}), ...(original ? {} : { placed: crypto.randomUUID() }) };
}
function shiftKeys(keys: KeyDescriptorItem[], by: Point): KeyDescriptorItem[] | null {
  if (!by.x && !by.y) return keys;
  if (keys.some(k => !liveOf({ vectorOrigination: { keyDescriptorList: [k] } }))) return null;
  const at = (p: Point) => ({ x: p.x + by.x, y: p.y + by.y }), u = <T extends { value: number }>(v: T, d: number): T => ({ ...v, value: v.value + d });
  return keys.map(k => {
    const b = k.keyOriginShapeBoundingBox!;
    return { ...k, keyOriginShapeBoundingBox: { top: u(b.top, by.y), left: u(b.left, by.x), bottom: u(b.bottom, by.y), right: u(b.right, by.x) }, ...(k.keyOriginBoxCorners ? { keyOriginBoxCorners: k.keyOriginBoxCorners.map(at) } : {}) };
  });
}
