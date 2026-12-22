// Layer, history, view, window, colour and help commands. The Layers panel itself is Panel.tsx.
import type { CommandId } from '../../app/commandTable';
import { effect } from '@preact/signals';
import { implement, isEnabled, run } from '../../app/commands';
import type { Session } from '../../app/session';
import { bg, notify, withBusy } from '../../app/state';
import { modal } from '../../app/tools';
import { activeLayer, activeLayers, groupLayer, hasPixels, locate, nextName, rasterLayer, updateLayer, type Doc, type Layer, type LayerMask } from '../../core/model';
import { TileImage } from '../../core/tiles';
import { goTo, unlocked, patchActive, renaming, setVisible } from './act';
import { ask, askNewLayer } from './dialogs';
import { anyHidden, canRasterize, flatten, groupLayers, invertMask, maskPixels, mergeDown, mergeVisible, rasterized, stampImage } from './merge';
import { addLayers, baseIndex, deleteLayers, duplicateLayers, hasBackground, idsIn, isBackground, layerCount, layersToEnd, panelRows, place, runTop, stepLayers, unlockBackground } from './ops';
import './view';

const some = (s: Session) => s.doc.value.active.length > 0;
const active = (s: Session) => activeLayer(s.doc.value);
/** Commit unless the operation turned out to be a no-op. */
const put = (s: Session, label: string, d: Doc, why?: string) => { if (d !== s.committed.peek()) s.commit(label, d); else if (why) notify(why); };
const BG_LOCKED = 'The Background layer is locked in place. Double-click it to turn it into a normal layer.';

// ---- history
implement('edit.undo', { run: s => { const m = modal.peek(); if (m) (m.undo ?? m.cancel)(); else goTo(s, s.index.peek() - 1); }, enabled: s => !!modal.value || s.index.value > 0 });
implement('edit.redo', { run: s => goTo(s, s.index.peek() + 1), enabled: s => s.index.value < s.history.value.length - 1 });
/** History entry each session was on before the last toggle, so the same key goes back again. */
const toggledFrom = new WeakMap<Session, number>();
implement('edit.toggleLast', {
  run: s => {
    const at = s.history.peek()[s.index.peek()].id, back = toggledFrom.get(s) === at && s.index.peek() < s.history.peek().length - 1;
    goTo(s, s.index.peek() + (back ? 1 : -1));
    if (back) toggledFrom.delete(s); else toggledFrom.set(s, s.history.peek()[s.index.peek()].id);
  },
  enabled: s => s.history.value.length > 1,
});

// ---- making layers
implement('layer.newQuick', s => { const d = s.committed.peek(); s.commit('New Layer', addLayers(d, [rasterLayer(nextName(d, 'Layer'))])); });
export const newBelow = (s: Session) => { const d = s.committed.peek(); s.commit('New Layer', addLayers(d, [rasterLayer(nextName(d, 'Layer'))], true)); };
implement('layer.new', async s => {
  const v = await askNewLayer(nextName(s.committed.peek(), 'Layer'), some(s));
  if (!v) return;
  const l = { ...rasterLayer(v.name), label: v.label, blend: v.blend, opacity: v.opacity };
  const d = addLayers(s.committed.peek(), [l]);
  s.commit('New Layer', v.clip && locate(d, l.id)!.index > 0 ? updateLayer(d, l.id, { clip: true }) : d);
});
implement('layer.newGroup', s => {
  const d = s.committed.peek(), g = groupLayer(nextName(d, 'Group')), a = activeLayer(d);
  // Like a layer: above the active one, but next to an open group rather than inside it.
  const at = a && locate(d, a.id)!;
  s.commit('New Group', at ? place(d, [g], { parent: at.parent?.id ?? null, above: at.siblings[runTop(at.siblings, at.index)].id }) : addLayers(d, [g]));
});
implement('layer.group', { run: s => { const d = unlockBackgroundIfActive(s.committed.peek()); put(s, 'Group Layers', groupLayers(d, nextName(d, 'Group'))); }, enabled: some });
implement('layer.ungroup', {
  run: s => {
    let d = s.committed.peek();
    const kids: number[] = [];
    for (const g of activeLayers(d)) if (g.kind === 'group') {
      kids.push(...g.children.map(c => c.id));
      d = { ...d, layers: replace(d.layers, g.id, g.children.map(c => (g.clip ? { ...c, clip: true } : c))) };
    }
    s.commit('Ungroup Layers', { ...d, active: kids.length ? kids : d.layers.length ? [d.layers.at(-1)!.id] : [] });
  },
  enabled: s => activeLayers(s.doc.value).some(l => l.kind === 'group'),
});
const replace = (ls: readonly Layer[], id: number, by: readonly Layer[]): Layer[] => ls.flatMap(l => (l.id === id ? by : l.kind === 'group' ? [{ ...l, children: replace(l.children, id, by) }] : [l]));
/** Unlocking the Background layer is what makes it a normal one. */
export const unlockBackgroundIfActive = (d: Doc) => (activeLayers(d).some(l => isBackground(d, l)) ? unlockBackground(d) : d);

