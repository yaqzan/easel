import type { EffectSolidGradient, ExtraGradientInfo } from 'ag-psd';
import { useRef, useState } from 'preact/hooks';
import { openDialog, pickColor, type DialogProps } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { currentGradient, fg, notify, session } from '../../app/state';
import { psdColor } from '../../core/color';
import { gradientAxis, gradientRamp, paintGradient, solidGradient } from '../../core/gradient';
import type { Rect } from '../../core/geom';
import { type Doc, docRect, type FillLayer, findLayer, layerBase, nextName, updateLayer, type VectorContent } from '../../core/model';
import { type Pixels, TILE, TileImage, tileKey } from '../../core/tiles';
import { renderFill } from '../../core/vector';
import { Check, Dialog, Num, Sel, Slider, Swatch, type Option } from '../../ui/kit';
import { GradientEditor } from './gradients';
import { placed } from './place';

/** Solid colour and gradient fill layers: creating, editing, and their settings. */
type GradientContent = EffectSolidGradient & ExtraGradientInfo;
type Style = NonNullable<ExtraGradientInfo['style']>;
const STYLES: readonly Option<Style>[] = [['linear', 'Linear'], ['radial', 'Radial'], ['angle', 'Angle'], ['reflected', 'Reflected'], ['diamond', 'Diamond']];
const isGradient = (c: VectorContent): c is GradientContent => c.type === 'solid';
/** `draft` is for dragging: a large gradient is worked out for every fourth pixel, which is all a fitted view shows anyway. */
const imageFor = (d: Doc, c: VectorContent, draft = false) => (draft && isGradient(c) && d.width * d.height > 2e6 ? draftGradient(c, docRect(d)) : c.type === 'color' ? TileImage.solid(docRect(d), [...rgb(c), 255] as [number, number, number, number]) : renderFill(c, docRect(d)));
const rgb = (c: Extract<VectorContent, { type: 'color' }>) => { const p = psdColor(c.color); return [p.r, p.g, p.b].map(v => Math.max(0, Math.min(255, Math.round(v)))); };

function draftGradient(c: GradientContent, r: Rect): TileImage {
  const STEP = 4, n = TILE / STEP, style = c.style ?? 'linear', ramp = gradientRamp(c, 1024, c.reverse), tiles = new Map<number, Pixels>();
  const [a, b] = gradientAxis({ x: 0, y: 0, w: r.w / STEP, h: r.h / STEP }, c.angle ?? 90, c.scale ?? 1, c.offset, style);
  for (let ty = 0; ty * TILE < r.h; ty++) for (let tx = 0; tx * TILE < r.w; tx++) {
    const small = new Uint32Array(paintGradient({ x: tx * n, y: ty * n, w: n, h: n }, style, a, b, ramp).buffer), t = new Uint8ClampedArray(TILE * TILE * 4), o = new Uint32Array(t.buffer);
    for (let y = 0; y < TILE; y += STEP) {
      const row = y * TILE;
      for (let x = 0; x < TILE; x++) o[row + x] = small[(y / STEP) * n + (x >> 2)];
      for (let k = 1; k < STEP; k++) o.copyWithin(row + k * TILE, row, row + TILE);
    }
    tiles.set(tileKey(tx, ty), t);
  }
  return new TileImage(4, 0, tiles).crop(r);
}

function GradientSettings({ c, set, commit }: { c: GradientContent; set(c: GradientContent): void; commit(): void }) {
  const patch = (p: Partial<GradientContent>) => set({ ...c, ...p }), now = (p: Partial<GradientContent>) => { patch(p); commit(); };
  return (
    <div class="adj">
      <GradientEditor value={c} reverse={c.reverse} extra={[solidGradient('Foreground to Transparent', fg.peek(), fg.peek(), 1, 0)]} set={({ name, colorStops, opacityStops }) => patch({ name: name ?? 'Custom', colorStops: colorStops ?? [], opacityStops: opacityStops ?? [] })} commit={commit} />
      <div class="k-row adj-spread"><Sel label="Style" value={c.style ?? 'linear'} options={STYLES} onChange={style => now({ style })} /><Num label="Angle" value={c.angle ?? 90} min={-360} max={360} unit={'\u00b0'} onInput={angle => patch({ angle })} onCommit={commit} /></div>
      <Slider label="Scale" value={Math.round((c.scale ?? 1) * 100)} min={10} max={150} unit="%" onInput={v => patch({ scale: v / 100 })} onCommit={commit} />
      <div class="k-row"><Check checked={!!c.reverse} onChange={reverse => now({ reverse })}>Reverse</Check><Check checked={!!c.dither} title="Reduces banding" onChange={dither => now({ dither })}>Dither</Check></div>
    </div>
  );
}

