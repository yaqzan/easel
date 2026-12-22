import { releaseShape, renderStyle } from '../core/effects';
import type { Rect } from '../core/geom';
import type { Layer, LayerEffectsInfo } from '../core/model';
import { layerBase } from '../core/model';
import { TILE, TileImage, type Pixels } from '../core/tiles';

export interface PackedImage { fill: number; ox: number; oy: number; keys: number[]; /** One per key, numbered across messages. */ ids: number[] }
export interface PackedLayer extends Pick<Layer, 'id' | 'visible' | 'opacity' | 'fill' | 'blend' | 'clip'> { effects: LayerEffectsInfo | null; mask: PackedImage | null; image: PackedImage | null; children: PackedLayer[] | null }
/** `tiles` holds the coverage of tiles the last message for this layer didn't have; null = solid. `first` = nothing said before counts. */
export type ToWorker = { layer: PackedLayer; canvas: Rect; tiles: [number, Pixels | null][]; first: boolean } | { drop: number[] };
/** The style's images. `tiles`: the ones that weren't in the last answer for this layer. */
export interface FromWorker { images: PackedImage[]; tiles: [number, Pixels][] }

/** What was last heard and said about a layer. */
interface Known { layer: Layer | null; canvas: Rect; tiles: Map<number, Pixels>; images: Map<string, TileImage>; said: Map<Pixels, number> }
const known = new Map<number, Known>(), SOLID: Pixels = new Uint8ClampedArray(TILE * TILE).fill(255);
let count = 0;

/** Renders layer styles off the main thread. Layers arrive as outlines only: nothing here depends on their colours. */
self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if ('drop' in m) { for (const id of m.drop) { const k = known.get(id); if (k?.layer) releaseShape(k.layer, k.canvas); known.delete(id); } return; }
  const old = m.first ? undefined : known.get(m.layer.id), sent = new Map(m.tiles), now: Known = { layer: null, canvas: m.canvas, tiles: new Map(), images: new Map(), said: new Map() };
  const image = (p: PackedImage): TileImage => {
    const name = `${p.fill} ${p.ox} ${p.oy} ${p.keys} ${p.ids}`;
    let im = now.images.get(name) ?? old?.images.get(name);
    for (const id of p.ids) { const t = sent.get(id); now.tiles.set(id, t === null ? SOLID : t ?? now.tiles.get(id) ?? old!.tiles.get(id)!); }
    im ??= new TileImage(1, p.fill, new Map(p.keys.map((k, i) => [k, now.tiles.get(p.ids[i])!])), p.ox, p.oy);
    now.images.set(name, im);
    return im;
  };
  const unpack = ({ mask, image: im, children, ...l }: PackedLayer): Layer => ({
    ...layerBase(''), ...l, mask: mask && { image: image(mask), enabled: true, linked: true },
    ...(children ? { kind: 'group', open: true, children: children.map(unpack) } : im ? { kind: 'raster', image: image(im) } : { kind: 'adjustment', adj: { type: 'invert' } }),
  }) as Layer;
  now.layer = unpack(m.layer);
  const tiles: [number, Pixels][] = [];
  const images = renderStyle(now.layer, m.canvas, old?.layer ?? null).map(({ ox, oy, fill, tiles: map }) => ({
    fill, ox, oy, keys: [...map.keys()], ids: [...map.values()].map(t => {
      let id = now.said.get(t) ?? old?.said.get(t);
      // A copy is handed over: the original is what the next version starts from.
      if (id === undefined) tiles.push([(id = ++count), t.slice()]);
      now.said.set(t, id);
      return id;
    }),
  }));
  known.set(m.layer.id, now);
  (self as unknown as { postMessage(m: FromWorker, t: Transferable[]): void }).postMessage({ images, tiles }, tiles.map(t => t[1].buffer));
};