implement('layer.duplicate', { run: s => s.commit('Duplicate Layer', duplicateLayers(s.committed.peek(), s.committed.peek().active)), enabled: some });
/** The selected part of the active layer as a new layer; the whole layer when nothing is selected. */
function via(s: Session, cut: boolean): void {
  const d = s.committed.peek(), l = activeLayer(d), sel = d.selection;
  if (!sel) { if (cut) notify('Make a selection first.'); else s.commit('Layer Via Copy', duplicateLayers(d, d.active)); return; }
  if (!l || d.active.length !== 1 || !hasPixels(l)) return notify('Select a single layer with pixels first.');
  if (cut && l.kind !== 'raster') return notify(`"${l.name}" is a ${l.kind} layer. Rasterize it first (Layer > Rasterize Layer).`);
  if (cut && l.lockPixels) return notify(`"${l.name}" is locked.`);
  const image = maskPixels(l.image, sel);
  if (!image.bounds()) return notify('The selected area of this layer is empty.');
  const made = { ...rasterized(l), ...rasterLayer(nextName(d, 'Layer'), image), opacity: l.opacity, fill: l.fill, blend: l.blend, clip: l.clip, mask: l.mask, effects: l.effects } as Layer;
  let next = d;
  if (cut) {
    const c = bg.peek(), left = maskPixels(l.image, sel, true), back = isBackground(d, l) ? TileImage.solid({ x: 0, y: 0, w: d.width, h: d.height }, [c.r, c.g, c.b, 255]) : null;
    next = updateLayer(d, l.id, { image: back ? under(left, back, d) : left });
  }
  const at = locate(next, l.id)!, base = at.siblings[baseIndex(at.siblings, at.index)].id;
  s.commit(cut ? 'Layer Via Cut' : 'Layer Via Copy', { ...place(next, [made], { parent: at.parent?.id ?? null, above: l.id }, base), selection: null });
}
/** A Background layer has no transparency: a cut leaves the background colour behind. */
function under(top: TileImage, back: TileImage, d: Doc): TileImage {
  const r = { x: 0, y: 0, w: d.width, h: d.height }, px = top.read(r), b = back.read(r);
  for (let i = 0; i < px.length; i += 4) { const a = px[i + 3] / 255; if (a < 1) { for (let c = 0; c < 3; c++) px[i + c] = px[i + c] * a + b[i + c] * (1 - a); px[i + 3] = 255; } }
  return TileImage.from(4, r, px);
}
implement('layer.viaCopy', { run: s => via(s, false), enabled: some });
implement('layer.viaCut', { run: s => via(s, true), enabled: some });

