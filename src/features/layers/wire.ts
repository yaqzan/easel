import type { Session } from '../../app/session';
import type { Layer } from '../../core/model';
import type { CombineMode } from '../../core/selection';
import { showPanel } from '../../ui/panels';
import { editFillLayer } from '../adjust';
import { openLayerStyle } from '../effects';
import { loadSelectionFromLayer, loadSelectionFromMask } from '../select';
import { openTextEditor } from '../vector';

/** What the panel borrows from other features, in one place. */
export function editStyle(s: Session, id: number, effect?: string): void { s.setActive([id]); void openLayerStyle(id, effect); }
/** Ctrl+click makes a selection from the thumbnail; Shift adds, Alt subtracts, both intersect. */
const combineFor = (e: PointerEvent): CombineMode => (e.shiftKey && e.altKey ? 'intersect' : e.shiftKey ? 'add' : e.altKey ? 'subtract' : 'new');
export const loadPixels = (s: Session, id: number, e: PointerEvent) => loadSelectionFromLayer(s, id, combineFor(e));
export const loadMask = (s: Session, id: number, e: PointerEvent) => loadSelectionFromMask(s, id, combineFor(e));
/** Double click on the thumbnail of a text, shape, fill or adjustment layer. */
export function editContents(s: Session, l: Layer): void {
  s.setActive([l.id]);
  if (l.kind === 'text') openTextEditor(s, l.id); else if (l.kind === 'fill') void editFillLayer(s, l.id); else showPanel('properties');
}
