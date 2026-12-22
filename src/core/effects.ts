import type { LayerEffectsInfo } from 'ag-psd';
import { layerReach } from './composite';
import { compare, type Change } from './effects/change';
import { ORDER, partsOf, type Part } from './effects/parts';
import { shapeOf, type Shape } from './effects/shape';
import { inflate, intersect, isEmpty, rectEq, type Rect } from './geom';
import { effectiveMask, type BlendMode, type Layer } from './model';
import { TileImage, tileKey, TILE, type Pixels } from './tiles';

/** One extra image a layer style contributes. Opacity already includes the effect's own opacity; the compositor multiplies by layer.opacity. */
export interface EffectPass { image: TileImage; blend: BlendMode; opacity: number }
/** `below` draws before the layer's pixels, `inside` recolours the layer's own pixels (clipped to its alpha), `above` draws after. */
export interface EffectPasses { below: readonly EffectPass[]; inside: readonly EffectPass[]; above: readonly EffectPass[] }
export const NO_EFFECTS: EffectPasses = { below: [], inside: [], above: [] };

/**
 * Rendered effects are kept per outline (pixels, mask, fill). Opacity and blend mode are left to the
 * compositor, a moved layer moves its effects along, and an edit redraws only around what changed.
 */
interface Drawn { key: string; parts: readonly Part[]; images: readonly TileImage[] }
interface Entry { layer: Layer; canvas: Rect | null; shape: Shape | null; drawn: WeakMap<object, Drawn>; all: WeakMap<LayerEffectsInfo, { passes: EffectPasses; used: readonly Drawn[] }>; /** The style used last. */ last: readonly Drawn[] }
const cache = new WeakMap<object, Entry[]>();

const list = (e: LayerEffectsInfo, k: (typeof ORDER)[number]): object[] => { const v = e[k]; return (Array.isArray(v) ? [...v].reverse() : v ? [v] : []) as object[]; };
const on = (e: object) => (e as { enabled?: boolean }).enabled !== false;
/** Does this layer have a style that draws anything? */
export const hasEffects = (l: Layer): l is Layer & { effects: LayerEffectsInfo } => { const e = l.effects; return !!e && !e.disabled && l.kind !== 'adjustment' && ORDER.some(k => list(e, k).some(on)); };
/** Settings that don't change what is rendered, only how it is laid over the picture. */
const LATER = new Set(['opacity', 'blendMode', 'highlightOpacity', 'highlightBlendMode', 'shadowOpacity', 'shadowBlendMode', 'enabled', 'present', 'showInDialog', 'useGlobalLight']);
const keyOf = (k: string, e: object) => k + JSON.stringify(Object.entries(e).filter(([n]) => !LATER.has(n)));

/** Rendered layer style for a pixel layer or group. `canvas` places gradients that aren't aligned with the layer; without it they use the layer's own box. */
export function effectPasses(l: Layer, canvas?: Rect): EffectPasses {
  const given = standIns.get(l);
  if (given) return given;
  const p = build(l, canvas, null, 'all')!;
  entryOf(l, canvas)?.shape?.release();
  return p;
}
/** The same as images for adoptPasses, starting from an earlier version of the layer and keeping what a next version can use. For the style worker. */
export function renderStyle(l: Layer, canvas: Rect, prev: Layer | null): TileImage[] { build(l, canvas, prev, 'all'); return entryOf(l, canvas)?.last.flatMap(d => d.images) ?? []; }
/** The style when there is nothing to render for it: already done, moved along with the layer, or only laid over differently. */
export const readyPasses = (l: Layer, canvas: Rect, prev: Layer | null): EffectPasses | null => build(l, canvas, prev, 'ready');
/** Take over what renderStyle made elsewhere. */
export const adoptPasses = (l: Layer, canvas: Rect, images: readonly TileImage[]): EffectPasses => build(l, canvas, null, [...images])!;
export const releaseShape = (l: Layer, canvas: Rect) => entryOf(l, canvas)?.shape?.release();

const standIns = new WeakMap<Layer, EffectPasses>();
/** A copy of the layer that is drawn with these passes instead of its own, while its own are being rendered. */
export function withPasses<T extends Layer>(l: T, p: EffectPasses): T { const c = { ...l }; standIns.set(c, p); return c; }

const pixels = (l: Layer): object => (l.kind === 'group' ? l.children : l.kind === 'adjustment' ? l : l.image);
const entryOf = (l: Layer, canvas?: Rect | null) => cache.get(pixels(l))?.find(({ layer: o, canvas: c }) => effectiveMask(o) === effectiveMask(l) && o.fill === l.fill && (canvas === null || c === (canvas ?? null) || (!!c && !!canvas && rectEq(c, canvas))));