// ---- deleting, naming
const allLocked = (l: Layer) => l.lockAlpha && l.lockPixels && l.lockPosition;
/** Why these layers can't be deleted, or null. */
export function undeletable(d: Doc, ls: readonly Layer[]): string | null {
  const locked = ls.find(allLocked);
  if (locked) return `"${locked.name}" is locked. Unlock it before deleting it.`;
  return ls.reduce((n, l) => n + idsIn(l).length, 0) >= layerCount(d) ? 'A document needs at least one layer.' : null;
}
/** Delete the selected layers (or, while its mask is being edited, just the mask). */
export async function deleteActive(s: Session, askGroup = true): Promise<void> {
  const d = s.committed.peek(), sel = activeLayers(d);
  if (s.editMask.peek() && activeLayer(d)?.mask) return dropMask(s);
  const why = undeletable(d, sel);
  if (why) return notify(why);
  if (askGroup && sel.length === 1 && sel[0].kind === 'group' && sel[0].children.length) {
    const how = await ask('Delete Group', `Delete the group "${sel[0].name}" and its contents, or only the group?`, [['all', 'Group and Contents'], ['group', 'Group Only']]);
    if (!how) return;
    if (how === 'group') return s.commit('Delete Group', { ...d, layers: replace(d.layers, sel[0].id, sel[0].children), active: sel[0].children.map(c => c.id) });
  }
  s.commit(sel.length === 1 && sel[0].kind === 'group' ? 'Delete Group' : sel.length > 1 ? 'Delete Layers' : 'Delete Layer', deleteLayers(d, sel.map(l => l.id)));
}
implement('layer.delete', { run: s => deleteActive(s), enabled: some });
implement('layer.rename', { run: s => { renaming.value = activeLayer(s.committed.peek())!.id; }, enabled: some });
implement('layer.fromBackground', { run: s => s.commit('Make Layer', unlockBackground(s.committed.peek())), enabled: s => hasBackground(s.doc.value) });
implement('layer.rasterize', {
  run: s => s.commit('Rasterize Layer', patchActive(s.committed.peek(), l => (canRasterize(l) ? rasterized(l) : l))),
  enabled: s => activeLayers(s.doc.value).some(canRasterize),
});

// ---- clipping
/** Clip the layers to what is below, or release them together with everything above them in the clipping group. */
export function toggleClip(s: Session, ids: readonly number[]): void {
  let d = s.committed.peek();
  const ls = ids.map(id => locate(d, id)!).filter(Boolean), release = ls.every(l => l.layer.clip);
  if (!release && ls.every(l => l.index === 0)) return notify('There is no layer below to clip to.');
  for (const { layer, siblings, index } of ls) {
    if (!release) { if (index > 0 && !isBackground(d, layer)) d = updateLayer(d, layer.id, { clip: true }); continue; }
    for (let i = index; i <= runTop(siblings, index); i++) d = updateLayer(d, siblings[i].id, { clip: false });
  }
  s.commit(release ? 'Release Clipping Mask' : 'Create Clipping Mask', d);
}
implement('layer.clip', { run: s => toggleClip(s, activeLayers(s.committed.peek()).map(l => l.id)), enabled: some });

