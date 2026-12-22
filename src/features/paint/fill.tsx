import { useState } from 'preact/hooks';
import { implement } from '../../app/commands';
import { openDialog, type DialogProps } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { bg, fg, notify, persisted, withBusy } from '../../app/state';
import type { EditTarget } from '../../app/target';
import { shadeRegion } from '../../core/brush';
import { lum } from '../../core/color';
import { clamp, inflate, intersect } from '../../core/geom';
import { activeLayer, docRect, updateLayer, type BlendMode, type Doc, type FillLayer, type RGB, type ShapeLayer, type TextLayer } from '../../core/model';
import { outlineMask, type StrokeAlign } from '../../core/paint/outline';
import { cachedSource, paint, readRGBA, restore } from '../../core/paint/shaders';
import { synthesize } from '../../core/paint/synth';
import { TileImage } from '../../core/tiles';
import { renderFill, renderShape, renderText } from '../../core/vector';
import { Check, Dialog, Group, Num, Row, Sel, Swatch } from '../../ui/kit';
import { MODE_OPTIONS } from './BrushUI';
import { editable, historyImage, paintTarget } from './sample';

/** Edit > Fill, the fill hotkeys and Edit > Stroke. */

/** What to fill: groups and adjustment layers have no pixels of their own, so their mask it is. */
function fillTarget(s: Session, d: Doc): EditTarget | string {
  const l = activeLayer(d);
  if (!s.quickMask.peek() && !s.editMask.peek() && d.active.length === 1 && l?.lockPixels) return `"${l.name}" is locked.`;
  if (!s.quickMask.peek() && d.active.length === 1 && l?.mask && (l.kind === 'group' || l.kind === 'adjustment'))
    return { kind: 'mask', layerId: l.id, image: l.mask.image, lockAlpha: false, selection: d.selection, put: (x, image) => updateLayer(x, l.id, o => ({ ...o, mask: o.mask && { ...o.mask, image } })) };
  return paintTarget(s, d);
}
/** Fill, shape and text layers change their own colour and stay editable. */
function recolor(d: Doc, color: RGB): Doc | null {
  const l = activeLayer(d), c = { ...color };
  if (d.active.length !== 1 || !l || l.lockPixels) return null;
  if (l.kind === 'fill') { const content: FillLayer['content'] = { type: 'color', color: c }; return updateLayer<FillLayer>(d, l.id, { content, image: renderFill(content, docRect(d)) }); }
  if (l.kind === 'shape') { const shape = { ...l.shape, fill: { type: 'color' as const, color: c } }; return updateLayer<ShapeLayer>(d, l.id, { shape, image: renderShape(shape) }); }
  if (l.kind === 'text') {
    const text = { ...l.text, style: { ...l.text.style, fillColor: c }, styleRuns: l.text.styleRuns?.map(r => ({ ...r, style: { ...r.style, fillColor: c } })) };
    return updateLayer<TextLayer>(d, l.id, { text, image: renderText(text) });
  }
  return null;
}

interface Look { mode: BlendMode; /** 0..100 */ opacity: number; keep: boolean }
const PLAIN: Look = { mode: 'normal', opacity: 100, keep: false };
function fillColor(s: Session, color: RGB, o: Look = PLAIN) {
  const d = s.committed.peek(), t = fillTarget(s, d);
  if (typeof t === 'string') { notify(t); return; }
  const lockAlpha = t.lockAlpha || (o.keep && t.image.ch === 4), r = editable(d, t.image);
  const whole = o.mode === 'normal' && o.opacity >= 100 && !lockAlpha && !t.selection;
  const image = !whole ? shadeRegion(t.image, r, t.selection, null, paint(color, { mode: o.mode, opacity: o.opacity / 100, lockAlpha }))
    : t.image.ch === 4 ? TileImage.solid(r, [color.r, color.g, color.b, 255]) : TileImage.solidMask(r, Math.round(lum(color.r, color.g, color.b)), t.image.fill);
  s.commit('Fill', t.put(d, image));
}
function quickFill(s: Session, color: RGB, keep: boolean) {
  const d = s.committed.peek(), re = s.quickMask.peek() || s.editMask.peek() ? null : recolor(d, color);
  if (re) s.commit('Fill', re); else fillColor(s, color, { ...PLAIN, keep });
}

