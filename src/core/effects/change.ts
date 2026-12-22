import type { LayerEffectsInfo } from 'ag-psd';
import { rectEq, union, type Point, type Rect } from '../geom';
import { effectiveMask, layerBounds, walk, type Layer } from '../model';
import type { TileImage } from '../tiles';

/** How a layer's outline differs from an earlier version of it: moved by (x, y), then different inside `dirty`. */
export interface Change { x: number; y: number; dirty: Rect | null; /** Its Fill changed. */ fill: boolean }

/** null = too different to be worth comparing. `reach` tells how far a layer inside a group can show. */
export function compare(a: Layer, b: Layer, reach: (l: Layer) => Rect | null): Change | null {
  const m = effectiveMask(a), n = effectiveMask(b);
  if (a.kind === 'adjustment' || b.kind === 'adjustment' || !m !== !n || m?.fill !== n?.fill) return null;
  let at: Point = { x: 0, y: 0 }, dirty: Rect | null = null;
  if (a.kind === 'group' && b.kind === 'group') {
    const moved = shift(a.children, b.children);
    if (moved) at = moved;
    // Styles inside the group stop at its box, so a new box can change them anywhere.
    else if (a.children.length !== b.children.length || (!sameBox(layerBounds(a), layerBounds(b)) && !walk(b.children, l => (l.effects ? false : undefined)))) return null;
    else for (const [i, l] of b.children.entries()) dirty = union(dirty, changed(a.children[i], l, reach));
  } else if (a.kind === 'group' || b.kind === 'group') return null;
  else { at = offset(a.image, b.image); dirty = diff(a.image, b.image); }
  if (m && n) {
    const o = offset(m, n);
    if (o.x !== at.x || o.y !== at.y) return null;
    dirty = union(dirty, diff(m, n));
  }
  return { ...at, dirty, fill: a.fill !== b.fill };
}
const sameBox = (a: Rect | null, b: Rect | null) => a === b || (!!a && !!b && rectEq(a, b));
const offset = (a: TileImage, b: TileImage): Point => ({ x: b.ox - a.ox, y: b.oy - a.oy });
/** Tiles of b that aren't in the same place in a's grid. */
function diff(a: TileImage, b: TileImage): Rect | null {
  let r: Rect | null = null;
  if (a.tiles === b.tiles) return r;
  for (const [k, t] of b.tiles) if (a.tiles.get(k) !== t) r = union(r, b.tileRect(k));
  for (const k of a.tiles.keys()) if (!b.tiles.has(k)) r = union(r, b.tileRect(k));
  return r;
}
const sameStyle = (a: LayerEffectsInfo | null, b: LayerEffectsInfo | null) => a === b || JSON.stringify(a) === JSON.stringify(b);
const alike = (a: Layer, b: Layer) => a.kind === b.kind && a.visible === b.visible && a.opacity === b.opacity && a.fill === b.fill && a.blend === b.blend && a.clip === b.clip && sameStyle(a.effects, b.effects);

const dissolves = (ls: readonly Layer[]): boolean => ls.some(l => l.blend === 'dissolve' || (l.kind === 'group' && dissolves(l.children)));

/** The one offset everything in `as` moved by to become `bs`. */
function shift(as: readonly Layer[], bs: readonly Layer[]): Point | null {
  let d: Point | null = null;
  const image = (p: TileImage | null, q: TileImage | null) => {
    if (!p || !q) return p === q;
    if (p.fill !== q.fill || diff(p, q)) return false;
    if (!p.tiles.size) return true;
    const o = offset(p, q);
    d ??= o;
    return d.x === o.x && d.y === o.y;
  };
  const go = (as: readonly Layer[], bs: readonly Layer[]): boolean => as.length === bs.length && as.every((a, i) => {
    const b = bs[i];
    return alike(a, b) && image(effectiveMask(a), effectiveMask(b)) && (a.kind === 'group' ? b.kind === 'group' && go(a.children, b.children) : a.kind === 'adjustment' || (b.kind !== 'group' && b.kind !== 'adjustment' && image(a.image, b.image)));
  });
  // The dissolve pattern belongs to the canvas, so it doesn't travel with the layers.
  if (!go(as, bs) || !d) return null;
  const { x, y } = d as Point;
  return (x || y) && dissolves(bs) ? null : { x, y };
}
/** Where the alpha of a layer inside a group can have changed. Too big is fine, too small is not. */
function changed(a: Layer, b: Layer, reach: (l: Layer) => Rect | null): Rect | null {
  if (a === b || (!a.visible && !b.visible)) return null;
  const all = () => union(reach(a), reach(b)), m = effectiveMask(a), n = effectiveMask(b);
  if (!alike(a, b) || !m !== !n || m?.fill !== n?.fill || (m && n && (m.ox !== n.ox || m.oy !== n.oy))) return all();
  let r = m && n && diff(m, n);
  if (a.kind === 'group' && b.kind === 'group') {
    if (a.children.length !== b.children.length) return all();
    for (const [i, l] of b.children.entries()) r = union(r, changed(a.children[i], l, reach));
  } else if (a.kind !== 'group' && b.kind !== 'group' && a.kind !== 'adjustment' && b.kind !== 'adjustment') {
    if (a.image.ox !== b.image.ox || a.image.oy !== b.image.oy) return all();
    r = union(r, diff(a.image, b.image));
  }
  return r && b.effects ? all() : r;
}
