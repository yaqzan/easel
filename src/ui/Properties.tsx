import alignB from 'lucide-static/icons/align-end-horizontal.svg?raw';
import alignCH from 'lucide-static/icons/align-center-vertical.svg?raw';
import alignCV from 'lucide-static/icons/align-center-horizontal.svg?raw';
import alignL from 'lucide-static/icons/align-start-vertical.svg?raw';
import alignR from 'lucide-static/icons/align-end-vertical.svg?raw';
import alignT from 'lucide-static/icons/align-start-horizontal.svg?raw';
import distH from 'lucide-static/icons/align-horizontal-distribute-center.svg?raw';
import distV from 'lucide-static/icons/align-vertical-distribute-center.svg?raw';
import linkIcon from 'lucide-static/icons/link.svg?raw';
import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { isEnabled, run } from '../app/commands';
import { TABLE, type CommandId } from '../app/commandTable';
import type { Session } from '../app/session';
import { notify, persisted, session, withBusy } from '../app/state';
import { ready } from '../app/tools';
import { scaling, translation, union, type Rect } from '../core/geom';
import { activeLayer, activeLayers, findLayer, layerBounds, updateLayer, type Doc, type Layer } from '../core/model';
import { AdjustmentProperties, FillProperties } from '../features/adjust';
import { ADJUST_ORDER } from '../features/layers/icons';
import { invertMask } from '../features/layers/merge';
import { loadSelectionFromMask } from '../features/select';
import { lockReason, replaceLayers, transformLayer, transformLayers } from '../features/transform/layers';
import { ShapeProperties, TextProperties } from '../features/vector';
import { Btn, Icon, Num } from './kit';

export function AdjustmentsPanel() {
  const [name, setName] = useState('');
  return (
    <div>
      <div class="adj-name">{name || 'Add an adjustment'}</div>
      <div class="adj-grid" onPointerLeave={() => setName('')}>
        {ADJUST_ORDER.map(a => <button key={a.id} type="button" disabled={!isEnabled(a.id)} aria-label={TABLE[a.id].label} onPointerEnter={() => setName(TABLE[a.id].label)} onClick={() => void run(a.id)}><Icon svg={a.icon} size={17} /></button>)}
      </div>
    </div>
  );
}

const Buttons = ({ of }: { of: readonly (readonly [CommandId, string])[] }) => <div class="prop-btns">{of.map(([id, label]) => <Btn key={id} disabled={!isEnabled(id)} onClick={() => void run(id)}>{label}</Btn>)}</div>;
const Head = ({ children, note }: { children: ComponentChildren; note?: string }) => <div class="prop-head"><span>{children}</span>{note && <span class="dim">{note}</span>}</div>;

const boundsOf = (ls: readonly Layer[]) => ls.reduce<Rect | null>((r, l) => union(r, layerBounds(l)), null);
/** The panel itself is previewing a move; other previews (a brush stroke) would only cost a bounds scan per frame. */
const moving = signal(false);
const keepRatio = persisted('propLink', true);
/** Position and size of the selected layers, editable. */
function Box({ s, d }: { s: Session; d: Doc }) {
  const ls = activeLayers(d), b = boundsOf(ls), [size, setSize] = useState<{ w: number; h: number } | null>(null);
  if (!b) return <p class="dim">{ls.length === 1 && ls[0].kind === 'group' ? 'This group is empty.' : 'This layer is empty.'}</p>;
  const locked = lockReason(d, ls);
  // Measured on the saved state: the preview has already moved.
  const from = () => { const c = s.committed.peek(), sel = activeLayers(c); return { c, sel, r: boundsOf(sel)! }; };
  const shift = (x: number, y: number) => { const { c, sel, r } = from(); return replaceLayers(c, sel.map(l => transformLayer(l, translation(x - r.x, y - r.y)))); };
  const go = (x: number, y: number, done: boolean) => {
    if (!done) { if (!moving.peek() && !ready()) return; moving.value = true; s.preview(shift(x, y)); return; }
    if (!moving.peek()) return;
    moving.value = false;
    const { r } = from();
    if (r.x === x && r.y === y) s.preview(null); else s.commit('Move', shift(x, y));
  };
  const resize = async () => {
    const { c, sel, r } = from(), to = size;
    setSize(null);
    if (!to || (to.w === r.w && to.h === r.h) || !ready()) return;
    await withBusy('Resizing', async () => { const next = await transformLayers(sel, scaling(to.w / r.w, to.h / r.h, r.x, r.y), 'bicubic'); if (s.committed.peek() === c) s.commit('Free Transform', replaceLayers(c, next)); else notify('The image changed meanwhile, so the size was left alone.'); });
  };
  const w = size?.w ?? b.w, h = size?.h ?? b.h, off = !!locked;
  return (
    <div title={locked ?? undefined}>
      <div class="prop-grid xywh">
        <Num label="W" unit=" px" width={72} min={1} max={30000} disabled={off} value={w} onInput={v => setSize({ w: v, h: keepRatio.peek() ? Math.max(1, Math.round(v * b.h / b.w)) : h })} onCommit={() => void resize()} />
        <Num label="X" unit=" px" width={72} disabled={off} value={b.x} onInput={v => go(v, from().r.y, false)} onCommit={v => go(v, from().r.y, true)} />
        <Num label="H" unit=" px" width={72} min={1} max={30000} disabled={off} value={h} onInput={v => setSize({ h: v, w: keepRatio.peek() ? Math.max(1, Math.round(v * b.w / b.h)) : w })} onCommit={() => void resize()} />
        <Num label="Y" unit=" px" width={72} disabled={off} value={b.y} onInput={v => go(from().r.x, v, false)} onCommit={v => go(from().r.x, v, true)} />
        <button type="button" class={`mini-btn ratio${keepRatio.value ? ' active' : ''}`} title="Keep proportions" aria-label="Keep proportions" onClick={() => { keepRatio.value = !keepRatio.peek(); }}><Icon svg={linkIcon} size={12} /></button>
      </div>
    </div>
  );
}
const ALIGN: readonly (readonly [CommandId, string])[] = [['layer.alignLeft', alignL], ['layer.alignCenterH', alignCH], ['layer.alignRight', alignR], ['layer.alignTop', alignT], ['layer.alignCenterV', alignCV], ['layer.alignBottom', alignB], ['layer.distributeH', distH], ['layer.distributeV', distV]];
const Align = () => <><div class="prop-title">Align and distribute</div><div class="prop-btns">{ALIGN.map(([id, icon]) => <Btn key={id} icon={icon} title={TABLE[id].label} disabled={!isEnabled(id)} onClick={() => void run(id)} />)}</div></>;

