import { effect, signal, untracked } from '@preact/signals';
import type { Justification, LayerTextData, ParagraphStyle, TextStyle } from 'ag-psd';
import { chord, commandFor, run } from '../../app/commands';
import { dialogs } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { fg, notify, persisted, session } from '../../app/state';
import { modal, redrawOverlay, type Modal } from '../../app/tools';
import { xform } from '../../app/view';
import { activeLayer, activeLayers, findLayer, insertAbove, layerBase, updateLayer, type Doc, type TextLayer } from '../../core/model';
import { caretAt, commonStyle, fontFace, fontInstalled, lineEnds, moveLine, paraAt, paraRange, renderText, replaceText, styleAt, styleRange, textScale, textToDoc } from '../../core/vector';
import { TileImage } from '../../core/tiles';

/**
 * Editing text in place. The browser edits a hidden textarea (typing, IME, clipboard, word jumps); we copy
 * its value and selection into the layer's text and draw everything the user sees ourselves.
 */
export interface Editing {
  s: Session;
  layer: TextLayer;
  isNew: boolean;
  /** The text as it was, to tell whether anything changed. */
  before: LayerTextData;
  text: LayerTextData;
  /** Fixed end and moving end of the selection. */
  anchor: number; focus: number;
  /** Style picked at a bare caret, for what is typed next. */
  typing: TextStyle | null;
  /** Committed document this edit sits on. */
  base: Doc;
}
export const editing = signal<Editing | null>(null);
export const rangeOf = (e: Editing): [number, number] => [Math.min(e.anchor, e.focus), Math.max(e.anchor, e.focus)];

/** What new text looks like; colour comes from the foreground. */
export const defaults = persisted('type', { style: { font: { name: 'ArialMT' }, fontSize: 48, autoLeading: true, tracking: 0, horizontalScale: 1, verticalScale: 1, baselineShift: 0 } as TextStyle, justification: 'left' as Justification, antiAlias: 'smooth' as NonNullable<LayerTextData['antiAlias']> });
/** Bumped when the list of fonts changes. */
export const fontsTick = signal(0);

export const newText = (transform: number[], box?: number[]): LayerTextData => ({
  text: '', transform, orientation: 'horizontal', antiAlias: defaults.peek().antiAlias, shapeType: box ? 'box' : 'point', ...(box ? { boxBounds: box } : { pointBase: [0, 0] }),
  style: { ...defaults.peek().style, fillColor: fg.peek() }, paragraphStyle: { justification: defaults.peek().justification },
});
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
/** A text layer with new text: pixels follow, and so does the name unless the user chose one. */
export function withText(l: TextLayer, text: LayerTextData): TextLayer {
  const auto = !l.name || flat(l.text.text).startsWith(l.name.trim());
  return { ...l, text, image: renderText(text), name: (auto && flat(text.text).slice(0, 60).trim()) || l.name };
}
export function missingFont(l: TextLayer): void {
  const names = [l.text.style, ...(l.text.styleRuns ?? []).map(r => r.style)].flatMap(s => (s?.font ? [fontFace(s.font.name).family] : []));
  const gone = [...new Set(names)].filter(f => !fontInstalled(f));
  if (gone.length) notify(`${gone.map(f => `"${f}"`).join(', ')} ${gone.length > 1 ? "aren't" : "isn't"} installed here, so this text is drawn with Arial instead.`);
  else if (l.text.warp?.style && l.text.warp.style !== 'none') notify('This text is warped in the file. Editing it here draws it without the warp.');
}

// ---- session ----------------------------------------------------------------------------------

let area: HTMLTextAreaElement | null = null, blink = 0, frame = 0;
export let caretOn = true;
interface Snap { text: LayerTextData; anchor: number; focus: number }
let undo: Snap[] = [], redo: Snap[] = [], group = '', groupAt = 0, goal: number | undefined;

const docWith = (e: Editing, base: Doc, layer = withText(e.layer, e.text)): Doc | null =>
  e.isNew ? insertAbove(base, activeLayer(base)?.id ?? null, [layer]) : findLayer(base, layer.id) ? updateLayer(base, layer.id, () => layer) : null;
