import { signal } from '@preact/signals';
import type { Session } from '../app/session';
import { session, sessions } from '../app/state';
import { xform } from '../app/view';
import { translation, union, type Point, type Rect } from '../core/geom';
import { cloneLayer, docRect, layerBounds, type Layer } from '../core/model';
import { renderFill } from '../core/vector';
import { addLayers, isBackground } from '../features/layers/ops';
import { transformLayer } from '../features/transform/layers';
import { switchTo } from './documents';

/** Dragging layers to another open document: resting on its tab brings it forward, dropping puts a copy there. */
interface Load { from: Session; layers: readonly Layer[]; /** Document point the pointer holds; null = the middle of the layers. */ at: Point | null }
/** Label following the pointer. */
export const carried = signal<{ x: number; y: number; text: string } | null>(null);
let load: Load | null = null, over: Session | undefined, timer = 0;

const rest = () => { clearTimeout(timer); over = undefined; };
/** Call on every move of a layer drag. `take` ends that drag and hands over what it was moving. */
export function overTab(e: PointerEvent, take: () => Load): void {
  const id = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-doc]')?.dataset.doc;
  const s = sessions.peek().find(x => String(x.id) === id && x !== session.peek());
  if (s === over) return;
  rest();
  if (!s) return;
  over = s;
  addEventListener('pointerup', rest, { once: true, capture: true });
  timer = window.setTimeout(() => {
    over = undefined;
    if (!load) begin(take(), e);
    switchTo(s);
  }, 300);
}
function begin(l: Load, e: PointerEvent): void {
  load = l;
  const text = l.layers.length > 1 ? `${l.layers.length} layers` : l.layers[0].name, stop = new AbortController(), on = { signal: stop.signal, capture: true };
  const move = (m: PointerEvent) => { carried.value = { x: m.clientX, y: m.clientY, text }; overTab(m, () => l); };
  const done = () => { stop.abort(); rest(); load = null; carried.value = null; };
  move(e);
  addEventListener('pointermove', move, on);
  addEventListener('pointerup', u => { done(); drop(l, u); }, on);
  addEventListener('pointercancel', done, on);
  addEventListener('keydown', k => { if (k.key === 'Escape') done(); k.preventDefault(); k.stopPropagation(); }, on);
}
function drop({ from, layers, at }: Load, e: PointerEvent): void {
  const s = session.peek(), hit = document.elementFromPoint(e.clientX, e.clientY)?.closest('.stage,.tab.active,.lay-list');
  if (!s || s === from || !hit) return;
  const d = s.committed.peek(), box = layers.reduce<Rect | null>((r, l) => union(r, layerBounds(l)), null), mid = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 }), b = hit.getBoundingClientRect();
  const to = hit.matches('.stage') ? xform(s.view.peek()).toDoc(e.clientX - b.left, e.clientY - b.top) : mid(docRect(d)), grip = hit.matches('.stage') && at ? at : box && mid(box);
  const m = translation(grip ? Math.round(to.x - grip.x) : 0, grip ? Math.round(to.y - grip.y) : 0);
  s.commit('Duplicate Layer', addLayers(d, layers.map(l => {
    const c = transformLayer({ ...cloneLayer(l), ...(isBackground(from.committed.peek(), l) ? { lockAlpha: false, lockPosition: false } : {}) } as Layer, m);
    return c.kind === 'fill' ? { ...c, image: renderFill(c.content, docRect(d)) } : c;
  })));
}
