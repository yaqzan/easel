import { compositeDoc, compositeLayers } from '../../core/composite';
import { clamp, intersect, isEmpty, type Rect } from '../../core/geom';
import { type Doc, docRect, type Layer, locate, type RGB, walk } from '../../core/model';
import type { TileImage } from '../../core/tiles';

/** What an adjustment layer sees: everything under it, or just its base layer when it is clipped. */
export function belowReader(d: Doc, id: number): (r: Rect) => Uint8ClampedArray {
  const at = locate(d, id);
  if (at?.layer.clip) {
    let i = at.index - 1;
    while (i > 0 && at.siblings[i].clip) i--;
    const own = at.siblings.slice(Math.max(0, i), at.index);
    return r => compositeLayers(own, r);
  }
  const hide = new Set<number>();
  let above = false;
  walk(d.layers, l => { above ||= l.id === id; if (above) hide.add(l.id); });
  return r => compositeDoc(d, r, { hide });
}
/** The layers under `id`, to notice when they change. */
export function layersBelow(d: Doc, id: number): Layer[] {
  const out: Layer[] = [];
  walk(d.layers, l => { if (l.id === id) return false; if (l.kind !== 'group') out.push(l); return; });
  return out;
}
/** Average of the 3x3 pixels around a point; null where there is nothing. */
export function average(read: (r: Rect) => ArrayLike<number>, ch: number, x: number, y: number, within?: Rect): RGB | null {
  const r = { x: x - 1, y: y - 1, w: 3, h: 3 }, q = within ? intersect(r, within) : r;
  if (isEmpty(q)) return null;
  const d = read(q), s = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < d.length; i += ch) { const a = ch === 4 ? d[i + 3] : 255; for (let c = 0; c < 3; c++) s[c] += d[i + (ch === 4 ? c : 0)] * a; n += a; }
  return n ? { r: s[0] / n, g: s[1] / n, b: s[2] / n } : null;
}
export const sampleImage = (img: TileImage) => (x: number, y: number) => average(r => img.read(r), img.ch, x, y);

const PATCH = 128;
/** Patches spread over the canvas: compositing a whole big document just for a histogram would take seconds. */
export function patches(d: Doc): Rect[] {
  const c = docRect(d), nx = clamp(Math.ceil(c.w / PATCH), 1, 6), ny = clamp(Math.ceil(c.h / PATCH), 1, 4), out: Rect[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const cw = c.w / nx, ch = c.h / ny, w = Math.min(PATCH, cw), h = Math.min(PATCH, ch);
    out.push(intersect({ x: Math.floor(i * cw + (cw - w) / 2), y: Math.floor(j * ch + (ch - h) / 2), w: Math.ceil(w), h: Math.ceil(h) }, c));
  }
  return out;
}