function show(): void {
  cancelAnimationFrame(frame); frame = 0;
  const e = editing.peek();
  if (e) e.s.preview(docWith(e, e.base));
}
/** Update the edit; new text is rendered once per frame. */
function set(p: Partial<Editing>): void {
  const e = editing.peek();
  if (!e) return;
  editing.value = { ...e, ...p };
  if (p.text && p.text !== e.text) frame ||= requestAnimationFrame(show);
  caretOn = true;
  placeArea(); redrawOverlay();
}
/** Change the text as an undoable step. Steps with the same name in quick succession merge. */
function edit(text: LayerTextData, anchor: number, focus: number, step: string, typing: TextStyle | null = null): void {
  const e = editing.peek()!, now = performance.now();
  if (step !== group || now - groupAt > 1500) { undo.push({ text: e.text, anchor: e.anchor, focus: e.focus }); redo = []; }
  group = step; groupAt = now; goal = undefined;
  set({ text, anchor, focus, typing });
}
function timeTravel(from: Snap[], to: Snap[]): void {
  const e = editing.peek(), s = from.pop();
  if (!e || !s) return;
  to.push({ text: e.text, anchor: e.anchor, focus: e.focus });
  group = '';
  set({ ...s, typing: null }); push();
}

export function beginText(s: Session, layer: TextLayer, isNew: boolean): void {
  modal.peek()?.commit();
  if (!isNew) {
    if (layer.lockPixels) { notify(`"${layer.name}" is locked.`); return; }
    if (!layer.visible) { notify(`"${layer.name}" is hidden.`); return; }
    if (s.committed.peek().active.length !== 1 || activeLayer(s.committed.peek())?.id !== layer.id) s.setActive([layer.id]);
    missingFont(layer);
  }
  undo = []; redo = []; group = ''; goal = undefined;
  const n = layer.text.text.length;
  editing.value = { s, layer, isNew, before: layer.text, text: layer.text, anchor: n, focus: n, typing: null, base: s.committed.peek() };
  makeArea(); push(); show();
  blink = setInterval(() => { caretOn = !caretOn; redrawOverlay(); }, 530) as unknown as number;
  modal.value = textModal;
}
export function newTextLayer(s: Session, text: LayerTextData): void {
  beginText(s, { ...layerBase(''), kind: 'text', image: TileImage.empty(4), text }, true);
}
/** Finish, keeping what was typed. */
export function commitText(): void {
  const e = editing.peek();
  if (!e) return;
  cancelAnimationFrame(frame); frame = 0; clearInterval(blink);
  editing.value = null;
  if (modal.peek() === textModal) modal.value = null;
  area?.remove(); area = null;
  const now = e.s.committed.peek(), changed = e.text !== e.before && (e.isNew ? !!e.text.text.trim() : JSON.stringify(e.text) !== JSON.stringify(e.before));
  let next = changed ? docWith(e, now) : null;
  // Someone clicked another layer meanwhile: that choice stands.
  if (next && now.active !== e.base.active) next = { ...next, active: now.active };
  if (next) { if (e.isNew) e.s.editMask.value = false; e.s.commit(e.isNew ? 'Type Tool' : 'Edit Type Layer', next); } else e.s.preview(null);
  redrawOverlay();
}
/** Drop the changes by undoing them, so that redo can bring them back. */
function discard(): void {
  const s = editing.peek()?.s, was = s?.committed.peek();
  commitText();
  if (s && s.committed.peek() !== was) s.undo();
}
const textModal: Modal = { name: 'Type', commit: commitText, cancel: discard, undo: () => timeTravel(undo, redo), autoCommit: true };
// Another document came up, or this one changed underneath: keep what was typed and step out.
effect(() => {
  const e = editing.value;
  if (e && (session.value !== e.s || e.s.committed.value !== e.base)) untracked(commitText);
});

// ---- keyboard ---------------------------------------------------------------------------------

