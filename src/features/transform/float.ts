import { bg } from '../../app/state';
import { lum } from '../../core/color';
import { inflate, intersect, isEmpty } from '../../core/geom';
import { groupLayer, mapLayers, rasterLayer, type Doc, type Layer, type RasterLayer, type RGB } from '../../core/model';
import { writeThrough } from '../../core/pixels';
import { TILE, TileImage, type Pixels } from '../../core/tiles';

/** Selected pixels lifted off a layer: what stays behind, and what moves. */
export interface Float { hole: TileImage; image: TileImage }

/** With `fill` (transparency locked, or the Background) the hole is painted instead of cleared. */
export function cut(img: TileImage, sel: TileImage, fill: RGB | null): Float {
  const part = new Map<number, Pixels>(), rest = new Map(img.tiles);
  for (const [k, t] of img.tiles) {
    const tr = img.tileRect(k), s = sel.read(tr);
    let lo = 255, hi = 0;
    for (let i = 0; i < s.length; i++) { if (s[i] < lo) lo = s[i]; if (s[i] > hi) hi = s[i]; }
    if (!hi) continue;
    if (lo === 255 && !fill) { part.set(k, t); rest.delete(k); continue; }
    const a = new Uint8ClampedArray(t), b = new Uint8ClampedArray(t);
    let any = false, left = false;
    for (let i = 0, j = 0; i < s.length; i++, j += 4) {
      const v = s[i], al = t[j + 3];
      a[j + 3] = v === 255 ? al : (al * v) / 255; any ||= a[j + 3] > 0;
      if (fill) { const f = v / 255; b[j] += (fill.r - b[j]) * f; b[j + 1] += (fill.g - b[j + 1]) * f; b[j + 2] += (fill.b - b[j + 2]) * f; }
      else b[j + 3] = al - a[j + 3];
      left ||= b[j + 3] > 0;
    }
    if (any) part.set(k, a);
    if (left) rest.set(k, b); else rest.delete(k);
  }
  return { hole: new TileImage(4, 0, rest, img.ox, img.oy), image: new TileImage(4, 0, part, img.ox, img.oy) };
}

/** Put `top` over `under` (normal blend, straight alpha). */
export function pasteOver(under: TileImage, top: TileImage, keepAlpha = false): TileImage {
  const b = top.bounds();
  if (!b) return under;
  return under.edit(b, (t, tr, p) => {
    const s = top.read(p), d32 = new Uint32Array(t.buffer), s32 = new Uint32Array(s.buffer);
    for (let y = 0, i = 0; y < p.h; y++) for (let x = 0, d = (p.y + y - tr.y) * TILE + p.x - tr.x; x < p.w; x++, i++, d++) {
      const a = s[i * 4 + 3], j = d * 4, u = t[j + 3];
      if (!a || (keepAlpha && !u)) continue;
      if (a === 255 && (!keepAlpha || u === 255) || (!u && !keepAlpha)) { d32[d] = s32[i]; continue; }
      const o = keepAlpha ? 255 : a + (u * (255 - a)) / 255, k = a / o;
      for (let c = 0; c < 3; c++) t[j + c] += (s[i * 4 + c] - t[j + c]) * k;
      if (!keepAlpha) t[j + 3] = o;
    }
  });
}

/** The same lift for a layer mask: its selected values move, the hole takes the background's brightness. */
export function moveMaskPixels(mask: TileImage, sel: TileImage, move: (i: TileImage) => TileImage): TileImage {
  const r = sel.bounds(), ink = bg.peek();
  if (!r) return mask;
  const hole = writeThrough(mask, r, new Uint8ClampedArray(r.w * r.h).fill(lum(ink.r, ink.g, ink.b)), sel), to = move(sel), q = to.bounds();
  if (!q) return hole;
  // Values get moved with their surroundings so a soft or rotated edge doesn't blend in the mask's fill.
  return writeThrough(hole, q, move(mask.crop(inflate(r, 2))).read(q), to);
}

/**
 * Preview of a float that costs nothing per frame: the layer becomes an isolated group (same blend,
 * mask, style, clipping) holding the hole and the floating piece, which the renderer can move freely.
 */
export function floatDoc(d: Doc, l: RasterLayer, f: Float, floating: RasterLayer): Doc {
  const { kind: _, image: __, psd: ___, ...look } = l;
  const g: Layer = { ...groupLayer(l.name), ...look, children: [{ ...rasterLayer(l.name, f.hole) }, floating], open: false };
  return { ...d, layers: mapLayers(d.layers, l.id, () => g) };
}
export const visibleIn = (img: TileImage, sel: TileImage) => { const a = img.bounds(), b = sel.bounds(); return !!a && !!b && !isEmpty(intersect(a, b)); };

/**
 * Moving a selection twice must not dig a second hole. Remembered by document identity: it only
 * counts while the very state we produced is still current, so undo or any other edit ends the float.
 */
const floats = new WeakMap<Doc, { id: number; f: Float; sel: TileImage }>();
export const remember = (doc: Doc, id: number, f: Float, sel: TileImage) => { floats.set(doc, { id, f, sel }); };
export function lift(d: Doc, l: RasterLayer, copy = false): Float {
  const last = floats.get(d), same = last && last.id === l.id && last.sel === d.selection ? last.f : null;
  if (copy) return { hole: l.image, image: same?.image ?? cut(l.image, d.selection!, null).image };
  return same ?? cut(l.image, d.selection!, l.lockAlpha ? bg.peek() : null);
}