// ---- masks
const withMask = (s: Session, how: 'show' | 'hide' | 'selection' | 'notSelection') => {
  const d0 = s.committed.peek(), a = activeLayer(d0);
  if (!a || d0.active.length !== 1) return notify('Select a single layer first.');
  if (a.mask) return notify(`"${a.name}" already has a mask.`);
  const sel = d0.selection;
  if (!sel && how.endsWith('election')) return notify('Make a selection first.');
  const image = how === 'show' ? TileImage.empty(1, 255) : how === 'hide' ? TileImage.empty(1, 0) : how === 'selection' ? sel! : invertMask(sel!);
  const mask: LayerMask = { image, enabled: true, linked: true }, d = updateLayer(unlocked(d0, a.id), a.id, { mask });
  s.commit('Add Layer Mask', how.endsWith('election') ? { ...d, selection: null } : d);
  s.editMask.value = true;
};
/** The panel's mask button: from the selection when there is one. */
export const addMaskSmart = (s: Session, hide: boolean) => withMask(s, s.committed.peek().selection ? (hide ? 'notSelection' : 'selection') : hide ? 'hide' : 'show');
implement('layer.addMask', { run: s => withMask(s, 'show'), enabled: some });
implement('layer.addMaskHide', { run: s => withMask(s, 'hide'), enabled: some });
implement('layer.maskFromSelection', { run: s => withMask(s, 'selection'), enabled: s => some(s) && !!s.doc.value.selection });
implement('layer.maskHideSelection', { run: s => withMask(s, 'notSelection'), enabled: s => some(s) && !!s.doc.value.selection });
const maskCommand = (id: CommandId, run: (s: Session, l: Layer & { mask: LayerMask }) => void) => implement(id, { run: s => run(s, activeLayer(s.committed.peek()) as Layer & { mask: LayerMask }), enabled: s => !!active(s)?.mask });
export function toggleMask(s: Session, l: Layer): void {
  if (l.mask) s.commit(l.mask.enabled ? 'Disable Layer Mask' : 'Enable Layer Mask', updateLayer(s.committed.peek(), l.id, { mask: { ...l.mask, enabled: !l.mask.enabled } }));
}
export function linkMask(s: Session, l: Layer): void {
  if (l.mask) s.commit(l.mask.linked ? 'Unlink Mask' : 'Link Mask', updateLayer(s.committed.peek(), l.id, { mask: { ...l.mask, linked: !l.mask.linked } }));
}
function dropMask(s: Session): void {
  const l = activeLayer(s.committed.peek())!;
  s.commit('Delete Layer Mask', updateLayer(s.committed.peek(), l.id, { mask: null }));
  leaveMask(s, l.id);
}
const leaveMask = (s: Session, id: number) => { s.editMask.value = false; if (s.soloMask.peek() === id) s.soloMask.value = null; };
maskCommand('layer.toggleMask', toggleMask);
maskCommand('layer.linkMask', linkMask);
maskCommand('layer.deleteMask', dropMask);
maskCommand('layer.applyMask', (s, l) => {
  if (l.kind !== 'raster') return notify(l.kind === 'group' || l.kind === 'adjustment' ? 'Only a pixel layer can have its mask applied.' : `"${l.name}" is a ${l.kind} layer. Rasterize it first (Layer > Rasterize Layer).`);
  s.commit('Apply Layer Mask', updateLayer(s.committed.peek(), l.id, { image: maskPixels(l.image, l.mask.image), mask: null }));
  leaveMask(s, l.id);
});

// ---- merging
implement('layer.mergeDown', { run: s => withBusy('Merging', () => { const r = mergeDown(s.committed.peek()); if (typeof r === 'string') notify(r); else { s.commit(r.label, r.doc); s.editMask.value = false; } }), enabled: some });
implement('layer.mergeVisible', s => withBusy('Merging', () => { const r = mergeVisible(s.committed.peek()); if (r) { s.commit('Merge Visible', r); s.editMask.value = false; } else notify('Every layer is hidden.'); }));
implement('layer.stampVisible', s => withBusy('Merging', () => {
  const d = s.committed.peek(), stamp = rasterLayer(nextName(d, 'Layer'), stampImage(d)), a = activeLayer(d), at = a && locate(d, a.id);
  // Above the whole clipping group: inside it the stamp would be clipped to the base.
  s.commit('Stamp Visible', at ? place({ ...d, active: [stamp.id] }, [stamp], { parent: at.parent?.id ?? null, above: at.siblings[runTop(at.siblings, at.index)].id }) : addLayers(d, [stamp]));
}));
implement('layer.flatten', async s => {
  if (anyHidden(s.committed.peek().layers) && !(await ask('Flatten Image', 'Some layers are hidden. Discard them?', [['ok', 'Discard']]))) return;
  await withBusy('Flattening', () => { s.commit('Flatten Image', flatten(s.committed.peek())); s.editMask.value = false; });
});

