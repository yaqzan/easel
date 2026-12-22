import { busy, notify } from '../../app/state';
import type { Doc } from '../../core/model';
import { newId, walk } from '../../core/model';
import { TileImage } from '../../core/tiles';
import { type Jobs, type OpenedPsd, revive } from './protocol';

/** Page side of the file worker. */
let worker: Worker | null = null, n = 0;
const waiting = new Map<number, { resolve(v: never): void; reject(e: Error): void }>();

function start(): Worker {
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = ({ data }: MessageEvent<{ id: number; progress?: string; error?: string; result?: never }>) => {
    if (data.progress) { if (busy.peek()) busy.value = data.progress; return; }
    const p = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error != null) p?.reject(new Error(data.error)); else p?.resolve(data.result!);
  };
  // Usually out of memory. Start fresh next time rather than hang.
  w.onerror = w.onmessageerror = (e: Event) => {
    e.preventDefault();
    for (const p of waiting.values()) p.reject(new Error('The file worker stopped. The file may be too large for the memory available.'));
    waiting.clear(); w.terminate(); worker = null;
  };
  return w;
}
export function ask<K extends keyof Jobs>(job: K, args: Parameters<Jobs[K]>[0], transfer: Transferable[] = []): Promise<ReturnType<Jobs[K]>> {
  worker ??= start();
  const id = ++n, w = worker;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    try { w.postMessage({ id, job, args }, transfer); } catch (e) { waiting.delete(id); reject(e as Error); }
  });
}

export async function openPsd(buf: ArrayBuffer, name: string): Promise<OpenedPsd> {
  const r = await ask('openPsd', { buf, name }, [buf]);
  revive(r.doc);
  // The worker counted layer ids from 1; ours have to be unique in this page.
  const ids = new Map<number, number>();
  walk(r.doc.layers, l => { const id = newId(); ids.set(l.id, id); (l as { id: number }).id = id; });
  return { ...r, doc: { ...r.doc, active: r.doc.active.map(a => ids.get(a)!) } };
}
export const fixImage = <T extends { image: TileImage }>(r: T): T => { Object.setPrototypeOf(r.image, TileImage.prototype); return r; };
/** Only what saving needs: undo history and the selection stay here. */
export const lean = (d: Doc): Doc => ({ ...d, selection: null });

/** False, and says so, while something else is running. Ask before showing a file picker. */
export function free(result = "that wasn't done"): boolean {
  if (busy.peek()) notify(`Easel is still busy, so ${result}. Try again when it finishes.`, 'error');
  return !busy.peek();
}
/** One file job at a time, with the busy label up. Returns undefined if something else is running. */
export async function job<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
  if (!free()) return undefined;
  busy.value = label;
  try { return await fn(); } finally { busy.value = null; }
}