function makeArea(): void {
  area = document.createElement('textarea');
  area.className = 'v-type'; area.spellcheck = false; area.setAttribute('aria-label', 'Text layer'); area.autocomplete = 'off'; area.wrap = 'off';
  area.addEventListener('input', e => typed((e as InputEvent).inputType));
  area.addEventListener('keydown', keys);
  area.addEventListener('beforeinput', e => { if (e.inputType.startsWith('history')) { e.preventDefault(); if (e.inputType === 'historyUndo') timeTravel(undo, redo); else timeTravel(redo, undo); } });
  document.body.append(area);
  area.focus({ preventScroll: true });
}
document.addEventListener('selectionchange', () => pull());
// Buttons in the options bar take the keyboard for a moment; give it back unless a field or dialog has it.
document.addEventListener('focusout', () => { if (area) setTimeout(refocus, 0); });
export function refocus(): void { if (area && !dialogs.peek().length && document.hasFocus() && (document.activeElement === document.body || !document.activeElement)) area.focus({ preventScroll: true }); }

/** Our state to the textarea. */
function push(): void {
  const e = editing.peek();
  if (!e || !area) return;
  if (area.value !== e.text.text) area.value = e.text.text;
  const [a, b] = rangeOf(e);
  area.setSelectionRange(a, b, e.focus < e.anchor ? 'backward' : 'forward');
}
/** The textarea's selection to our state. */
function pull(): void {
  const e = editing.peek();
  if (!e || !area || document.activeElement !== area || area.value !== e.text.text) return;
  const a = area.selectionStart, b = area.selectionEnd, back = area.selectionDirection === 'backward', anchor = back ? b : a, focus = back ? a : b;
  if (anchor === e.anchor && focus === e.focus) return;
  group = ''; goal = undefined;
  set({ anchor, focus, typing: null });
}
/** Work out what the browser changed. The old selection settles which of several equal letters was meant. */
function typed(kind: string): void {
  const e = editing.peek();
  if (!e || !area) return;
  const old = e.text.text, now = area.value, max = Math.min(old.length, now.length, rangeOf(e)[0]);
  let a = 0;
  while (a < max && old[a] === now[a]) a++;
  let z = 0;
  while (z < Math.min(old.length, now.length) - a && old[old.length - 1 - z] === now[now.length - 1 - z]) z++;
  const str = now.slice(a, now.length - z), at = area.selectionStart, style = e.typing ?? undefined;
  edit(replaceText(e.text, a, old.length - z, str, str ? style : undefined), at, at, kind.startsWith('insert') && str !== '\n' && str !== ' ' ? 'type' : kind.startsWith('delete') ? 'delete' : `${kind}${groupAt}`, str ? null : e.typing);
}
export function select(anchor: number, focus: number): void { group = ''; set({ anchor, focus, typing: null }); push(); }