// ---- order, visibility, locks
const order = (id: CommandId, fn: (d: Doc) => Doc) => implement(id, {
  run: s => { const d = s.committed.peek(); if (activeLayers(d).some(l => isBackground(d, l))) return notify(BG_LOCKED); put(s, 'Layer Order', fn(d)); }, enabled: some,
});
order('layer.front', d => layersToEnd(d, true));
order('layer.back', d => layersToEnd(d, false));
order('layer.forward', d => stepLayers(d, 1));
order('layer.backward', d => stepLayers(d, -1));
implement('layer.hide', { run: s => { const ls = activeLayers(s.committed.peek()); setVisible(s, ls.map(l => l.id), !ls.some(l => l.visible)); }, enabled: some });
implement('layer.lock', {
  run: s => { const d = s.committed.peek(), on = !activeLayers(d).every(allLocked); s.commit(on ? 'Lock Layers' : 'Unlock Layers', patchActive(on ? d : unlockBackgroundIfActive(d), l => ({ ...l, lockAlpha: on, lockPixels: on, lockPosition: on }))); },
  enabled: some,
});
export function toggleLock(s: Session, k: 'lockAlpha' | 'lockPixels' | 'lockPosition', on = !activeLayer(s.committed.peek())![k]): void {
  s.commit(on ? 'Lock Layers' : 'Unlock Layers', patchActive(on ? s.committed.peek() : unlockBackgroundIfActive(s.committed.peek()), l => ({ ...l, [k]: on })));
}
implement('layer.lockAlpha', { run: s => toggleLock(s, 'lockAlpha'), enabled: some });
implement('layer.maskOverlay', { run: s => { s.redMask.value = !s.redMask.peek(); }, enabled: s => !!active(s)?.mask });

// ---- transforming a copy
/** Duplicate the layer (or the selected pixels) and transform that. The copy goes away again when the transform is cancelled. */
const onCopy = (id: 'edit.transformCopy' | 'edit.transformAgainCopy', then: CommandId) => implement(id, {
  run: async s => {
    const before = s.committed.peek();
    await run('layer.viaCopy');
    const copy = s.committed.peek();
    if (copy === before) return;
    await run(then);
    // The transform is committed just after its modal ends, so look a moment later.
    const stop = effect(() => { if (!modal.value) setTimeout(() => {
      stop();
      const i = s.index.peek();
      if (s.committed.peek() === copy) goTo(s, i - 1); else if (s.history.peek()[i - 1]?.doc === copy) s.join();
    }, 0); });
  },
  enabled: s => some(s) && isEnabled(then),
});
onCopy('edit.transformCopy', 'edit.freeTransform');
onCopy('edit.transformAgainCopy', 'edit.transformAgain');

// ---- selecting layers
const neighbour = (s: Session, dir: 1 | -1) => {
  const rows = panelRows(s.committed.peek()), a = activeLayer(s.committed.peek());
  if (!rows.length) return;
  const i = a ? rows.findIndex(r => r.layer.id === a.id) : -1;
  s.setActive([rows[(i - dir + rows.length) % rows.length].layer.id]);
};
/** Grow the layer selection by one row, or shrink it when going back over selected ones. */
const extend = (s: Session, dir: 1 | -1) => {
  const d = s.committed.peek(), ids = panelRows(d).map(r => r.layer.id), a = d.active.at(-1), next = a == null ? undefined : ids[ids.indexOf(a) - dir];
  if (next != null) s.setActive([...d.active.filter(i => i !== next && !(i === a && d.active.includes(next))), next]);
};
implement('layer.extendAbove', s => extend(s, 1));
implement('layer.extendBelow', s => extend(s, -1));
const end = (s: Session, i: 0 | -1) => { const r = panelRows(s.committed.peek()).at(i); if (r) s.setActive([r.layer.id]); };
implement('layer.selectTop', s => end(s, 0));
implement('layer.selectBottom', s => end(s, -1));
implement('layer.selectAbove', s => neighbour(s, 1));
implement('layer.selectBelow', s => neighbour(s, -1));
implement('layer.selectAll', s => { const d = s.committed.peek(); s.setActive(d.layers.filter(l => !isBackground(d, l)).map(l => l.id)); });
