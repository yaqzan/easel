import type { ViewXform } from '../../app/tools';
import { corners } from '../../core/geom';
import { effectiveMask, hasPixels, type Doc, type Layer, type PixelLayer } from '../../core/model';
import { traceOutline } from '../../core/selection';
import { TILE, TileImage, type Pixels } from '../../core/tiles';
import { pathOf } from '../select/ants';
import { isBackground } from '../layers/ops';
import { BLUE } from './draw';
import { transformBounds } from './layers';

/**
 * The stitched line around the selected layers: it follows what can be seen of each layer. Traced once per
 * picture, relative to the picture's origin, so dragging a layer costs nothing.
 */
interface Traced { mask: unknown; mx: number; my: number; path: Path2D | null }
const cache = new WeakMap<object, Traced>();
/** Beyond these a plain box is clearer, and quicker, than the shape. */
const MAX_TILES = 90, MAX_CORNERS = 6000;

function shape(l: PixelLayer): Path2D | null {
  const im = l.image, m = effectiveMask(l), mx = m ? m.ox - im.ox : 0, my = m ? m.oy - im.oy : 0, old = cache.get(im.tiles);
  if (old && old.mask === m?.tiles && old.mx === mx && old.my === my) return old.path;
  let path: Path2D | null = null;
  if (im.tiles.size <= MAX_TILES) {
    const tiles = new Map<number, Pixels>();
    for (const [k, t] of im.tiles) {
      const a = new Uint8ClampedArray(TILE * TILE), hide = m?.read(im.tileRect(k));
      for (let i = 0; i < a.length; i++) a[i] = hide ? (t[i * 4 + 3] * hide[i]) / 255 : t[i * 4 + 3];
      tiles.set(k, a);
    }
    const o = traceOutline(new TileImage(1, 0, tiles), MAX_CORNERS);
    path = o?.loops.length ? pathOf(o) : null;
  }
  cache.set(im.tiles, { mask: m?.tiles, mx, my, path });
  return path;
}

/** White stitches on blue, so it can't be mistaken for the black and white line of a pixel selection. */
function sew(g: CanvasRenderingContext2D, path: Path2D, px: number): void {
  g.lineWidth = 1.5 * px; g.lineJoin = 'round';
  g.strokeStyle = BLUE; g.setLineDash([]); g.stroke(path);
  g.strokeStyle = '#fff'; g.setLineDash([5 * px, 4 * px]); g.stroke(path);
}
export function stitch(g: CanvasRenderingContext2D, v: ViewXform, d: Doc, layers: readonly Layer[]): void {
  for (const l of layers) {
    if (!l.visible) continue;
    if (l.kind === 'group') { stitch(g, v, d, l.children); continue; }
    const path = hasPixels(l) && !isBackground(d, l) ? shape(l) : null;
    g.save();
    if (path && hasPixels(l)) {
      const o = v.toScreen(l.image.ox, l.image.oy), c = Math.cos(v.rot) * v.scale, s = Math.sin(v.rot) * v.scale;
      g.transform(c, s, -s, c, o.x, o.y);
      sew(g, path, 1 / v.scale);
    } else {
      const b = transformBounds(l), box = new Path2D();
      if (b) { corners(b).forEach((p, i) => { const q = v.toScreen(p.x, p.y); if (i) box.lineTo(q.x, q.y); else box.moveTo(q.x, q.y); }); box.closePath(); sew(g, box, 1); }
    }
    g.restore();
  }
}
