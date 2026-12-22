import { layerReach, passesOf } from '../core/composite';
import type { EffectPass } from '../core/effects';
import { intersect, isEmpty, union, type Mat3, type Rect } from '../core/geom';
import { effectiveMask, walk, type Layer } from '../core/model';
import type { TileImage } from '../core/tiles';

/** What part of the canvas can look different between two layer trees. Conservative, never too small. */
export interface Tree { layers: readonly Layer[]; transforms?: ReadonlyMap<number, Mat3>; canvas: Rect }
type R = Rect | null;

export function changedArea(a: Tree, b: Tree): R {
  let r = diffList(a.layers, b.layers, a, b, null, null);
  if (a.transforms !== b.transforms) for (const t of [a, b]) {
    const other = t === a ? b : a;
    walk(t.layers, l => { if (t.transforms?.get(l.id) !== other.transforms?.get(l.id)) r = union(union(r, layerReach(l, a)), layerReach(l, b)); });
  }
  return r;
}

/** Tiles that differ between two images. */
export function changedTiles(a: TileImage, b: TileImage): R {
  if (a === b) return null;
  if (a.ox !== b.ox || a.oy !== b.oy || a.fill !== b.fill) return union(union(a.tileBounds(), b.tileBounds()), a.fill !== b.fill ? { x: -1e8, y: -1e8, w: 2e8, h: 2e8 } : null);
  let r: R = null;
  for (const [k, t] of a.tiles) if (b.tiles.get(k) !== t) r = union(r, a.tileRect(k));
  for (const k of b.tiles.keys()) if (!a.tiles.has(k)) r = union(r, b.tileRect(k));
  return r;
}

function diffList(a: readonly Layer[], b: readonly Layer[], xa: Tree, xb: Tree, ma: Mat3 | null, mb: Mat3 | null): R {
  if (a === b) return null;
  let r: R = null, lo = 0, ea = a.length, eb = b.length;
  // A clipped layer can't reach past its base; when what it clips to changed, whole runs are redrawn.
  const reach = (ls: readonly Layer[], i: number, x: Tree, m: Mat3 | null): R => {
    const own = layerReach(ls[i], x, m);
    if (!own || !ls[i].clip) return own;
    let j = i; while (j > 0 && ls[j].clip) j--;
    const base = ls[j].clip ? null : layerReach(ls[j], x, m);
    if (ls[j].clip) return own;
    const q = base && intersect(own, base);
    return isEmpty(q) ? null : q;
  };
  // Everything clipped from index i up, and the group below it, which stops passing through once it is a base.
  const run = (ls: readonly Layer[], i: number, x: Tree, m: Mat3 | null) => {
    for (let j = i; j < ls.length && ls[j].clip; j++) r = union(r, layerReach(ls[j], x, m));
    let j = i - 1; while (j > 0 && ls[j].clip) j--;
    if (ls[j]?.kind === 'group') r = union(r, layerReach(ls[j], x, m));
  };
  while (lo < ea && lo < eb && a[lo].id === b[lo].id) lo++;
  while (ea > lo && eb > lo && a[ea - 1].id === b[eb - 1].id) { ea--; eb--; }
  if (lo < ea || lo < eb) {
    for (let i = lo; i < ea; i++) r = union(r, layerReach(a[i], xa, ma));
    for (let i = lo; i < eb; i++) r = union(r, layerReach(b[i], xb, mb));
    run(a, ea, xa, ma); run(b, eb, xb, mb); run(a, lo, xa, ma); run(b, lo, xb, mb);
  }
  const pair = (i: number, j: number) => {
    const p = a[i], q = b[j];
    if (p === q) return;
    if (p.clip !== q.clip) { r = union(union(r, layerReach(p, xa, ma)), layerReach(q, xb, mb)); run(a, i + 1, xa, ma); run(b, j + 1, xb, mb); return; }
    const d = diffLayer(p, q, xa, xb, ma, mb);
    if (d) r = union(r, isEmpty(d) ? null : q.clip ? intersect(d, union(reach(a, i, xa, ma), reach(b, j, xb, mb)) ?? { x: 0, y: 0, w: 0, h: 0 }) : d);
  };
  for (let i = 0; i < lo; i++) pair(i, i);
  for (let i = ea, j = eb; i < a.length; i++, j++) pair(i, j);
  return r;
}

function diffLayer(p: Layer, q: Layer, xa: Tree, xb: Tree, ia: Mat3 | null, ib: Mat3 | null): R {
  if (!p.visible && !q.visible) return null;
  const all = () => union(layerReach(p, xa, ia), layerReach(q, xb, ib));
  const ma = xa.transforms?.get(p.id) ?? ia, mb = xb.transforms?.get(q.id) ?? ib;
  if (p.visible !== q.visible || p.opacity !== q.opacity || p.fill !== q.fill || p.blend !== q.blend || p.kind !== q.kind || p.effects !== q.effects && !(p.effects && q.effects)) return all();
  const ka = effectiveMask(p), kb = effectiveMask(q);
  if (!ka !== !kb || (ka && kb && ka.fill !== kb.fill) || (p.mask?.linked !== q.mask?.linked && (ma || mb))) return all();
  const content = p.kind === 'group' || p.kind === 'adjustment' || q.kind === 'group' || q.kind === 'adjustment' ? null : [p.image, q.image] as const;
  const images = p.effects !== q.effects || content?.[0] !== content?.[1] || ka !== kb;
  if ((ma || mb) && images) return all();
  if (p.kind === 'adjustment' && q.kind === 'adjustment' && p.adj !== q.adj) return all();
  let r: R = content && changedTiles(content[0], content[1]);
  if (ka && kb) r = union(r, changedTiles(ka, kb));
  if (p.effects || q.effects) {
    const ea = passesOf(p, xa.canvas), eb = passesOf(q, xb.canvas);
    if (ea !== eb) for (const side of ['below', 'inside', 'above'] as const) r = union(r, diffPasses(ea[side], eb[side]));
  }
  if (p.kind === 'group' && q.kind === 'group') r = union(r, diffList(p.children, q.children, xa, xb, ma, mb));
  return r;
}
function diffPasses(a: readonly EffectPass[], b: readonly EffectPass[]): R {
  if (a === b) return null;
  let r: R = null;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const p = a[i], q = b[i];
    r = union(r, p && q && p.blend === q.blend && p.opacity === q.opacity ? changedTiles(p.image, q.image) : union(p?.image.tileBounds() ?? null, q?.image.tileBounds() ?? null));
  }
  return r;
}