function keys(k: KeyboardEvent): void {
  // selectionchange comes late; fast typists press the next key first.
  pull();
  const e = editing.peek();
  if (!e) return;
  k.stopPropagation();
  if (k.isComposing) return;
  const ch = chord(k), done = () => k.preventDefault(), [a, b] = rangeOf(e), size = commonStyle(e.text, a, b);
  if (ch === 'Esc' || ch === 'Ctrl+Enter' || k.code === 'NumpadEnter') { done(); commitText(); return; }
  if (ch === 'Ctrl+Z') { done(); timeTravel(undo, redo); return; }
  if (ch === 'Ctrl+Shift+Z' || ch === 'Ctrl+Y') { done(); timeTravel(redo, undo); return; }
  if (k.key === 'Tab') { done(); return; }
  if (/^(Shift\+)?Arrow(Up|Down)$/.test(ch)) {
    done();
    const m = moveLine(e.text, !k.shiftKey && a !== b ? (k.key === 'ArrowUp' ? a : b) : e.focus, k.key === 'ArrowUp' ? -1 : 1, goal);
    select(k.shiftKey ? e.anchor : m.index, m.index); goal = m.goal; return;
  }
  if (/^(Shift\+)?(Home|End)$/.test(ch)) { done(); const i = lineEnds(e.text, e.focus)[k.key === 'Home' ? 0 : 1]; select(k.shiftKey ? e.anchor : i, i); return; }
  const step = STYLE_KEYS[ch];
  if (step) { done(); step(size); return; }
  // Commands (save, zoom, transform...) work from here; run() commits the text first where needed. Editing keys stay with the textarea.
  if ((k.ctrlKey || k.altKey || /^F\d/.test(k.key)) && !/^Ctrl\+(Shift\+)?([ACVX]|Backspace|Delete|Home|End|Arrow\w+)$/.test(ch)) {
    const id = commandFor(ch);
    if (id) { done(); void run(id); } else if (k.ctrlKey && k.key.length === 1 && !k.altKey) done();
  }
}
const by = (key: 'fontSize' | 'tracking' | 'baselineShift', d: number, min = -Infinity) => () => applyStyle(s => ({ ...s, [key]: Math.max(min, Math.round(((s[key] ?? 0) + d) * 100) / 100) }), key);
const flip = (key: 'fauxBold' | 'fauxItalic' | 'underline' | 'strikethrough') => (s: TextStyle) => applyStyle({ [key]: !s[key] }, key);
const leading = (d: number) => () => applyStyle(s => ({ ...s, autoLeading: false, leading: Math.max(0.01, (s.autoLeading === false && s.leading ? s.leading : (s.fontSize ?? 12) * 1.2) + d) }), 'leading');
const STYLE_KEYS: Record<string, (s: TextStyle) => void> = {
  'Ctrl+Shift+.': by('fontSize', 2, 0.1), 'Ctrl+Shift+,': by('fontSize', -2, 0.1), 'Ctrl+Alt+Shift+.': by('fontSize', 10, 0.1), 'Ctrl+Alt+Shift+,': by('fontSize', -10, 0.1),
  'Alt+ArrowRight': by('tracking', 20), 'Alt+ArrowLeft': by('tracking', -20), 'Alt+ArrowUp': leading(-2), 'Alt+ArrowDown': leading(2),
  'Alt+Shift+ArrowUp': by('baselineShift', 2), 'Alt+Shift+ArrowDown': by('baselineShift', -2),
  'Ctrl+Shift+B': flip('fauxBold'), 'Ctrl+Shift+I': flip('fauxItalic'), 'Ctrl+Shift+U': flip('underline'), 'Ctrl+Shift+/': flip('strikethrough'),
  'Ctrl+Shift+K': s => applyStyle({ fontCaps: s.fontCaps === 2 ? 0 : 2 }, 'caps'), 'Ctrl+Shift+H': s => applyStyle({ fontCaps: s.fontCaps === 1 ? 0 : 1 }, 'caps'),
  'Ctrl+Shift+L': () => applyPara({ justification: 'left' }), 'Ctrl+Shift+C': () => applyPara({ justification: 'center' }), 'Ctrl+Shift+R': () => applyPara({ justification: 'right' }),
  'Alt+Backspace': () => applyStyle({ fillColor: fg.peek() }, 'color'), 'Alt+Delete': () => applyStyle({ fillColor: fg.peek() }, 'color'),
};
/** Keys that land on the page instead of the textarea (right after using a button). */
export function strayKey(e: KeyboardEvent): boolean {
  if (!area || e.target === area) return false;
  area.focus({ preventScroll: true });
  if (e.key.length === 1 && !e.ctrlKey && !e.altKey) { document.execCommand('insertText', false, e.key); return true; }
  keys(e);
  return true;
}
/** Keep the textarea at the caret so the IME window opens there. */
function placeArea(): void {
  const e = editing.peek(), el = document.querySelector('.stage');
  if (!e || !area || !el) return;
  const q = textToDoc(e.text, caretAt(e.text, e.focus)[1]), p = xform(e.s.view.peek()).toScreen(q.x, q.y), b = el.getBoundingClientRect();
  area.style.left = `${Math.max(b.left, Math.min(b.right - 2, b.left + p.x))}px`; area.style.top = `${Math.max(b.top, Math.min(b.bottom - 20, b.top + p.y - 16))}px`;
}

// ---- styling ----------------------------------------------------------------------------------

