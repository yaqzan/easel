import chevron from 'lucide-static/icons/chevron-down.svg?raw';
import contrast from 'lucide-static/icons/contrast.svg?raw';
import folderPlus from 'lucide-static/icons/folder-plus.svg?raw';
import lockIcon from 'lucide-static/icons/lock-keyhole.svg?raw';
import mask from 'lucide-static/icons/circle-dot.svg?raw';
import menuIcon from 'lucide-static/icons/menu.svg?raw';
import plus from 'lucide-static/icons/square-plus.svg?raw';
import trash from 'lucide-static/icons/trash-2.svg?raw';
import alpha from 'lucide-static/icons/grid-3x3.svg?raw';
import brush from 'lucide-static/icons/paintbrush.svg?raw';
import move from 'lucide-static/icons/move.svg?raw';
import { signal } from '@preact/signals';
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { CommandId, MenuItem } from '../../app/commandTable';
import { run } from '../../app/commands';
import type { Session } from '../../app/session';
import { session } from '../../app/state';
import { activeLayer, activeLayers, findLayer, updateLayer, type BlendMode, type Doc, type Layer } from '../../core/model';
import { Icon, Num } from '../../ui/kit';
import { commandEntries, openMenu, useMenuKeys, type Entries } from '../../ui/Menu';
import { BLENDS, unlocked, patchActive, ready, renaming, setBlend, setDial, setVisible, solo } from './act';
import { LABELS } from './dialogs';
import { toggleEffect } from './EffectRows';
import { addMaskSmart, deleteActive, linkMask, newBelow, toggleClip, toggleMask, unlockBackgroundIfActive } from './index';
import { deleteLayers, duplicateLayers, idsIn, isBackground, layerCount, moveLayers, panelRows, unlockBackground, type RowInfo, type Slot } from './ops';
import { Row } from './Row';
import { wholeThumbs } from './thumb';
import { editContents, editStyle, loadMask, loadPixels } from './wire';

/** Layers whose effects are listed under them. */
const expanded = signal<ReadonlySet<number>>(new Set());

// ---- top: blend mode, opacity, fill, locks -------------------------------------------------------

