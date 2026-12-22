import { batch } from '@preact/signals';
import { chord, commandFor, run, viewOnly } from '../app/commands';
import { dialogs } from '../app/dialogs';
import { notice, screenMode, session } from '../app/state';
import { borrowed, currentTool, getTool, modal, ready, redrawOverlay, selectTool, slotTool, toolId, toolSlots, toolsIn } from '../app/tools';
import { BLEND_KEYS, cycleBlend, dialDigit, setBlend } from '../features/layers/act';
import { isBrushTool, setBrush } from '../features/paint/settings';
import { cancelDrag, dragging } from './Stage';

/** Outside dialogs a dropdown gives the keyboard back: letters pick tools, not options. (Chromium keeps the keys of an open list to itself.) */
const isDropdown = (t: EventTarget | null) => t instanceof HTMLSelectElement && !t.closest('[role=dialog]');
const isText = (t: EventTarget | null) => t instanceof HTMLElement && !isDropdown(t) && (t.isContentEditable || (t.matches('input,textarea,select') && !t.matches('input[type=range],input[type=checkbox],input[type=radio],input[type=color]')));
/** Tools that turn into the eyedropper while Alt is held; tool groups that don't turn into Move while Ctrl is held. */
const ALT_PICKS = new Set(['brush', 'pencil', 'gradient', 'bucket']);
const CTRL_KEEPS = new Set(['move', 'hand', 'rotate', 'zoom', 'crop', 'pen', 'pathselect', 'shape', 'type']);
/** Tools whose digits and Shift+= belong to a brush, not to the active layer. */
const PAINTS = new Set(['heal', 'brush', 'stamp', 'historybrush', 'eraser', 'gradient', 'blur', 'dodge']);
/** Tools with a blend mode of their own, which Shift+Alt+letter sets. */
const BLENDING = new Set(['brush', 'pencil', 'clone', 'history-brush']);

