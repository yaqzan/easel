import { batch } from '@preact/signals';
import { chord, commandFor, run } from '../app/commands';
import { dialogs } from '../app/dialogs';
import { session } from '../app/state';
import { borrowed, currentTool, modal, redrawOverlay, selectTool, slotTool, toolId, toolSlots, toolsIn } from '../app/tools';

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || (t.matches('input,textarea,select') && !t.matches('input[type=range],input[type=checkbox]')));
/** Tools that turn into the eyedropper while Alt is held, and those that turn into Move while Ctrl is held. */
const ALT_PICKS = new Set(['brush', 'pencil', 'gradient', 'bucket']);
const CTRL_KEEPS = new Set(['move', 'hand', 'zoom', 'crop', 'pen', 'pathselect', 'shape-rect', 'shape-ellipse', 'shape-line', 'shape-polygon', 'type']);

export function installHotkeys(): void {
  const held = new Set<string>();
  const borrow = () => {
    if (dialogs.peek().length) return;
    const c = held.has('Control') || held.has('Meta'), a = held.has('Alt'), sp = held.has(' ');
    let t: string | null = null;
    if (sp) t = c || a ? 'zoom' : 'hand';
    else if (!modal.peek()) { if (a && !c && ALT_PICKS.has(toolId.peek())) t = 'eyedropper'; else if (c && !a && !CTRL_KEEPS.has(toolId.peek())) t = 'move'; }
    if (t !== borrowed.peek()) borrowed.value = t;
  };
  addEventListener('keydown', e => {
    held.add(e.key);
    if (dialogs.peek().length) { if (e.key === 'Alt') e.preventDefault(); return; }
    const s = session.peek(), m = modal.peek(), ch = chord(e);
    if (typing(e.target)) { if (e.key === 'Escape') (e.target as HTMLElement).blur(); return; }
    if (e.key === 'Alt') e.preventDefault();
    if (s && currentTool()?.key?.(e, s)) { e.preventDefault(); redrawOverlay(); return; }
    if (e.key === ' ') { e.preventDefault(); borrow(); return; }
    if (m && ch === 'Enter') { e.preventDefault(); m.commit(); return; }
    if (m && ch === 'Esc') { e.preventDefault(); m.cancel(); return; }
    if (m?.undo && ch === 'Ctrl+Z') { e.preventDefault(); m.undo(); return; }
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
    borrow();
  });
  addEventListener('keyup', e => { held.delete(e.key); if (e.key === 'Alt') e.preventDefault(); if (['Control', 'Meta', 'Alt', ' '].includes(e.key)) borrow(); redrawOverlay(); });
  addEventListener('blur', () => { held.clear(); borrowed.value = null; });
}
