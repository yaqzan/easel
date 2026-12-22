import { getCompositeImageData, getLayerImageData, getLayerMaskImageData, getLayerRealMaskImageData, readPsd, type Layer as PsdLayer, type LayerMaskData, type PixelData, type Psd, type ReadOptions } from 'ag-psd';
import { blurMask } from '../blur';
import { psdColor } from '../color';
import { withGlobalLight } from '../effects/light';
import { inflate, intersect, outset, rectEq, rectOfPoints, type Rect } from '../geom';
import { gradientAxis, gradientRamp, paintGradient } from '../gradient';
import { docRect, type Doc, type FillLayer, type Layer, layerBase, type LayerBase, type PsdPassthrough, type RasterLayer, rasterLayer, type Shape, type VectorContent, walk } from '../model';
import { TileImage } from '../tiles';
import { rasterizePaths, renderFill, renderShape, renderText } from '../vector';
import { canRasterize, hasChannel, liveOf, strokeOf, to8bit } from './shared';

export interface PsdImport {
  doc: Doc;
  /** Things that look or behave differently here than in the file. */
  warnings: string[];
  /** Things a saved copy won't have any more. Ask before overwriting the original. */
  lost: string[];
}
interface Ctx { canvas: Rect; ppi: number; /** 8-bit RGB: the file's compressed channels can be written back untouched. */ native: boolean; warn(s: string): void; step(): void }

const MODES: Record<number, string> = { 0: 'bitmap', 1: 'grayscale', 2: 'indexed', 4: 'CMYK', 7: 'multichannel', 8: 'duotone', 9: 'Lab' };
/** Bookkeeping blocks nobody misses. The numbers are file-level ones: printing, autosave, old previews. */
const BENIGN = new Set(['cinf', 'extn', 'extd', 'GenI', 'OCIO', 'CAI', 'Mtrn', 'Mt16', 'Mt32', 'Alph', 'Layr', 'LMsk', '1000', '1001', '1003', '1030', '1033', '1071', '1084', '1086', '1087', 'MeSa']);

function parse(buf: ArrayBuffer, o: ReadOptions): Psd {
  try { return readPsd(buf, o); } catch (e) { throw new Error('The file is damaged or incomplete.', { cause: e }); }
}

