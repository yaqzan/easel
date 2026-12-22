import { activeLayer, activeLayers, cloneLayer, findLayer, insertAt, locate, removeLayers, updateLayer, walk, type Doc, type GroupLayer, type Layer } from '../../core/model';

/** Layer tree surgery: pure Doc -> Doc functions that keep clipping groups and the Background layer valid. */

type List = readonly Layer[];
/** "Directly above sibling `above`" inside `parent` (null = top level). above null = at the bottom. */
export interface Slot { parent: number | null; above: number | null }

/** The locked bottom layer. */
export const isBackground = (d: Doc, l: Layer | null | undefined): boolean =>
  !!l && l === d.layers[0] && l.kind === 'raster' && (l.name === 'Background' || l.psd?.raw.nameSource === 'bgnd') && l.lockPosition && l.lockAlpha;
export const hasBackground = (d: Doc) => isBackground(d, d.layers[0]);
export function unlockBackground(d: Doc): Doc {
  if (!hasBackground(d)) return d;
  let n = 0;
  walk(d.layers, l => { if (l.name === `Layer ${n}`) n++; });
  return updateLayer(d, d.layers[0].id, { name: `Layer ${n}`, lockAlpha: false, lockPosition: false, lockPixels: false });
}

/** Index of the layer the one at i is clipped to (i itself when it isn't clipped). */
export function baseIndex(s: List, i: number): number { while (i > 0 && s[i].clip) i--; return i; }
/** Index of the topmost layer of the clipping group i belongs to. */
export function runTop(s: List, i: number): number { while (s[i + 1]?.clip) i++; return i; }

/** Rebuild every sibling list, children first, keeping identity where nothing changed. */
function eachList(ls: List, fn: (ls: List) => List): List {
  let changed = false;
  const out = ls.map(l => {
    if (l.kind !== 'group') return l;
    const c = eachList(l.children, fn);
    if (c === l.children) return l;
    changed = true;
    return { ...l, children: c };
  });
  return fn(changed ? out : ls);
}
/** The bottom layer of a list has nothing to clip to. */
export const fixClips = (d: Doc): Doc => {
  const layers = eachList(d.layers, ls => (ls[0]?.clip ? [{ ...ls[0], clip: false }, ...ls.slice(1)] : ls));
  return layers === d.layers ? d : { ...d, layers };
};

/** Panel rows, top to bottom; closed groups hide their children. */
export interface RowInfo { layer: Layer; parent: GroupLayer | null; depth: number; siblings: List; index: number }
export function panelRows(d: Doc): RowInfo[] {
  const out: RowInfo[] = [];
  const go = (ls: List, parent: GroupLayer | null, depth: number) => {
    for (let i = ls.length - 1; i >= 0; i--) {
      out.push({ layer: ls[i], parent, depth, siblings: ls, index: i });
      const l = ls[i];
      if (l.kind === 'group' && l.open) go(l.children, l, depth + 1);
    }
  };
  go(d.layers, null, 0);
  return out;
}
export const idsIn = (l: Layer): number[] => (l.kind === 'group' ? [l.id, ...l.children.flatMap(idsIn)] : [l.id]);
export const layerCount = (d: Doc) => { let n = 0; walk(d.layers, () => { n++; }); return n; };

/** Where a new layer goes: above the active one, or inside it when that is an open group. */
export function newSlot(d: Doc, below = false): Slot {
  const a = activeLayer(d), at = a && locate(d, a.id);
  if (!a || !at) return { parent: null, above: d.layers.at(-1)?.id ?? null };
  if (a.kind === 'group' && a.open && !below) return { parent: a.id, above: a.children.at(-1)?.id ?? null };
  if (below) return { parent: at.parent?.id ?? null, above: isBackground(d, a) ? a.id : at.siblings[at.index - 1]?.id ?? null };
  return { parent: at.parent?.id ?? null, above: a.id };
}

