import type { Signal } from '@preact/signals';
import type { Session } from '../../app/session';
import { notify, persisted } from '../../app/state';
import type { ToolEvent } from '../../app/tools';
import { docRect, type Doc } from '../../core/model';
import { clipToCanvas, combine, feather, hasVisibleEdge, type CombineMode } from '../../core/selection';
import type { TileImage } from '../../core/tiles';
import { Btn } from '../../ui/kit';
import { antsState } from './ants';

/** Shared by every selection tool, like the four buttons at the left of the options bar. */
export const mode = persisted<CombineMode>('select.mode', 'new');
const MODES: [CombineMode, string, string][] = [
  ['new', 'New selection', '<rect x="5" y="5" width="14" height="14"/>'],
  ['add', 'Add to selection (Shift)', '<path fill="currentColor" d="M4 4h11v5h5v11H9v-5H4z"/>'],
  ['subtract', 'Subtract from selection (Alt)', '<path fill="currentColor" d="M4 4h11v5H9v6H4z"/><path stroke-dasharray="2 2" d="M15 9h5v11H9v-5"/>'],
  ['intersect', 'Intersect with selection (Shift+Alt)', '<path d="M4 4h11v11H4z"/><path d="M9 9h11v11H9z"/><path fill="currentColor" d="M9 9h6v6H9z"/>'],
];
export const ModeButtons = ({ only, value = mode }: { only?: CombineMode[]; value?: Signal<CombineMode> }) => (
  <span style={{ display: 'inline-flex', gap: 2 }}>
    {MODES.filter(([m]) => !only || only.includes(m)).map(([m, title, body]) => (
      <Btn key={m} title={title} active={value.value === m} onClick={() => { value.value = m; }} icon={`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75">${body}</svg>`} />
    ))}
  </span>
);

/** Shift/Alt pick the mode for one stroke, but only when there is a selection to combine with. */
export function modeFor(e: { shift: boolean; alt: boolean }, s: Session, base = mode): CombineMode {
  if (!s.committed.peek().selection) return base.peek();
  return e.shift && e.alt ? 'intersect' : e.shift ? 'add' : e.alt ? 'subtract' : base.peek();
}

/** Commit a selection, warning when it has no visible outline. */
export function setSelection(s: Session, sel: TileImage | null, label: string, coalesce?: string): void {
  const d = s.committed.peek(), next = clipToCanvas(sel, d.width, d.height);
  if (next === d.selection) { s.preview(null); return; }
  s.commit(label, { ...d, selection: next }, coalesce);
  if (next && !hasVisibleEdge(next)) notify('No pixels are more than 50% selected, so the outline is not shown.');
}
/** Feather a newly drawn shape and combine it with the current selection. */
export function applyShape(s: Session, shape: TileImage | null, how: CombineMode, soft: number, label: string): void {
  const d = s.committed.peek(), sh = shape && soft > 0 ? feather(shape, soft, d.width, d.height) : shape;
  const sel = sh ? combine(d.selection, sh, how) : how === 'new' || (how === 'intersect' && d.selection) ? null : d.selection;
  setSelection(s, sel, sel ? label : 'Deselect');
}
export const deselect = (s: Session): void => { if (s.committed.peek().selection) setSelection(s, null, 'Deselect'); };

// ---- dragging the outline itself ---------------------------------------------------------------

