import { editTarget, type EditTarget } from '../../app/target';
import type { Session } from '../../app/session';
import { bg, fg, notify } from '../../app/state';
import { modal } from '../../app/tools';
import { stageSize, xform } from '../../app/view';
import { FILTERS, outputRect, type Env, type FilterId, type Src, type Values } from '../../core/filters';
import { intersect, isEmpty, outset, rectOfPoints, union, type Rect } from '../../core/geom';
import { docRect } from '../../core/model';
import { writeThrough } from '../../core/pixels';
import { TILE, TileImage, tileKey, type Pixels } from '../../core/tiles';
import { unchanged } from '../adjust/live';
import type { FromWorker, ToWorker } from './worker';

interface Task { out: Rect; p: Values; seed: number; done(data: Uint8ClampedArray<ArrayBuffer>): void }
/** `owner` = whose source the worker holds. */
interface Slot { w: Worker; busy: boolean; task: Task | null; owner: FilterRun | null }
const slots: Slot[] = [];
/** The run being worked on. The workers outlive it, so only this and `owner` may point at it: a closed document has to be freed. */
let active: FilterRun | null = null;
function newSlot(): Slot {
  const slot: Slot = { w: new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }), busy: false, task: null, owner: null };
  const answer = (data: FromWorker) => { const { task, owner } = slot; slot.busy = false; slot.task = null; if (task) owner!.receive(task, data); active?.pump(); };
  slot.w.onmessage = (e: MessageEvent<FromWorker>) => answer(e.data);
  slot.w.onerror = e => answer({ error: e.message || 'the filter worker stopped' });
  return slot;
}
/** Workers each keep a copy of the source and need scratch space for a tile with its surroundings: fewer of them when either is big. */
const poolSize = (source: number, tile: number) => Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1, Math.floor(6e8 / source), Math.floor(2e9 / (tile * 40))));

const NOWHERE = 1e7;

/**
 * One filter being applied: cuts the output into tile-aligned pieces, computes what is on screen first,
 * and keeps the finished pieces so OK only has to do the rest. New values make older results worthless;
 * they are dropped when they arrive.
 */
export class FilterRun {
  private readonly src: Src;
  private readonly env: Env;
  private readonly seed = Math.floor(Math.random() * 1e6);
  private readonly bounds: Rect;
  private readonly clip: Rect | null;
  private readonly canvas: Rect;
  private ver = 0;
  private p: Values = {};
  private out: Rect | null = null;
  private todo: Rect[] = [];
  private open = 0;
  /** Pixels a worker reads for one piece. */
  private tile = 0;
  private tiles = new Map<number, Pixels | null>();
  private pane: { r: Rect; done(px: Pixels): void } | null = null;
  private raf = 0;
  private later = 0;
  private live = false;
  private finishing: { ok(): void; fail(e: Error): void } | null = null;
  private dead = false;