/** Insert layers into a slot. Landing inside a clipping group joins it. `keepBase`: base id the block may stay clipped to. */
export function place(d: Doc, block: List, to: Slot, keepBase: number | null = null): Doc {
  const group = to.parent == null ? null : findLayer(d, to.parent) as GroupLayer | null, s = group ? group.children : d.layers;
  let i = to.above == null ? 0 : s.findIndex(l => l.id === to.above) + 1;
  if (i === 0 && !group && hasBackground(d)) i = 1;
  let put: List = block;
  if (s[i]?.clip) put = block.map(l => (l.clip ? l : { ...l, clip: true }));
  else {
    const below = i > 0 ? s[baseIndex(s, i - 1)].id : null;
    let lead = !(keepBase != null && below === keepBase);
    put = block.map(l => { if (!l.clip) lead = false; return lead ? { ...l, clip: false } : l; });
  }
  return fixClips({ ...insertAt(d, group?.id ?? null, i, put), active: block.map(l => l.id) });
}
export const addLayers = (d: Doc, ls: List, below = false): Doc => place(d, ls, newSlot(d, below));

/** These layers in stacking order, bases bringing their clipped layers along, nested ones left to their group. */
function movingBlock(d: Doc, ids: readonly number[]): Layer[] {
  const want = new Set(ids), out: Layer[] = [];
  const go = (ls: List) => ls.forEach((l, i) => {
    if (want.has(l.id) || (l.clip && want.has(ls[baseIndex(ls, i)].id))) out.push(l); else if (l.kind === 'group') go(l.children);
  });
  go(d.layers);
  return out;
}
/** Move layers to a slot. Returns d unchanged when that makes no sense (into itself, or the Background). */
export function moveLayers(d: Doc, ids: readonly number[], to: Slot): Doc {
  const block = movingBlock(d, ids), moved = new Set(block.map(l => l.id));
  if (!block.length || block.some(l => isBackground(d, l))) return d;
  if (to.parent != null && block.some(l => idsIn(l).includes(to.parent!))) return d;
  const sib = to.parent == null ? d.layers : (findLayer(d, to.parent) as GroupLayer).children;
  let i = sib.findIndex(l => l.id === to.above);
  while (i >= 0 && moved.has(sib[i].id)) i--;
  const first = locate(d, block[0].id)!, base = block[0].clip ? first.siblings[baseIndex(first.siblings, first.index)].id : null;
  const next = place(removeLayers(d, [...moved]), block, { parent: to.parent, above: i >= 0 ? sib[i].id : null }, base);
  const sameOrder = panelOrder(next) === panelOrder(d);
  return sameOrder ? d : { ...next, active: d.active };
}
const panelOrder = (d: Doc) => { const o: string[] = []; walk(d.layers, (l, p) => { o.push(`${p?.id ?? ''}/${l.id}${l.clip ? 'c' : ''}`); }); return o.join(); };

/** Move Forward / Backward one step: over a neighbour (or its whole clipping group), into open groups, out of the current one. */
export function stepLayers(d: Doc, dir: 1 | -1): Doc {
  const sel = activeLayers(d), chosen = new Set(sel.map(l => l.id));
  for (const l of dir > 0 ? sel.reverse() : sel) {
    const at = locate(d, l.id)!, s = at.siblings, parent = at.parent?.id ?? null;
    let to: Slot | null = null;
    if (dir > 0) {
      const top = l.clip ? at.index : runTop(s, at.index), next = s[top + 1];
      if (next && chosen.has(next.id)) continue;
      if (next?.clip) to = { parent, above: next.id };
      else if (next?.kind === 'group' && next.open) to = { parent: next.id, above: null };
      else if (next) to = { parent, above: s[runTop(s, top + 1)].id };
      else if (at.parent) { const g = locate(d, at.parent.id)!; to = { parent: g.parent?.id ?? null, above: g.siblings[runTop(g.siblings, g.index)].id }; }
    } else {
      const prev = s[at.index - 1];
      if (prev && (chosen.has(prev.id) || isBackground(d, prev))) continue;
      if (l.clip) to = { parent, above: s[at.index - 2]?.id ?? null };
      else if (prev?.kind === 'group' && prev.open) to = { parent: prev.id, above: prev.children.at(-1)?.id ?? null };
      else if (prev) { const b = baseIndex(s, at.index - 1); if (isBackground(d, s[b])) continue; to = { parent, above: s[b - 1]?.id ?? null }; }
      else if (at.parent) { const g = locate(d, at.parent.id)!, b = baseIndex(g.siblings, g.index); to = { parent: g.parent?.id ?? null, above: g.siblings[b - 1]?.id ?? null }; }
    }
    if (to) d = moveLayers(d, [l.id], to);
  }
  return d;
}
/** Bring to Front / Send to Back within the layer's own group. */
export function layersToEnd(d: Doc, front: boolean): Doc {
  const byParent = new Map<number | null, number[]>();
  for (const l of activeLayers(d)) { const p = locate(d, l.id)!.parent?.id ?? null; byParent.set(p, [...(byParent.get(p) ?? []), l.id]); }
  for (const [parent, ids] of byParent) {
    const s = parent == null ? d.layers : (findLayer(d, parent) as GroupLayer).children;
    d = moveLayers(d, ids, { parent, above: front ? s.at(-1)!.id : null });
  }
  return d;
}

