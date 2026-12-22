import type { EffectSolidGradient } from 'ag-psd';
import icon from 'lucide-static/icons/blend.svg?raw';
import bucketIcon from 'lucide-static/icons/paint-bucket.svg?raw';
import eraserIcon from 'lucide-static/icons/wand-sparkles.svg?raw';
import { batch, computed } from '@preact/signals';
import type { Session } from '../../app/session';
import { bg, currentGradient, fg, gradient, notify, persisted, withBusy } from '../../app/state';
import { registerTool, type ToolEvent } from '../../app/tools';
import { shadeRegion } from '../../core/brush';
import type { Point } from '../../core/geom';
import { gradientRamp, paintGradient, solidGradient } from '../../core/gradient';
import { docRect, type BlendMode, type Doc } from '../../core/model';
import { erase, paint } from '../../core/paint/shaders';
import { magicWand } from '../../core/selection/flood';
import { TILE, type Pixels } from '../../core/tiles';
import { Btn, Check, Num, Sel, type Option } from '../../ui/kit';
import { gradientCss, gradientPresets, openGradientEditor } from '../effects/GradientEditor';
import { below, MODE_OPTIONS, openPopup, Pct, SAMPLE_OPTIONS } from './BrushUI';
import { twoTone } from './cursor';
import { endPreview, previewGradient } from './gradientPreview';
import { editable, paintTarget, sampler } from './sample';
import { digitOf, digitPercent, type SampleFrom } from './settings';

/** Gradient, Paint Bucket and Magic Eraser: tools that fill an area in one go. */

type Style = 'linear' | 'radial' | 'angle' | 'reflected' | 'diamond';
const grad = persisted('gradientTool', { style: 'linear' as Style, mode: 'normal' as BlendMode, opacity: 100, reverse: false, dither: true, transparency: true, fgToClear: false });
const setGrad = (p: Partial<typeof grad.value>) => { grad.value = { ...grad.peek(), ...p }; };
/** What the tool paints: "foreground to transparent" follows the foreground colour, so it isn't a fixed preset. */
const active = computed(() => (grad.value.fgToClear ? solidGradient('Foreground to Transparent', fg.value, fg.value, 1, 0) : currentGradient.value));
function Presets({ close }: { close(): void }) {
  const [, clear] = gradientPresets();
  const cell = (g: EffectSolidGradient, i: number) => {
    const on = grad.value.fgToClear ? i === 1 : gradient.value ? g.name === gradient.value.name : i === 0;
    return <button type="button" key={g.name} title={g.name} aria-label={g.name} class={on ? 'on' : ''} style={{ background: gradientCss(g) }} onClick={() => { setGrad({ fgToClear: g.name === clear.name }); if (i !== 1) gradient.value = i ? g : null; }} />;
  };
  const edit = async () => { close(); const g = await openGradientEditor(active.peek()); if (g) { setGrad({ fgToClear: false }); gradient.value = g; } };
  return <div><div class="pt-grads">{gradientPresets().map(cell)}</div><div class="k-row"><Btn onClick={edit}>Edit Gradient...</Btn></div></div>;
}
const STYLES: readonly Option<Style>[] = [['linear', 'Linear'], ['radial', 'Radial'], ['angle', 'Angle'], ['reflected', 'Reflected'], ['diamond', 'Diamond']];
function GradientOptions() {
  const o = grad.value;
  return (
    <div class="pt-row">
      <button type="button" class="pt-grad" title={`${active.value.name}: click to choose`} aria-label="Choose gradient" style={{ background: gradientCss(active.value, o.reverse) }} onClick={e => openPopup(...below(e), Presets)} />
      <Sel label="Style" value={o.style} options={STYLES} onChange={style => setGrad({ style })} />
      <Sel label="Mode" value={o.mode} options={MODE_OPTIONS} width={110} onChange={mode => setGrad({ mode })} />
      <Pct label="Opacity" value={o.opacity} onInput={opacity => setGrad({ opacity })} />
      <Check checked={o.reverse} onChange={reverse => setGrad({ reverse })}>Reverse</Check>
      <Check checked={o.dither} title="Reduces banding" onChange={dither => setGrad({ dither })}>Dither</Check>
      <Check checked={o.transparency} title="Use the see-through parts of the gradient" onChange={transparency => setGrad({ transparency })}>Transparency</Check>
    </div>
  );
}

