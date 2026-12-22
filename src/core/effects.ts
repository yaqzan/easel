import type { LayerEffectsInfo } from 'ag-psd';
import { ORDER, partsOf, type Part } from './effects/parts';
import { shapeOf, type Shape } from './effects/shape';
import { inflate, intersect, isEmpty, rectEq, union, type Rect } from './geom';
import { effectiveMask, type BlendMode, type Layer } from './model';
import { TILE, TileImage } from './tiles';

/** One extra image a layer style contributes. Opacity already includes the effect's own opacity; the compositor multiplies by layer.opacity. */
export interface EffectPass { image: TileImage; blend: BlendMode; opacity: number }
/** `below` draws before the layer's pixels, `inside` recolours the layer's own pixels (clipped to its alpha), `above` draws after. */
export interface EffectPasses { below: readonly EffectPass[]; inside: readonly EffectPass[]; above: readonly EffectPass[] }
export const NO_EFFECTS: EffectPasses = { below: [], inside: [], above: [] };

/**
 * Effects are cached one by one on (pixels, mask, fill, effect object), so dragging a slider redraws a
 * single effect, moving the layer redraws nothing, and painting redraws only around the changed tiles.
 */
interface Drawn { part: Part; image: TileImage }
interface Entry { image: TileImage | null; mask: TileImage | null; fill: number; canvas: Rect | null; shape: Shape | null; drawn: WeakMap<object, Drawn[]>; all: WeakMap<LayerEffectsInfo, EffectPasses> }
const cache = new WeakMap<object, Entry[]>();
/** Last entry per layer, for the layers changed most recently: what a new image is compared with. */
const recent = new Map<number, Entry>();

const none: Rect = { x: 0, y: 0, w: 0, h: 0 };
const list = (e: LayerEffectsInfo, k: (typeof ORDER)[number]): object[] => { const v = e[k]; return (Array.isArray(v) ? [...v].reverse() : v ? [v] : []) as object[]; };
const on = (e: object) => (e as { enabled?: boolean }).enabled !== false;
/** Does this style draw anything? */
export const hasEffects = (e: LayerEffectsInfo | null): e is LayerEffectsInfo => !!e && !e.disabled && ORDER.some(k => list(e, k).some(on));

/** Rendered layer style for a pixel layer or group. `canvas` places gradients that aren't aligned with the layer; without it they use the layer's own box. */
export function effectPasses(l: Layer, canvas?: Rect): EffectPasses {
  const fx = l.effects;
  if (!hasEffects(fx) || l.kind === 'adjustment') return NO_EFFECTS;
  const e = entryFor(l, canvas ?? null), hit = e.all.get(fx);
  if (hit) return hit;
  const prev = recent.get(l.id), was = prev && prev !== e ? compare(prev, e) : null;
  const below: EffectPass[] = [], inside: EffectPass[] = [];
  if (e.shape) for (const k of ORDER) for (const one of list(fx, k)) {
    if (!on(one)) continue;
    let drawn = e.drawn.get(one);
    if (!drawn) e.drawn.set(one, (drawn = draw(partsOf(k, one, { shape: e.shape, fill: l.fill, canvas: canvas ?? e.shape.bounds }), e.shape, was, prev?.drawn.get(one))));
    for (const { part: p, image } of drawn) (p.where === 'below' ? below : inside).push({ image, blend: p.blend, opacity: p.opacity });
  }
  const r: EffectPasses = { below, inside, above: [] };
  e.all.set(fx, r);
  recent.delete(l.id); recent.set(l.id, e);
  if (recent.size > 8) recent.delete(recent.keys().next().value!);
  return r;
}

function entryFor(l: Exclude<Layer, { kind: 'adjustment' }>, canvas: Rect | null): Entry {
  const key = l.kind === 'group' ? l.children : l.image, mask = effectiveMask(l), all = cache.get(key) ?? [];
  let e = all.find(x => x.mask === mask && x.fill === l.fill && (x.canvas === canvas || (!!x.canvas && !!canvas && rectEq(x.canvas, canvas))));
  if (!e) {
    const same = all.find(x => x.mask === mask);
    e = { image: l.kind === 'group' ? null : l.image, mask, fill: l.fill, canvas, shape: same ? same.shape : shapeOf(l), drawn: new WeakMap(), all: new WeakMap() };
    // A few are enough: undo of a fill change, or the same pixels on a duplicated layer.
    cache.set(key, [e, ...all].slice(0, 4));
  }
  return e;
}

type Change = { move: { x: number; y: number } } | { dirty: Rect };
/** What happened between two states of a layer, if it is something cheaper than starting over. */
function compare(a: Entry, b: Entry): Change | null {
  if (!a.image || !b.image || !a.shape || !b.shape || a.fill !== b.fill) return null;
  const x = b.image.ox - a.image.ox, y = b.image.oy - a.image.oy;
  const m = a.mask, n = b.mask;
  if (a.image.tiles === b.image.tiles && (m === n ? !m || (!x && !y) : m && n && m.tiles === n.tiles && m.fill === n.fill && n.ox - m.ox === x && n.oy - m.oy === y)) return { move: { x, y } };
  if (x || y || (m !== n && !(m && n && m.fill === n.fill && m.ox === n.ox && m.oy === n.oy))) return null;
  let dirty = diff(a.image, b.image);
  if (m && n) dirty = union(dirty, diff(m, n));
  return { dirty: dirty ?? none };
}
function diff(a: TileImage, b: TileImage): Rect | null {
  let r: Rect | null = null;
  for (const [k, t] of b.tiles) if (a.tiles.get(k) !== t) r = union(r, b.tileRect(k));
  for (const k of a.tiles.keys()) if (!b.tiles.has(k)) r = union(r, b.tileRect(k));
  return r;
}

function draw(parts: Part[], shape: Shape, change: Change | null, old: Drawn[] | undefined): Drawn[] {
  return parts.map((part, i) => {
    const o = old?.[i];
    if (o && change) {
      if ('move' in change && !part.fixed) return { part, image: o.image.translate(change.move.x, change.move.y) };
      if ('dirty' in change && !(part.anchored && !rectEq(o.part.area, part.area))) {
        const r = intersect(inflate(change.dirty, part.reach), part.area);
        if (r.w * r.h < part.area.w * part.area.h * 0.7) {
          const kept = rectEq(o.part.area, part.area) ? o.image : o.image.crop(part.area);
          return { part, image: isEmpty(r) ? kept : kept.write(r, part.render(r)) };
        }
      }
    }
    return { part, image: whole(part, shape) };
  });
}
/** Render all of a part in tile-sized blocks, leaving out those that can only come out blank. */
function whole(p: Part, shape: Shape): TileImage {
  const { area: a } = p, step = Math.min(8, Math.max(1, Math.ceil((2 * p.reach) / TILE))) * TILE;
  let image = new TileImage(4, 0, new Map(), a.x, a.y);
  if (p.edge) shape.measure(p.edge);
  for (let y = a.y; y < a.y + a.h; y += step) for (let x = a.x; x < a.x + a.w; x += step) {
    const r = intersect({ x, y, w: step, h: step }, a), near = inflate(r, p.reach);
    if (p.where === 'below' ? !shape.cover(near) || (p.hollow && shape.cover(r) === 2) : !shape.cover(r) || (p.hollow && shape.cover(near) === 2)) continue;
    image = image.write(r, p.render(r));
  }
  return image;
}
