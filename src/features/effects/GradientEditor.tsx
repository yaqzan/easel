import type { ColorStop, EffectSolidGradient, OpacityStop } from 'ag-psd';
import { useRef, useState } from 'preact/hooks';
import { openDialog, type DialogProps } from '../../app/dialogs';
import { bg, fg } from '../../app/state';
import { css, fromHex, psdColor } from '../../core/color';
import { clamp } from '../../core/geom';
import { gradientRamp, solidGradient } from '../../core/gradient';
import { Btn, Dialog, Num, Swatch } from '../../ui/kit';
import './effects.css';

const CHECKS = 'repeating-conic-gradient(#999 0 25%,#fff 0 50%) 0 0/10px 10px';
/** A gradient as a CSS background over a transparency checkerboard. */
export function gradientCss(g: { colorStops?: ColorStop[]; opacityStops?: OpacityStop[] }, reverse = false): string {
  const n = 48, r = gradientRamp(g, n, reverse);
  return `linear-gradient(90deg,${Array.from({ length: n }, (_, i) => css({ r: r[i * 4], g: r[i * 4 + 1], b: r[i * 4 + 2] }, +(r[i * 4 + 3] / 255).toFixed(3))).join()}),${CHECKS}`;
}
const preset = (name: string, ...hex: string[]): EffectSolidGradient => ({ ...solidGradient(name, fromHex(hex[0])!, fromHex(hex[0])!), colorStops: hex.map((h, i) => ({ color: fromHex(h)!, location: i / (hex.length - 1), midpoint: 0.5 })) });
export const gradientPresets = (): EffectSolidGradient[] => [
  solidGradient('Foreground to Background', fg.value, bg.value), solidGradient('Foreground to Transparent', fg.value, fg.value, 1, 0),
  preset('Black, White', '000', 'fff'), preset('Red, Green', 'ff0000', '00a651'), preset('Violet, Orange', '290a59', 'ff7c00'), preset('Blue, Red, Yellow', '0a00b2', 'ff0000', 'fffc00'),
  preset('Spectrum', 'ff0000', 'ffff00', '00ff00', '00ffff', '0000ff', 'ff00ff', 'ff0000'), preset('Sunset', '2b1055', 'd53a6a', 'ff9a44', 'ffe29a'), preset('Ocean', '03254c', '1167b1', '7fd8e8'), preset('Forest', '0b2b16', '3f7d3a', 'd6e8a4'),
  preset('Copper', '4c1c0c', 'c5734a', 'fbd8c5', '7a3b1d', 'f0c9ae'), preset('Steel', '3b4148', 'cfd6dd', '6b747d', 'f3f6f8', '4a525a'), preset('Gold', '6b4a0f', 'f7e08b', 'b8862b', 'fff4c2', '8a5d14'), preset('Pastel', 'fbc2eb', 'a6c1ee'),
];

type Stop = { kind: 'color' | 'opacity'; i: number };
/**
 * Presets, then the bar: opacity stops on top, colour stops below. Click beside the bar to add a stop,
 * drag one well away to remove it, drag a diamond to move the midpoint between two stops.
 * onInput fires while dragging, onCommit when a change is finished.
 */