/** Blend mode list. Pointing at a mode (or arrowing to it) shows it on the canvas straight away. */
function BlendPicker({ s, value, group, disabled }: { s: Session; value: BlendMode; group: boolean; disabled: boolean }) {
  const [at, setAt] = useState<{ x: number; y: number; w: number } | null>(null), [sel, setSel] = useState(value), list = useRef<HTMLDivElement>(null);
  const items = group ? [['pass through', 'Pass Through'] as const, null, ...BLENDS] : BLENDS, modes = items.filter(i => i !== null).map(i => i![0]);
  const was = activeLayer(s.committed.value)?.blend, close = (take: BlendMode | null) => { setAt(null); if (take) setBlend(s, take); else setBlend(s, null); };
  const look = (b: BlendMode) => { setSel(b); setBlend(s, b, true); };
  useMenuKeys(1, at && (e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') look(modes[(modes.indexOf(sel) + (e.key === 'ArrowDown' ? 1 : -1) + modes.length) % modes.length]);
    else if (e.key === 'Enter') close(sel); else if (e.key === 'Escape') close(null);
    return true;
  }));
  useEffect(() => { list.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest' }); }, [sel, at]);
  return (
    <>
      <button type="button" class="blend-btn" disabled={disabled} title="Blend mode" aria-label="Blend mode" onClick={e => {
        if (!ready()) return;
        const b = e.currentTarget.getBoundingClientRect(), h = items.length * 21 + 10;
        setSel(value); setAt({ x: b.left, y: Math.max(4, Math.min(b.bottom, innerHeight - h - 4)), w: b.width });
      }}><span>{items.find(i => i?.[0] === value)?.[1] ?? 'Normal'}</span><Icon svg={chevron} size={12} /></button>
      {at && <>
        <div class="menu-back" onPointerDown={() => close(null)} />
        <div class="menu blends" ref={list} style={{ left: at.x, top: at.y, minWidth: at.w }}>
          {items.map((i, k) => (i ? <div key={i[0]} class={`menu-item${sel === i[0] ? ' sel' : ''}`} onPointerEnter={() => look(i[0])} onClick={() => close(i[0])}><span class="menu-tick">{was === i[0] ? '\u2713' : ''}</span>{i[1]}</div> : <hr key={k} />))}
        </div>
      </>}
    </>
  );
}
function Dial({ s, name, k, l, disabled }: { s: Session; name: string; k: 'opacity' | 'fill'; l: Layer | null; disabled: boolean }) {
  // Leaving the field untouched must not spread the active layer's value over the whole selection.
  const touched = useRef(false);
  return (
    <Num label={`${name}:`} unit="%" width={44} min={0} max={100} disabled={disabled} value={Math.round((l?.[k] ?? 1) * 100)} title={`${name} (drag the label to scrub)`}
      onInput={v => { if (!touched.current && !ready()) return; touched.current = true; setDial(s, k, v / 100, true); }} onCommit={v => { if (touched.current) setDial(s, k, v / 100); touched.current = false; }} />
  );
}
const LOCKS = [['lockAlpha', alpha, 'Lock transparent pixels'], ['lockPixels', brush, 'Lock image pixels'], ['lockPosition', move, 'Lock position']] as const;
function toggleLock(s: Session, k: (typeof LOCKS)[number][0], on: boolean): void {
  if (ready()) s.commit(on ? 'Lock Layers' : 'Unlock Layers', patchActive(on ? s.committed.peek() : unlockBackgroundIfActive(s.committed.peek()), l => ({ ...l, [k]: on })));
}
function Top({ s, d }: { s: Session; d: Doc }) {
  const l = activeLayer(d), off = !l || activeLayers(d).every(x => isBackground(d, x));
  return (
    <div class="lay-top">
      <div><BlendPicker s={s} value={l?.blend ?? 'normal'} group={l?.kind === 'group'} disabled={off} /><Dial s={s} name="Opacity" k="opacity" l={l} disabled={off} /></div>
      <div>
        <span class="locks"><span class="k-label">Lock:</span>
          {LOCKS.map(([k, icon, title]) => <button key={k} type="button" class={`mini-btn${l?.[k] ? ' active' : ''}`} disabled={!l} title={title} aria-label={title} onClick={() => toggleLock(s, k, !l![k])}><Icon svg={icon} size={13} /></button>)}
          <button type="button" class={`mini-btn${l && l.lockAlpha && l.lockPixels && l.lockPosition ? ' active' : ''}`} disabled={!l} title="Lock all (Ctrl+/)" aria-label="Lock all" onClick={() => void run('layer.lock')}><Icon svg={lockIcon} size={13} /></button>
        </span>
        <Dial s={s} name="Fill" k="fill" l={l} disabled={off} />
      </div>
    </div>
  );
}

// ---- menus ---------------------------------------------------------------------------------------

const FX: MenuItem[] = ['layer.style', null, 'layer.bevel', 'layer.stroke', 'layer.innerShadow', 'layer.innerGlow', 'layer.colorOverlay', 'layer.gradientOverlay', 'layer.outerGlow', 'layer.dropShadow'];
const ADJ: MenuItem[] = ['filllayer.solid', 'filllayer.gradient', null, 'adjlayer.brightness', 'adjlayer.levels', 'adjlayer.curves', 'adjlayer.exposure', null, 'adjlayer.vibrance', 'adjlayer.hueSat', 'adjlayer.colorBalance', 'adjlayer.blackWhite', 'adjlayer.photoFilter', 'adjlayer.channelMixer', null, 'adjlayer.invert', 'adjlayer.posterize', 'adjlayer.threshold', 'adjlayer.gradientMap', 'adjlayer.selectiveColor'];
const MASK: MenuItem[] = ['layer.toggleMask', 'layer.linkMask', 'layer.applyMask', 'layer.deleteMask'];
const LAYER: MenuItem[] = ['layer.style', null, 'layer.duplicate', 'layer.delete', 'layer.rename', null, 'layer.group', 'layer.ungroup', 'layer.fromBackground', 'layer.rasterize', null, 'layer.clip', 'select.fromLayer', ['Layer Mask', ['layer.addMask', 'layer.addMaskHide', 'layer.maskFromSelection', 'layer.maskHideSelection', null, ...MASK]], null, 'layer.copyStyle', 'layer.pasteStyle', 'layer.clearStyle', null, 'layer.mergeDown', 'layer.mergeVisible', 'layer.flatten'];
const labelEntries = (s: Session): Entries => LABELS.map(([v, label, dot]) => ({ label, dot, checked: activeLayer(s.doc.peek())?.label === v, run: () => s.commit('Layer Color', patchActive(s.committed.peek(), l => ({ ...l, label: v }))) }));
const layerMenu = (s: Session): Entries => [...commandEntries(LAYER), null, { label: 'Color', sub: () => labelEntries(s) }];

// ---- drag and drop -------------------------------------------------------------------------------

type Kind = 'layers' | 'mask' | 'fx';
interface Drag { kind: Kind; ids: number[]; x: number; y: number; on: boolean; id: number; narrow: boolean; copy: boolean }
/** Where a drop would land: a line between rows, a highlighted row, or one of the buttons below. */
interface Drop { slot?: Slot; onto?: number; button?: 'new' | 'bin' | 'group'; line?: { y: number; depth: number } }

function layerDrop(rows: readonly RowInfo[], list: HTMLElement, y: number): Drop | null {
  const els = [...list.querySelectorAll<HTMLElement>('.lay-row')], top = list.getBoundingClientRect().top - list.scrollTop;
  if (!els.length) return null;
  let i = els.findIndex(el => { const b = el.getBoundingClientRect(), next = el.nextElementSibling as HTMLElement | null, end = next?.classList.contains('fx-list') ? next.getBoundingClientRect().bottom : b.bottom; return y < end; });
  if (i < 0) i = els.length - 1;
  const r = rows[i], b = els[i].getBoundingClientRect(), f = (y - b.top) / b.height, parent = r.parent?.id ?? null;
  if (f < (r.layer.kind === 'group' ? 0.3 : 0.5)) return { slot: { parent, above: r.layer.id }, line: { y: b.top - top, depth: r.depth } };
  if (r.layer.kind === 'group' && (r.layer.open || f < 0.7)) return { slot: { parent: r.layer.id, above: r.layer.children.at(-1)?.id ?? null }, onto: r.layer.id };
  const next = els[i].nextElementSibling as HTMLElement | null, bottom = next?.classList.contains('fx-list') ? next.getBoundingClientRect().bottom : b.bottom;
  return { slot: { parent, above: r.siblings[r.index - 1]?.id ?? null }, line: { y: bottom - top, depth: r.depth } };
}

function finishDrop(s: Session, g: Drag, to: Drop, copy: boolean): void {
  const d = s.committed.peek();
  if (g.kind === 'layers') {
    if (to.button === 'bin') {
      if (g.ids.reduce((n, id) => n + idsIn(findLayer(d, id)!).length, 0) < layerCount(d)) s.commit(g.ids.length > 1 ? 'Delete Layers' : 'Delete Layer', deleteLayers(d, g.ids));
    } else if (to.button === 'group') void run('layer.group');
    else if (to.button === 'new' || (copy && to.slot)) s.commit('Duplicate Layer', duplicateLayers(d, g.ids, to.slot));
    else if (to.slot) { const from = g.ids.some(id => isBackground(d, findLayer(d, id))) ? unlockBackground(d) : d, next = moveLayers(from, g.ids, to.slot); if (next !== from) s.commit('Layer Order', next); }
    return;
  }
  const from = findLayer(d, g.ids[0])!;
  if (to.button === 'bin') { s.commit(g.kind === 'mask' ? 'Delete Layer Mask' : 'Clear Layer Style', updateLayer(d, from.id, g.kind === 'mask' ? { mask: null } : { effects: null })); s.editMask.value = false; return; }
  const target = to.onto != null ? findLayer(d, to.onto) : null;
  if (!target || target.id === from.id) return;
  let next = g.kind === 'mask' ? updateLayer(unlocked(d, target.id), target.id, { mask: from.mask }) : updateLayer(d, target.id, { effects: from.effects });
  if (!copy) next = updateLayer(next, from.id, g.kind === 'mask' ? { mask: null } : { effects: null });
  s.commit(g.kind === 'mask' ? (copy ? 'Copy Layer Mask' : 'Move Layer Mask') : copy ? 'Copy Layer Style' : 'Move Layer Style', next);
  s.editMask.value = false;
}

// ---- the panel -----------------------------------------------------------------------------------

const partOf = (e: Event) => { const t = e.target as Element, row = t.closest<HTMLElement>('[data-id]'); return { id: row ? +row.dataset.id! : null, part: t.closest<HTMLElement>('[data-part]')?.dataset.part ?? 'row', fx: t.closest<HTMLElement>('[data-fx]')?.dataset.fx }; };

export function LayersPanel() {
  const s = session.value;
  return s ? <Layers key={s.id} s={s} /> : <div class="lay-empty" />;
}

function Layers({ s }: { s: Session }) {
  const d = s.doc.value, rows = panelRows(d), list = useRef<HTMLDivElement>(null), cache = useRef(new Map<number, { sig: string; layer: Layer; node: VNode }>());
  const [drop, setDrop] = useState<Drop | null>(null), [ghost, setGhost] = useState<{ x: number; y: number; text: string } | null>(null);
  const drag = useRef<Drag | null>(null), eyes = useRef<boolean | null>(null), anchor = useRef<number | null>(null), rowsRef = useRef(rows);
  rowsRef.current = rows;
  const editing = s.editMask.value, soloMask = s.soloMask.value, name = renaming.value, open = expanded.value, active = activeLayer(d), hiddenBy = new Set<number>();

  useEffect(() => { if (active) list.current?.querySelector(`[data-id="${active.id}"]`)?.scrollIntoView({ block: 'nearest' }); }, [active?.id]);
  // Reveal a renamed layer that sits in a closed group.
  useEffect(() => { if (name != null && !rows.some(r => r.layer.id === name)) renaming.value = null; }, [name]);

  const nodes = rows.map(r => {
    const l = r.layer, on = d.active.includes(l.id), above = r.siblings[r.index + 1];
    if (r.parent && (!r.parent.visible || hiddenBy.has(r.parent.id))) hiddenBy.add(l.id);
    const p = {
      depth: r.depth, on, main: active?.id === l.id, target: active?.id === l.id && d.active.length === 1 ? (editing && l.mask ? 'mask' as const : 'pixels' as const) : null, solo: soloMask === l.id, hidden: hiddenBy.has(l.id),
      base: !l.clip && !!above?.clip, renaming: name === l.id, open: open.has(l.id), background: isBackground(d, l), w: d.width, h: d.height, onto: drop?.onto === l.id, whole: wholeThumbs.value,
    };
    const sig = Object.values(p).join(), hit = cache.current.get(l.id);
    // The same vnode back means the row is skipped entirely: with 200 layers only what changed is rendered.
    if (hit && hit.layer === l && hit.sig === sig) return hit.node;
    const node = <Row key={l.id} l={l} {...p} onRename={(text, step) => {
      const now = findLayer(s.committed.peek(), l.id);
      if (text && now && text !== now.name) s.commit('Rename Layer', updateLayer(unlocked(s.committed.peek(), l.id), l.id, { name: text }));
      const all = rowsRef.current, i = all.findIndex(x => x.layer.id === l.id);
      renaming.value = step ? all[(i + step + all.length) % all.length].layer.id : null;
      if (step) s.setActive([renaming.value!]);
    }} />;
    cache.current.set(l.id, { sig, layer: l, node });
    return node;
  });

  const patch = (label: string, id: number, fn: (l: Layer) => Layer) => s.commit(label, updateLayer(s.committed.peek(), id, fn));
  const select = (id: number, e: PointerEvent) => {
    const cur = s.committed.peek().active;
    if (e.shiftKey && anchor.current != null) {
      const ids = rowsRef.current.map(r => r.layer.id), a = ids.indexOf(anchor.current), b = ids.indexOf(id);
      if (a >= 0) { const range = ids.slice(Math.min(a, b), Math.max(a, b) + 1).filter(i => i !== id); s.setActive([...range, id]); return; }
    }
    if (e.ctrlKey || e.metaKey) { const rest = cur.filter(i => i !== id); s.setActive(cur.includes(id) ? (rest.length ? rest : cur) : [...cur, id]); anchor.current = id; return; }
    anchor.current = id;
    if (!cur.includes(id)) s.setActive([id]);
  };
  /** Row above the line the pointer is on, when Alt-clicking there would clip it to the row below. */
  const boundary = (e: PointerEvent): number | null => {
    const el = (e.target as Element).closest<HTMLElement>('.lay-row');
    if (!el || !e.altKey) return null;
    const b = el.getBoundingClientRect(), i = rowsRef.current.findIndex(r => r.layer.id === +el.dataset.id!), up = e.clientY - b.top < 6 ? i - 1 : b.bottom - e.clientY < 6 ? i : -1;
    const r = rowsRef.current[up], under = rowsRef.current[up + 1];
    return r && under && r.siblings === under.siblings ? r.layer.id : null;
  };

  const down = (e: PointerEvent) => {
    const { id, part, fx } = partOf(e), l = id == null ? null : findLayer(s.committed.peek(), id);
    if (!l || id == null || part === 'rename') return;
    if (e.button === 2) { if (part !== 'eye' && !s.committed.peek().active.includes(id) && ready()) s.setActive([id]); return; }
    if (e.button || !ready()) return;
    if (part === 'eye') { if (e.altKey) solo(s, id); else { eyes.current = !l.visible; setVisible(s, [id], !l.visible); } return; }
    if (part === 'fold' && l.kind === 'group') {
      // Alt opens or closes everything inside too.
      const to = !l.open, ids = e.altKey ? idsIn(l) : [id];
      let next = s.committed.peek();
      for (const i of ids) next = updateLayer(next, i, x => (x.kind === 'group' ? { ...x, open: to } : x));
      return s.amend(next);
    }
    if (part === 'link') return linkMask(s, l);
    if (part === 'fxfold') { const n = new Set(expanded.peek()); if (!n.delete(id)) n.add(id); expanded.value = n; return; }
    if (part === 'fxeye' && l.effects) return patch('Layer Style Visibility', id, x => ({ ...x, effects: toggleEffect(x.effects!, fx!) }));
    if (part === 'lock') return;
    const clipTo = boundary(e);
    if (clipTo != null) return toggleClip(s, [clipTo]);
    const ctrl = e.ctrlKey || e.metaKey;
    if (part === 'thumb' && ctrl) return loadPixels(s, id, e);
    if (part === 'mask' && ctrl) return loadMask(s, id, e);
    if ((part === 'mask' || part === 'vmask') && e.shiftKey) {
      if (part === 'mask') toggleMask(s, l); else patch(l.vectorMask!.enabled ? 'Disable Vector Mask' : 'Enable Vector Mask', id, x => ({ ...x, vectorMask: x.vectorMask && { ...x.vectorMask, enabled: !x.vectorMask.enabled } }));
      return;
    }
    const was = s.committed.peek().active;
    select(id, e);
    const plain = !ctrl && !e.shiftKey;
    if (plain && part === 'mask') {
      s.setActive([id]); s.editMask.value = true;
      if (e.altKey) s.soloMask.value = s.soloMask.peek() === id ? null : id;
    } else if (plain) { if (part === 'thumb') s.editMask.value = false; if (part === 'thumb' || s.soloMask.peek() !== id) s.soloMask.value = null; }
    drag.current = { kind: part === 'mask' ? 'mask' : part === 'fx' ? 'fx' : 'layers', ids: part === 'mask' || part === 'fx' ? [id] : [...s.committed.peek().active], x: e.clientX, y: e.clientY, on: false, id, narrow: plain && was.length > 1 && was.includes(id), copy: e.altKey };
  };
  const dropAt = (e: PointerEvent, g: Drag): Drop | null => {
    const el = document.elementFromPoint(e.clientX, e.clientY), button = el?.closest<HTMLElement>('[data-drop]')?.dataset.drop as Drop['button'];
    if (button) return { button };
    if (!el || !list.current!.contains(el)) return null;
    if (g.kind === 'layers') return layerDrop(rowsRef.current, list.current!, e.clientY);
    const id = el.closest<HTMLElement>('[data-id]')?.dataset.id;
    return id ? { onto: +id } : null;
  };
  const moveTo = (e: PointerEvent) => {
    if (eyes.current != null && e.buttons & 1) {
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-part=eye]')?.closest<HTMLElement>('[data-id]');
      if (el) setVisible(s, [+el.dataset.id!], eyes.current);
      return;
    }
    const g = drag.current;
    if (!g) { list.current!.classList.toggle('clip-cursor', boundary(e) != null); return; }
    if (!(e.buttons & 1)) { drag.current = null; return; }
    if (!g.on) {
      if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < 5) return;
      // Captured only now: capturing on press would send double clicks to the list instead of the row.
      g.on = true; list.current!.setPointerCapture(e.pointerId);
    }
    const b = list.current!.getBoundingClientRect();
    if (e.clientY < b.top + 18) list.current!.scrollTop -= 8; else if (e.clientY > b.bottom - 18 && e.clientY < b.bottom + 6) list.current!.scrollTop += 8;
    const first = findLayer(s.committed.peek(), g.ids[0]);
    setGhost({ x: e.clientX, y: e.clientY, text: g.kind === 'mask' ? 'Layer mask' : g.kind === 'fx' ? 'Effects' : g.ids.length > 1 ? `${g.ids.length} layers` : first?.name ?? '' });
    setDrop(dropAt(e, g));
  };
  const up = (e: PointerEvent, cancelled = false) => {
    eyes.current = null;
    const g = drag.current;
    drag.current = null; setDrop(null); setGhost(null);
    if (!g || cancelled) return;
    if (!g.on) { if (g.narrow) s.setActive([g.id]); return; }
    const to = dropAt(e, g);
    if (to) finishDrop(s, g, to, e.altKey || g.copy);
  };
  const dbl = (e: MouseEvent) => {
    const { id, part } = partOf(e), doc = s.committed.peek(), l = id == null ? null : findLayer(doc, id);
    if (!l || id == null || e.altKey || e.ctrlKey || e.shiftKey || !ready() || ['eye', 'fold', 'link', 'lock', 'fxfold', 'fxeye', 'rename', 'mask', 'vmask'].includes(part)) return;
    if (isBackground(doc, l)) { s.commit('Make Layer', unlockBackground(doc)); return; }
    if (part === 'name') renaming.value = id;
    else if (part === 'thumb' && l.kind !== 'raster' && l.kind !== 'group') editContents(s, l);
    else editStyle(s, id, (e.target as Element).closest<HTMLElement>('[data-fx]')?.dataset.fx);
  };
  const context = (e: MouseEvent) => {
    e.preventDefault();
    const { id, part } = partOf(e), at = { x: e.clientX, y: e.clientY };
    if (part === 'rename') return;
    if (id == null) return openMenu(commandEntries(['layer.newQuick', 'layer.newGroup', null, 'layer.selectAll', 'layer.mergeVisible', 'layer.flatten']), at);
    if (part === 'eye') return openMenu([{ label: 'Show/Hide this layer', run: () => setVisible(s, [id], !findLayer(s.committed.peek(), id)!.visible) }, { label: 'Show/Hide all other layers', keys: 'Alt+click', run: () => solo(s, id) }], at);
    openMenu(part === 'mask' ? commandEntries(MASK) : layerMenu(s), at);
  };

  const bottom = (id: CommandId | null, icon: string, title: string, on: (e: MouseEvent) => void, dropId?: Drop['button']) => (
    <button type="button" class={`mini-btn${dropId && drop?.button === dropId ? ' drop' : ''}`} data-drop={dropId} data-command={id ?? undefined} title={title} aria-label={title} onClick={on}><Icon svg={icon} size={15} /></button>
  );
  return (
    <>
      <Top s={s} d={d} />
      <div class="lay-list" ref={list} onPointerDown={down} onPointerMove={moveTo} onPointerUp={e => up(e)} onPointerCancel={e => up(e, true)} onPointerLeave={e => { if (!(e.buttons & 1)) eyes.current = null; }} onDblClick={dbl} onContextMenu={context}>
        {nodes}
        {drop?.line && <i class="lay-line" style={{ top: drop.line.y - 1, left: 26 + drop.line.depth * 14 }} />}
      </div>
      <div class="lay-bottom">
        <button type="button" class="mini-btn fx-btn" title="Add a layer style" aria-label="Add a layer style" onClick={e => openMenu(commandEntries(FX), e.currentTarget)}>fx</button>
        {bottom('layer.addMask', mask, 'Add layer mask (Alt: hide all)', e => { if (ready()) addMaskSmart(s, e.altKey); })}
        {bottom(null, contrast, 'New fill or adjustment layer', e => openMenu(commandEntries(ADJ), e.currentTarget as Element))}
        {bottom('layer.newGroup', folderPlus, 'New group (drop layers here to group them)', () => void run(s.committed.peek().active.length > 1 ? 'layer.group' : 'layer.newGroup'), 'group')}
        {bottom('layer.newQuick', plus, 'New layer (Ctrl: below, Alt: ask first)', e => { if (e.altKey) void run('layer.new'); else if (e.ctrlKey) newBelow(s); else void run('layer.newQuick'); }, 'new')}
        {bottom('layer.delete', trash, 'Delete layer (Alt: without asking)', e => { if (ready() && d.active.length) void deleteActive(s, !e.altKey); }, 'bin')}
        {bottom(null, menuIcon, 'More', e => openMenu([...layerMenu(s), null, { label: 'Thumbnails Show the Whole Canvas', checked: wholeThumbs.peek(), run: () => { wholeThumbs.value = !wholeThumbs.peek(); } }], e.currentTarget as Element))}
      </div>
      {ghost && <div class="lay-ghost" style={{ left: ghost.x + 12, top: ghost.y + 8 }}>{ghost.text}</div>}
    </>
  );
}