function fillHistory(s: Session, o: Look) {
  const d = s.committed.peek(), t = fillTarget(s, d);
  if (typeof t === 'string') { notify(t); return; }
  const im = historyImage(s, d, t);
  if (typeof im === 'string') { notify(im); return; }
  const lockAlpha = t.lockAlpha || o.keep, src = cachedSource(tr => readRGBA(im, tr));
  s.commit('Fill', t.put(d, shadeRegion(t.image, editable(d, t.image), t.selection, null, o.mode === 'normal' ? restore(src, o.opacity / 100, lockAlpha) : paint(src, { mode: o.mode, opacity: o.opacity / 100, lockAlpha }))));
}

/** Rebuild the selected area from what surrounds it. */
function fillAware(s: Session, o: Look) {
  const d = s.committed.peek(), t = paintTarget(s, d);
  if (typeof t === 'string') { notify(t); return; }
  const b = t.selection?.bounds();
  if (!b || t.kind !== 'pixels') { notify(t.kind === 'pixels' ? 'Select the area to fill first.' : 'Content-Aware works on pixels, not on masks.'); return; }
  const c = intersect(b, editable(d, t.image)), w = intersect(inflate(c, clamp(Math.round(Math.max(c.w, c.h) * 0.75), 48, 500)), editable(d, t.image));
  const sel = t.selection!.read(w), hole = new Uint8Array(sel.length);
  for (let i = 0; i < sel.length; i++) hole[i] = sel[i] ? 1 : 0;
  const made = synthesize(t.image.read(w), hole, w.w, w.h);
  if (!made) { notify('There is not enough picture around the selection to fill it from. Make the selection smaller.'); return; }
  const im = TileImage.from(4, w, made);
  s.commit('Fill', t.put(d, shadeRegion(t.image, c, t.selection, null, paint(tr => im.read(tr), { mode: o.mode, opacity: o.opacity / 100, lockAlpha: t.lockAlpha || o.keep }))));
}

type Contents = 'fg' | 'bg' | 'color' | 'aware' | 'history' | 'black' | 'gray' | 'white';
const fillPrefs = persisted('fill', { use: 'fg' as Contents, color: { r: 255, g: 0, b: 0 }, ...PLAIN });
type FillChoice = typeof fillPrefs.value;
function FillDialog({ close }: DialogProps<FillChoice>) {
  const [o, setO] = useState(fillPrefs.peek()), set = (p: Partial<FillChoice>) => setO({ ...o, ...p });
  return (
    <Dialog title="Fill" onOk={() => close(o)} onCancel={() => close(null)} width={380}>
      <Row>
        <Sel label="Contents" value={o.use} onChange={use => set({ use })} options={[['fg', 'Foreground Color'], ['bg', 'Background Color'], ['color', 'Color...'], null, ['aware', 'Content-Aware'], ['history', 'History'], null, ['black', 'Black'], ['gray', '50% Gray'], ['white', 'White']]} />
        {o.use === 'color' && <Swatch color={o.color} title="Fill Color" onInput={color => set({ color })} />}
      </Row>
      <Group title="Blending">
        <Row><Sel label="Mode" value={o.mode} options={MODE_OPTIONS} onChange={mode => set({ mode })} /></Row>
        <Row><Num label="Opacity" value={o.opacity} min={1} max={100} unit="%" onInput={opacity => set({ opacity })} /></Row>
        <Row><Check checked={o.keep} onChange={keep => set({ keep })}>Preserve Transparency</Check></Row>
      </Group>
    </Dialog>
  );
}
async function fillCommand(s: Session) {
  const t = fillTarget(s, s.committed.peek());
  if (typeof t === 'string') { notify(t); return; }
  const o = await openDialog(FillDialog);
  if (!o) return;
  fillPrefs.value = o;
  if (o.use === 'aware') await withBusy('Content-Aware Fill', () => fillAware(s, o));
  else if (o.use === 'history') fillHistory(s, o);
  else fillColor(s, { fg: fg.peek(), bg: bg.peek(), color: o.color, black: { r: 0, g: 0, b: 0 }, gray: { r: 128, g: 128, b: 128 }, white: { r: 255, g: 255, b: 255 } }[o.use], o);
}

