import { compositeLayers } from '../../core/composite';
import { effectPasses } from '../../core/effects';
import { inflate, isEmpty, outset, union, type Rect } from '../../core/geom';
import { activeLayers, docRect, effectiveMask, findLayer, groupLayer, hasPixels, insertAt, locate, rasterLayer, updateLayer, type Doc, type GroupLayer, type Layer, type RasterLayer } from '../../core/model';
import { TILE, TileImage } from '../../core/tiles';
import { rasterizeLayer } from '../vector/rasterize';
import { baseIndex, deleteLayers, fixClips, hasBackground, isBackground, runTop } from './ops';

/** Merging goes through the reference compositor, so the result looks exactly like the layers did. */

/** Everything a layer can paint, layer styles included, canvas or not. */
export function paintedBounds(ls: readonly Layer[]): Rect | null {
  let r: Rect | null = null;
  for (const l of ls) {
    if (!l.visible || l.kind === 'adjustment') continue;
    r = union(r, l.kind === 'group' ? paintedBounds(l.children) : l.image.bounds());
    if (l.effects && !l.effects.disabled) { const p = effectPasses(l); for (const e of [...p.below, ...p.above]) r = union(r, e.image.bounds()); }
  }
  return r;
}
const render = (ls: readonly Layer[], r: Rect | null = paintedBounds(ls)): TileImage => (r && !isEmpty(r) ? TileImage.from(4, outset(r), compositeLayers(ls, outset(r))) : TileImage.empty(4));

/** Flatten `ls` (stacking order) into one layer that takes the topmost one's place, or the lowest one's. */
function mergeSet(d: Doc, ls: readonly Layer[], name: string, at: 'top' | 'bottom'): Doc {
  const ids = new Set(ls.map(l => l.id)), low = ls[0], where = at === 'top' ? ls.at(-1)! : low;
  let baseIn = false;
  const parts = ls.map((l, i) => {
    let clip = l.clip;
    if (clip) { const p = locate(d, l.id)!; clip = ids.has(p.siblings[baseIndex(p.siblings, p.index)].id); }
    if (!l.clip || clip) baseIn = true;
    // The lowest layer has nothing under it here; its blend mode carries over to the result instead.
    return { ...l, clip, ...(i === 0 && l.blend !== 'pass through' ? { blend: 'normal' } : {}) } as Layer;
  });
  const onBackground = isBackground(d, low);
  const merged: RasterLayer = {
    ...rasterLayer(name, render(parts, onBackground ? docRect(d) : undefined)), clip: at === 'top' ? where.clip && !baseIn : low.clip, label: where.label,
    blend: low.blend === 'pass through' ? 'normal' : low.blend, ...(onBackground ? { lockAlpha: true, lockPosition: true, name: 'Background' } : {}),
  };
  let next = updateLayer(d, where.id, () => merged);
  next = fixClips(deleteLayers(next, [...ids].filter(i => i !== where.id)));
  return { ...next, active: [merged.id] };
}

/** Ctrl+E: the selected layers, a group, a clipping group, or the active layer into the one below. A string says why not. */
export function mergeDown(d: Doc): { doc: Doc; label: string } | string {
  const sel = activeLayers(d);
  if (!sel.length) return 'Select a layer first.';
  if (sel.length > 1) return sel.some(l => l.visible) ? { doc: mergeSet(d, sel, sel.at(-1)!.name, 'top'), label: 'Merge Layers' } : 'All the selected layers are hidden.';
  const l = sel[0], { siblings: s, index: i } = locate(d, l.id)!;
  if (!l.visible) return `"${l.name}" is hidden. Show it before merging.`;
  if (l.kind === 'group') return { doc: mergeSet(d, [l], l.name, 'top'), label: 'Merge Group' };
  const top = runTop(s, i);
  if (!l.clip && top > i) return { doc: mergeSet(d, s.slice(i, top + 1), l.name, 'bottom'), label: 'Merge Clipping Mask' };
  const below = s[i - 1];
  if (!below) return 'There is no layer below to merge with.';
  if (!below.visible) return `"${below.name}" is hidden. Show it before merging.`;
  if (!hasPixels(below)) return below.kind === 'group' ? `"${below.name}" is a group. Select both to merge them.` : `"${below.name}" is an adjustment layer. Select both to merge them.`;
  return { doc: mergeSet(d, [below, l], below.name, 'bottom'), label: 'Merge Down' };
}

