import { effect } from '@preact/signals';
import type { Session } from '../app/session';
import { activeId, session, sessions } from '../app/state';
import { currentTool, modal } from '../app/tools';
import type { Doc } from '../core/model';

/** Moving between open documents: tools finish in the old one and start in the new one. */
let shown: Session | null = null;
function leave(s: Session): void {
  if (modal.peek()) { if (modal.peek()!.autoCommit) modal.peek()!.commit(); else modal.peek()!.cancel(); }
  currentTool()?.deactivate?.(s);
  shown = null;
}
export function switchTo(s: Session): void {
  if (session.peek() === s) return;
  if (session.peek()) leave(session.peek()!);
  activeId.value = s.id;
}

/** The state each document was opened in: the snapshot on top of the History panel, kept even when old steps are dropped. */
const opened = new WeakMap<Session, Doc>();
export const openedDoc = (s: Session): Doc => opened.get(s) ?? s.history.peek()[0].doc;

export function watchDocuments(): void {
  effect(() => { for (const s of sessions.value) if (!opened.has(s)) opened.set(s, s.history.peek()[0].doc); });
  effect(() => {
    const s = session.value;
    if (s === shown) return;
    // Opened or closed by something other than switchTo: hand over late rather than never.
    if (shown) leave(shown);
    shown = s;
    if (s) currentTool()?.activate?.(s);
  });
  effect(() => { const s = session.value; document.title = s ? `${s.name.value}${s.dirty.value ? ' *' : ''} - Easel` : 'Easel'; });
}
