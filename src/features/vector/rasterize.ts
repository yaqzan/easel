import { hasPixels, type Layer, type RasterLayer } from '../../core/model';

/** The same layer as plain pixels: text, shape and fill settings are dropped, everything else stays. */
export function rasterizeLayer(l: Layer): RasterLayer {
  if (l.kind === 'raster') return l.psd?.smartObject ? { ...l, psd: undefined } : l;
  if (!hasPixels(l)) throw new Error(`"${l.name}" has no pixels to rasterize`);
  const { text: _t, shape: _s, content: _c, psd: _p, ...rest } = l as Layer & { text?: unknown; shape?: unknown; content?: unknown };
  return { ...rest, kind: 'raster' } as RasterLayer;
}