/** What stays behind when everything visible is merged: hidden layers, still in their groups. */
const hiddenOnly = (ls: readonly Layer[]): Layer[] => ls.flatMap(l => {
  if (!l.visible) return [l];
  const kids = l.kind === 'group' ? hiddenOnly(l.children) : [];
  return kids.length ? [{ ...l, children: kids } as GroupLayer] : [];
});
export const anyHidden = (ls: readonly Layer[]): boolean => ls.some(l => !l.visible || (l.kind === 'group' && anyHidden(l.children)));

export function mergeVisible(d: Doc): Doc | null {
  const low = d.layers.findIndex(l => l.visible);
  if (low < 0) return null;
  const onBg = low === 0 && hasBackground(d), named = findLayer(d, d.active.at(-1) ?? -1);
  const merged = { ...rasterLayer(named?.name ?? 'Merged', render(d.layers, onBg ? docRect(d) : undefined)), ...(onBg ? { name: 'Background', lockAlpha: true, lockPosition: true } : {}) };
  const rest = hiddenOnly(d.layers);
  return fixClips({ ...insertAt({ ...d, layers: rest }, null, low, [merged]), active: [merged.id] });
}
export const stampImage = (d: Doc): TileImage => render(d.layers, docRect(d));

export function flatten(d: Doc): Doc {
  const r = docRect(d), px = compositeLayers(d.layers, r);
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a === 255) continue;
    for (let c = 0; c < 3; c++) px[i + c] = 255 + (px[i + c] - 255) * a / 255;
    px[i + 3] = 255;
  }
  const l = { ...rasterLayer('Background', TileImage.from(4, r, px)), lockAlpha: true, lockPosition: true };
  return { ...d, layers: [l], active: [l.id] };
}

/** Text, shape, fill and smart object layers become plain pixels; a vector mask becomes a pixel mask. */
export function rasterized(l: Layer): Layer {
  const m = l.vectorMask ? effectiveMask(l) : null;
  const mask = l.vectorMask ? (m ? { image: m, enabled: true, linked: l.mask?.linked ?? true } : l.mask) : l.mask;
  if (!hasPixels(l)) return { ...l, vectorMask: null, mask };
  return { ...rasterizeLayer(l), vectorMask: null, mask };
}
export const canRasterize = (l: Layer) => l.kind === 'text' || l.kind === 'shape' || l.kind === 'fill' || !!l.vectorMask || !!l.psd?.smartObject;

/** Multiply alpha by coverage (or its inverse). */
export function maskPixels(img: TileImage, cover: TileImage, invert = false): TileImage {
  const r = img.bounds();
  if (!r) return img;
  return img.edit(inflate(r, 0), (t, tr) => {
    const m = cover.read(tr);
    for (let i = 0; i < TILE * TILE; i++) { const k = invert ? 255 - m[i] : m[i]; if (k < 255) t[i * 4 + 3] = (t[i * 4 + 3] * k + 127) / 255; }
  });
}
export const invertMask = (m: TileImage): TileImage => new TileImage(1, 255 - m.fill, new Map([...m.tiles].map(([k, t]) => { const n = new Uint8ClampedArray(t.length); for (let i = 0; i < n.length; i++) n[i] = 255 - t[i]; return [k, n]; })), m.ox, m.oy);

/** Wrap the selected layers in a group where the topmost of them sits. */
export function groupLayers(d: Doc, name: string): Doc {
  const sel = activeLayers(d), top = sel.at(-1)!, allClipped = sel.every(l => l.clip);
  const g = groupLayer(name, sel.map((l, i) => (l.clip && sel.slice(0, i).every(x => x.clip) ? { ...l, clip: false } : l)));
  g.clip = allClipped;
  const rest = sel.filter(l => l !== top).map(l => l.id);
  return fixClips({ ...updateLayer(rest.length ? deleteLayers(d, rest) : d, top.id, () => g), active: [g.id] });
}
