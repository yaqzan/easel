import { batch } from '@preact/signals';
import { chord, commandFor, run } from '../app/commands';
import { dialogs } from '../app/dialogs';
import { notice, screenMode, session } from '../app/state';
import { borrowed, currentTool, getTool, modal, redrawOverlay, selectTool, slotTool, toolId, toolSlots, toolsIn } from '../app/tools';
import { cycleBlend, dialDigit } from '../features/layers/act';
import { cancelDrag, dragging } from './Stage';

const isText = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || (t.matches('input,textarea,select') && !t.matches('input[type=range],input[type=checkbox],input[type=radio],input[type=color]')));
/** Tools that turn into the eyedropper while Alt is held; tool groups that don't turn into Move while Ctrl is held. */
const ALT_PICKS = new Set(['brush', 'pencil', 'gradient', 'bucket']);
const CTRL_KEEPS = new Set(['move', 'hand', 'rotate', 'zoom', 'crop', 'pen', 'pathselect', 'shape', 'type']);
/** Tools whose digits and Shift+= belong to a brush, not to the active layer. */
const PAINTS = new Set(['heal', 'brush', 'stamp', 'historybrush', 'eraser', 'gradient', 'blur', 'dodge']);

/** Shortcuts the browser would act on (save page, print, find, menus, reload...). Editing keys stay with text fields. */
function browserOwns(e: KeyboardEvent, text: boolean): boolean {
  const ch = chord(e);
  if (/^F\d+$/.test(e.code)) return ch !== 'Ctrl+F5';
  if (text && /^Ctrl\+(Shift\+)?[ACVXYZ]$/.test(ch)) return false;
  if (/^Ctrl\+(Alt\+)?(Shift\+)?([A-Z0-9]|[-=[\];',./\\`])$/.test(ch)) return ch !== 'Ctrl+Shift+R';
  // AltGr types characters as Ctrl+Alt; plain Alt+letter opens browser menus and Alt+arrows go back.
  return /^Alt\+(Shift\+)?([A-Z]|Arrow(Left|Right)|Home)$/.test(ch);
}

export function installHotkeys(): void {
  let space = false;
  const borrow = (e?: KeyboardEvent) => {
    const c = !!e && (e.ctrlKey || e.metaKey), a = !!e?.altKey;
    let t: string | null = null;
    if (dragging() || (dialogs.peek().length && !space)) return;
    if (space) t = c || a ? 'zoom' : 'hand';
    else if (!modal.peek()) { if (a && !c && ALT_PICKS.has(toolId.peek())) t = 'eyedropper'; else if (c && !a && !CTRL_KEEPS.has(getTool(toolId.peek())?.group ?? '')) t = 'move'; }
    if (t !== borrowed.peek()) { borrowed.value = t; redrawOverlay(); }
  };
  addEventListener('keydown', e => {
    if (e.defaultPrevented) return;
    const text = isText(e.target), inDialog = dialogs.peek().length > 0;
    if (e.key === 'Alt' || browserOwns(e, text)) e.preventDefault();
    if (text) { if (e.key === 'Escape' && !inDialog) (e.target as HTMLElement).blur(); return; }
    const s = session.peek(), m = modal.peek(), ch = chord(e);
    if (e.code === 'Space' && !(e.target as Element | null)?.closest?.('[role=dialog] button')) {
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
    if (slot && (!m || m.autoCommit)) {
      const list = toolsIn(slot.group), cur = slotTool.peek()[slot.group] ?? list[0]?.id;
      if (!list.length) return;
      e.preventDefault();
      batch(() => {
        m?.commit();
        const inSlot = list.some(t => t.id === toolId.peek());
        selectTool(ch.startsWith('Shift') && inSlot ? list[(list.findIndex(t => t.id === toolId.peek()) + 1) % list.length].id : cur);
      });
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
  addEventListener('mousedown', e => {
    const t = e.target as Element;
    if (t.closest('[role=dialog],input,select,textarea,[contenteditable]')) return;
    if (isText(document.activeElement)) (document.activeElement as HTMLElement).blur();
    e.preventDefault();
  }, true);
  addEventListener('change', e => { const el = e.target as HTMLElement; if (free(el) || el.matches('select')) if (!el.closest('[role=dialog]')) el.blur(); });
  addEventListener('contextmenu', e => { if (!isText(e.target)) e.preventDefault(); });
}