let line: { a: Point; b: Point } | null = null;
const aim = (e: ToolEvent): Point => {
  const a = line!.a;
  if (!e.shift) return { x: e.x, y: e.y };
  const d = Math.hypot(e.x - a.x, e.y - a.y), t = Math.round(Math.atan2(e.y - a.y, e.x - a.x) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: a.x + d * Math.cos(t), y: a.y + d * Math.sin(t) };
};
const look = () => {
  const o = grad.peek(), ramp = gradientRamp(active.peek(), 4096, o.reverse);
  if (!o.transparency) for (let i = 3; i < ramp.length; i += 4) ramp[i] = 255;
  return { ...o, ramp, opacity: o.opacity / 100 };
};
/** The document with the gradient drawn; a sentence when it can't be. */
function drawn(s: Session, a: Point, b: Point): Doc | string {
  const doc = s.committed.peek(), t = paintTarget(s, doc), o = look();
  if (typeof t === 'string') return t;
  const src = (tr: { x: number; y: number; w: number; h: number }) => paintGradient(tr, o.style, a, b, o.ramp, o.dither);
  return t.put(doc, shadeRegion(t.image, editable(doc, t.image), t.selection, null, paint(src, { mode: o.mode, opacity: o.opacity, lockAlpha: t.lockAlpha })));
}
let resting = 0;
function follow(s: Session): void {
  const { a, b } = line!, d = s.committed.peek(), t = paintTarget(s, d);
  clearTimeout(resting);
  if (typeof t === 'string' || Math.hypot(b.x - a.x, b.y - a.y) < 1 || previewGradient(s, d, t, a, b, look())) return;
  // The rest is drawn in full: at once on small canvases, else when the pointer pauses.
  resting = window.setTimeout(() => { const x = line && drawn(s, line.a, line.b); if (x && typeof x !== 'string') s.preview(x); }, d.width * d.height < 1.5e6 ? 0 : 150);
}
function drop(s: Session): void { if (!line) return; line = null; clearTimeout(resting); endPreview(s); }

// ---- bucket and magic eraser ------------------------------------------------------------------------
interface FillOptions { tolerance: number; contiguous: boolean; antialias: boolean; sample: SampleFrom; opacity: number; mode: BlendMode; use: 'fg' | 'bg' }
const area: FillOptions = { tolerance: 32, contiguous: true, antialias: true, sample: 'current', opacity: 100, mode: 'normal', use: 'fg' };
const bucket = persisted('bucket', area), magic = persisted('magicEraser', area);

