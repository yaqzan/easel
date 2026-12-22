import { signal } from '@preact/signals';
import { notify, session } from '../../app/state';
import type { Session } from '../../app/session';
import { activeLayers, findLayer, updateLayer, walk, type BlendMode, type Doc, type Layer } from '../../core/model';
import { idsIn, isBackground, unlockBackground } from './ops';

/** Session-level actions shared by the Layers panel, the commands and the hotkeys. */

/** Row whose name is being edited. */
export const renaming = signal<number | null>(null);

/** Change every selected layer (nested ones included when `deep`). */
export function patchActive(d: Doc, fn: (l: Layer) => Layer): Doc {
  for (const l of activeLayers(d)) d = updateLayer(d, l.id, fn);
  return d;
}

/** Jump in history but keep what is view state rather than content: visibility and folding. */
export function goTo(s: Session, i: number): void {
  const now = new Map<number, Layer>();
  walk(s.doc.peek().layers, l => { now.set(l.id, l); });
  s.jump(i);
  let d = s.committed.peek();
  walk(d.layers, l => {
    const n = now.get(l.id);
    if (!n) return;
    if (n.visible !== l.visible) d = updateLayer(d, l.id, { visible: n.visible });
    if (n.kind === 'group' && l.kind === 'group' && n.open !== l.open) d = updateLayer(d, l.id, { open: n.open });
  });
  if (d !== s.committed.peek()) s.amend(d);
  if (s.editMask.peek() && !d.active.some(id => findLayer(d, id)?.mask)) s.editMask.value = false;
  const solo = s.soloMask.peek();
  if (solo != null && !findLayer(d, solo)?.mask) s.soloMask.value = null;
}

export function setVisible(s: Session, ids: readonly number[], visible: boolean): void {
  let d = s.committed.peek();
  for (const id of ids) if (findLayer(d, id)?.visible !== visible) d = updateLayer(d, id, { visible });
  if (d !== s.committed.peek()) s.amend(d);
}
const soloed = new WeakMap<Session, { id: number; shown: Set<number> }>();
/** Alt-click an eye: show only this layer; again brings the others back. */
export function solo(s: Session, id: number): void {
  let d = s.committed.peek();
  const was = soloed.get(s), keep = new Set(idsIn(findLayer(d, id)!)), shown = new Set<number>(), others: number[] = [];
  const mark = (ls: readonly Layer[]): boolean => { let hit = false; for (const l of ls) if (l.id === id || (l.kind === 'group' && mark(l.children))) { keep.add(l.id); hit = true; } return hit; };
  mark(d.layers);
  walk(d.layers, l => { if (l.visible) shown.add(l.id); if (!keep.has(l.id)) others.push(l.id); });
  if (was?.id === id && !others.some(o => shown.has(o))) {
    for (const o of others) if (was.shown.has(o)) d = updateLayer(d, o, { visible: true });
    soloed.delete(s);
  } else {
    soloed.set(s, { id, shown });
    for (const o of others) if (shown.has(o)) d = updateLayer(d, o, { visible: false });
    for (const k of keep) if (!shown.has(k) && (k === id || findLayer(d, k)?.kind === 'group')) d = updateLayer(d, k, { visible: true });
  }
  s.amend(d);
}

type Dial = 'opacity' | 'fill';
/** Opacity or fill of the selected layers, live (preview) or as one undo step. */
export function setDial(s: Session, key: Dial, v: number, live = false, coalesce?: string): void {
  const d = s.committed.peek();
  if (!activeLayers(d).length || activeLayers(d).every(l => isBackground(d, l))) { if (!live) notify('The Background layer is always fully opaque. Double-click it to turn it into a normal layer.'); return; }
  const next = patchActive(d, l => (isBackground(d, l) || l[key] === v ? l : { ...l, [key]: v }));
  if (live) s.preview(next); else if (next.layers === d.layers) s.preview(null); else s.commit(key === 'opacity' ? 'Opacity Change' : 'Fill Opacity Change', next, coalesce);
}
export function setBlend(s: Session, blend: BlendMode | null, live = false): void {
  const d = s.committed.peek();
  if (blend == null) { s.preview(null); return; }
  const next = patchActive(d, l => (isBackground(d, l) || l.blend === blend || (blend === 'pass through' && l.kind !== 'group') ? l : { ...l, blend }));
  if (live) s.preview(next); else if (next.layers === d.layers) s.preview(null); else s.commit('Blending Change', next);
}

let digit = { at: 0, d: 0, n: 0 };
/** 5 = 50%, 0 = 100%, two digits typed quickly = exact. Shift sets fill. */
export function dialDigit(n: number, fill: boolean): boolean {
  const s = session.peek();
  if (!s || !activeLayers(s.committed.peek()).length) return false;
  const now = performance.now(), pair = now - digit.at < 600;
  // Both digits of a pair are one undo step.
  const step = pair ? digit.n : digit.n + 1;
  setDial(s, fill ? 'fill' : 'opacity', (pair ? digit.d * 10 + n : n === 0 ? 100 : n * 10) / 100, false, `${step}`);
  digit = { at: pair ? 0 : now, d: n, n: step };
  return true;
}

/** Blend modes in menu order; null = separator. */
export const BLENDS: readonly (readonly [BlendMode, string] | null)[] = [
  ['normal', 'Normal'], ['dissolve', 'Dissolve'], null,
  ['darken', 'Darken'], ['multiply', 'Multiply'], ['color burn', 'Color Burn'], ['linear burn', 'Linear Burn'], ['darker color', 'Darker Color'], null,
  ['lighten', 'Lighten'], ['screen', 'Screen'], ['color dodge', 'Color Dodge'], ['linear dodge', 'Linear Dodge (Add)'], ['lighter color', 'Lighter Color'], null,
  ['overlay', 'Overlay'], ['soft light', 'Soft Light'], ['hard light', 'Hard Light'], ['vivid light', 'Vivid Light'], ['linear light', 'Linear Light'], ['pin light', 'Pin Light'], ['hard mix', 'Hard Mix'], null,
  ['difference', 'Difference'], ['exclusion', 'Exclusion'], ['subtract', 'Subtract'], ['divide', 'Divide'], null,
  ['hue', 'Hue'], ['saturation', 'Saturation'], ['color', 'Color'], ['luminosity', 'Luminosity'],
];
/** Shift+Alt+letter picks a blend mode. */
export const BLEND_KEYS: Readonly<Record<string, BlendMode>> = { N: 'normal', I: 'dissolve', K: 'darken', M: 'multiply', B: 'color burn', A: 'linear burn', G: 'lighten', S: 'screen', D: 'color dodge', W: 'linear dodge', O: 'overlay', F: 'soft light', H: 'hard light', V: 'vivid light', J: 'linear light', Z: 'pin light', L: 'hard mix', E: 'difference', X: 'exclusion', U: 'hue', T: 'saturation', C: 'color', Y: 'luminosity' };
/** Shift+= and Shift+- walk through the blend modes. */
export function cycleBlend(dir: 1 | -1): void {
  const s = session.peek(), d = s?.committed.peek(), l = d && activeLayers(d).at(-1);
  if (!s || !l) return;
  const list = BLENDS.filter(b => b).map(b => b![0]);
  if (l.kind === 'group') list.unshift('pass through');
  setBlend(s, list[(list.indexOf(l.blend) + dir + list.length) % list.length]);
}

/** Masking, renaming or moving a Background layer turns it into a normal layer first. */
export const unlocked = (d: Doc, id: number): Doc => (isBackground(d, findLayer(d, id)) ? unlockBackground(d) : d);