export function docFromPsd(buf: ArrayBuffer, onProgress?: (done: number, total: number) => void): PsdImport {
  const head = new DataView(buf, 0, Math.min(26, buf.byteLength));
  if (buf.byteLength < 26 || head.getUint32(0) !== 0x38425053) throw new Error('This is not a PSD file.');
  const mode = head.getUint16(24), depth = head.getUint16(22);
  if (mode > 6) throw new Error(`${MODES[mode] ?? 'This kind of'} PSD files can't be opened. Convert the file to RGB first.`);

  const warnings: string[] = [], lost: string[] = [], unknown = new Set<string>(), lose = (s: string) => { if (!lost.includes(s)) lost.push(s); };
  const psd = parse(buf, {
    useRawData: true, useRawThumbnail: true, totalMemoryLimit: undefined, logMissingFeatures: true,
    log: (...a: unknown[]) => {
      const m = a.map(String).join(' '), what = /^(Unhandled|Skipped) (.+)/.exec(m)?.[2];
      if (!what) return;
      if (what.startsWith('pattern')) lose('pattern swatches');
      else if (/smart filter|Camera Raw/.test(what)) lose("smart filters Easel doesn't know");
      else if (what.startsWith('effect keys')) lose("layer style settings Easel doesn't know");
      else { const key = /(?:: |key |#4000 )([^(]+)/.exec(what)?.[1].trim() ?? what; if (!BENIGN.has(key.split(' ')[0])) unknown.add(key); }
    },
  });
  const native = mode === 3 && depth === 8, res = { ...psd.imageResources };
  if (!native) {
    const what = [depth !== 8 && depth !== 1 ? `${depth}-bit` : '', mode !== 3 ? MODES[mode] : ''].filter(Boolean).join(' ');
    warnings.push(`This is ${/^i/.test(what) ? 'an' : 'a'} ${what} file. It was converted to 8-bit RGB.`);
    lost.push(`${what} color`);
    for (const k of ['iccProfile', 'indexedColorCount', 'transparencyIndex', 'duotoneImageInformation', 'alternateDuotoneColors'] as const) delete res[k];
  }
  const profile = res.iccProfile && iccName(res.iccProfile);
  if (profile && !/srgb/i.test(profile)) warnings.push(`Colors are shown as sRGB; the file uses the "${profile}" profile.`);
  if (unknown.size) lost.push(`some data Easel doesn't know (${[...unknown].join(', ')})`);
  // Saved selections live as extra channels in the flattened image, which can't be written back.
  // One of them may be the picture's transparency; in a file without layers that is also an unnamed one.
  const extra = (psd.channels ?? 3) - (({ 3: 3, 4: 4 } as Record<number, number>)[mode] ?? 1), names = res.alphaChannelNames ?? [];
  if (extra > (psd.rawCompositeDataInfo?.globalAlpha || names[0] === 'Transparency' || (!psd.children?.length && extra > names.length) ? 1 : 0)) lost.push('saved selections (alpha channels)');
  for (const k of ['alphaChannelNames', 'alphaIdentifiers', 'alphaChannelDisplayInfo'] as const) delete res[k];

  const ri = res.resolutionInfo, ppi = ri?.horizontalResolution ? ri.horizontalResolution * (ri.horizontalResolutionUnit === 'PPCM' ? 2.54 : 1) : 72;
  let total = 0, done = 0;
  const count = (ls?: PsdLayer[]) => { for (const l of ls ?? []) { total++; count(l.children); } };
  count(psd.children);
  const ctx: Ctx = { canvas: docRect(psd), ppi, native, warn: s => { if (!warnings.includes(s)) warnings.push(s); }, step: () => onProgress?.(++done, total) };

  let layers = (psd.children ?? []).map((l, i) => readLayer(l, ctx, i === 0));
  if (!layers.length) layers = [flattened(psd, ctx)];
  else if (psd.rawCompositeData && res.versionInfo?.hasRealMergedData !== false && layers.every(l => l.kind === 'raster' && !l.image.bounds())) {
    // Some programs store a flat picture next to one empty layer.
    const whole = flattened(psd, ctx);
    if (whole.image.bounds()) layers = [whole];
  }

  const active: number[] = [], picked = new Set(res.layerSelectionIds);
  if (picked.size) walk(layers, l => { if (l.psd?.raw.id != null && picked.has(l.psd.raw.id)) active.push(l.id); });
  if (!active.length) active.push(layers[layers.length - 1].id);

  const guides = res.gridAndGuidesInformation?.guides ?? [];
  const { children: _c, imageData: _i, rawCompositeData: _r, rawCompositeDataInfo: _ri, channels: _ch, colorMode: _m, bitsPerChannel: _b, palette: _p, ...rest } = psd;
  const doc: Doc = {
    width: psd.width, height: psd.height, layers, active, selection: null, ppi,
    guides: { x: guides.filter(g => g.direction === 'vertical').map(g => g.location), y: guides.filter(g => g.direction === 'horizontal').map(g => g.location) },
    path: res.workPath?.paths.length ? res.workPath.paths : null,
    psd: { ...rest, imageResources: res },
  };
  return { doc: res.globalAngle === undefined ? doc : withGlobalLight(doc), warnings, lost };
}

function readLayer(l: PsdLayer, ctx: Ctx, bottom: boolean): Layer {
  const { children, rawData, ...rest } = l, raw: PsdLayer = ctx.native && rawData ? { ...rest, rawData } : rest;
  const quote = `"${l.name ?? ''}"`;
  const decode = (fn: (l: PsdLayer) => PixelData | undefined) => {
    try { return fn(l); } catch (e) { console.warn(e); ctx.warn(`Part of layer ${quote} is damaged and could not be read.`); return undefined; }
  };
  const at = { x: l.left ?? 0, y: l.top ?? 0 };
  const px = children ? undefined : decode(getLayerImageData);
  let image = px ? TileImage.from(4, { ...at, w: px.width, h: px.height }, to8bit(px)) : TileImage.empty(4);

  const locks = l.protected ?? {};
  const psd: PsdPassthrough = { raw, image: null };
  const base: LayerBase = {
    ...layerBase(l.name ?? ''), visible: !l.hidden, opacity: l.opacity ?? 1, fill: l.fillOpacity ?? 1, blend: l.blendMode ?? 'normal', clip: !!l.clipping,
    lockAlpha: !!(l.transparencyProtected || locks.transparency || locks.all), lockPixels: !!(locks.composite || locks.all), lockPosition: !!(locks.position || locks.all),
    effects: l.effects ?? null, label: l.layerColor ?? 'none', psd,
  };
  readMasks(l, base, psd, ctx, decode);
  noteLimits(l, quote, ctx);
  ctx.step();

  if (children) {
    if (l.artboard) ctx.warn('Artboards are shown as plain groups.');
    return { ...base, kind: 'group', open: l.opened !== false, children: children.map(c => readLayer(c, ctx, false)) };
  }
  const finish = <T extends Layer & { image: TileImage }>(x: T): T => { psd.image = x.image; return x; };
  if (l.text) {
    if (!image.bounds() && canRasterize && l.text.text.trim()) image = renderText(l.text);
    return finish({ ...base, kind: 'text', image, text: l.text });
  }
  if (l.adjustment) return { ...base, kind: 'adjustment', adj: l.adjustment };
  if (l.vectorFill && l.vectorMask?.paths.length) {
    const live = liveOf(l), shape: Shape = { paths: l.vectorMask.paths, fill: l.vectorStroke?.fillEnabled === false ? null : l.vectorFill, stroke: strokeOf(l, ctx.ppi), ...(live ? { live } : {}) };
    // Old files store no picture, or a full canvas of colour that the path is meant to cut.
    if (canRasterize && !fitsPath(image.bounds(), shape)) image = renderShape(shape);
    return finish({ ...base, vectorMask: null, kind: 'shape', image, shape });
  }
  if (l.vectorFill) return finish({ ...base, kind: 'fill', image: fillImage(l.vectorFill, image, ctx), content: l.vectorFill } satisfies FillLayer);
  if (l.placedLayer) psd.smartObject = true;
  // Only a Background layer is stored without a transparency channel.
  if (bottom && (l.nameSource === 'bgnd' || (px && !hasChannel(l, -1)))) base.lockAlpha = base.lockPosition = true;
  return finish({ ...base, kind: 'raster', image });
}

/** The flattened picture of a file saved without layers. */
function flattened(psd: Psd, ctx: Ctx): RasterLayer {
  const px = getCompositeImageData(psd);
  if (!px) throw new Error('The file has no picture in it.');
  const data = to8bit(px);
  let opaque = true;
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) { opaque = false; break; }
  const l = rasterLayer(opaque ? 'Background' : 'Layer 0', TileImage.from(4, ctx.canvas, data));
  l.lockAlpha = l.lockPosition = opaque;
  return l;
}

/**
 * With both a user and a vector mask, `mask` is the two combined and `realMask` is the user's own.
 * A lone `mask` flagged fromVectorData is just the rendering of the vector mask.
 */
function readMasks(l: PsdLayer, base: LayerBase, psd: PsdPassthrough, ctx: Ctx, decode: (fn: (l: PsdLayer) => PixelData | undefined) => PixelData | undefined): void {
  const params = l.mask, own = l.realMask ?? (params && !params.fromVectorData ? params : undefined), id = l.realMask ? -3 : -2;
  if (own && hasChannel(l, id)) {
    const image = tune(maskImage(own, decode(l.realMask ? getLayerRealMaskImageData : getLayerMaskImageData)), params?.userMaskDensity, params?.userMaskFeather);
    base.mask = { image, enabled: !own.disabled, linked: !own.positionRelativeToLayer };
    psd.mask = image;
  }
  const v = l.vectorMask;
  if (!v?.paths.length) return;
  let image: TileImage | null = null;
  if (params?.fromVectorData && !l.realMask) { const px = decode(getLayerMaskImageData); if (px) image = maskImage(params, px); }
  if (!image && canRasterize) {
    image = rasterizePaths(v.paths, ctx.canvas);
    if (v.invert) image = TileImage.from(1, ctx.canvas, image.read(ctx.canvas).map(x => 255 - x), 255);
    image = tune(image, params?.vectorMaskDensity, params?.vectorMaskFeather);
  }
  if (!image) return; // Node: the paths stay in psd.raw and are written back as they were.
  base.vectorMask = { image, enabled: !v.disable };
  psd.vectorMask = image;
}
function maskImage(m: LayerMaskData, px: PixelData | undefined): TileImage {
  const fill = m.defaultColor ?? 0;
  if (!px) return TileImage.empty(1, fill);
  const s = px.data, a = new Uint8ClampedArray(px.width * px.height), k = s instanceof Float32Array ? 255 : s instanceof Uint16Array ? 1 / 257 : 1;
  for (let i = 0; i < a.length; i++) a[i] = s[i * 4] * k;
  return TileImage.from(1, { x: m.left ?? 0, y: m.top ?? 0, w: px.width, h: px.height }, a, fill);
}
/** Bake the Properties panel's Density and Feather into the mask. */
function tune(m: TileImage, density = 1, feather = 0): TileImage {
  if (density >= 1 && feather <= 0) return m;
  const fade = (v: number) => 255 - (255 - v) * density, b = m.bounds();
  if (!b) return TileImage.empty(1, Math.round(fade(m.fill)));
  const r = inflate(b, Math.ceil(feather * 3)), d = feather > 0 ? blurMask(m.read(r), r.w, r.h, feather) : m.read(r);
  return TileImage.from(1, r, d.map(fade), Math.round(fade(m.fill)));
}

function fitsPath(b: Rect | null, s: Shape): boolean {
  if (!b) return false;
  const p = inflate(outset(rectOfPoints(s.paths.flatMap(q => q.knots.flatMap(({ points: k }) => [{ x: k[0], y: k[1] }, { x: k[2], y: k[3] }, { x: k[4], y: k[5] }])))), (s.stroke?.width ?? 0) * 3 + 2);
  return rectEq(intersect(b, p), b);
}
function fillImage(c: VectorContent, stored: TileImage, ctx: Ctx): TileImage {
  if (c.type === 'color') { const { r, g, b } = psdColor(c.color); return TileImage.solid(ctx.canvas, [Math.round(r), Math.round(g), Math.round(b), 255]); }
  if (canRasterize) { const im = renderFill(c, ctx.canvas); if (im.tiles.size) return im; }
  if (c.type !== 'solid' || stored.tiles.size) return stored;
  const style = c.style ?? 'linear', [a, b] = gradientAxis(ctx.canvas, c.angle ?? 90, c.scale ?? 1, c.offset, style);
  return TileImage.from(4, ctx.canvas, paintGradient(ctx.canvas, style, a, b, gradientRamp(c, 1024, c.reverse)));
}

function noteLimits(l: PsdLayer, quote: string, ctx: Ctx): void {
  const e = l.effects;
  if (l.adjustment?.type === 'color lookup') ctx.warn(`The Color Lookup layer ${quote} is kept but not shown.`);
  if (l.vectorFill?.type === 'pattern' && !l.rawData?.channels.some(c => c.data)) ctx.warn(`The pattern fill layer ${quote} is kept but not shown.`);
  if (e && !e.disabled && (e.patternOverlay?.enabled || e.stroke?.some(s => s.enabled && s.fillType === 'pattern') || (e.bevel?.enabled && e.bevel.useTexture))) ctx.warn('Pattern effects are kept but not shown.');
  const b = l.blendingRanges, full = (r?: number[]) => !r || (r[0] === 0 && r[1] === 0 && r[2] === 255 && r[3] === 255);
  if (b && !(full(b.compositeGrayBlendSource) && full(b.compositeGraphBlendDestinationRange) && b.ranges.every(r => full(r.sourceRange) && full(r.destRange)))) ctx.warn('"Blend If" settings are kept but not shown.');
  if (l.knockout) ctx.warn('Knockout is kept but not shown.');
}

/** Profile description out of an ICC profile. */
function iccName(p: Uint8Array): string | null {
  try {
    const v = new DataView(p.buffer, p.byteOffset, p.byteLength), n = v.getUint32(128);
    for (let i = 0; i < n; i++) {
      const t = 132 + i * 12;
      if (v.getUint32(t) !== 0x64657363) continue; // 'desc'
      const o = v.getUint32(t + 4);
      if (v.getUint32(o) === 0x64657363) return String.fromCharCode(...p.subarray(o + 12, o + 11 + v.getUint32(o + 8)));
      const len = v.getUint32(o + 20), s = o + v.getUint32(o + 24); // 'mluc', UTF-16
      let out = '';
      for (let k = 0; k < len; k += 2) out += String.fromCharCode(v.getUint16(s + k));
      return out.replace(/\0+$/, '');
    }
  } catch { /* unreadable profile: treat as none */ }
  return null;
}