// ---- stroke ---------------------------------------------------------------------------------------
interface StrokeChoice extends Look { width: number; color: RGB; align: StrokeAlign }
const strokePrefs = persisted('stroke', { width: 1, align: 'center' as StrokeAlign, ...PLAIN });
function StrokeDialog({ close }: DialogProps<StrokeChoice>) {
  const [o, setO] = useState<StrokeChoice>({ ...strokePrefs.peek(), color: fg.peek() }), set = (p: Partial<StrokeChoice>) => setO({ ...o, ...p });
  return (
    <Dialog title="Stroke" onOk={() => close(o)} onCancel={() => close(null)} width={380}>
      <Group title="Stroke">
        <Row><Num label="Width" value={o.width} min={1} max={250} unit=" px" width={60} onInput={width => set({ width: Math.round(width) })} /></Row>
        <Row><span class="k-label">Color</span><Swatch color={o.color} title="Stroke Color" onInput={color => set({ color })} /></Row>
      </Group>
      <Group title="Location"><Row><Sel value={o.align} options={[['inside', 'Inside'], ['center', 'Center'], ['outside', 'Outside']]} onChange={align => set({ align })} /></Row></Group>
      <Group title="Blending">
        <Row><Sel label="Mode" value={o.mode} options={MODE_OPTIONS} onChange={mode => set({ mode })} /></Row>
        <Row><Num label="Opacity" value={o.opacity} min={1} max={100} unit="%" onInput={opacity => set({ opacity })} /></Row>
        <Row><Check checked={o.keep} onChange={keep => set({ keep })}>Preserve Transparency</Check></Row>
      </Group>
    </Dialog>
  );
}
function strokeEdge(s: Session, o: StrokeChoice) {
  const d = s.committed.peek(), t = paintTarget(s, d);
  if (typeof t === 'string') { notify(t); return; }
  // Without a selection, the outline of the layer's own pixels.
  const from = t.selection ?? t.image, b = from.bounds();
  if (!b) { notify('There is no edge to stroke here.'); return; }
  const r = inflate(b, o.width + 2);
  let cov: ArrayLike<number> = from.read(r);
  if (from.ch === 4) { const a = new Uint8ClampedArray(r.w * r.h); for (let i = 0; i < a.length; i++) a[i] = cov[i * 4 + 3]; cov = a; }
  const band = TileImage.from(1, r, outlineMask(cov, r.w, r.h, o.width, o.align));
  s.commit('Stroke', t.put(d, shadeRegion(t.image, editable(d, t.image), null, band, paint(o.color, { mode: o.mode, opacity: o.opacity / 100, lockAlpha: t.lockAlpha || (o.keep && t.image.ch === 4) }))));
}
async function strokeCommand(s: Session) {
  const d = s.committed.peek(), t = paintTarget(s, d);
  if (typeof t === 'string') { notify(t); return; }
  if (!t.selection && t.kind !== 'pixels') { notify('Make a selection first, then stroke its edge.'); return; }
  const o = await openDialog(StrokeDialog);
  if (!o) return;
  const { color: _, ...keep } = o;
  strokePrefs.value = keep;
  await withBusy('Stroke', () => strokeEdge(s, o));
}

export function registerFillCommands() {
  implement('edit.fill', fillCommand);
  implement('edit.fillFg', s => quickFill(s, fg.peek(), false));
  implement('edit.fillBg', s => quickFill(s, bg.peek(), false));
  implement('edit.fillFgKeep', s => quickFill(s, fg.peek(), true));
  implement('edit.fillBgKeep', s => quickFill(s, bg.peek(), true));
  implement('edit.stroke', strokeCommand);
}