const insideSelection = (d: Doc, x: number, y: number) => !!d.selection && d.selection.at(Math.floor(x), Math.floor(y)) >= 128;
let outline: { s: Session; x: number; y: number; moved: boolean } | null = null;
/** Would pressing here pick up the outline? */
export const overOutline = (e: { x: number; y: number; shift: boolean; alt: boolean }, s: Session) => modeFor(e, s) === 'new' && insideSelection(s.committed.peek(), e.x, e.y);
export function outlineDown(e: ToolEvent, s: Session): boolean {
  if (!overOutline(e, s)) return false;
  outline = { s, x: e.x, y: e.y, moved: false };
  return true;
}
export function outlineMove(e: ToolEvent, s: Session): boolean {
  if (!outline) return false;
  let dx = e.x - outline.x, dy = e.y - outline.y;
  if (e.shift) { const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4, r = dx * Math.cos(a) + dy * Math.sin(a); dx = r * Math.cos(a); dy = r * Math.sin(a); }
  if (outline.moved || Math.hypot(dx, dy) * s.view.peek().zoom > 2) { outline.moved = true; antsState.dx = Math.round(dx); antsState.dy = Math.round(dy); }
  return true;
}
/** 'click' when the pointer never really moved, so the tool can treat it as a click. */
export function outlineUp(s: Session): 'moved' | 'click' | null {
  if (!outline) return null;
  const { moved } = outline, { dx, dy } = antsState, sel = s.committed.peek().selection;
  outlineCancel();
  if (moved && sel && (dx || dy)) setSelection(s, sel.translate(dx, dy), 'Move Selection');
  return moved ? 'moved' : 'click';
}
export function outlineCancel(): boolean { const on = !!outline; outline = null; antsState.dx = antsState.dy = 0; return on; }

/** Arrow keys move the outline a pixel at a time, Shift ten. */
export function nudge(e: KeyboardEvent, s: Session): boolean {
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key], sel = s.committed.peek().selection;
  if (!d || !sel || e.ctrlKey || e.metaKey || e.altKey) return false;
  const k = e.shiftKey ? 10 : 1;
  setSelection(s, sel.translate(d[0] * k, d[1] * k), 'Nudge Outline', 'nudge');
  return true;
}

// ---- cursors -----------------------------------------------------------------------------------

const cross = (extra: string) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" fill="none"><g stroke="#fff" stroke-width="3"><path d="M11 2v18M2 11h18"/>${extra}</g><g stroke="#000"><path d="M11 2v18M2 11h18"/>${extra}</g></svg>`)}") 11 11, crosshair`;
const CURSORS: Record<CombineMode, string> = { new: 'crosshair', add: cross('<path d="M20 25h8M24 21v8"/>'), subtract: cross('<path d="M20 25h8"/>'), intersect: cross('<path d="M21 22l6 6M27 22l-6 6"/>') };
const MOVE_OUTLINE = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26"><path d="M3 2l12 12H9l-6 5z" fill="#fff" stroke="#000"/><path d="M15.5 17.5h7v6h-7z" fill="#fff" stroke="#000" stroke-dasharray="2 1"/></svg>')}") 3 2, default`;
let at: { x: number; y: number; shift: boolean; alt: boolean } | null = null;
export const noteHover = (e: ToolEvent) => { at = e; };
export const selectCursor = (s: Session) => (at && overOutline(at, s) ? MOVE_OUTLINE : CURSORS[at ? modeFor(at, s) : mode.value]);

export const canvasOf = (s: Session) => docRect(s.committed.peek());
/** Small readout next to the pointer. */
export function label(g: CanvasRenderingContext2D, x: number, y: number, lines: string[]): void {
  g.font = '11px "Segoe UI",system-ui,sans-serif';
  const w = Math.max(...lines.map(l => g.measureText(l).width)) + 12, h = lines.length * 14 + 6;
  g.fillStyle = 'rgba(20,20,20,.85)'; g.fillRect(x + 16, y + 16, w, h);
  g.fillStyle = '#eee'; lines.forEach((l, i) => g.fillText(l, x + 22, y + 30 + i * 14));
}

/** Key releases don't reach tools, so watch them here for tools that react to a modifier mid-drag. */
const releases = new Set<(e: KeyboardEvent) => void>();
addEventListener('keyup', e => releases.forEach(f => f(e)), true);
export const onKeyUp = (f: (e: KeyboardEvent) => void) => { releases.add(f); };
