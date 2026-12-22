import { implement } from '../../app/commands';
import type { CommandId } from '../../app/commandTable';
import type { Session } from '../../app/session';
import { notify } from '../../app/state';
import { translation, type Rect } from '../../core/geom';
import { activeLayers, docRect, type Layer } from '../../core/model';
import { join, lockReason, replaceLayers, transformBounds, transformLayer } from './layers';

/** Offsets that line boxes up inside `to`. */
export type Edge = 'left' | 'centerH' | 'right' | 'top' | 'centerV' | 'bottom';
export function alignOffset(b: Rect, to: Rect, e: Edge): { x: number; y: number } {
  switch (e) {
    case 'left': return { x: to.x - b.x, y: 0 };
    case 'right': return { x: to.x + to.w - b.x - b.w, y: 0 };
    case 'centerH': return { x: Math.round(to.x + to.w / 2 - b.x - b.w / 2), y: 0 };
    case 'top': return { x: 0, y: to.y - b.y };
    case 'bottom': return { x: 0, y: to.y + to.h - b.y - b.h };
    case 'centerV': return { x: 0, y: Math.round(to.y + to.h / 2 - b.y - b.h / 2) };
  }
}
/** Offsets that leave equal gaps between boxes; the outermost two stay put. */
export function distributeOffsets(boxes: readonly Rect[], axis: 'x' | 'y'): number[] {
  const size = axis === 'x' ? 'w' : 'h', order = boxes.map((_, i) => i).sort((a, b) => boxes[a][axis] + boxes[a][size] / 2 - boxes[b][axis] - boxes[b][size] / 2);
  const first = boxes[order[0]], last = boxes[order[order.length - 1]], gap = (last[axis] + last[size] - first[axis] - boxes.reduce((s, b) => s + b[size], 0)) / (boxes.length - 1);
  const out = boxes.map(() => 0);
  let at = first[axis];
  for (const i of order) { out[i] = Math.round(at - boxes[i][axis]); at += boxes[i][size] + gap; }
  return out;
}

type Boxed = { l: Layer; b: Rect };
function gather(s: Session): Boxed[] | null {
  const d = s.committed.peek(), ls = activeLayers(d), why = !ls.length ? 'Select a layer first.' : lockReason(d, ls);
  if (why) { notify(why); return null; }
  const boxed = ls.map(l => ({ l, b: transformBounds(l) })).filter((x): x is Boxed => !!x.b);
  if (!boxed.length) { notify('The selected layers are empty, so there is nothing to line up.'); return null; }
  return boxed;
}
const put = (s: Session, label: string, items: Boxed[], by: { x: number; y: number }[]) => {
  const moved = items.map((i, n) => ({ ...i, ...by[n] })).filter(i => i.x || i.y);
  if (moved.length) s.commit(label, replaceLayers(s.committed.peek(), moved.map(i => transformLayer(i.l, translation(i.x, i.y)))));
};
function align(s: Session, e: Edge): void {
  const items = gather(s), d = s.committed.peek();
  if (!items) return;
  const to = d.selection?.bounds() ?? (items.length > 1 ? items.reduce<Rect | null>((r, i) => join(r, i.b), null)! : docRect(d));
  put(s, 'Align Layers', items, items.map(i => alignOffset(i.b, to, e)));
}
function distribute(s: Session, axis: 'x' | 'y'): void {
  const items = gather(s);
  if (!items) return;
  if (items.length < 3) { notify('Select three or more layers to distribute them.'); return; }
  put(s, 'Distribute Layers', items, distributeOffsets(items.map(i => i.b), axis).map(v => (axis === 'x' ? { x: v, y: 0 } : { x: 0, y: v })));
}

const EDGES: [CommandId, Edge][] = [['layer.alignLeft', 'left'], ['layer.alignCenterH', 'centerH'], ['layer.alignRight', 'right'], ['layer.alignTop', 'top'], ['layer.alignCenterV', 'centerV'], ['layer.alignBottom', 'bottom']];
for (const [id, e] of EDGES) implement(id, { run: s => align(s, e), enabled: s => s.committed.value.active.length > 0 });
implement('layer.distributeH', { run: s => distribute(s, 'x'), enabled: s => s.committed.value.active.length > 2 });
implement('layer.distributeV', { run: s => distribute(s, 'y'), enabled: s => s.committed.value.active.length > 2 });
