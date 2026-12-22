import type { Session } from '../../app/session';
import { editTarget } from '../../app/target';
import { compositeDoc } from '../../core/composite';
import { activeLayer, hasPixels, type Doc, type Layer } from '../../core/model';
import type { TileSource } from '../../core/selection';
import { TILE, tileKey, type Pixels, type TileImage } from '../../core/tiles';

const cache = new WeakMap<readonly Layer[], Map<number, Pixels>>();
/** The visible document, composited one tile at a time and remembered until a layer changes. */
export function visibleSource(d: Doc): TileSource {
  let m = cache.get(d.layers);
  if (!m) cache.set(d.layers, (m = new Map()));
  const tiles = m;
  return (tx, ty) => {
    const k = tileKey(tx, ty); let t = tiles.get(k);
    if (!t) tiles.set(k, (t = compositeDoc(d, { x: tx * TILE, y: ty * TILE, w: TILE, h: TILE })));
    return t;
  };
}
/** One image's own pixels; masks read as opaque grey. */
export function imageSource(img: TileImage): TileSource {
  const aligned = img.ch === 4 && img.ox % TILE === 0 && img.oy % TILE === 0, blank = new Uint8ClampedArray(TILE * TILE * 4);
  return (tx, ty) => {
    if (aligned) return img.tiles.get(tileKey(tx - img.ox / TILE, ty - img.oy / TILE)) ?? blank;
    const p = img.read({ x: tx * TILE, y: ty * TILE, w: TILE, h: TILE });
    return img.ch === 4 ? p : greyToRGBA(p);
  };
}
export function greyToRGBA(p: Pixels): Pixels {
  const o = new Uint8ClampedArray(p.length * 4);
  for (let i = 0, j = 0; i < p.length; i++, j += 4) { o[j] = o[j + 1] = o[j + 2] = p[i]; o[j + 3] = 255; }
  return o;
}
/** What colour-based selection tools look at. Returns a sentence when there is nothing to sample. */
export function sampleSource(s: Session, all: boolean): TileSource | string {
  const d = s.committed.peek();
  if (all) return visibleSource(d);
  const t = editTarget(s);
  if (typeof t !== 'string' && t.kind === 'mask') return imageSource(t.image);
  const l = activeLayer(d);
  if (!l) return 'Select a layer first, or turn on Sample All Layers.';
  return hasPixels(l) ? imageSource(l.image) : `"${l.name}" has no pixels of its own. Turn on Sample All Layers.`;
}
