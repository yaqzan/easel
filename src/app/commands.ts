import { fallbackKeys, TABLE, type CommandDef, type CommandId } from './commandTable';
import { dialogs } from './dialogs';
import type { Session } from './session';
import { notify, session } from './state';
import { modal, ready } from './tools';

export interface Impl {
  /** s is the active document; commands with needsDoc=false may get null. */
  run(s: Session): void | Promise<void>;
  enabled?(s: Session): boolean;
  /** Shows a tick in menus. */
  checked?(): boolean;
}
const impls = new Map<CommandId, Impl>();
export const implement = (id: CommandId, impl: Impl | ((s: Session) => void | Promise<void>)) => { impls.set(id, typeof impl === 'function' ? { run: impl } : impl); };
/** False for something this copy of Easel has switched off; menus and hotkeys leave it out. */
export const implemented = (id: CommandId) => impls.has(id);
export const isChecked = (id: CommandId) => impls.get(id)?.checked?.() ?? false;

/** Zoom, rulers, guides: all that still works while a dialog is open. */
export const viewOnly = (id: CommandId) => id.startsWith('view.') && !!(TABLE[id] as CommandDef).duringModal;
export function isEnabled(id: CommandId): boolean {
  const c = impls.get(id), def = TABLE[id], s = session.value;
  if (!c || (dialogs.value.length && !viewOnly(id))) return false;
  if (modal.value && !modal.value.autoCommit && !def.duringModal) return false;
  if (!s) return def.needsDoc === false;
  try { return c.enabled?.(s) ?? true; } catch { return false; }
}
export async function run(id: CommandId): Promise<void> {
  const m = modal.value, waits = !!m && !(TABLE[id] as CommandDef).duringModal;
  if (!isEnabled(id)) { if (waits && !m.autoCommit) ready(); return; }
  if (waits) {
    await m.commit();
    if (modal.value || !isEnabled(id)) return;
  }
  try { await impls.get(id)!.run(session.value!); }
  catch (e) { console.error(id, e); notify(`${TABLE[id].label.replace(/\.\.\.$/, '')} failed: ${(e as Error).message}`, 'error'); }
}

/** "Ctrl+Shift+N" for a key event, matched on the physical key so Shift/Alt don't change it. */
export function chord(e: KeyboardEvent): string {
  const c = e.code;
  let k = c.startsWith('Key') ? c.slice(3) : c.startsWith('Digit') ? c.slice(5) : c.startsWith('Numpad') && /\d$/.test(c) ? c.slice(6)
    : ({ BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Equal: '=', Minus: '-', NumpadAdd: '=', NumpadSubtract: '-', Backquote: '`', NumpadEnter: 'Enter' } as Record<string, string>)[c] ?? c;
  if (k === 'Escape') k = 'Esc';
  return (e.ctrlKey || e.metaKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + k;
}
let byChord: Map<string, CommandId> | null = null;
export function commandFor(ch: string): CommandId | undefined {
  if (!byChord) {
    byChord = new Map();
    for (const [id, d] of Object.entries(TABLE)) for (const k of [...(d.keys ?? []), ...(fallbackKeys[id as CommandId] ?? [])]) byChord.set(k, id as CommandId);
  }
  const id = byChord.get(ch);
  return id && implemented(id) ? id : undefined;
}
/** Browser tabs keep Ctrl+N/T/W for themselves; an installed app window or keyboard-locked fullscreen does not. */
export const keysReserved = () => !(matchMedia('(display-mode: standalone), (display-mode: window-controls-overlay)').matches || document.fullscreenElement);
export function shortcutLabel(id: CommandId): string {
  const fb = fallbackKeys[id];
  return fb && keysReserved() ? fb[0] : (TABLE[id].keys?.[0] ?? '');
}