export function GradientEditor({ value, onInput, onCommit }: { value: EffectSolidGradient; onInput(g: EffectSolidGradient): void; onCommit?(): void }) {
  const [sel, setSel] = useState<Stop>({ kind: 'color', i: 0 }), bar = useRef<HTMLDivElement>(null);
  const by = <T extends { location: number }>(l: readonly T[] | undefined) => [...(l ?? [])].sort((a, b) => a.location - b.location);
  const colors = by(value.colorStops), opacities = by(value.opacityStops?.length ? value.opacityStops : solidGradient('', { r: 0, g: 0, b: 0 }, { r: 0, g: 0, b: 0 }).opacityStops);
  const put = (c: ColorStop[], o: OpacityStop[]) => onInput({ ...value, type: 'solid', name: 'Custom', colorStops: by(c), opacityStops: by(o) });
  const at = (x: number) => { const b = bar.current!.getBoundingClientRect(); return clamp((x - b.left) / b.width, 0, 1); };
  const list = (kind: Stop['kind']): (ColorStop | OpacityStop)[] => (kind === 'color' ? colors : opacities);
  const save = (kind: Stop['kind'], l: (ColorStop | OpacityStop)[]) => (kind === 'color' ? put(l as ColorStop[], opacities) : put(colors, l as OpacityStop[]));
  const track = (e: PointerEvent, move: (m: PointerEvent) => void) => {
    e.preventDefault(); e.stopPropagation();
    const el = bar.current!;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = move;
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; onCommit?.(); };
  };
  const drag = (e: PointerEvent, kind: Stop['kind'], stops: (ColorStop | OpacityStop)[], stop: ColorStop | OpacityStop) => {
    const rest = stops.filter(s => s !== stop), b = bar.current!.getBoundingClientRect();
    setSel({ kind, i: stops.indexOf(stop) });
    track(e, m => {
      const off = rest.length >= 2 && (m.clientY < b.top - 30 || m.clientY > b.bottom + 30);
      if (off) { save(kind, rest); setSel({ kind, i: 0 }); return; }
      const now = { ...stop, location: +at(m.clientX).toFixed(4) }, l = by([...rest, now]);
      save(kind, l); setSel({ kind, i: l.indexOf(now) });
    });
  };
  const add = (e: PointerEvent) => {
    if (e.target !== bar.current) return;
    const b = bar.current!.getBoundingClientRect(), kind = e.clientY < b.top + b.height / 2 ? 'opacity' : 'color', t = +at(e.clientX).toFixed(4), r = gradientRamp({ colorStops: colors, opacityStops: opacities }, 1024), o = Math.round(t * 1023) * 4;
    const stop = kind === 'color' ? { color: { r: r[o], g: r[o + 1], b: r[o + 2] }, location: t, midpoint: 0.5 } : { opacity: +(r[o + 3] / 255).toFixed(2), location: t, midpoint: 0.5 };
    const l = by([...list(kind), stop]);
    save(kind, l);
    drag(e, kind, l, stop);
  };
  const mids = (kind: Stop['kind'], stops: (ColorStop | OpacityStop)[]) => stops.slice(1).map((s, i) => {
    const a = stops[i].location, w = s.location - a;
    // Too close together to grab anything between them.
    if (w < 0.06) return null;
    return <button type="button" key={`${kind}m${i}`} class={`ge-mid ${kind === 'color' ? 'bottom' : 'top'}`} title="Midpoint" aria-label="Midpoint" style={{ left: `${(a + w * (s.midpoint ?? 0.5)) * 100}%` }}
      onPointerDown={e => track(e, m => save(kind, stops.map(x => (x === s ? { ...s, midpoint: clamp(+((at(m.clientX) - a) / w).toFixed(3), 0.05, 0.95) } : x))))} />;
  });
  const cur = list(sel.kind)[Math.min(sel.i, list(sel.kind).length - 1)], edit = (p: Partial<ColorStop & OpacityStop>) => { const n = { ...cur, ...p }, l = by(list(sel.kind).map(x => (x === cur ? n : x))) as (ColorStop | OpacityStop)[]; save(sel.kind, l); setSel({ kind: sel.kind, i: l.indexOf(n as ColorStop) }); };
  const remove = () => { save(sel.kind, list(sel.kind).filter(x => x !== cur)); setSel({ kind: sel.kind, i: 0 }); onCommit?.(); };
  return (
    <div onKeyDown={e => { if (e.key === 'Delete' && !(e.target as HTMLElement).matches('input') && list(sel.kind).length > 2) { e.preventDefault(); remove(); } }}>
      <div class="ge-presets">{gradientPresets().map(g => <button type="button" key={g.name} title={g.name} aria-label={g.name} class={g.name === value.name ? 'on' : ''} style={{ background: gradientCss(g) }} onClick={() => { setSel({ kind: 'color', i: 0 }); onInput({ ...value, ...g }); onCommit?.(); }} />)}</div>
      <div class="ge-bar" ref={bar} onPointerDown={add} title="Click above the bar for an opacity stop, below it for a color stop">
        <div class="ge-strip" style={{ background: gradientCss({ colorStops: colors, opacityStops: opacities }) }} />
        {mids('opacity', opacities)}{mids('color', colors)}
        {opacities.map((s, i) => <button type="button" key={`o${i}`} aria-label={`Opacity stop ${Math.round(s.opacity * 100)}%`} class={`ge-stop top${sel.kind === 'opacity' && s === cur ? ' sel' : ''}`} style={{ left: `${s.location * 100}%`, background: css({ r: 255 * (1 - s.opacity), g: 255 * (1 - s.opacity), b: 255 * (1 - s.opacity) }) }} onPointerDown={e => drag(e, 'opacity', opacities, s)} />)}
        {colors.map((s, i) => <button type="button" key={`c${i}`} aria-label="Color stop" class={`ge-stop bottom${sel.kind === 'color' && s === cur ? ' sel' : ''}`} style={{ left: `${s.location * 100}%`, background: css(psdColor(s.color)) }} onPointerDown={e => drag(e, 'color', colors, s)} />)}
      </div>
      <div class="k-row" style={{ marginTop: 8 }}>
        {'color' in cur ? <><span class="k-label">Color</span><Swatch color={psdColor(cur.color)} title="Stop Color" onInput={c => edit({ color: c, type: undefined })} onCommit={onCommit} /></> : <Num label="Opacity" value={cur.opacity * 100} min={0} max={100} unit="%" onInput={v => edit({ opacity: v / 100 })} onCommit={onCommit} />}
        <Num label="Location" value={cur.location * 100} min={0} max={100} unit="%" onInput={v => edit({ location: v / 100 })} onCommit={onCommit} />
        <Btn disabled={list(sel.kind).length <= 2} onClick={remove}>Delete</Btn>
      </div>
    </div>
  );
}

/** The editor in a dialog. onInput is live; resolves null when cancelled. */
export function openGradientEditor(initial: EffectSolidGradient, onInput?: (g: EffectSolidGradient) => void): Promise<EffectSolidGradient | null> {
  return openDialog<EffectSolidGradient>(function GradientDialog({ close }: DialogProps<EffectSolidGradient>) {
    const [g, setG] = useState(initial);
    return <Dialog title="Gradient Editor" width={460} modeless onOk={() => close(g)} onCancel={() => { onInput?.(initial); close(null); }}><GradientEditor value={g} onInput={v => { setG(v); onInput?.(v); }} /></Dialog>;
  });
}
/** A strip showing the gradient; click to edit it. */
export const GradientChip = ({ value, onInput, reverse }: { value: EffectSolidGradient; onInput(g: EffectSolidGradient): void; reverse?: boolean }) => (
  <button type="button" class="ge-chip" title="Click to edit the gradient" aria-label="Edit gradient" style={{ background: gradientCss(value, reverse) }} onClick={async () => { const g = await openGradientEditor(value, onInput); if (g) onInput(g); }} />
);
