import { effect } from '@preact/signals';
import type { Session } from '../../app/session';
import { editTarget, type EditTarget } from '../../app/target';
import { stageSize, xform } from '../../app/view';
import { adjuster } from '../../core/adjust';
import { luma } from '../../core/adjust/mix';
import { editTile, pixelOp, type PixelOp } from '../../core/adjust/ops';
import { intersect, isEmpty, outset, type Rect, rectOfPoints, union } from '../../core/geom';
import { adjustLayer, docRect, findLayer, hasPixels, insertAbove, type Adjustment, type AdjustLayer, type Doc } from '../../core/model';
import { writeThrough } from '../../core/pixels';
import { type Pixels, TileImage } from '../../core/tiles';
import { onGPU } from '../../render';
import type { FromWorker, TileJob, ToWorker } from './worker';

/** A tile to compute. Tiles that share pixels (a solid Background) are computed once: `keys` lists every place it goes. */
interface Unit extends TileJob { keys: number[] }
/** Up to this many tiles, one pass on the main thread is quicker than a round trip. */
const LOCAL = 12;
/** Milliseconds without a new setting before the real pixels are worked out behind a GPU preview. */
const REST = 150;
/** Unique across dialogs, so a late answer from a closed one is recognised. */
let runs = 0;
let pool: Worker[] | null = null;
const workers = () => (pool ??= Array.from({ length: Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)) }, () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })));

/** Every tile the edit can change. */
function unitsOf(t: EditTarget, shared: boolean): Unit[] {
  const { image, selection } = t, out: Unit[] = [], seen = new Map<Pixels, Unit>(), limit = selection?.fill ? null : selection?.bounds();
  if (selection && !selection.fill && !limit) return out;
  for (const [k, tile] of image.tiles) {
    const r = image.tileRect(k);
    if (limit && isEmpty(intersect(r, limit))) continue;
    const same = shared && !selection ? seen.get(tile) : undefined;
    if (same) { same.keys.push(k); continue; }
    let sel = selection?.read(r) ?? null;
    if (sel) { if (sel.every(v => v === 255)) sel = null; else if (sel.every(v => !v)) continue; }
    const u: Unit = { id: out.length, tile, sel, x: r.x, y: r.y, keys: [k] };
    seen.set(tile, u); out.push(u);
  }
  return out;
}
/** Masks and quick mask: the adjustment is one curve over grey. */
function editMask(t: EditTarget, canvas: Rect, adj: Adjustment): TileImage {
  const { image, selection } = t, px = new Uint8ClampedArray(1024).map((_, i) => ((i & 3) === 3 ? 255 : i >> 2));
  adjuster(adj)(px);
  const map = Uint8Array.from({ length: 256 }, (_, i) => luma(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]));
  // A mask is `fill` everywhere it has no tiles. All-or-nothing results can flip that; anything else is written out over the canvas.
  const outside = map[image.fill], flip = t.kind === 'mask' && !selection && (outside === 0 || outside === 255);
  if (flip) return new TileImage(1, outside, new Map([...image.tiles].map(([k, v]) => [k, v.map(x => map[x])])), image.ox, image.oy);
  const r = selection ? selection.bounds() : outside === image.fill ? image.tileBounds() : union(image.tileBounds(), canvas);
  return r ? writeThrough(image, r, image.read(r).map(v => map[v]), selection) : image;
}
/** The target, or a sentence saying why there is nothing to adjust. */
function start(s: Session, op: PixelOp['kind']): EditTarget | string {
  const t = editTarget(s);
  if (typeof t === 'string') return t;
  if (t.kind !== 'pixels') return op === 'shadows' ? 'Shadows/Highlights works on layer pixels. Click the layer thumbnail first.' : t;
  const b = t.image.bounds();
  if (!b) return 'This layer is empty, so there is nothing to adjust.';
  if (t.selection && !t.selection.fill) { const q = t.selection.bounds(); if (!q || isEmpty(intersect(q, b))) return 'The selected area has no pixels on this layer.'; }
  return t;
}
/** Is the image the edit started from still the one in the document? */
export function unchanged(t: EditTarget, d: Doc): boolean {
  const l = t.layerId == null ? null : findLayer(d, t.layerId);
  return (t.kind === 'quickmask' ? d.selection ?? t.image : t.kind === 'mask' ? l?.mask?.image : l && hasPixels(l) ? l.image : null) === t.image;
}
const merge = (img: TileImage, units: readonly Unit[], tiles: ReadonlyMap<number, Pixels>) => {
  const m = new Map(img.tiles);
  for (const u of units) { const p = tiles.get(u.id); if (p) for (const k of u.keys) m.set(k, p); }
  return new TileImage(img.ch, img.fill, m, img.ox, img.oy);
};