/** Shortcuts the browser would act on (save page, print, find, menus, reload...). Editing keys stay with text fields. */
function browserOwns(e: KeyboardEvent, text: boolean): boolean {
  const ch = chord(e);
  if (/^F\d+$/.test(e.code)) return ch !== 'Ctrl+F5';
  if (text && /^Ctrl\+(Shift\+)?[ACVXYZ]$/.test(ch)) return false;
  if (/^Ctrl\+(Alt\+)?(Shift\+)?([A-Z0-9]|[-=[\];',./\\`])$/.test(ch)) return ch !== 'Ctrl+Shift+R';
  // AltGr types characters as Ctrl+Alt; plain Alt+letter opens browser menus and Alt+arrows go back.
  return /^Alt\+(Shift\+)?([A-Z]|Arrow(Left|Right)|Home)$/.test(ch);
}

/** Tab goes from value to value in a panel or the options bar, skipping buttons. */
function nextField(from: HTMLElement, step: 1 | -1): void {
  const all = [...(from.closest('.panel,.optionsbar') ?? document).querySelectorAll<HTMLInputElement>('input,textarea')].filter(x => isText(x) && !x.disabled && x.offsetParent);
  const to = all[(all.indexOf(from as HTMLInputElement) + step + all.length) % all.length];
  if (to && to !== from) to.focus(); else from.blur();
}

export function installHotkeys(): void {
  let space = false;
  const borrow = (e?: KeyboardEvent) => {
    const c = !!e && (e.ctrlKey || e.metaKey), a = !!e?.altKey;
    let t: string | null = null;
    if (dragging()) return;
    if (dialogs.peek().length && !space) { if (borrowed.peek()) borrowed.value = null; return; }
    if (space) t = c || a ? 'zoom' : 'hand';
    else if (!modal.peek()) { if (a && !c && ALT_PICKS.has(toolId.peek())) t = 'eyedropper'; else if (c && !CTRL_KEEPS.has(getTool(toolId.peek())?.group ?? '')) t = 'move'; }
    if (t !== borrowed.peek()) { borrowed.value = t; redrawOverlay(); }
  };
  addEventListener('keydown', e => {
    if (e.defaultPrevented) return;
    const text = isText(e.target), inDialog = dialogs.peek().length > 0;
    if (e.key === 'Alt' || browserOwns(e, text)) e.preventDefault();
    if (isDropdown(e.target)) { e.preventDefault(); (e.target as HTMLElement).blur(); }
    // A dialog's first field has the keyboard from the start, but nobody types these into it.
    if (inDialog && (e.ctrlKey || e.metaKey)) {
      if (e.code === 'Space') { e.preventDefault(); space = true; borrow(e); return; }
      const id = commandFor(chord(e));
      if (id && viewOnly(id)) { e.preventDefault(); void run(id); return; }
    }
    if (text && !inDialog && e.key === 'Tab') { e.preventDefault(); nextField(e.target as HTMLElement, e.shiftKey ? -1 : 1); return; }
    if (text) { if (e.key === 'Escape' && !inDialog) (e.target as HTMLElement).blur(); return; }
    const s = session.peek(), m = modal.peek(), ch = chord(e);
    if (e.code === 'Space' && !(e.target as Element | null)?.closest?.('[role=dialog] :is(button,input)')) {
      e.preventDefault();
      if (s && !inDialog && currentTool()?.key?.(e, s)) { redrawOverlay(); return; }
      space = true; borrow(e); return;
    }
    if (inDialog) return;
    if (e.key === 'Tab') e.preventDefault();
    if (s && currentTool()?.key?.(e, s)) { e.preventDefault(); redrawOverlay(); return; }
    // Half a brush stroke is no time for a command.
    if (dragging()) { e.preventDefault(); if (ch === 'Esc') cancelDrag(); return; }
    if (m && ch === 'Enter') { e.preventDefault(); m.commit(); return; }
    if (m && ch === 'Esc') { e.preventDefault(); m.cancel(); return; }
    if (m?.undo && ch === 'Ctrl+Z') { e.preventDefault(); m.undo(); return; }
    if (ch === 'Esc' && screenMode.peek() === 2) { screenMode.value = 0; notice.value = null; return; }
    const id = commandFor(ch);
    if (id) { e.preventDefault(); if (!e.repeat || /undo|redo|zoom|forward|backward|select(Above|Below)/i.test(id)) void run(id); return; }
    const slot = /^(Shift\+)?[A-Z]$/.test(ch) ? toolSlots.find(x => x.key && x.key === ch.at(-1)) : undefined;
    if (slot) {
      const list = toolsIn(slot.group), cur = slotTool.peek()[slot.group] ?? list[0]?.id;
      if (!list.length) return;
      e.preventDefault();
      batch(() => {
        if (!ready()) return;
        const inSlot = list.some(t => t.id === toolId.peek());
        selectTool(ch.startsWith('Shift') && inSlot ? list[(list.findIndex(t => t.id === toolId.peek()) + 1) % list.length].id : cur);
      });
      return;
    }
    const mode = /^Alt\+Shift\+[A-Z]$/.test(ch) && BLEND_KEYS[ch.at(-1)!], brush = toolId.peek();
    if (s && !m && mode) {
      e.preventDefault();
      if (isBrushTool(brush) && BLENDING.has(brush)) setBrush(brush, { mode }); else setBlend(s, mode);
      return;
    }
    if (s && !m && !PAINTS.has(getTool(toolId.peek())?.group ?? '')) {
      const d = /^(Shift\+)?(\d)$/.exec(ch);
      if (d && dialDigit(+d[2], !!d[1])) { e.preventDefault(); return; }
      if (ch === 'Shift+=' || ch === 'Shift+-') { e.preventDefault(); cycleBlend(ch === 'Shift+=' ? 1 : -1); return; }
    }
    borrow(e);
  });
  addEventListener('keyup', e => {
    if (e.code === 'Space') space = false;
    if (e.key === 'Alt' || e.key === 'F10') e.preventDefault();
    if (['Control', 'Meta', 'Alt', ' '].includes(e.key)) borrow(e);
    redrawOverlay();
  });
  // Modifiers can change while the window isn't looking, or while a drag holds the tool.
  addEventListener('blur', () => { space = false; borrowed.value = null; });
  addEventListener('pointerup', e => { if (borrowed.peek() && !e.ctrlKey && !e.altKey && !e.metaKey && !space) setTimeout(() => borrow(), 0); });

  // Buttons and sliders never keep the keyboard: after using one, keys go to the canvas again.
  const free = (el: Element | null) => el instanceof HTMLElement && !isText(el) && !el.closest('[role=dialog]');
  // A typed value belongs to what it was typed for, so it is committed before the press can select something else.
  addEventListener('pointerdown', e => {
    // Embedded in another page, the canvas doesn't take the keyboard by itself: its presses are handled, not passed on.
    if (!document.hasFocus()) window.focus();
    if (isText(document.activeElement) && !(e.target as Element).closest('[role=dialog],input,select,textarea,[contenteditable]')) (document.activeElement as HTMLElement).blur();
  }, true);
  addEventListener('mousedown', e => {
    const t = e.target as Element;
    if (t.closest('[role=dialog],input,select,textarea,[contenteditable]')) return;
    e.preventDefault();
  }, true);
  addEventListener('change', e => { if (free(e.target as Element)) (e.target as HTMLElement).blur(); });
  addEventListener('contextmenu', e => { if (!isText(e.target)) e.preventDefault(); });
}
