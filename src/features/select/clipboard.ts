import { isEnabled, run } from '../../app/commands';
import { dialogs } from '../../app/dialogs';
import { Session } from '../../app/session';
import { addSession, bg, notify, session, sessions } from '../../app/state';
import { editTarget } from '../../app/target';
import { fit, stageSize, xform } from '../../app/view';
import { lum } from '../../core/color';
import { compositeLayers } from '../../core/composite';
import { intersect, isEmpty, rectOfPoints, type Rect } from '../../core/geom';
import { activeLayer, activeLayers, docRect, hasPixels, insertAbove, newDoc, nextName, rasterLayer, type Doc } from '../../core/model';
import { writeThrough } from '../../core/pixels';
import { TILE, TileImage, type Pixels } from '../../core/tiles';
import { ask, fixImage, job, lean } from '../io/client';
import { greyToRGBA } from './sample';

/** The last thing copied here, exact pixels at their document position. */
interface Clip {
  image: TileImage; rect: Rect;
  /** Did our PNG reach the system clipboard? */
  system: 'writing' | 'ok' | 'failed';
  /** The window lost focus since, so another app may have copied something newer. */
  away: boolean;
}
let clip: Clip | null = null;
addEventListener('blur', () => { if (clip) clip.away = true; });

// ---- copy --------------------------------------------------------------------------------------

/** img limited to the selection, alpha scaled by its coverage. */
function cut(img: TileImage, r: Rect, sel: TileImage | null): TileImage {
  const c = img.crop(r);
  return sel ? c.edit(r, (t, tr, p) => {
    const m = sel.read(p);
    for (let y = 0; y < p.h; y++) for (let x = 0, i = ((y + p.y - tr.y) * TILE + p.x - tr.x) * 4 + 3, j = y * p.w; x < p.w; x++, i += 4, j++) t[i] = t[i] * m[j] / 255;
  }) : c;
}
const areaOf = (d: Doc): Rect => d.selection?.bounds() ?? docRect(d);

function setClip(image: TileImage, what: string): boolean {
  const rect = image.bounds();
  if (!rect) { notify(`Nothing to ${what}: the selected area is empty.`); return false; }
  const c: Clip = clip = { image, rect, system: 'writing', away: false };
  void toSystem(c);
  return true;
}
async function toSystem(c: Clip): Promise<void> {
  try {
    const png = new OffscreenCanvas(c.rect.w, c.rect.h);
    png.getContext('2d')!.putImageData(new ImageData(c.image.read(c.rect), c.rect.w, c.rect.h), 0, 0);
    // Handing over the promise keeps the write inside the key press that allowed it.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png.convertToBlob({ type: 'image/png' }) })]);
    c.system = 'ok';
  } catch { c.system = 'failed'; } // no permission: copying inside the app still works
}

/** Copy what is being edited. Several layers, or a group, copy as they look together. */
export function copy(s: Session): boolean {
  const d = s.committed.peek(), sel = s.quickMask.peek() ? null : d.selection, t = editTarget(s);
  if (typeof t !== 'string' && t.kind !== 'pixels') {
    const r = sel?.bounds() ?? docRect(d);
    return setClip(cut(TileImage.from(4, r, greyToRGBA(t.image.read(r))), r, sel), 'copy');
  }
  const l = activeLayer(d);
  if (!l) { notify('Select a layer to copy from.'); return false; }
  if (d.active.length === 1 && hasPixels(l)) {
    const b = l.image.bounds(), r = b && (sel ? intersect(b, sel.bounds()!) : b);
    if (!r || isEmpty(r)) { notify(b ? 'Nothing to copy: the selected area of this layer is empty.' : `Nothing to copy: "${l.name}" is empty.`); return false; }
    return setClip(cut(l.image, r, sel), 'copy');
  }
  const r = areaOf(d);
  return setClip(cut(TileImage.from(4, r, compositeLayers(activeLayers(d), r, { canvas: docRect(d) })), r, sel), 'copy');
}
/** Runs beside the page, since flattening a big document takes seconds. Paste waits for it. */
let merging: Promise<void> | null = null;
export function copyMerged(s: Session): Promise<void> {
  const d = s.committed.peek(), sel = s.quickMask.peek() ? null : d.selection, rect = sel?.bounds() ?? docRect(d);
  return (merging = (async () => {
    const r = await job('Copying', () => ask('merged', { doc: lean(d), rect }));
    if (r) setClip(cut(fixImage(r).image, rect, sel), 'copy');
  })());
}

// ---- clear -------------------------------------------------------------------------------------

