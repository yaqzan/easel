import { effect, untracked } from '@preact/signals';
import { implement } from '../../app/commands';
import type { Session } from '../../app/session';
import { notify, session, withBusy } from '../../app/state';
import { activeLayers, findLayer, hasPixels, type Doc } from '../../core/model';
import { compositeLayers } from '../../core/composite';
import { all, border, colorRange, combine, contract, expand, feather, fromAlpha, fromMask, growSimilar, inverse, smooth, type CombineMode } from '../../core/selection';
import { TileImage } from '../../core/tiles';
import { clear, copy, copyMerged, cutPixels, paste, pasteCommand } from './clipboard';
import { deselect, setSelection } from './common';
import { askAmount, askColorRange, type Amount } from './dialogs';
import { sampleSource, visibleSource } from './sample';
import { wandOpts } from './wand';

const has = (s: Session) => !!s.doc.value.selection;

implement('select.all', s => { const d = s.committed.peek(); setSelection(s, all(d.width, d.height), 'Select Canvas'); });
implement('select.none', { enabled: has, run: deselect });
implement('select.again', { enabled: s => !has(s) && !!s.lastSelection, run: s => setSelection(s, s.lastSelection, 'Reselect') });
implement('select.inverse', { enabled: has, run(s) {
  const d = s.committed.peek(), sel = inverse(d.selection, d.width, d.height);
  if (!sel) notify('Everything was selected, so nothing is left.');
  setSelection(s, sel, 'Inverse');
} });

/** The Modify submenu: ask for an amount, then run. */
function modify(id: 'select.feather' | 'select.expand' | 'select.contract' | 'select.border' | 'select.smooth', label: string, title: string, field: string, initial: number, o: Parameters<typeof askAmount>[3], fn: (d: Doc, sel: TileImage, a: Amount) => TileImage | null): void {
  implement(id, { enabled: has, async run(s) {
    const a = await askAmount(title, field, initial, o), d = s.committed.peek();
    if (!a || !d.selection) return;
    const next = await withBusy(label, () => fn(d, d.selection!, a));
    if (!next) notify('No pixels are left in the selection.');
    setSelection(s, next, label);
  } });
}
modify('select.feather', 'Feather', 'Feather Selection', 'Feather Radius', 5, { min: 0.1, max: 1000, step: 0.1, bounds: true }, (d, s, a) => feather(s, a.value, d.width, d.height, a.atBounds));
modify('select.expand', 'Expand', 'Expand Selection', 'Expand By', 5, { max: 500 }, (d, s, a) => expand(s, a.value, d.width, d.height));
modify('select.contract', 'Contract', 'Contract Selection', 'Contract By', 5, { max: 500, bounds: true }, (d, s, a) => contract(s, a.value, d.width, d.height, a.atBounds));
modify('select.border', 'Border', 'Border Selection', 'Width', 5, { max: 200 }, (d, s, a) => border(s, a.value, d.width, d.height));
modify('select.smooth', 'Smooth', 'Smooth Selection', 'Sample Radius', 5, { max: 100, bounds: true }, (d, s, a) => smooth(s, a.value, d.width, d.height, a.atBounds));

for (const [id, label, near] of [['select.grow', 'Grow', true], ['select.similar', 'Similar', false]] as const) implement(id, { enabled: has, async run(s) {
  const d = s.committed.peek(), o = wandOpts.peek(), src = sampleSource(s, o.all);
  if (typeof src === 'string') { notify(src); return; }
  setSelection(s, await withBusy(label, () => growSimilar(d.selection!, d.width, d.height, src, o.tolerance, near, o.antialias)), label);
} });

implement('select.colorRange', async s => {
  // Reading the whole picture takes a moment on big files; the dialog itself opens inside.
  const open = await withBusy('Reading colors', () => { const p = askColorRange(s); return () => p; }), r = await open(), d = s.committed.peek();
  if (!r) return;
  const sel = await withBusy('Color Range', () => colorRange(d.width, d.height, visibleSource(d), r.plus, r.minus, r.fuzziness, r.invert, d.selection));
  if (!sel) notify('No pixels match that color range.');
  else setSelection(s, sel, 'Color Range');
});

/** Ctrl+click on a layer thumbnail: its transparency becomes the selection. Groups use how they look. */
export function loadSelectionFromLayer(s: Session, layerId: number, mode: CombineMode = 'new'): void {
  const d = s.committed.peek(), l = findLayer(d, layerId);
  if (l) load(s, alphaOf(d, [l]), mode, `"${l.name}" has no transparency to load.`);
}
/** Ctrl+click on a mask thumbnail. */
export function loadSelectionFromMask(s: Session, layerId: number, mode: CombineMode = 'new'): void {
  const d = s.committed.peek(), m = findLayer(d, layerId)?.mask;
  if (m) load(s, fromMask(m.image, d.width, d.height), mode, 'This mask hides everything, so there is nothing to select.');
}
function alphaOf(d: Doc, layers: ReturnType<typeof activeLayers>): TileImage | null {
  let out: TileImage | null = null;
  for (const l of layers) {
    const r = { x: 0, y: 0, w: d.width, h: d.height };
    const a = l.kind === 'adjustment' ? null : hasPixels(l) ? fromAlpha(l.image, d.width, d.height) : fromAlpha(TileImage.from(4, r, compositeLayers([{ ...l, visible: true }], r)), d.width, d.height);
    if (a) out = combine(out, a, 'add');
  }
  return out;
}
function load(s: Session, shape: TileImage | null, mode: CombineMode, empty: string): void {
  if (!shape) { notify(empty); return; }
  setSelection(s, combine(s.committed.peek().selection, shape, mode), 'Load Selection');
}
implement('select.fromLayer', s => {
  const d = s.committed.peek(), ls = activeLayers(d);
  if (!ls.length) { notify('Select a layer first.'); return; }
  load(s, alphaOf(d, ls), 'new', 'The selected layers have no pixels on the canvas.');
});

// ---- quick mask --------------------------------------------------------------------------------

implement('select.quickMask', { checked: () => session.value?.quickMask.value ?? false, run: s => { s.quickMask.value = !s.quickMask.peek(); } });
/**
 * In quick mask, "nothing selected" has to mean "nothing masked", or painting would have no image to
 * work on: stand in an everything-selected one, and take it away again afterwards. An effect, so it
 * also holds after undo, Deselect or switching documents.
 */
const standIns = new WeakSet<TileImage>();
effect(() => {
  const s = session.value;
  if (!s) return;
  const on = s.quickMask.value, d = s.committed.value, sel = d.selection;
  untracked(() => {
    if (on && !sel) { const f = all(d.width, d.height); standIns.add(f); s.amend({ ...d, selection: f }); }
    else if (!on && sel && (standIns.has(sel) || !sel.tiles.size)) s.amend({ ...d, selection: null });
  });
});

// ---- clipboard ---------------------------------------------------------------------------------

implement('edit.cut', cutPixels);
implement('edit.copy', s => { copy(s); });
implement('edit.copyMerged', copyMerged);
implement('edit.paste', pasteCommand);
implement('edit.pasteInPlace', s => paste(s, true));
implement('edit.clear', s => clear(s));
