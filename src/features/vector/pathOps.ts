import type { Session } from '../../app/session';
import { fg, notify } from '../../app/state';
import { activeLayer, docRect, multiplyMasks, updateLayer, type BezierPath, type Doc } from '../../core/model';
import { combine, feather } from '../../core/selection';
import type { TileImage } from '../../core/tiles';
import { rasterizePaths, renderShape, strokePaths, tint } from '../../core/vector';
import { isBackground, unlockBackground } from '../layers/ops';
import { addShape, paintImage } from './shape';

/** What the path buttons work on: the work path, else the active shape layer's outline. */
export function currentPaths(d: Doc): readonly BezierPath[] | null {
  const l = activeLayer(d), list = d.path ?? (l?.kind === 'shape' ? l.shape.paths : null);
  return list?.length ? list : null;
}
/** The work path that was last turned into a selection. It isn't drawn over that selection, but comes back once nothing is selected. */
let away: Doc['path'] = null;
export const workShown = (d: Doc): boolean => !!d.path?.length && !(d.selection && d.path === away);
export const showWork = (): void => { away = null; };
const need = (s: Session): readonly BezierPath[] | null => { const p = currentPaths(s.committed.peek()); if (!p) notify('Draw a path first.'); return p; };
/** Coverage of the area inside the path, or null (with a reason shown) when there is none on the canvas. */
function area(s: Session, soft = 0): TileImage | null {
  const d = s.committed.peek(), p = need(s);
  if (!p) return null;
  const hard = rasterizePaths(p, docRect(d)), m = hard.bounds() && soft > 0 ? feather(hard, soft, d.width, d.height) : hard;
  if (!m?.bounds()) { notify('The path encloses nothing on the canvas.'); return null; }
  return m;
}
export function pathToSelection(s: Session, soft = 0): boolean {
  if (!currentPaths(s.committed.peek())) return false;
  const m = area(s, soft), d = s.committed.peek();
  if (m) away = d.path;
  if (m) s.commit('Selection from Path', { ...d, selection: combine(d.selection, m, 'new') });
  return true;
}
export function pathToMask(s: Session): void {
  const d = s.committed.peek(), l = activeLayer(d), m = l && d.active.length === 1 ? area(s) : null;
  if (!l || d.active.length !== 1) { notify('Select a single layer first.'); return; }
  // The Background layer can't be see-through, so masking it turns it into a normal layer.
  if (m) s.commit('Mask from Path', updateLayer(isBackground(d, l) ? unlockBackground(d) : d, l.id, o => ({ ...o, mask: o.mask ? { ...o.mask, image: multiplyMasks(o.mask.image, m) } : { image: m, enabled: true, linked: true } })));
}
/** The work path moves into a new shape layer. */
export function pathToShape(s: Session): void {
  const d = s.committed.peek();
  if (!d.path?.length) { notify('Draw a path first.'); return; }
  s.commit('Shape from Path', { ...addShape(d, 'Shape', [...d.path]), path: null });
}
export function fillPath(s: Session): void {
  const p = need(s);
  if (p) paintImage(s, renderShape({ paths: [...p], fill: { type: 'color', color: fg.peek() }, stroke: null }, docRect(s.committed.peek())), 'Fill Path');
}
export function strokePath(s: Session, width: number): void {
  const p = need(s);
  if (p) paintImage(s, tint(strokePaths(p, width, { cap: 'round', join: 'round' }, docRect(s.committed.peek())), fg.peek()), 'Stroke Path');
}
export const clearPath = (s: Session): void => { const d = s.committed.peek(); if (d.path) s.commit('Delete Path', { ...d, path: null }); };
