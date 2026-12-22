import type { ViewXform } from '../../app/tools';
import { corners } from '../../core/geom';
import { effectiveMask, isShown, type Doc, type Layer, type PixelLayer } from '../../core/model';
import { traceOutline } from '../../core/selection';
import { TILE, TileImage, type Pixels } from '../../core/tiles';
import { pathOf } from '../select/ants';
import { isBackground } from '../layers/ops';
import { BLUE } from './draw';
import { SOLID } from './pick';

/**
 * The stitched line around the selected layers: it follows what can be seen of each layer. Traced once per
 * picture, relative to the picture's origin, so dragging a layer costs nothing.
 */
interface Traced { mx: number; my: number; path: Path2D | null; length: number }
/** Per picture, then per mask over it: copies of a layer share their picture. */
const cache = new WeakMap<object, Map<object | null, Traced>>();
/** Beyond these a plain box is clearer, and quicker, than the shape. */
const MAX_AREA = 90 * TILE * TILE, MAX_CORNERS = 6000;
/** Screen pixels of line that can still be dashed every frame. */
const MAX_LENGTH = 60000;

function shape(l: PixelLayer, moving: boolean): Traced {
  const im = l.image, m = effectiveMask(l), mx = m ? m.ox - im.ox : 0, my = m ? m.oy - im.oy : 0, b = im.tileBounds();
  let known = cache.get(im.tiles);
  if (!known || known.size > 8) cache.set(im.tiles, (known = new Map()));
  const old = known.get(m?.tiles ?? null);
  if (old && old.mx === mx && old.my === my) return old;
  // A mask that stays behind changes the shape on every step of a drag; catch up when it ends.
  if (moving && known.size) return old ?? [...known.values()][0];
  let path: Path2D | null = null, length = 0;
  if (b && b.w * b.h <= MAX_AREA) {
    const tiles = new Map<number, Pixels>();
    for (const [k, t] of im.tiles) {
      const a = new Uint8ClampedArray(TILE * TILE), hide = m?.read(im.tileRect(k));
      // The same line between visible and not that clicking uses.
      for (let i = 0; i < a.length; i++) a[i] = (hide ? (t[i * 4 + 3] * hide[i]) / 255 : t[i * 4 + 3]) > SOLID ? 255 : 0;
      tiles.set(k, a);
    }
    const o = traceOutline(new TileImage(1, 0, tiles), MAX_CORNERS);
    if (o?.loops.length) { path = pathOf(o); length = o.length; }
  }
  const t = { mx, my, path, length };
  known.set(m?.tiles ?? null, t);
  return t;
}

/** White stitches on blue, so it can't be mistaken for the black and white line of a pixel selection. */
function sew(g: CanvasRenderingContext2D, path: Path2D, px: number, dashed = true): void {
  g.lineWidth = 1.5 * px; g.lineJoin = 'round';
  g.strokeStyle = BLUE; g.setLineDash([]); g.stroke(path);
  if (dashed) { g.strokeStyle = '#fff'; g.setLineDash([5 * px, 4 * px]); g.stroke(path); }
}
export function stitch(g: CanvasRenderingContext2D, v: ViewXform, d: Doc, layers: readonly Layer[], moving = false): void {
  for (const l of layers) {
    // An adjustment layer has no picture of its own to go around.
    if (l.kind === 'adjustment' || !isShown(d, l.id)) continue;
    if (l.kind === 'group') { stitch(g, v, d, l.children, moving); continue; }
    const { path, length } = isBackground(d, l) ? { path: null, length: 0 } : shape(l, moving);
    g.save();
    if (path) {
      const o = v.toScreen(l.image.ox, l.image.oy), c = Math.cos(v.rot) * v.scale, s = Math.sin(v.rot) * v.scale;
      g.transform(c, s, -s, c, o.x, o.y);
      sew(g, path, 1 / v.scale, length * v.scale < MAX_LENGTH);
    } else {
      const b = l.image.bounds(), box = new Path2D();
      if (b) { corners(b).forEach((p, i) => { const q = v.toScreen(p.x, p.y); if (i) box.lineTo(q.x, q.y); else box.moveTo(q.x, q.y); }); box.closePath(); sew(g, box, 1); }
    }
    g.restore();
  }
}