/** Apply an adjustment at once, as one undo step. `pick` may look at the target to decide the settings. Returns a sentence when it can't. */
export function applyNow(s: Session, label: string, pick: (t: EditTarget) => Adjustment | string): string | null {
  const t = start(s, 'adjust');
  if (typeof t === 'string') return t;
  const adj = pick(t);
  if (typeof adj === 'string') return adj;
  const d = s.committed.peek();
  if (t.image.ch === 1) { s.commit(label, t.put(d, editMask(t, docRect(d), adj))); return null; }
  const units = unitsOf(t, true), fn = pixelOp({ kind: 'adjust', adj });
  s.commit(label, t.put(d, merge(t.image, units, new Map(units.map(u => [u.id, editTile(u.tile, u.x, u.y, u.sel, fn)])))));
  return null;
}

/**
 * An adjustment being tried out in a dialog. Work happens in workers, one pass at a time and never queued:
 * what is on screen first, shown in one go, then the rest while nothing changes. New settings replace
 * waiting ones, so the preview runs as fast as the machine allows and OK usually has nothing left to do.
 *
 * On a GPU a plain layer is previewed as if it had a clipped adjustment layer on top, which looks the same and
 * costs nothing however big the layer is. The real pixels are then worked out once the settings rest.
 */
export class LiveEdit {
  private readonly units: Unit[];
  private readonly local: boolean;
  private op: PixelOp | null = null;
  private ver = 0;
  /** Finished tiles, all from settings version `frame.ver`. */
  private frame = { ver: 0, tiles: new Map<number, Pixels>() };
  /** Replies still to come for pass `current`. */
  private waiting = 0;
  private current = 0;
  private live = true;
  private raf = 0;
  private finishing: (() => void) | null = null;
  private dead = false;
  private readonly unwatch: () => void;
  private readonly glass: AdjustLayer | null = null;
  private rest: ReturnType<typeof setTimeout> | undefined;

  private constructor(readonly s: Session, readonly target: EditTarget, shared: boolean) {
    this.units = target.image.ch === 4 ? unitsOf(target, shared) : [];
    this.local = this.units.length <= LOCAL;
    const l = target.kind === 'pixels' && target.layerId != null ? findLayer(s.committed.peek(), target.layerId) : null;
    // A clipped layer has nothing of its own to clip to, and styles are drawn from finished pixels.
    if (l && !l.clip && !l.effects && onGPU.peek()) this.glass = { ...adjustLayer('', { type: 'invert' }), clip: true, mask: target.selection && { image: target.selection, enabled: true, linked: false } };
    if (!this.local) {
      const w = workers();
      w.forEach((x, i) => {
        x.onmessage = (e: MessageEvent<FromWorker>) => this.receive(e.data);
        x.onerror = e => { console.error('adjust worker', e.message); if (!this.dead && !this.broken) { this.broken = true; this.waiting = 0; this.incoming = []; this.pump(); } };
        x.postMessage({ load: this.units.filter(u => u.id % w.length === i).map(({ id, tile, sel, x, y }) => ({ id, tile, sel, x, y })) } satisfies ToWorker);
      });
    }
    this.unwatch = effect(() => { s.view.value; this.pump(); });
  }
  private broken = false;
  static start(s: Session, kind: PixelOp['kind'] = 'adjust'): LiveEdit | string {
    const t = start(s, kind);
    return typeof t === 'string' ? t : new LiveEdit(s, t, kind === 'adjust');
  }