/** Erase the selected pixels. With transparency locked (Background) or on a mask, fill with the background colour. */
export function clear(s: Session, label = 'Clear'): void {
  const d = s.committed.peek(), t = editTarget(s);
  if (typeof t !== 'string' && t.kind !== 'quickmask' && !d.selection) return void run(t.kind === 'mask' ? 'layer.deleteMask' : 'layer.delete');
  if (typeof t === 'string') { if (!d.selection) return void run('layer.delete'); notify(t); return; }
  const has = t.kind === 'pixels' ? t.image.bounds() : docRect(d), area = t.selection?.bounds() ?? docRect(d), r = has && intersect(area, has);
  if (!r || isEmpty(r)) { notify('Nothing to clear: the selected area of this layer is empty.'); return; }
  const { r: R, g: G, b: B } = bg.peek(), next = new Uint8ClampedArray(r.w * r.h * t.image.ch);
  if (t.image.ch === 1) next.fill(lum(R, G, B));
  else if (t.lockAlpha) new Uint32Array(next.buffer).fill((255 << 24 | Math.round(B) << 16 | Math.round(G) << 8 | Math.round(R)) >>> 0);
  s.commit(label, t.put(d, writeThrough(t.image, r, next, t.selection, t.lockAlpha)));
}
export function cutPixels(s: Session): void {
  const d = s.committed.peek(), t = editTarget(s);
  if (typeof t === 'string') { notify(t); return; }
  if (!copy(s)) return;
  if (d.selection || t.kind === 'quickmask') { clear(s, 'Cut Pixels'); return; }
  // Nothing selected: cut the whole layer's pixels and leave the layer.
  const r = t.kind === 'pixels' ? t.image.bounds()! : docRect(d), c = bg.peek(), n = new Uint8ClampedArray(r.w * r.h * t.image.ch);
  if (t.image.ch === 1) n.fill(lum(c.r, c.g, c.b)); else if (t.lockAlpha) for (let i = 0; i < n.length; i += 4) { n[i] = c.r; n[i + 1] = c.g; n[i + 2] = c.b; n[i + 3] = 255; }
  s.commit('Cut Pixels', t.put(d, writeThrough(t.image, r, n, null, t.lockAlpha)));
}

// ---- paste -------------------------------------------------------------------------------------

interface Picture { w: number; h: number; data: Pixels }
async function decode(blob: Blob): Promise<Picture> {
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'default' }), c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d')!;
  g.drawImage(bmp, 0, 0); bmp.close();
  return { w: c.width, h: c.height, data: g.getImageData(0, 0, c.width, c.height).data as Pixels };
}
/** Is this our own copy coming back? Re-encoding may change hidden colour and round translucent pixels. */
function isOurs(p: Picture, c: Clip): boolean {
  if (p.w !== c.rect.w || p.h !== c.rect.h) return false;
  const own = c.image.read(c.rect), step = Math.max(1, Math.floor(p.w * p.h / 20000));
  for (let i = 0; i < p.w * p.h; i += step) {
    const o = i * 4, a = own[o + 3];
    if (Math.abs(p.data[o + 3] - a) > 2) return false;
    for (let k = 0; k < 3; k++) if (Math.abs(p.data[o + k] - own[o + k]) * a > 1200) return false;
  }
  return true;
}
/** Image on the system clipboard, if the browser lets us look. */
async function readSystem(): Promise<Blob | null> {
  for (const item of await navigator.clipboard.read()) { const t = item.types.find(x => x.startsWith('image/')); if (t) return item.getType(t); }
  return null;
}

/** Image handed over by the browser's paste event, for the paste command it triggers. */
let handed: { blob: Blob | null } | null = null;
/** The newer of our clipboard and the system's. */
async function newest(from: typeof handed): Promise<{ image: TileImage; rect: Rect; placed: boolean } | null> {
  const mine = clip && { image: clip.image, rect: clip.rect, placed: true };
  // Our PNG isn't there (yet), so whatever the system holds is older, unless another app has been used since.
  if (clip && !clip.away && (clip.system !== 'ok' || !from)) return mine;
  let blob = from?.blob ?? null;
  if (!from) {
    try { blob = await readSystem(); }
    catch { if (!mine) notify('The browser blocked reading the clipboard. Press Ctrl+V instead.'); }
  }
  if (!blob) return mine;
  const p = await decode(blob);
  if (clip && isOurs(p, clip)) return mine;
  const rect = { x: 0, y: 0, w: p.w, h: p.h };
  return { image: TileImage.from(4, rect, p.data), rect, placed: false };
}