/** Remove layers; what was clipped to a removed base is released, and a neighbour becomes active. */
export function deleteLayers(d: Doc, ids: readonly number[]): Doc {
  const gone = new Set(ids), at = locate(d, activeLayers(d).find(l => gone.has(l.id))?.id ?? ids[0]);
  let active: Layer | null | undefined = null;
  if (at) active = at.siblings.slice(0, at.index).reverse().find(l => !gone.has(l.id)) ?? at.siblings.slice(at.index).find(l => !gone.has(l.id)) ?? at.parent;
  const layers = eachList(d.layers, ls => {
    if (!ls.some(l => gone.has(l.id))) return ls;
    let baseGone = false;
    return ls.flatMap(l => {
      if (!l.clip) baseGone = gone.has(l.id);
      return gone.has(l.id) ? [] : [l.clip && baseGone ? { ...l, clip: false } : l];
    });
  });
  const next = fixClips({ ...d, layers });
  const pick = active && findLayer(next, active.id) ? active : next.layers.at(-1);
  return { ...next, active: pick ? [pick.id] : [] };
}

/** "Sky copy", then "Sky copy 2". */
export function copyName(name: string): string {
  const m = / copy(?: (\d+))?$/.exec(name);
  return m ? `${name.slice(0, m.index)} copy ${m[1] ? +m[1] + 1 : 2}` : `${name} copy`;
}
/** Duplicate layers on top of the originals (or into a slot). */
export function duplicateLayers(d: Doc, ids: readonly number[], to?: Slot): Doc {
  const want = new Set(ids), src: Layer[] = [], made: number[] = [];
  const go = (ls: List) => { for (const l of ls) if (want.has(l.id)) src.push(l); else if (l.kind === 'group') go(l.children); };
  go(d.layers);
  const copy = (l: Layer): Layer => ({ ...cloneLayer(l, copyName(l.name)), ...(isBackground(d, l) ? { lockAlpha: false, lockPosition: false } : {}) }) as Layer;
  if (to) {
    const base = locate(d, src[0]?.id);
    return place(d, src.map(copy), to, base && src[0].clip ? base.siblings[baseIndex(base.siblings, base.index)].id : null);
  }
  const byParent = new Map<number | null, Layer[]>();
  for (const l of src) { const p = locate(d, l.id)!.parent?.id ?? null; byParent.set(p, [...(byParent.get(p) ?? []), l]); }
  for (const [parent, ls] of byParent) {
    const at = locate(d, ls.at(-1)!.id)!, s = at.siblings;
    // A copied base must not cut its original off from the layers clipped to it.
    const above = ls.at(-1)!.clip ? at.index : runTop(s, at.index), copies = ls.map(copy);
    d = place(d, copies, { parent, above: s[above].id }, s[baseIndex(s, above)].id);
    made.push(...copies.map(l => l.id));
  }
  return { ...d, active: made };
}
