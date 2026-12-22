import { computed, effect, signal } from '@preact/signals';
import type { EffectSolidGradient } from 'ag-psd';
import type { ComponentType } from 'preact';
import { solidGradient } from '../core/gradient';
import type { RGB } from '../core/model';
import type { Session } from './session';

/** App-wide state. Signals only; no logic beyond trivial helpers. */
export const sessions = signal<readonly Session[]>([]);
export const activeId = signal<number | null>(null);
export const session = computed<Session | null>(() => sessions.value.find(s => s.id === activeId.value) ?? null);

export const fg = signal<RGB>({ r: 0, g: 0, b: 0 });
export const bg = signal<RGB>({ r: 255, g: 255, b: 255 });
/** null = "foreground to background". */
export const gradient = signal<EffectSolidGradient | null>(null);
export const currentGradient = computed(() => gradient.value ?? solidGradient('Foreground to Background', fg.value, bg.value));

/** Persisted panel/view preferences. */
export function persisted<T>(key: string, initial: T) {
  let v = initial;
  try { const s = localStorage.getItem('easel.' + key); if (s != null) v = JSON.parse(s) as T; } catch { /* first run or blocked storage */ }
  const sig = signal<T>(v);
  effect(() => { try { localStorage.setItem('easel.' + key, JSON.stringify(sig.value)); } catch { /* ignore */ } });
  return sig;
}
export const showPanels = signal(true);
export const screenMode = signal<0 | 1 | 2>(0);
export const showRulers = persisted('rulers', false);
export const showGrid = persisted('grid', false);
export const showGuides = persisted('guides', true);
/** Ctrl+H: marching ants, guides, transform outlines. */
export const showExtras = signal(true);
export const snapping = persisted('snap', true);

/** Transient line in the status bar / toast. */
export const notice = signal<{ text: string; kind: 'info' | 'error'; at: number } | null>(null);
export const notify = (text: string, kind: 'info' | 'error' = 'info') => { notice.value = { text, kind, at: performance.now() }; };
/** Label shown while something slow runs. */
export const busy = signal<string | null>(null);
/** Let the busy label paint, then run. */
export async function withBusy<T>(label: string, fn: () => T | Promise<T>): Promise<T> {
  busy.value = label;
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
  try { return await fn(); } finally { busy.value = null; }
}
/** Fill with a prompt, once it is switched on and loaded: what it puts over the canvas and in the status bar. */
export const promptFill = signal<{ Bar: ComponentType; Status: ComponentType } | null>(null);

export function addSession(s: Session): void { sessions.value = [...sessions.value, s]; activeId.value = s.id; }
export function removeSession(s: Session): void {
  const i = sessions.value.indexOf(s), rest = sessions.value.filter(x => x !== s);
  sessions.value = rest;
  if (activeId.value === s.id) activeId.value = rest[Math.min(i, rest.length - 1)]?.id ?? null;
}