  set(op: PixelOp): void {
    this.op = op; this.ver = ++runs;
    clearTimeout(this.rest); this.rest = undefined;
    if (!this.onGlass()) { this.pump(); return; }
    this.paint();
    this.rest = setTimeout(() => { this.rest = undefined; this.pump(); }, REST);
  }
  private onGlass = () => !!this.glass && this.op?.kind === 'adjust';
  show(on: boolean): void {
    this.live = on;
    if (on) { this.pump(); this.paint(); } else { cancelAnimationFrame(this.raf); this.raf = 0; this.s.preview(null); }
  }
  cancel(): void { this.dispose(); this.s.preview(null); }
  /** Finish what is left and add the undo step. False when the layer changed underneath the dialog. */
  async finish(label: string): Promise<boolean> {
    if (this.op) await new Promise<void>(ok => { this.finishing = ok; this.pump(); });
    const { s, target: t } = this, d = s.committed.peek(), img = this.image();
    this.cancel();
    if (!unchanged(t, d)) return false;
    if (img !== t.image) s.commit(label, t.put(d, img));
    return true;
  }

  private dispose() {
    this.dead = true;
    this.unwatch();
    clearTimeout(this.rest);
    cancelAnimationFrame(this.raf);
    // The pool outlives this edit and must not keep it, and its document, in memory.
    if (!this.local) for (const w of workers()) { w.onmessage = w.onerror = null; w.postMessage({ load: [] } satisfies ToWorker); }
  }
  private done = (u: Unit) => this.frame.ver === this.ver && this.frame.tiles.has(u.id);
  private pump() {
    const { op } = this;
    // Settings still moving: the GPU is showing them, so the pixels can wait.
    if (this.dead || !op || this.waiting || (!this.live && !this.finishing) || (this.rest && !this.finishing)) return;
    if (this.target.image.ch === 1) {
      if (this.frame.ver !== this.ver) { this.frame = { ver: this.ver, tiles: new Map() }; this.paint(); }
      this.finishing?.();
      return;
    }
    let todo = this.units.filter(u => !this.done(u));
    if (!todo.length) { this.finishing?.(); return; }
    if (!this.finishing) {
      const v = this.visible(), near = todo.filter(u => u.keys.some(k => !isEmpty(intersect(this.target.image.tileRect(k), v))));
      // Off-screen tiles go in small batches, so a new setting never waits long.
      todo = near.length ? near : todo.slice(0, 32);
    }
    this.current = this.ver;
    if (this.local || this.broken) {
      const go = () => {
        const fn = pixelOp(this.op!);
        this.current = this.ver;
        this.receive({ run: this.ver, out: todo.map(u => [u.id, editTile(u.tile, u.x, u.y, u.sel, fn)]) });
      };
      this.waiting = 1;
      if (this.finishing) go(); else requestAnimationFrame(go);
      return;
    }
    const w = workers();
    w.forEach((x, i) => {
      const ids = todo.filter(u => u.id % w.length === i).map(u => u.id);
      if (ids.length) { this.waiting++; x.postMessage({ op, ids, run: this.ver } satisfies ToWorker); }
    });
  }
  private incoming: [number, Pixels][] = [];
  private receive({ run, out }: FromWorker) {
    if (this.dead || run !== this.current) return;
    this.incoming.push(...out);
    if (--this.waiting > 0) return;
    if (this.frame.ver !== run) this.frame = { ver: run, tiles: new Map() };
    for (const [id, t] of this.incoming) this.frame.tiles.set(id, t);
    this.incoming = [];
    if (!this.onGlass()) this.paint();
    // Leave the stack first: a local pass would otherwise recurse through every batch.
    if (this.finishing) this.pump(); else setTimeout(() => this.pump(), 0);
  }
  private image(): TileImage {
    const { target: t, op } = this;
    if (t.image.ch === 1) return op?.kind === 'adjust' ? editMask(t, docRect(this.s.committed.peek()), op.adj) : t.image;
    return this.frame.tiles.size ? merge(t.image, this.units, this.frame.tiles) : t.image;
  }
  private paint() {
    if (this.live) this.raf ||= requestAnimationFrame(() => {
      this.raf = 0;
      if (!this.live || this.dead) return;
      const d = this.s.committed.peek(), { op } = this;
      if (this.glass && op?.kind === 'adjust') this.s.preview({ ...insertAbove(d, this.target.layerId, [{ ...this.glass, adj: op.adj }]), active: d.active }, d);
      else this.s.preview(this.target.put(d, this.image()));
    });
  }
  private visible(): Rect {
    const v = xform(this.s.view.peek()), { w, h } = stageSize.peek();
    return outset(rectOfPoints([v.toDoc(0, 0), v.toDoc(w, 0), v.toDoc(w, h), v.toDoc(0, h)]));
  }
}