function fillAt(s: Session, e: ToolEvent, o: FillOptions, erasing: boolean) {
  const doc = s.committed.peek(), t = paintTarget(s, doc), { width, height } = doc, x = Math.floor(e.x), y = Math.floor(e.y);
  if (typeof t === 'string') { notify(t); return; }
  if (x < 0 || y < 0 || x >= width || y >= height) { notify('Click inside the canvas.'); return; }
  if (t.selection && !t.selection.at(x, y)) { notify('Click inside the selection.'); return; }
  const read = sampler(doc, t, o.sample), sel = t.selection, start = read({ x, y, w: 1, h: 1 }), wall = [0, 1, 2].map(c => (start[c] < 128 ? 255 : 0));
  const region = magicWand(width, height, (tx, ty) => {
    const r = { x: tx * TILE, y: ty * TILE, w: TILE, h: TILE }; let p: Pixels = read(r);
    // The fill can't leak through unselected gaps: they look unlike the clicked colour.
    if (sel) { const m = sel.read(r); p = p.slice(); for (let i = 0; i < m.length; i++) if (!m[i]) { p.set(wall, i * 4); p[i * 4 + 3] = start[3] < 128 ? 255 : 0; } }
    return p;
  }, x, y, o);
  if (!region) return;
  const k = o.opacity / 100, flat = erasing && (t.lockAlpha || t.image.ch === 1);
  const shade = erasing && !flat ? erase(k) : paint(flat || o.use === 'bg' ? bg.peek() : fg.peek(), { mode: flat ? 'normal' : o.mode, opacity: k, lockAlpha: t.lockAlpha });
  s.commit(erasing ? 'Magic Eraser' : 'Paint Bucket', t.put(doc, shadeRegion(t.image, docRect(doc), sel, region, shade)));
}
const fillOptions = (sig: typeof bucket, erasing: boolean) => function FillOptionsBar() {
  const o = sig.value, set = (p: Partial<FillOptions>) => { sig.value = { ...sig.peek(), ...p }; };
  return (
    <div class="pt-row">
      {!erasing && <Sel value={o.use} title="Color to fill with" options={[['fg', 'Foreground'], ['bg', 'Background']]} onChange={use => set({ use })} />}
      {!erasing && <Sel label="Mode" value={o.mode} options={MODE_OPTIONS} width={110} onChange={mode => set({ mode })} />}
      <Pct label="Opacity" value={o.opacity} onInput={opacity => set({ opacity })} />
      <Num label="Tolerance" title="How different a color may be and still get filled" value={o.tolerance} min={0} max={255} onInput={tolerance => set({ tolerance })} />
      <Check checked={o.antialias} onChange={antialias => set({ antialias })}>Anti-alias</Check>
      <Check checked={o.contiguous} title="Only the connected area" onChange={contiguous => set({ contiguous })}>Contiguous</Check>
      <Sel label="Sample" value={o.sample} options={SAMPLE_OPTIONS} onChange={sample => set({ sample })} />
    </div>
  );
};

const opacityKey = (e: KeyboardEvent, set: (v: number) => void) => { const d = digitOf(e); if (d === null || e.shiftKey) return false; set(digitPercent(d, 'fill', e.timeStamp)); return true; };
const blocked = (s: Session) => (typeof paintTarget(s) === 'string' ? 'not-allowed' : 'crosshair');

export function registerFillTools() {
  registerTool({
    id: 'gradient', name: 'Gradient Tool', icon, group: 'gradient', Options: GradientOptions, cursor: blocked,
    down(e, s) {
      if (e.button !== 0) { if (e.button === 2) openPopup(e.raw.clientX, e.raw.clientY, Presets); return; }
      const t = paintTarget(s);
      if (typeof t === 'string') notify(t); else line = { a: { x: e.x, y: e.y }, b: { x: e.x, y: e.y } };
    },
    move(e, s) { if (line) { line.b = aim(e); follow(s); } },
    up(e, s) {
      if (!line) return;
      const { a } = line, b = aim(e);
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1) { drop(s); notify('Drag across the canvas to draw a gradient.'); return; }
      line = null; clearTimeout(resting);
      void withBusy('Gradient', () => { const x = drawn(s, a, b); batch(() => { endPreview(s); if (typeof x === 'string') notify(x); else s.commit('Gradient', x); }); });
    },
    cancel: drop, deactivate: drop,
    key(e, s) { if (line) { if (e.key === 'Escape') drop(s); return e.key !== 'Shift'; } return opacityKey(e, opacity => setGrad({ opacity })); },
    overlay(g, v) {
      if (!line) return;
      const p = v.toScreen(line.a.x, line.a.y), q = v.toScreen(line.b.x, line.b.y);
      twoTone(g, () => { g.moveTo(p.x, p.y); g.lineTo(q.x, q.y); });
      for (const c of [p, q]) twoTone(g, () => { g.moveTo(c.x + 4, c.y); g.arc(c.x, c.y, 4, 0, 7); });
    },
  });
  for (const [id, name, ic, group, sig, erasing] of [['bucket', 'Paint Bucket Tool', bucketIcon, 'gradient', bucket, false], ['magic-eraser', 'Magic Eraser Tool', eraserIcon, 'eraser', magic, true]] as const)
    registerTool({ id, name, icon: ic, group, Options: fillOptions(sig, erasing), cursor: blocked, down(e, s) { if (e.button === 0) fillAt(s, e, sig.peek(), erasing); }, key: e => opacityKey(e, opacity => { sig.value = { ...sig.peek(), opacity }; }) });
}