function MaskBody({ s, l }: { s: Session; l: Layer }) {
  const m = l.mask!;
  return (
    <>
      <Head note={l.name}>Layer Mask</Head>
      <p class="dim">Paint with black to hide and white to show.</p>
      <div class="prop-btns" style={{ margin: '8px 0 4px' }}>
        <Btn onClick={() => loadSelectionFromMask(s, l.id)}>Make Selection</Btn>
        <Btn onClick={() => { if (ready()) s.commit('Invert', updateLayer(s.committed.peek(), l.id, { mask: { ...m, image: invertMask(m.image) } })); }}>Invert</Btn>
      </div>
      <Buttons of={[['layer.applyMask', 'Apply'], ['layer.toggleMask', m.enabled ? 'Disable' : 'Enable'], ['layer.linkMask', m.linked ? 'Unlink' : 'Link'], ['layer.deleteMask', 'Delete']]} />
    </>
  );
}
const KIND: Record<Layer['kind'], string> = { raster: 'Pixel Layer', text: 'Text Layer', shape: 'Shape Layer', fill: 'Fill Layer', adjustment: 'Adjustment', group: 'Group' };

/** Whatever is worth changing about the selected layer; the document when none is. */
export function PropertiesPanel() {
  const s = session.value;
  if (!s) return <p class="dim">Open an image to see its properties.</p>;
  const live = s.doc.value, on = activeLayer(live), typing = on?.kind === 'text' && !findLayer(s.committed.value, on.id);
  const d = moving.value || typing ? live : s.committed.value, l = activeLayer(d);
  if (!l) return (
    <>
      <Head>Document</Head>
      <div class="prop-grid"><span><span class="k-label">W </span>{d.width} px</span><span><span class="k-label">H </span>{d.height} px</span><span><span class="k-label">Resolution </span>{+d.ppi.toFixed(2)} ppi</span></div>
      <div style={{ marginTop: 10 }}><Buttons of={[['image.size', 'Image Size'], ['image.canvasSize', 'Canvas Size']]} /></div>
    </>
  );
  if (d.active.length > 1) return <><Head>{d.active.length} layers</Head><Box s={s} d={d} /><Align /></>;
  if (s.editMask.value && l.mask) return <MaskBody key={l.id} s={s} l={l} />;
  if (l.kind === 'adjustment') return <AdjustmentProperties layerId={l.id} />;
  if (l.kind === 'fill') return <FillProperties layerId={l.id} />;
  if (l.kind === 'text') return <><TextProperties layerId={l.id} />{!typing && <><div class="prop-title">Position and size</div><Box key={l.id} s={s} d={d} /></>}</>;
  if (l.kind === 'shape') return <><ShapeProperties layerId={l.id} /><Align /></>;
  return <><Head note={l.psd?.smartObject ? 'Smart object, shown as pixels' : undefined}>{KIND[l.kind]}</Head><Box key={l.id} s={s} d={d} /><Align /></>;
}
