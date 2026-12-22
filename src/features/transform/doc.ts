import { batch, effect } from '@preact/signals';
import type { Session } from '../../app/session';
import { notify, session, withBusy } from '../../app/state';
import { modal, type Modal } from '../../app/tools';
import { apply, corners, integerTranslation, invert, isAffine, translation, type Mat3, type Rect } from '../../core/geom';
import { docRect, hasPixels, walk, type Doc, type Layer, type RGB } from '../../core/model';
import type { ResizeMethod } from '../../core/resample';
import { TileImage } from '../../core/tiles';
import { renderFill, transformPaths } from '../../core/vector';
import { pasteOver } from './float';
import { hasBackground } from '../layers/ops';
import { carry, transformLayers } from './layers';
import { transformImages } from './pool';

export interface CanvasOptions {
  q?: ResizeMethod;
  /** Throw away pixels outside the new canvas. */
  crop?: boolean;
  /** Paint this under the Background where the new canvas has nothing. Null leaves it clear. */
  extend?: RGB | null;
  /** Layer style scale. */
  styles?: number;
  ppi?: number;
  /** The crop box replaces the selection it may have come from. */
  deselect?: boolean;
}
export const MAX_SIDE = 30000, MAX_AREA = 268_000_000;
export function sizeProblem(w: number, h: number): string | null {
  return w > MAX_SIDE || h > MAX_SIDE ? `The canvas can be at most ${MAX_SIDE.toLocaleString()} pixels on a side.` : w * h > MAX_AREA ? 'That canvas is too large to edit in a browser.' : null;
}

/** Send the whole document through m onto a new canvas: every layer, mask, guide, path and the selection. */
export async function transformDoc(d: Doc, m: Mat3, width: number, height: number, o: CanvasOptions = {}): Promise<Doc> {
  const canvas = { x: 0, y: 0, w: width, h: height }, q = o.q ?? 'bicubic';
  const cropped = (l: Layer): Layer => carry(l, {
    ...l, ...(l.kind === 'group' ? { children: l.children.map(cropped) } : l.kind === 'raster' ? { image: l.image.crop(canvas) } : null),
    mask: l.mask && { ...l.mask, image: l.mask.image.crop(canvas) }, vectorMask: l.vectorMask && { ...l.vectorMask, image: l.vectorMask.image.crop(canvas) },
  } as Layer, translation(0, 0));
  const [moved, sel] = await Promise.all([
    transformLayers(d.layers, m, q, { allMasks: true, styles: o.styles, clip: o.crop ? canvas : undefined }),
    d.selection && !o.deselect ? transformImages([{ img: d.selection, m, q: 'bilinear', clip: canvas }]) : null,
  ]);
  let layers = (o.crop ? moved.map(cropped) : moved).map(l => refill(l, canvas));
  const base = layers[0];
  if (o.extend && hasBackground(d) && hasPixels(base)) layers = [{ ...base, image: pasteOver(TileImage.solid(canvas, [o.extend.r, o.extend.g, o.extend.b, 255]), base.image.crop(canvas)) }, ...layers.slice(1)];
  const selection = sel?.[0].crop(canvas);
  return { ...d, width, height, layers, ppi: o.ppi ?? d.ppi, selection: selection?.bounds() ? selection : null, guides: guides(d, m), path: d.path && transformPaths(d.path, m) };
}
/** Fill layers always cover the canvas. */
function refill(l: Layer, r: Rect): Layer {
  if (l.kind === 'group') return { ...l, children: l.children.map(c => refill(c, r)) };
  return l.kind === 'fill' ? { ...l, image: renderFill(l.content, r) } : l;
}
/** Guides follow scaling, flips and quarter turns; at any other angle they can't exist. */
function guides(d: Doc, m: Mat3): Doc['guides'] {
  const { x, y } = d.guides, none = (i: number) => Math.abs(m[i]) < 1e-9;
  if (!x.length && !y.length) return d.guides;
  const at = (a: number, c: number) => (v: number) => (a * v + c) / m[8];
  if (isAffine(m) && none(1) && none(3)) return { x: x.map(at(m[0], m[2])), y: y.map(at(m[4], m[5])) };
  if (isAffine(m) && none(0) && none(4)) return { x: y.map(at(m[1], m[2])), y: x.map(at(m[3], m[5])) };
  return { x: [], y: [] };
}

/** Slow work that ends in an edit: commands, clicks and keys wait until it is done, or they would act on what it is about to replace. */
export async function alone<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const mine: Modal = { name, commit() {}, cancel() {}, Options: modal.peek()?.Options }, stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); }, types = ['pointerdown', 'click', 'dblclick', 'keydown'];
  modal.value = mine;
  for (const t of types) addEventListener(t, stop, true);
  try { return await fn(); } finally {
    for (const t of types) removeEventListener(t, stop, true);
    if (modal.peek() === mine) modal.value = null;
  }
}

/** Run a whole-image operation and record it, keeping the same part of the picture in view. */
export async function applyCanvas(s: Session, label: string, m: Mat3, w: number, h: number, o: CanvasOptions = {}): Promise<void> {
  const bad = sizeProblem(w, h), at = s.index.peek();
  if (bad) { notify(bad); return; }
  await alone(label, async () => {
    let d: Doc, doc: Doc;
    const work = async () => { d = s.committed.peek(); doc = await transformDoc(d, m, w, h, o); };
    // The click that applied a crop can also have picked a layer or changed something: then work from that.
    do await (integerTranslation(m) && !o.crop ? work() : withBusy(label, work)); while (s.committed.peek() !== d! && s.index.peek() >= at);
    if (s.index.peek() < at) { notify(`${label} was dropped, because you went back to an earlier state.`); return; }
    batch(() => { s.commit(label, doc); follow(s, m); });
    steps.set(s.history.peek()[s.index.peek()].id, m);
  });
}
const follow = (s: Session, m: Mat3) => { const v = s.view.peek(), p = apply(m, v.cx, v.cy); s.view.value = { ...v, cx: p.x, cy: p.y }; };
/** Undoing a crop or resize must not leave the view looking at empty space: history step id -> how it moved the canvas. */
const steps = new Map<number, Mat3>(), seen = new WeakMap<Session, number>();
effect(() => {
  const s = session.value;
  if (!s) return;
  const h = s.history.value, i = s.index.value, was = seen.get(s), j = h.findIndex(e => e.id === was);
  seen.set(s, h[i].id);
  for (let k = j + 1; j >= 0 && k <= i; k++) { const m = steps.get(h[k].id); if (m) follow(s, m); }
  for (let k = j; k > i; k--) { const m = steps.get(h[k].id), back = m && invert(m); if (back) follow(s, back); }
});
export const cropTo = (s: Session, label: string, r: Rect, o: CanvasOptions) => applyCanvas(s, label, translation(-r.x, -r.y), r.w, r.h, o);
/** Canvas that holds the old one after m. */
export function hull(d: Doc, m: Mat3): Rect {
  const p = corners(docRect(d)).map(c => apply(m, c.x, c.y)), x = p.map(c => c.x), y = p.map(c => c.y), tidy = (v: number) => Math.round(v * 1e4) / 1e4;
  const x0 = Math.floor(tidy(Math.min(...x))), y0 = Math.floor(tidy(Math.min(...y)));
  return { x: x0, y: y0, w: Math.ceil(tidy(Math.max(...x))) - x0, h: Math.ceil(tidy(Math.max(...y))) - y0 };
}
export function hasText(ls: readonly Layer[]): boolean { let t = false; walk(ls, l => { t ||= l.kind === 'text'; }); return t; }
