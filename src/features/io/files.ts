/// <reference types="wicg-file-system-access" />
import { notify } from '../../app/state';
import type { FileFormat } from '../../app/gateway';
import type { Session } from '../../app/session';

/** File names, pickers and safe writing. */
export const extOf = (name: string) => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? '';
export const baseOf = (name: string) => name.replace(/\.[a-z0-9]{2,5}$/i, '') || 'Untitled';
export const isPsdName = (name: string) => ['psd', 'psb'].includes(extOf(name));
const IMAGES = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp', '.svg', '.ico', '.jfif'] as const;
const OPENABLE = [{ description: 'PSD files and pictures', accept: { 'image/vnd.adobe.photoshop': ['.psd', '.psb'], 'image/*': [...IMAGES] } }] satisfies FilePickerAcceptType[];
/** Inside another site's page the browser refuses its file pickers, so plain upload and download step in. */
const pickers = (() => { try { return !!window.top!.location.href && !!window.showOpenFilePicker; } catch { return false; } })();
const aborted = (e: unknown) => (e as Error).name === 'AbortError';

/** What we know about a session's file beyond its handle. */
export interface FileInfo {
  /** Things the file had that our copy doesn't. Emptied once the user agrees to overwrite it. */
  lost: string[];
  /** Quality for saving back to JPG or WebP; asked once per document. */
  quality?: number;
  /** The JPG it was opened from, for its camera data. */
  source?: Blob;
}
const info = new WeakMap<Session, FileInfo>();
export function infoOf(s: Session): FileInfo { let i = info.get(s); if (!i) info.set(s, (i = { lost: [] })); return i; }

export interface Picked { file: File; handle: FileSystemFileHandle | null }
/** Empty when the user cancels. */
export async function pickFiles(multiple: boolean): Promise<Picked[]> {
  if (pickers) {
    try { return await Promise.all((await window.showOpenFilePicker({ multiple, types: OPENABLE, id: 'easel' })).map(async handle => ({ file: await handle.getFile(), handle }))); }
    catch (e) { if (aborted(e)) return []; throw e; }
  }
  return new Promise(resolve => {
    const i = Object.assign(document.createElement('input'), { type: 'file', multiple, accept: ['.psd', '.psb', ...IMAGES].join() });
    i.onchange = () => resolve([...(i.files ?? [])].map(file => ({ file, handle: null })));
    i.oncancel = () => resolve([]);
    i.click();
  });
}

export const KIND: Record<FileFormat, [label: string, mime: string]> = {
  psd: ['PSD document', 'image/vnd.adobe.photoshop'], psb: ['Large PSD document', 'image/vnd.adobe.photoshop'], png: ['PNG', 'image/png'], jpg: ['JPG', 'image/jpeg'], webp: ['WebP', 'image/webp'],
};
/** null = cancelled, 'download' = this browser can't write files, so hand the user a download instead. */
export async function pickSave(suggestedName: string, format: FileFormat): Promise<FileSystemFileHandle | 'download' | null> {
  const [description, mime] = KIND[format], exts = format === 'psd' ? ['psd', 'psb'] : format === 'jpg' ? ['jpg', 'jpeg'] : [format];
  if (!pickers) return 'download';
  try { return await window.showSaveFilePicker({ suggestedName, id: 'easel', types: [{ description, accept: { [mime]: exts.map(e => `.${e}` as const) } }] }); }
  catch (e) { if (aborted(e)) return null; throw e; }
}
export function download(data: Blob | ArrayBuffer, name: string): void {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data])), a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Must be called while the click or key press that asked for it still counts. */
export async function canWrite(h: FileSystemFileHandle): Promise<boolean> {
  if (!h.queryPermission) return true;
  if ((await h.queryPermission({ mode: 'readwrite' })) === 'granted' || (await h.requestPermission({ mode: 'readwrite' })) === 'granted') return true;
  notify(`The browser wasn't allowed to change "${h.name}", so nothing was saved.`, 'error');
  return false;
}
/** The original stays as it was until close() succeeds, so a failure half way can't damage it. */
export async function writeTo(h: FileSystemFileHandle, data: Blob | ArrayBuffer): Promise<void> {
  const w = await h.createWritable();
  try { await w.write(data); await w.close(); } catch (e) { await w.abort().catch(() => {}); throw e; }
}