/** Size of the picture Paste would bring in. Unless `mayAsk`, never makes the browser put up its permission question. */
export async function clipboardSize(mayAsk: boolean): Promise<{ w: number; h: number } | null> {
  const mine = clip && { w: clip.rect.w, h: clip.rect.h };
  if (clip && !clip.away) return mine;
  try {
    if (!mayAsk && (await navigator.permissions.query({ name: 'clipboard-read' as PermissionName })).state !== 'granted') return mine;
    const blob = await readSystem();
    if (blob) { const b = await createImageBitmap(blob), size = { w: b.width, h: b.height }; b.close(); return size; }
  } catch { /* not allowed, or nothing usable there */ }
  return mine;
}

/** Middle of the selection, else of the part of the canvas on screen. */
function target(s: Session): { x: number; y: number } {
  const d = s.committed.peek(), b = s.quickMask.peek() ? null : d.selection?.bounds();
  if (b) return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const v = xform(s.view.peek()), { w, h } = stageSize.peek();
  const seen = intersect(rectOfPoints([v.toDoc(0, 0), v.toDoc(w, 0), v.toDoc(w, h), v.toDoc(0, h)]), docRect(d));
  return isEmpty(seen) ? { x: d.width / 2, y: d.height / 2 } : { x: seen.x + seen.w / 2, y: seen.y + seen.h / 2 };
}
export async function paste(s: Session | null, inPlace: boolean): Promise<void> {
  const from = handed; handed = null;
  await merging?.catch(() => {});
  const c = await newest(from);
  if (!c) { notify('There is no image on the clipboard.'); return; }
  const { image, rect } = c;
  if (!s) {
    const d = newDoc(rect.w, rect.h, null), l = { ...d.layers[0], image: image.translate(-rect.x, -rect.y) } as Doc['layers'][number];
    const n = new Session(`Untitled-${sessions.peek().length + 1}`, { ...d, layers: [l] }, 'New', false);
    addSession(n);
    requestAnimationFrame(() => requestAnimationFrame(() => { if (rect.w > stageSize.peek().w || rect.h > stageSize.peek().h) fit(n); }));
    return;
  }
  const d = s.committed.peek(), at = target(s), keep = inPlace && c.placed;
  const placed = keep ? image : image.translate(Math.round(at.x - rect.w / 2) - rect.x, Math.round(at.y - rect.h / 2) - rect.y);
  // Quick mask, or a mask shown on its own: paste into it as grey.
  const t = editTarget(s);
  if (typeof t !== 'string' && (t.kind === 'quickmask' || (t.kind === 'mask' && s.soloMask.peek() === t.layerId))) {
    const r = intersect(placed.bounds()!, docRect(d));
    if (isEmpty(r)) return;
    const px = placed.read(r), grey = t.image.read(r);
    for (let i = 0, j = 0; i < grey.length; i++, j += 4) grey[i] += (lum(px[j], px[j + 1], px[j + 2]) - grey[i]) * px[j + 3] / 255;
    s.commit('Paste', t.put(d, writeThrough(t.image, r, grey, t.selection)));
    return;
  }
  const next = insertAbove(d, activeLayer(d)?.id ?? null, [rasterLayer(nextName(d, 'Layer'), placed)]);
  s.editMask.value = false;
  s.commit('Paste', { ...next, selection: null });
}

/**
 * Ctrl+V goes through the browser's paste event, which carries the clipboard without a permission
 * prompt. The hotkey handler would cancel that event, so step in front of it and let the event run
 * the command; if no event arrives, run it anyway.
 */
let waiting = 0, fired = -Infinity;
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || t.matches('input:not([type=range]):not([type=checkbox]),textarea'));
addEventListener('keydown', e => {
  if (e.code !== 'KeyV' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || typing(e.target) || dialogs.peek().length) return;
  e.stopImmediatePropagation();
  if (e.repeat) { e.preventDefault(); return; }
  clearTimeout(waiting);
  waiting = window.setTimeout(() => { waiting = 0; fired = performance.now(); void run('edit.paste'); }, 400);
}, true);
addEventListener('paste', e => {
  if (typing(e.target) || dialogs.peek().length) return;
  e.preventDefault();
  const late = !waiting && performance.now() - fired < 2000; // the timer already pasted
  clearTimeout(waiting); waiting = 0;
  if (late || !isEnabled('edit.paste')) return;
  const file = [...(e.clipboardData?.files ?? [])].find(f => f.type.startsWith('image/')) ?? null;
  handed = { blob: file };
  void run('edit.paste');
});
export const pasteCommand = () => paste(session.peek(), false);
