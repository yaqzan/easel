import { signal } from '@preact/signals';

/** Recently opened files: handles survive in IndexedDB, so a click can open them again. */
export interface RecentFile { id: number; name: string; at: number; handle: FileSystemFileHandle; thumb: Blob | null; width: number; height: number }
export const recents = signal<readonly RecentFile[]>([]);
const MAX = 18;

let db: Promise<IDBDatabase> | null = null;
const open = () => (db ??= new Promise((ok, no) => {
  const r = indexedDB.open('easel', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('recent', { keyPath: 'id', autoIncrement: true });
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
}));
async function store<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const q = fn((await open()).transaction('recent', mode).objectStore('recent'));
  return new Promise((ok, no) => { q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
}
/** A private window may refuse storage; the list is a nicety, so never let it break opening or saving. */
const quietly = async (fn: () => Promise<void>) => { try { await fn(); } catch (e) { console.warn('Recent files', e); } };

export const loadRecents = () => quietly(async () => { recents.value = (await store<RecentFile[]>('readonly', s => s.getAll())).sort((a, b) => b.at - a.at); });
export const forget = (id: number) => quietly(async () => { await store('readwrite', s => s.delete(id)); await loadRecents(); });
export const clearRecents = () => quietly(async () => { await store('readwrite', s => s.clear()); recents.value = []; });
export const remember = (handle: FileSystemFileHandle, thumb: Blob | null, width: number, height: number) => quietly(async () => {
  await loadRecents();
  const drop = recents.value.slice(MAX - 1);
  for (const r of recents.value) if (await r.handle.isSameEntry(handle)) { drop.push(r); thumb ??= r.thumb; }
  for (const r of drop) await store('readwrite', s => s.delete(r.id));
  await store('readwrite', s => s.add({ name: handle.name, at: Date.now(), handle, thumb, width, height }));
  await loadRecents();
});