const redraw = (d: Doc, id: number, content: VectorContent, draft = false) => updateLayer<FillLayer>(d, id, { content, image: imageFor(d, content, draft) });
/** At most one render per frame while dragging; large canvases take longer than a pointer event. */
function throttled<T>(fn: (v: T) => void) {
  let raf = 0, last: T;
  return Object.assign((v: T) => { last = v; raf ||= requestAnimationFrame(() => { raf = 0; fn(last); }); }, { stop: () => { cancelAnimationFrame(raf); raf = 0; } });
}
/** Colour picker or gradient dialog with a live preview; returns the chosen content, or null when cancelled. */
async function choose(s: Session, title: string, c: VectorContent, build: (c: VectorContent, draft?: boolean) => Doc): Promise<VectorContent | null> {
  const show = throttled((v: VectorContent) => s.preview(build(v, true)));
  s.preview(build(c));
  let result: VectorContent | null = null;
  if (c.type === 'color') { const picked = await pickColor(psdColor(c.color), title, color => show({ type: 'color', color })); result = picked && { type: 'color', color: picked }; }
  else if (isGradient(c)) result = await openDialog<VectorContent>(function GradientDialog({ close }: DialogProps<VectorContent>) {
    const [v, setV] = useState(c), last = useRef(v);
    return <Dialog title={title} modeless width={400} onOk={() => close(v)} onCancel={() => close(null)}><GradientSettings c={v} set={x => { last.current = x; setV(x); show(x); }} commit={() => { show.stop(); s.preview(build(last.current)); }} /></Dialog>;
  });
  show.stop();
  s.preview(null);
  return result;
}

export async function newFillLayer(s: Session, kind: 'color' | 'gradient'): Promise<void> {
  const start: VectorContent = kind === 'color' ? { type: 'color', color: fg.peek() } : { ...currentGradient.peek(), style: 'linear', angle: 90, scale: 1, reverse: false, dither: true, align: true };
  const base = s.committed.peek(), name = nextName(base, kind === 'color' ? 'Color Fill' : 'Gradient Fill'), shell = layerBase(name);
  const build = (content: VectorContent, draft = false) => placed(base, { ...shell, kind: 'fill', content, image: imageFor(base, content, draft) });
  const c = await choose(s, kind === 'color' ? 'New Color Fill' : 'New Gradient Fill', start, build);
  if (c) { s.commit(`New ${kind === 'color' ? 'Color' : 'Gradient'} Fill Layer`, build(c)); s.editMask.value = false; }
}
/** Change an existing fill layer: what double-clicking its thumbnail does. */
export async function editFillLayer(s: Session, id: number): Promise<void> {
  const l = findLayer(s.committed.peek(), id);
  if (l?.kind !== 'fill') return;
  if (l.content.type === 'pattern' || l.content.type === 'noise') { notify('Pattern and noise fills can be shown and saved, but not edited here.'); return; }
  const build = (c: VectorContent, draft = false) => redraw(s.committed.peek(), id, c, draft), c = await choose(s, l.content.type === 'color' ? 'Fill Color' : 'Gradient Fill', l.content, build);
  if (c && JSON.stringify(c) !== JSON.stringify(l.content)) s.commit('Modify Fill Layer', build(c));
}

/** Properties panel contents for a fill layer. */
export function FillProperties({ layerId }: { layerId: number }) {
  const s = session.value, l = s && findLayer(s.doc.value, layerId), last = useRef<VectorContent | null>(null);
  const [show] = useState(() => throttled((c: VectorContent) => { const x = session.peek(); if (x) x.preview(redraw(x.committed.peek(), layerId, c, true)); }));
  if (!s || l?.kind !== 'fill') return null;
  const c = last.current ?? l.content, set = (v: VectorContent) => { last.current = v; show(v); };
  const commit = () => { show.stop(); const v = last.current; last.current = null; if (v) s.commit('Modify Fill Layer', redraw(s.committed.peek(), layerId, v)); };
  return (
    <div class="adj-props">
      <header>{c.type === 'color' ? 'Color Fill' : c.type === 'pattern' ? 'Pattern Fill' : 'Gradient Fill'}</header>
      {c.type === 'color' ? <div class="k-row"><Swatch color={psdColor(c.color)} title="Fill Color" size={26} onInput={color => set({ type: 'color', color })} onCommit={commit} /></div>
        : isGradient(c) ? <GradientSettings key={layerId} c={c} set={set} commit={commit} /> : <p class="adj-note">This fill is shown and saved, but can't be edited here.</p>}
    </div>
  );
}
