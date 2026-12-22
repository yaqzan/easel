import type { Point } from '../geom';
import { type Doc, walk } from '../model';
import type { TileImage } from '../tiles';

/** How far `b` moved from `a` if it is the same picture, else null. (translate() keeps the tile map.) */
export const shiftOf = (a: TileImage | null | undefined, b: TileImage): Point | null =>
  a && a.tiles === b.tiles && a.fill === b.fill ? { x: b.ox - a.ox, y: b.oy - a.oy } : null;

/**
 * What saving would drop because edits left the file's own data behind: a smart object whose pixels changed,
 * a vector mask whose outline no longer matches. Keyed by layer, so two states can be compared.
 */
export function lossesIn(d: Doc): Map<string, string> {
  const out = new Map<string, string>();
  walk(d.layers, l => {
    const p = l.psd, v = l.vectorMask, m = l.mask, add = (key: string, text: string) => { out.set(`${l.id} ${key}`, text); };
    if (l.kind === 'raster' && p?.smartObject && !shiftOf(p.image, l.image)) add('smart', `the smart object in "${l.name}" (it becomes a plain layer)`);
    if (!v || shiftOf(p?.vectorMask, v.image)) return;
    add('vector', `the vector mask of "${l.name}"${v.enabled || !m ? ' (it becomes a plain mask)' : ''}`);
    if (v.enabled && m && !m.enabled) add('mask', `the turned-off mask of "${l.name}"`);
  });
  return out;
}