/** 'ready' gives null as soon as something has to be rendered; a list of images is used instead of rendering. */
function build(l: Layer, canvas: Rect | undefined, prev: Layer | null, how: 'all' | 'ready' | TileImage[]): EffectPasses | null {
  if (!hasEffects(l)) return NO_EFFECTS;
  const fx = l.effects, was = prev && entryOf(prev, null);
  let e = entryOf(l, canvas), change: Change | null = null;
  const hit = e?.all.get(fx);
  if (e && hit) { e.last = hit.used; return hit.passes; }
  if (was && was !== e) change = compare(was.layer, l, how === 'ready' ? () => ANYWHERE : x => layerReach(x, { canvas }));
  if (!e) {
    e = { layer: l, canvas: canvas ?? null, shape: was?.shape && change && how === 'all' ? was.shape.next(l, change, canvas) : shapeOf(l, canvas), drawn: new WeakMap(), all: new WeakMap(), last: [] };
    // A few are enough: undo of a fill change, or the same pixels on a duplicated layer.
    cache.set(pixels(l), [e, ...(cache.get(pixels(l)) ?? [])].slice(0, 4));
  }
  const { shape } = e, used: Drawn[] = [];
  const below: EffectPass[] = [], inside: EffectPass[] = [];
  if (shape) for (const k of ORDER) for (const one of list(fx, k)) {
    if (!on(one)) continue;
    let d = e.drawn.get(one);
    if (d && typeof how === 'object') how.splice(0, d.parts.length);
    if (!d) {
      const key = keyOf(k, one), parts = partsOf(k, one, { shape, fill: l.fill, canvas: canvas ?? shape.bounds });
      const same = e.last.find(q => q.key === key), old = change && was!.last.find(q => q.key === key);
      const images: (TileImage | null)[] = typeof how === 'object' ? how.splice(0, parts.length) : same ? [...same.images]
        : parts.map((p, i) => (p.flat ? solid(p) : old && change && carry(p, shape, old.parts[i], old.images[i], change, how === 'ready', !rectEq(was!.canvas ?? shape.bounds, canvas ?? shape.bounds))) ?? (how === 'ready' ? null : paint(new TileImage(4, 0, new Map(), p.area.x, p.area.y), p, shape, p.area)));
      if (images.includes(null)) return null;
      e.drawn.set(one, (d = { key, parts, images: images as TileImage[] }));
    }
    used.push(d);
    d.parts.forEach((p, i) => (p.where === 'below' ? below : inside).push({ image: d.images[i], blend: p.blend, opacity: p.opacity }));
  }
  const passes: EffectPasses = { below, inside, above: [] };
  e.all.set(fx, { passes, used });
  e.last = used;
  return passes;
}
const ANYWHERE: Rect = { x: -1e8, y: -1e8, w: 2e8, h: 2e8 };
const solid = (p: Part) => TileImage.solid(p.area, [Math.round(p.flat!.r), Math.round(p.flat!.g), Math.round(p.flat!.b), 255]);

/** An effect image brought up to date with a changed outline. null = it has to be rendered from scratch (or at all, when only `ready` images will do). */
function carry(p: Part, shape: Shape, was: Part, image: TileImage, c: Change, ready: boolean, recanvassed: boolean): TileImage | null {
  const same = rectEq({ ...was.area, x: was.area.x + c.x, y: was.area.y + c.y }, p.area);
  if ((p.fixed && (c.x || c.y || recanvassed)) || (p.anchored && !same) || (c.fill && p.where === 'below')) return null;
  const moved = image.translate(c.x, c.y), kept = same ? moved : moved.crop(p.area), r = c.dirty && intersect(inflate(c.dirty, p.reach), p.area);
  if (!r) return kept;
  return ready ? null : isEmpty(r) ? kept : r.w * r.h < p.area.w * p.area.h * 0.7 ? paint(kept, p, shape, r) : null;
}
/** Render region r of a part, tile by tile, leaving out tiles that can only come out blank. */
function paint(img: TileImage, p: Part, shape: Shape, r: Rect): TileImage {
  const { ox, oy } = img, tiles = new Map(img.tiles);
  for (let ty = Math.floor((r.y - oy) / TILE); ty * TILE + oy < r.y + r.h; ty++) for (let tx = Math.floor((r.x - ox) / TILE); tx * TILE + ox < r.x + r.w; tx++) {
    const k = tileKey(tx, ty), tr = img.tileRect(k), q = intersect(tr, r), near = inflate(q, p.reach), whole = q.w === TILE && q.h === TILE;
    const blank = p.where === 'below' ? !shape.cover(near) || (p.hollow && shape.cover(q) === 2) : !shape.cover(q) || (p.hollow && shape.cover(near) === 2);
    if (blank && (whole || !tiles.has(k))) { tiles.delete(k); continue; }
    const d = blank ? new Uint8ClampedArray(q.w * q.h * 4) : (p.render(q) as Pixels), old = tiles.get(k);
    let t = d;
    if (!whole) {
      t = old ? new Uint8ClampedArray(old) : new Uint8ClampedArray(TILE * TILE * 4);
      for (let y = 0; y < q.h; y++) t.set(d.subarray(y * q.w * 4, (y + 1) * q.w * 4), ((y + q.y - tr.y) * TILE + q.x - tr.x) * 4);
    }
    let i = 3;
    while (i < t.length && !t[i]) i += 4;
    if (i < t.length) tiles.set(k, t); else tiles.delete(k);
  }
  return new TileImage(4, 0, tiles, ox, oy);
}