  private constructor(readonly s: Session, readonly id: FilterId, readonly target: EditTarget) {
    const d = s.committed.peek(), def = FILTERS[id], { image, selection } = target;
    this.canvas = docRect(d);
    const b = image.bounds();
    this.bounds = image.ch === 1 ? (target.kind === 'mask' && b ? union(b, this.canvas)! : this.canvas) : b ?? { ...this.canvas, w: 1, h: 1 };
    const r = this.bounds, c = this.canvas, all = image.ch === 1;
    const rep = def.spreads && !all ? [false, false, false, false] as const : [all || r.x <= c.x, all || r.y <= c.y, all || r.x + r.w >= c.w, all || r.y + r.h >= c.h] as const;
    this.src = { ch: image.ch, r, data: image.read(r), rep };
    const sb = selection?.bounds() ?? null;
    this.env = { frame: sb ?? c, fg: { ...fg.peek() }, bg: { ...bg.peek() }, seed: 0, sel: def.measures && selection ? selection.read(r) : undefined };
    // Where the source repeats its edge, the result must stop there too.
    const x0 = rep[0] ? r.x : -NOWHERE, y0 = rep[1] ? r.y : -NOWHERE, x1 = rep[2] ? r.x + r.w : NOWHERE, y1 = rep[3] ? r.y + r.h : NOWHERE;
    this.clip = target.lockAlpha || all ? r : def.makes ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  /** A run on whatever is being edited, or a sentence saying why not. */
  static start(s: Session, id: FilterId): FilterRun | string {
    const t = editTarget(s);
    if (typeof t === 'string') return t;
    if (t.kind === 'pixels' && !t.image.bounds() && !FILTERS[id].makes) return 'This layer is empty, so there is nothing to filter.';
    if (t.kind === 'pixels' && !t.image.bounds() && t.lockAlpha) return 'This layer is empty and its transparency is locked.';
    return new FilterRun(s, id, t);
  }

  /** Middle of the filtered content: where a preview pane should start. */
  get centre() { const r = this.target.selection?.bounds() ?? this.target.image.bounds() ?? this.canvas, v = intersect(r, this.canvas), q = isEmpty(v) ? r : v; return { x: q.x + q.w / 2, y: q.y + q.h / 2 }; }
  /** Would these values change anything at all? */
  region(p: Values): Rect { return outputRect(FILTERS[this.id], p, this.bounds, this.env.frame, { sel: this.target.selection?.bounds() ?? null, clip: this.clip, canvas: this.canvas }); }

  set(p: Values): void {
    this.ver++; this.p = p; this.open = 0;
    const def = FILTERS[this.id], out = (this.out = this.region(p)), { image, selection } = this.target;
    const reach = def.reach?.(p) ?? 0, step = Math.max(3, Math.min(8, Math.ceil((2 * reach) / TILE))) * TILE, { ox, oy } = image;
    this.todo = []; this.tile = (step + 2 * reach) ** 2;
    if (!isEmpty(out)) for (let y = Math.floor((out.y - oy) / step) * step + oy; y < out.y + out.h; y += step) for (let x = Math.floor((out.x - ox) / step) * step + ox; x < out.x + out.w; x += step) {
      const r = intersect({ x, y, w: step, h: step }, out);
      let used = !selection;
      selection?.eachTile(r, () => { used = true; });
      if (used) this.todo.push(r);
    }
    // Pieces of the last preview that the new values no longer reach go back to the original.
    const keep = new Set<number>();
    for (const r of this.todo) this.eachKey(r, k => keep.add(k));
    for (const k of this.tiles.keys()) if (!keep.has(k)) this.tiles.delete(k);
    if (this.live) this.show();
    this.pump();
  }
  /** Turn the canvas preview on or off. */
  preview(on: boolean): void {
    this.live = on;
    if (on) { this.show(); this.pump(); } else { cancelAnimationFrame(this.raf); this.raf = 0; this.s.preview(null); }
  }
  /** The preview pane wants region r. done is called now with what is known, and again when it is finished. */
  look(r: Rect, done: (px: Pixels) => void): void {
    done(this.image().read(r));
    this.pane = { r, done };
    this.pump();
  }
  original(r: Rect): Pixels { return this.target.image.read(r); }
  /** The view moved: there may be new pieces on screen. */
  pump(): void {
    if (this.dead) return;
    active = this;
    const n = poolSize(this.src.data.length, this.tile);
    while (slots.length < n) slots.push(newSlot());
    let handed = false;
    // Slots that already hold the source go first; handing it over copies the whole layer.
    for (const slot of slots.slice(0, n).sort((a, b) => +(b.owner === this) - +(a.owner === this))) {
      if (slot.busy) continue;
      if (slot.owner !== this) {
        // One copy per turn of the event loop, so opening a filter on a huge layer doesn't freeze the page.
        if (handed) { this.later ||= window.setTimeout(() => { this.later = 0; this.pump(); }); return; }
        handed = true;
      }
      const task = this.next();
      if (!task) return;
      this.send(slot, task);
    }
  }
  /** Compute everything that is left, then add the undo step. */
  async finish(): Promise<void> {
    await new Promise<void>((ok, fail) => { this.finishing = { ok, fail }; this.pump(); this.settle(); });
    // Without a dialog in the way there may be a brush stroke or a transform going on: let it end first.
    while (!this.live && (this.s.previewing || modal.peek())) await new Promise(requestAnimationFrame);
    if (this.dead) return;
    const image = this.image(), d = this.s.committed.peek(), { label } = FILTERS[this.id];
    this.dispose();
    if (unchanged(this.target, d)) this.s.commit(label, this.target.put(d, image));
    else notify(`The layer changed while ${label} was running, so nothing was applied.`, 'error');
  }
  /** Stop and put the document back as it was. */
  cancel(): void { this.dispose(); this.s.preview(null); }

  private dispose() {
    this.dead = true; this.todo = []; this.pane = null; this.finishing = null;
    cancelAnimationFrame(this.raf); this.raf = 0;
    if (active === this) active = null;
    for (const s of slots) if (s.owner === this) { s.owner = s.task = null; s.w.postMessage({ src: null, env: this.env } satisfies ToWorker); }
  }
  private eachKey(r: Rect, fn: (k: number) => void) {
    const { ox, oy } = this.target.image;
    for (let y = Math.floor((r.y - oy) / TILE); y * TILE + oy < r.y + r.h; y++) for (let x = Math.floor((r.x - ox) / TILE); x * TILE + ox < r.x + r.w; x++) fn(tileKey(x, y));
  }
  private merge(img: TileImage, r: Rect, data: ArrayLike<number>) { return writeThrough(img, r, data, this.target.selection, this.target.lockAlpha); }
  private next(): Task | null {
    const { ver, p } = this, seed = typeof p.seed === 'number' ? p.seed : this.seed;
    if (this.pane && this.out) {
      const { r, done } = this.pane, out = intersect(r, this.out);
      this.pane = null;
      if (isEmpty(out)) done(this.original(r));
      else return { out, p, seed, done: data => { if (ver === this.ver) done(this.merge(this.target.image, out, data).read(r)); } };
    }
    if (!this.live && !this.finishing) return null;
    const v = this.finishing ? null : this.visible(), i = v ? this.todo.findIndex(r => !isEmpty(intersect(r, v))) : 0;
    const out = this.todo[i];
    if (!out) return null;
    this.todo.splice(i, 1); this.open++;
    return {
      out, p, seed, done: data => {
        if (ver !== this.ver) return;
        this.open--;
        const { tiles } = this.merge(this.target.image, out, data);
        this.eachKey(out, k => this.tiles.set(k, tiles.get(k) ?? null));
        if (this.live) this.show();
        this.settle();
      },
    };
  }
  private send(slot: Slot, task: Task) {
    if (slot.owner !== this) { slot.owner = this; slot.w.postMessage({ src: this.src, env: this.env } satisfies ToWorker); }
    slot.busy = true; slot.task = task;
    slot.w.postMessage({ id: this.id, out: task.out, p: task.p, seed: task.seed } satisfies ToWorker);
  }
  receive(task: Task, data: FromWorker) { if ('error' in data) this.fail(new Error(data.error)); else task.done(data.data); }
  private fail(e: Error) { console.error(this.id, e); this.todo = []; this.finishing?.fail(e); }
  private settle() { if (this.finishing && !this.todo.length && !this.open) this.finishing.ok(); }
  private image(): TileImage {
    const { image } = this.target;
    if (!this.tiles.size) return image;
    const m = new Map(image.tiles);
    for (const [k, t] of this.tiles) if (t) m.set(k, t); else m.delete(k);
    return new TileImage(image.ch, image.fill, m, image.ox, image.oy);
  }
  private show() { this.raf ||= requestAnimationFrame(() => { this.raf = 0; if (this.live && !this.dead) this.s.preview(this.target.put(this.s.committed.peek(), this.image())); }); }
  private visible(): Rect {
    const v = xform(this.s.view.peek()), { w, h } = stageSize.peek();
    return outset(rectOfPoints([v.toDoc(0, 0), v.toDoc(w, 0), v.toDoc(w, h), v.toDoc(0, h)]));
  }
}
