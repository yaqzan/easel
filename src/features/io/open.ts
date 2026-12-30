import { Session } from '../../app/session';
import { activeId, addSession, notify, session, sessions } from '../../app/state';
import { implemented, isEnabled, run } from '../../app/commands';
import { fit } from '../../app/view';
import { activeLayer, type Doc, insertAbove, newDoc, rasterLayer } from '../../core/model';
import { ask, fixImage, free, job, openPsd } from './client';
import { baseOf, extOf, infoOf } from './files';
import type { OpenedImage } from './protocol';
import { remember } from './recents';

const signature = async (f: Blob) => new TextDecoder('latin1').decode(await f.slice(0, 4).arrayBuffer());
const isPsd = async (f: Blob) => (await signature(f)) === '8BPS';

/** Show a new document, fitted to the window but never blown up past 100%. */
export async function show(s: Session): Promise<void> {
  addSession(s);
  // The stage may only just be appearing, so let it measure itself. (rAF alone never fires in a hidden tab.)
  await Promise.race([new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))), new Promise(r => setTimeout(r, 150))]);
  fit(s);
  const v = s.view.peek();
  if (v.zoom > 1) s.view.value = { ...v, zoom: 1 };
}

/** Open files as documents. `handles` lines up with `files`; without a handle Save asks where to write. */
export async function openFiles(files: readonly File[], handles: readonly (FileSystemFileHandle | null | undefined)[] = []): Promise<void> {
  if (!free()) return;
  for (const [i, f] of files.entries()) {
    const handle = handles[i] ?? null, twin = handle && (await alreadyOpen(handle));
    if (twin) { activeId.value = twin.id; continue; }
    try {
      const s = await job(`Opening ${f.name}`, () => load(f, handle));
      if (s) await show(s);
    } catch (e) { console.error(e); notify(`Could not open "${f.name}". ${(e as Error).message}`, 'error'); }
  }
}
async function alreadyOpen(h: FileSystemFileHandle): Promise<Session | null> {
  for (const s of sessions.peek()) if (s.file && (await s.file.isSameEntry(h))) return s;
  return null;
}

/** Read a file into a document, without showing it yet. */
export async function load(f: File, handle: FileSystemFileHandle | null): Promise<Session> {
  let doc: Doc, thumb: Blob | null, lost: string[], notes: string[];
  if (await isPsd(f)) {
    const r = await openPsd(await f.arrayBuffer(), f.name);
    ({ doc, thumb, lost } = r); notes = r.warnings;
  } else {
    if (['psd', 'psb'].includes(extOf(f.name))) throw new Error('It is damaged or not really a PSD file.');
    const r = await decode(f);
    doc = newDoc(r.width, r.height, { r: 255, g: 255, b: 255 }, r.ppi ?? 72);
    // A picture with see-through parts can't be a Background.
    const l = r.opaque ? { ...doc.layers[0], image: r.image } : rasterLayer('Layer 1', r.image);
    doc = { ...doc, layers: [l as typeof doc.layers[0]], active: [l.id] };
    thumb = r.thumb;
    lost = r.frames > 1 ? ['the animation (all frames after the first)'] : [];
    notes = r.frames > 1 ? [`Only the first of ${r.frames} frames was opened.`] : [];
  }
  const s = new Session(f.name, doc);
  s.file = handle;
  infoOf(s).lost = lost;
  if (/\.(jpe?g|jfif)$/i.test(f.name)) infoOf(s).source = f;
  if (handle) void remember(handle, thumb, doc.width, doc.height);
  if (notes.length > 2) console.info(f.name, notes);
  if (notes.length) notify(notes.length > 2 ? `${notes[0]} There are ${notes.length - 1} more small differences.` : notes.join(' '));
  return s;
}

async function decode(f: Blob & { name?: string }, box?: { w: number; h: number }): Promise<OpenedImage> {
  const svg = f.type === 'image/svg+xml' || extOf(f.name ?? '') === 'svg';
  if (!svg) try { return fixImage(await ask('openImage', { source: f, fit: box })); } catch (e) { if (!f.type.startsWith('image/')) throw new Error('This is not a picture Easel can read.', { cause: e }); }
  // SVG only decodes through an <img>, and so do a few formats the worker's decoder turns down.
  // A data: address, because the browser locks the pixels of an SVG with HTML text in it when it comes from a blob: one.
  const img = new Image();
  img.src = await dataUrl(svg ? new Blob([await sized(f)], { type: 'image/svg+xml' }) : f);
  await img.decode().catch(() => { throw new Error('The picture is damaged or in a format this browser cannot read.'); });
  const k = box ? Math.min(svg ? Infinity : 1, box.w / img.naturalWidth, box.h / img.naturalHeight) : 1;
  const c = new OffscreenCanvas(Math.max(1, Math.round(img.naturalWidth * k)), Math.max(1, Math.round(img.naturalHeight * k)));
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  const source = c.transferToImageBitmap();
  return fixImage(await ask('openImage', { source }, [source]));
}
const dataUrl = (b: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = () => no(r.error!); r.readAsDataURL(b); });
/** An SVG with only a viewBox has no size of its own; use the viewBox's. */
async function sized(f: Blob): Promise<string> {
  const text = await f.text(), svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  const vb = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (svg.nodeName !== 'svg' || !vb || vb.length < 4 || (parseFloat(svg.getAttribute('width') ?? '') > 0 && !svg.getAttribute('width')!.includes('%'))) return text;
  svg.setAttribute('width', String(vb[2])); svg.setAttribute('height', String(vb[3]));
  return new XMLSerializer().serializeToString(svg);
}

/** Any file Easel can open, as one flat picture that fits in `box`. */
export const readFlat = async (f: File, box: { w: number; h: number }): Promise<OpenedImage> => (await isPsd(f)) ? fixImage(await ask('flattenPsd', { buf: await f.arrayBuffer(), fit: box })) : decode(f, box);

/** One picture as a new layer, shrunk to fit and centred. False if something else was running. */
export async function placeOne(f: File, s: Session): Promise<boolean> {
  const d = s.committed.peek(), box = { w: d.width, h: d.height };
  const r = await job(`Placing ${f.name}`, () => readFlat(f, box));
  if (!r) return false;
  const now = s.committed.peek(), l = rasterLayer(baseOf(f.name), r.image.translate(Math.round((d.width - r.width) / 2), Math.round((d.height - r.height) / 2)));
  s.editMask.value = false;
  s.commit('Place', insertAbove(now, activeLayer(now)?.id ?? null, [l]));
  return true;
}
/** Bring files into the open document as layers, ready to be resized. */
export async function placeFiles(files: readonly File[], s: Session | null = session.peek()): Promise<void> {
  if (!s) return openFiles(files);
  let placed = 0;
  for (const f of files) {
    try { if (!(await placeOne(f, s))) return; placed++; } catch (e) { console.error(e); notify(`Could not place "${f.name}". ${(e as Error).message}`, 'error'); }
  }
  if (placed === 1 && session.peek() === s && implemented('edit.freeTransform') && isEnabled('edit.freeTransform')) await run('edit.freeTransform');
}
