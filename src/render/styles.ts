import { adoptPasses, effectPasses, hasEffects, NO_EFFECTS, readyPasses, withPasses, type EffectPasses } from '../core/effects';
import type { Rect } from '../core/geom';
import { effectiveMask, type Layer } from '../core/model';
import { TILE, TileImage, type Pixels } from '../core/tiles';
import type { FromWorker, PackedImage, PackedLayer, ToWorker } from './styleWorker';

/** One styled layer as the worker knows it: both sides remember the tiles of the last exchange, so only new ones travel. */
interface Link { layer: Layer; passes: EffectPasses; sent?: Map<Pixels, number>; got?: Map<number, Pixels> }

/**
 * Layer styles for the screen. Rendering one can take a second on a big layer, so it happens in a worker,
 * one job at a time and always for the latest state; until it is done the layer keeps its previous style.
 * A document seen for the first time waits for its styles. Export and merging don't come through here.
 */
export class Styles {
  private worker: Worker | null = null;
  private broken = false;
  private readonly links = new Map<number, Link>();
  private want = new Map<number, Layer>();
  private job: { layer: Layer; canvas: Rect; link?: Link; sent: Map<Pixels, number>; /** The layer went away meanwhile. */ dropped?: true } | null = null;
  private lastId = 0;
  private count = 0;
  private known = new Set<number>();
  private waiting: (() => void)[] = [];
  private readonly standIns = new WeakMap<Layer, { layer: Layer; children: readonly Layer[] | null; passes: EffectPasses | null }>();
  constructor(private readonly redraw: () => void) {}

  /** The layers to draw now: those whose style isn't ready are replaced by a copy carrying the previous one. */
  resolve(layers: readonly Layer[], canvas: Rect): readonly Layer[] {
    const now = this.broken || !layers.some(l => this.known.has(l.id)), seen = new Set<number>();
    this.known = new Set(layers.map(l => l.id));
    this.want = new Map();
    const all = (ls: readonly Layer[], shown: boolean): readonly Layer[] => { const out = ls.map(l => one(l, shown && l.visible)); return out.every((l, i) => l === ls[i]) ? ls : out; };
    const one = (l: Layer, shown: boolean): Layer => {
      const kids = l.kind === 'group' ? all(l.children, shown) : null, children = l.kind === 'group' && kids !== l.children ? kids : null;
      let passes: EffectPasses | null = null, ready = true;
      if (hasEffects(l)) {
        const link = this.links.get(l.id);
        seen.add(l.id);
        passes = readyPasses(l, canvas, link?.layer ?? null) ?? (now && shown ? effectPasses(l, canvas) : null);
        ready = !!passes;
        if (passes) this.links.set(l.id, { ...link, layer: l, passes });
        else { passes = link?.passes ?? NO_EFFECTS; if (shown) this.want.set(l.id, l); }
      }
      if (ready && !children) return l;
      const was = this.standIns.get(l);
      if (was && was.passes === passes && (was.children === children || (!!was.children && !!children && was.children.every((c, i) => c === children[i])))) return was.layer;
      const changed = children ? { ...l, children } as Layer : l, layer = passes ? withPasses(changed, passes) : changed;
      this.standIns.set(l, { layer, children, passes });
      return layer;
    };
    const out = all(layers, true), gone = [...this.links.keys()].filter(id => !seen.has(id));
    for (const id of gone) { this.links.delete(id); if (this.job?.layer.id === id) this.job.dropped = true; }
    if (gone.length) this.worker?.postMessage({ drop: gone } satisfies ToWorker);
    this.next(canvas);
    return out;
  }
  /** Resolves once everything on screen has its own style. */
  settled(): Promise<void> { return this.job || this.want.size ? new Promise(ok => this.waiting.push(ok)) : Promise.resolve(); }
  dispose(): void { this.worker?.terminate(); this.worker = null; }

  private next(canvas: Rect): void {
    if (this.job) return;
    // Take turns, so one layer being edited doesn't hold up the others.
    const id = [...this.want.keys()].find(i => i !== this.lastId) ?? [...this.want.keys()][0], layer = this.want.get(id);
    if (!layer) { for (const ok of this.waiting.splice(0)) ok(); return; }
    this.lastId = id;
    if (!this.worker) {
      this.worker = new Worker(new URL('./styleWorker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.receive(e.data);
      this.worker.onerror = e => { console.error('style worker', e.message); this.broken = true; this.job = null; this.redraw(); };
    }
    const link = this.links.get(id), sent = new Map<Pixels, number>(), tiles: [number, Pixels | null][] = [];
    const image = (im: TileImage): PackedImage => ({
      fill: im.fill, ox: im.ox, oy: im.oy, keys: [...im.tiles.keys()], ids: [...im.tiles.values()].map(t => {
        let n = sent.get(t) ?? link?.sent?.get(t);
        if (n === undefined) tiles.push([(n = ++this.count), outline(t, im.ch)]);
        sent.set(t, n);
        return n;
      }),
    });
    const pack = (l: Layer): PackedLayer => {
      const m = effectiveMask(l), { visible, opacity, fill, blend, clip, effects } = l;
      return { id: l.id, visible, opacity, fill, blend, clip, effects, mask: m && image(m), image: l.kind === 'group' || l.kind === 'adjustment' ? null : image(l.image), children: l.kind === 'group' ? l.children.map(pack) : null };
    };
    const packed = pack(layer);
    this.job = { layer, canvas, link, sent };
    this.worker.postMessage({ layer: packed, canvas, tiles, first: !link?.sent } satisfies ToWorker, tiles.flatMap(([, t]) => (t ? [t.buffer] : [])));
  }
  private receive({ images, tiles }: FromWorker): void {
    const { layer, canvas, sent, link, dropped } = this.job!, fresh = new Map(tiles), got = new Map<number, Pixels>();
    this.job = null;
    const passes = adoptPasses(layer, canvas, images.map(({ ox, oy, keys, ids }) => new TileImage(4, 0, new Map(keys.map((k, i) => { const t = fresh.get(ids[i]) ?? link!.got!.get(ids[i])!; got.set(ids[i], t); return [k, t] as const; })), ox, oy)));
    if (!dropped) this.links.set(layer.id, { layer, passes, sent, got });
    this.redraw();
  }
}
/** Just the alpha of a tile, or null when it is solid. */
function outline(t: Pixels, ch: 1 | 4): Pixels | null {
  const a = new Uint8ClampedArray(TILE * TILE);
  let solid = true;
  for (let i = 0, j = ch - 1; i < a.length; i++, j += ch) { const v = (a[i] = t[j]); if (v !== 255) solid = false; }
  return solid ? null : a;
}
