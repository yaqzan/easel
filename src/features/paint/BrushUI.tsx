import type { ComponentType } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import blendIcon from 'lucide-static/icons/blend.svg?raw';
import penIcon from 'lucide-static/icons/pen-tool.svg?raw';
import { openDialog, type DialogProps } from '../../app/dialogs';
import { BLEND_MODES } from '../../core/blend';
import type { BlendMode } from '../../core/model';
import { Btn, Check, Num, Sel, Slider, type Option } from '../../ui/kit';
import { brushes, setBrush, type BrushSettings, type BrushToolId, type SampleFrom } from './settings';

const title = (m: string) => m[0].toUpperCase() + m.slice(1);
const BREAKS = new Set<BlendMode>(['darken', 'lighten', 'overlay', 'difference', 'hue']);
export const MODE_OPTIONS: readonly Option<BlendMode>[] = BLEND_MODES.flatMap((m): Option<BlendMode>[] => (BREAKS.has(m) ? [null, [m, title(m)]] : [[m, title(m)]]));
export const SAMPLE_OPTIONS: readonly Option<SampleFrom>[] = [['current', 'Current Layer'], ['below', 'Current & Below'], ['all', 'All Layers']];

/** Look of a brush tip in a small box. */
function dot(b: Pick<BrushSettings, 'hardness' | 'roundness' | 'angle'>, px: number) {
  const h = b.hardness / 100, c = (a: number) => `rgba(235,235,235,${a})`;
  return { width: `${px}px`, height: `${px}px`, background: `radial-gradient(closest-side, #ebebeb ${h * 96}%, ${c(0.8)} ${(h + (1 - h) * 0.25) * 98}%, ${c(0.44)} ${(h + (1 - h) * 0.5) * 99}%, transparent 100%)`, transform: `rotate(${-b.angle}deg) scaleY(${b.roundness / 100})` };
}
const TIPS: { name: string; set: Partial<BrushSettings> }[] = [
  { name: 'Soft Round', set: { hardness: 0, roundness: 100, angle: 0, spacing: 25, pressureSize: false } },
  { name: 'Medium Round', set: { hardness: 50, roundness: 100, angle: 0, spacing: 25, pressureSize: false } },
  { name: 'Hard Round', set: { hardness: 100, roundness: 100, angle: 0, spacing: 25, pressureSize: false } },
  { name: 'Hard Round, Pressure Size', set: { hardness: 100, roundness: 100, angle: 0, spacing: 25, pressureSize: true } },
  { name: 'Soft Flat', set: { hardness: 20, roundness: 30, angle: 0, spacing: 15, pressureSize: false } },
  { name: 'Calligraphy', set: { hardness: 100, roundness: 20, angle: 45, spacing: 15, pressureSize: false } },
  { name: 'Calligraphy, Reversed', set: { hardness: 100, roundness: 20, angle: -45, spacing: 15, pressureSize: false } },
  { name: 'Dotted', set: { hardness: 100, roundness: 100, angle: 0, spacing: 150, pressureSize: false } },
];

/** Size, hardness, shape and preset tips: the right-click popup, also opened from the options bar. */
export function BrushSettingsPanel({ id }: { id: BrushToolId }) {
  const b = brushes[id].value, set = (p: Partial<BrushSettings>) => setBrush(id, p), hard = id === 'pencil' || (id === 'eraser' && b.pencil);
  return (
    <div>
      <div class="k-slider">
        <div class="k-slider-top"><span class="k-label">Size</span><Num value={b.size} min={1} max={5000} unit=" px" width={62} onInput={size => set({ size })} /></div>
        {/* Logarithmic, so small sizes stay easy to hit. */}
        <input type="range" class="k-range" aria-label="Size" min={0} max={1000} value={(Math.log(b.size) / Math.log(5000)) * 1000} onInput={e => set({ size: Math.max(1, Math.round(5000 ** (+e.currentTarget.value / 1000))) })} />
      </div>
      <Slider label="Hardness" value={b.hardness} min={0} max={100} unit="%" disabled={hard} onInput={hardness => set({ hardness })} />
      <div class="k-row">
        <Num label="Angle" value={b.angle} min={-180} max={180} unit={'\u00b0'} width={44} onInput={angle => set({ angle })} />
        <Num label="Roundness" value={b.roundness} min={1} max={100} unit="%" width={44} onInput={roundness => set({ roundness })} />
      </div>
      <div class="k-row"><Num label="Spacing" value={b.spacing} min={1} max={1000} unit="%" width={48} onInput={spacing => set({ spacing })} /></div>
      <div class="pt-tips">
        {TIPS.map(t => <button type="button" key={t.name} title={t.name} aria-label={t.name} class={Object.entries(t.set).every(([k, v]) => b[k as keyof BrushSettings] === v) ? 'on' : ''} onClick={() => set(t.set)}><i style={dot({ ...b, ...t.set }, 20)} /></button>)}
      </div>
    </div>
  );
}

