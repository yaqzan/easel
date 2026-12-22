import { effectiveMask, locate, type Doc, type Layer } from '../../core/model';

/** Alpha (0..255) a layer shows at a document pixel, masks included. */
function shown(l: Layer, x: number, y: number): number {
  if (!l.visible || l.kind === 'adjustment') return 0;
  const m = effectiveMask(l), k = (m ? m.at(x, y) : 255) / 255;
  if (!k) return 0;
  return k * l.opacity * (l.kind === 'group' ? Math.max(0, ...l.children.map(c => shown(c, x, y))) : l.image.at(x, y, 3));
}
/** Faint pixels (the rim of a soft shadow) don't count, or they would steal every click. */
const SOLID = 25;
/** Visible layers with pixels at a point, topmost first. Groups count as their layers. */
export function layersAt(d: Doc, px: number, py: number, locked = true): Layer[] {
  const x = Math.floor(px), y = Math.floor(py), out: Layer[] = [];
  const go = (ls: readonly Layer[]): void => {
    for (let i = ls.length - 1; i >= 0; i--) {
      const l = ls[i];
      if ((l.lockPosition && !locked) || shown(l, x, y) <= SOLID) continue;
      if (l.clip) { let b = i; while (b > 0 && ls[b].clip) b--; if (shown(ls[b], x, y) <= SOLID) continue; }
      if (l.kind === 'group') go(l.children); else out.push(l);
    }
  };
  go(d.layers);
  return out;
}
/** Topmost layer at a point; locked layers are looked through unless there is nothing else. `group` returns its outermost group. */
export function pickLayer(d: Doc, px: number, py: number, group = false): Layer | null {
  let hit: Layer | null = layersAt(d, px, py, false)[0] ?? layersAt(d, px, py)[0] ?? null;
  if (group) for (let p = hit && locate(d, hit.id)!.parent; p; p = locate(d, p.id)!.parent) hit = p;
  return hit;
}