export interface TextTarget { text: LayerTextData; style: TextStyle; para: ParagraphStyle; /** Text units to document pixels, for showing sizes. */ scale: number; layerId: number }
/** What the type controls describe: the selected letters, or the whole active text layer. Null = settings for new text. */
export function textTarget(layerId?: number): TextTarget | null {
  const e = editing.value;
  if (e && (layerId == null || layerId === e.layer.id)) {
    const [a, b] = rangeOf(e);
    return { text: e.text, style: a === b && e.typing ? e.typing : a === b ? styleAt(e.text, Math.max(0, a - 1)) : commonStyle(e.text, a, b), para: paraAt(e.text, a), scale: textScale(e.text), layerId: e.layer.id };
  }
  const d = session.value?.doc.value, l = d && (layerId == null ? activeLayer(d) : findLayer(d, layerId));
  return l?.kind === 'text' ? { text: l.text, style: commonStyle(l.text, 0, l.text.text.length), para: paraAt(l.text, 0), scale: textScale(l.text), layerId: l.id } : null;
}
type StylePatch = Partial<TextStyle> | ((s: TextStyle) => TextStyle);
const patched = (s: TextStyle, p: StylePatch) => (typeof p === 'function' ? p(s) : { ...s, ...p });
/** Restyle whole text layers. `live` previews; the next call without it makes the undo step. */
function restyle(f: (t: LayerTextData) => LayerTextData, live: boolean, layerId: number | undefined, label: string): void {
  const s = session.peek();
  if (!s) return;
  const d = s.committed.peek(), list = layerId == null ? activeLayers(d) : [findLayer(d, layerId)].filter(l => !!l);
  let next = d;
  for (const l of list) if (l.kind === 'text') {
    if (l.lockPixels) { if (!live) notify(`"${l.name}" is locked.`); continue; }
    const text = f(l.text);
    if (JSON.stringify(text) === JSON.stringify(l.text)) continue;
    next = updateLayer<TextLayer>(next, l.id, withText(l, text));
    if (!live) missingFont(l);
  }
  if (live) s.preview(next); else if (next !== d) s.commit(label, next); else if (s.previewing) s.preview(null);
}
export function applyStyle(p: StylePatch, step: string, live = false, layerId?: number): void {
  const e = editing.peek();
  if (!live) {
    // New text isn't scaled, so remember sizes as they look on the canvas.
    const old = defaults.peek().style, { fillColor: _c, ...keep } = patched(old, p), k = textTarget(layerId)?.scale ?? 1;
    for (const f of ['fontSize', 'leading', 'baselineShift'] as const) if (keep[f] != null && keep[f] !== old[f]) keep[f] = Math.round(keep[f] * k * 100) / 100;
    defaults.value = { ...defaults.peek(), style: keep };
  }
  if (!e || (layerId != null && layerId !== e.layer.id)) { restyle(t => styleRange(t, 0, t.text.length, p), live, layerId, step === 'color' ? 'Change Text Color' : 'Set Character Style'); return; }
  const [a, b] = rangeOf(e);
  if (a < b || !e.text.text) edit(styleRange(e.text, a, b, p), e.anchor, e.focus, `style ${step}`);
  else set({ typing: patched(e.typing ?? styleAt(e.text, Math.max(0, a - 1)), p) });
}
export function applyPara(p: Partial<ParagraphStyle>, live = false, layerId?: number): void {
  const e = editing.peek();
  if (p.justification) defaults.value = { ...defaults.peek(), justification: p.justification };
  if (!e || (layerId != null && layerId !== e.layer.id)) restyle(t => paraRange(t, 0, t.text.length, p), live, layerId, 'Set Paragraph Style');
  else edit(paraRange(e.text, ...rangeOf(e), p), e.anchor, e.focus, 'para', e.typing);
}
/** Settings of the whole text object: antialiasing, box, position. */
export function applyText(p: Partial<LayerTextData>, step: string, layerId?: number): void {
  const e = editing.peek();
  if (p.antiAlias) defaults.value = { ...defaults.peek(), antiAlias: p.antiAlias };
  if (!e || (layerId != null && layerId !== e.layer.id)) restyle(t => ({ ...t, ...p }), false, layerId, 'Set Text Style');
  else edit({ ...e.text, ...p }, e.anchor, e.focus, step, e.typing);
}