/** Small panel at a screen point; closes on Esc, Enter or a click elsewhere. */
export function openPopup(x: number, y: number, Body: ComponentType<{ close(): void }>): void {
  void openDialog<null>(({ close }: DialogProps<null>) => {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
      const el = ref.current!, r = el.getBoundingClientRect(), key = (e: KeyboardEvent) => { if (e.key === 'Escape' || (e.key === 'Enter' && !(e.target as HTMLElement).matches('button'))) { e.preventDefault(); e.stopPropagation(); close(null); } };
      el.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px'; el.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
      el.focus();
      addEventListener('keydown', key, true);
      return () => removeEventListener('keydown', key, true);
    }, []);
    return (
      <div class="pt-back" onPointerDown={e => { if (e.target === e.currentTarget) close(null); }} onContextMenu={e => e.preventDefault()}>
        <div class="pt-pop" ref={ref} tabIndex={-1}><Body close={() => close(null)} /></div>
      </div>
    );
  });
}
export const openBrushPopup = (id: BrushToolId, x: number, y: number) => openPopup(x, y, () => <BrushSettingsPanel id={id} />);
/** Anchor a popup under the button that opened it. */
export const below = (e: MouseEvent): [number, number] => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); return [r.left, r.bottom + 4]; };

export const Pct = ({ label, value, onInput, title }: { label: string; value: number; onInput(v: number): void; title?: string }) => <Num label={label} title={title} value={value} min={1} max={100} unit="%" width={44} onInput={v => onInput(Math.round(v))} />;

/** Options bar for one brush tool. */
export const brushOptions = (id: BrushToolId): ComponentType => function BrushOptions() {
  const b = brushes[id].value, set = (p: Partial<BrushSettings>) => setBrush(id, p);
  const is = (...ids: BrushToolId[]) => ids.includes(id), px = Math.max(3, Math.min(20, b.size));
  return (
    <div class="pt-row">
      <button type="button" class="pt-tip" title="Brush size, hardness and tip" onClick={e => openBrushPopup(id, ...below(e))}><span class="pt-dot"><i style={dot(is('pencil') ? { ...b, hardness: 100 } : b, px)} /></span>{b.size}</button>
      {is('brush', 'pencil', 'clone', 'history-brush') && <Sel label="Mode" value={b.mode} options={MODE_OPTIONS} width={110} onChange={mode => set({ mode })} />}
      {is('eraser') && <Sel label="Mode" value={b.pencil ? 'pencil' : 'brush'} options={[['brush', 'Brush'], ['pencil', 'Pencil']]} onChange={v => set({ pencil: v === 'pencil' })} />}
      {is('dodge', 'burn') && <Sel label="Range" value={b.range} options={[['shadows', 'Shadows'], ['midtones', 'Midtones'], ['highlights', 'Highlights']]} onChange={range => set({ range })} />}
      {is('sponge') && <Sel label="Mode" value={b.saturate ? 'on' : 'off'} options={[['off', 'Desaturate'], ['on', 'Saturate']]} onChange={v => set({ saturate: v === 'on' })} />}
      {!is('heal', 'spot-heal') && <Pct label={is('dodge', 'burn') ? 'Exposure' : is('blur-tool', 'sharpen-tool', 'smudge', 'sponge') ? 'Strength' : 'Opacity'} title="Number keys: 5 = 50%, 0 = 100%" value={b.opacity} onInput={opacity => set({ opacity })} />}
      <Btn icon={blendIcon} active={b.pressureOpacity} title="Pen pressure controls opacity" onClick={() => set({ pressureOpacity: !b.pressureOpacity })} />
      {is('brush', 'clone', 'history-brush', 'eraser', 'heal') && <Pct label="Flow" title="Shift + number keys" value={b.flow} onInput={flow => set({ flow })} />}
      <Num label="Smoothing" title="Steadies shaky lines" value={b.smoothing} min={0} max={100} unit="%" width={44} onInput={smoothing => set({ smoothing })} />
      <Btn icon={penIcon} active={b.pressureSize} title="Pen pressure controls size" onClick={() => set({ pressureSize: !b.pressureSize })} />
      {is('clone', 'heal') && <Check checked={b.aligned} title="Keep the same distance to the source from stroke to stroke" onChange={aligned => set({ aligned })}>Aligned</Check>}
      {is('clone', 'heal', 'spot-heal') && <Sel label="Sample" value={b.sample} options={SAMPLE_OPTIONS} onChange={sample => set({ sample })} />}
      {is('eraser') && <Check checked={b.toHistory} title="Bring back the state marked in the History panel" onChange={toHistory => set({ toHistory })}>Erase to History</Check>}
      {is('pencil') && <Check checked={b.autoErase} title="Starting on the foreground color paints the background color" onChange={autoErase => set({ autoErase })}>Auto Erase</Check>}
      {is('smudge') && <Check checked={b.finger} title="Start each stroke with the foreground color" onChange={finger => set({ finger })}>Finger Painting</Check>}
      {is('sponge') && <Check checked={b.vibrance} title="Go easy on colors that are already strong" onChange={vibrance => set({ vibrance })}>Vibrance</Check>}
    </div>
  );
};
