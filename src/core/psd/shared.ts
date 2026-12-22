import { initializeCanvas, type Layer as PsdLayer, type PixelData } from 'ag-psd';
import type { Point } from '../geom';
import { psdColor } from '../color';
import type { Shape, ShapeStroke } from '../model';
import type { TileImage } from '../tiles';

// Everything goes through raw pixel buffers: a canvas would premultiply and damage semi-transparent colours.
initializeCanvas(
  () => { throw new Error('This part of the file needs a canvas'); },
  (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4), colorSpace: 'srgb' }) as ImageData,
);

/** Vector rasterisers need an OffscreenCanvas: present in browsers and workers, absent in Node. */
export const canRasterize = typeof OffscreenCanvas !== 'undefined';

export const ZERO: Point = { x: 0, y: 0 };
/** How far `b` moved from `a` if it is the same picture, else null. (translate() keeps the tile map.) */
export const shiftOf = (a: TileImage | null | undefined, b: TileImage): Point | null =>
  a && a.tiles === b.tiles && a.fill === b.fill ? { x: b.ox - a.ox, y: b.oy - a.oy } : null;

export const hasChannel = (l: PsdLayer, id: number) => !!l.rawData?.channels.some(c => (c.id as number) === id);

/** A PSD's stroke settings as ours. Gradient strokes keep the file's picture; a re-render uses their first colour. */
export function strokeOf(raw: PsdLayer, ppi: number): ShapeStroke | null {
  const s = raw.vectorStroke;
  if (!s?.strokeEnabled) return null;
  const w = s.lineWidth ?? { units: 'Points', value: 3 }, c = s.content;
  const color = c?.type === 'color' ? psdColor(c.color) : c?.type === 'solid' ? psdColor(c.colorStops[0]?.color) : { r: 0, g: 0, b: 0 };
  const dash = s.lineDashSet?.map(d => d.value);
  return { color, width: w.units === 'Pixels' ? w.value : (w.value * ppi) / 72, align: s.lineAlignment ?? 'center', ...(dash?.length ? { dash } : {}) };
}

/** Live shape settings: only the plain, untransformed single-shape case. */
export function liveOf(raw: PsdLayer): Shape['live'] {
  const list = raw.vectorOrigination?.keyDescriptorList, k = list?.length === 1 ? list[0] : null, b = k?.keyOriginShapeBoundingBox;
  if (!k || !b || k.keyShapeInvalidated || (k.transform && k.transform.some((v, i) => Math.abs(v - [1, 0, 0, 1, 0, 0][i]) > 1e-6))) return undefined;
  const type = ({ 1: 'rect', 2: 'rect', 5: 'ellipse' } as const)[k.keyOriginType as 1 | 2 | 5];
  if (!type) return undefined;
  const rect = { x: b.left.value, y: b.top.value, w: b.right.value - b.left.value, h: b.bottom.value - b.top.value };
  const r = k.keyOriginRRectRadii, radii = r ? [r.topLeft, r.topRight, r.bottomLeft, r.bottomRight].map(v => v.value) : [];
  if (radii.some(v => v !== radii[0])) return undefined;
  return { type, rect, ...(radii[0] ? { radius: radii[0] } : {}) };
}

/** Any bit depth to 8-bit RGBA. 32-bit files hold linear light. */
export function to8bit(p: PixelData): Uint8ClampedArray {
  const s = p.data;
  if (s instanceof Uint8ClampedArray) return s;
  const d = new Uint8ClampedArray(s.length);
  if (s instanceof Float32Array) {
    for (let i = 0; i < s.length; i++) { const v = s[i]; d[i] = 255 * ((i & 3) === 3 ? v : v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055); }
  } else if (s instanceof Uint16Array) for (let i = 0; i < s.length; i++) d[i] = s[i] / 257;
  else d.set(s);
  return d;
}
