import type { TargetedPointerEvent } from 'preact';
import { clamp } from '../../core/geom';
import { Num, type NumProps } from '../../ui/kit';

/** Slider whose low end gets more travel (curve > 1), for ranges like 0.1 to 1000. */
export function CurveSlider({ curve = 1, ...p }: NumProps & { min: number; max: number; curve?: number }) {
  const { min, max, step = 1, value, onInput, onCommit } = p, span = max - min;
  const from = (t: number) => clamp(+(Math.round((min + span * t ** curve) / step) * step).toFixed(3), min, max);
  return (
    <div class="k-slider">
      <div class="k-slider-top"><span class="k-label">{p.label}</span><Num {...p} label={undefined} width={70} /></div>
      <input type="range" class="k-range" aria-label={typeof p.label === 'string' ? p.label : undefined} min={0} max={1000} step={1} value={((clamp(value, min, max) - min) / span) ** (1 / curve) * 1000}
        onInput={e => onInput(from(+e.currentTarget.value / 1000))} onChange={e => onCommit?.(from(+e.currentTarget.value / 1000))} />
    </div>
  );
}
/** Angle in degrees, counter-clockwise from the right, with a dial to drag. Shift snaps to 15 degrees. */
export function Dial({ value, onInput, label = 'Angle', disabled }: { value: number; onInput(v: number): void; label?: string; disabled?: boolean }) {
  const set = (e: PointerEvent, el: HTMLElement) => {
    const b = el.getBoundingClientRect(), a = Math.round((Math.atan2(b.top + b.height / 2 - e.clientY, e.clientX - b.left - b.width / 2) * 180) / Math.PI);
    onInput(e.shiftKey ? Math.round(a / 15) * 15 : a);
  };
  const down = (e: TargetedPointerEvent<HTMLElement>) => {
    if (disabled) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId); set(e, el);
    el.onpointermove = m => set(m, el);
    el.onpointerup = () => { el.onpointermove = el.onpointerup = null; };
  };
  const t = (value * Math.PI) / 180;
  return (
    <div class="k-row" style={{ opacity: disabled ? 0.5 : 1 }}>
      <span class="k-label" style={{ minWidth: 60 }}>{label}</span>
      <span onPointerDown={down} style={{ touchAction: 'none', display: 'inline-flex' }}>
        <svg width="34" height="34" viewBox="-17 -17 34 34" aria-hidden="true">
          <circle r="15" fill="var(--field)" stroke="var(--edge)" /><line x2={Math.cos(t) * 13} y2={-Math.sin(t) * 13} stroke="var(--text)" stroke-width="1.5" /><circle r="1.5" fill="var(--text)" />
        </svg>
      </span>
      <Num value={value} min={-360} max={360} unit={'\u00b0'} disabled={disabled} onInput={onInput} />
    </div>
  );
}
