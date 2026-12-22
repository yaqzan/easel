import type { ColorStop, OpacityStop } from 'ag-psd';
import { useRef, useState } from 'preact/hooks';
import { bg, fg } from '../../app/state';
import { fromHex, psdColor } from '../../core/color';
import { clamp } from '../../core/geom';
import { gradientRamp, solidGradient } from '../../core/gradient';
import { Num, Swatch } from '../../ui/kit';

/** A small gradient editor: preset chips, a bar with draggable colour stops, and the selected stop's settings. */
export interface Stops { name?: string; colorStops?: ColorStop[]; opacityStops?: OpacityStop[] }
const preset = (name: string, ...hex: string[]): Stops => ({ name, colorStops: hex.map((h, i) => ({ color: fromHex(h)!, location: i / (hex.length - 1), midpoint: 0.5 })), opacityStops: solidGradient('', { r: 0, g: 0, b: 0 }, { r: 0, g: 0, b: 0 }).opacityStops });
export const gradientPresets = (): Stops[] => [
  solidGradient('Foreground to Background', fg.peek(), bg.peek()), preset('Black, White', '000', 'fff'), preset('Sepia', '1c0f05', '8a6239', 'f6e7c8'), preset('Cyanotype', '03162e', '2d6a97', 'eef7fb'),
  preset('Violet, Orange', '290a59', 'ff7c00'), preset('Blue, Red, Yellow', '0a00b2', 'ff0000', 'fffc00'), preset('Teal, Peach', '02353c', '449c8e', 'ffd8b8'), preset('Sunset', '2b1055', 'd53a6a', 'ff9a44', 'ffe29a'),
  preset('Forest', '0b2b16', '3f7d3a', 'd6e8a4'), preset('Copper', '2a0f06', 'c5734a', 'fbd8c5'), preset('Duotone Pink', '1b0b3b', 'ff5fa2', 'fff1f6'), preset('Spectrum', 'ff0000', 'ffff00', '00ff00', '00ffff', '0000ff', 'ff00ff', 'ff0000'),
];
const cssOf = (g: Stops, reverse = false) => {
  const r = gradientRamp(g, 24, reverse), at = (i: number) => `rgba(${r[i * 4]},${r[i * 4 + 1]},${r[i * 4 + 2]},${(r[i * 4 + 3] / 255).toFixed(3)}) ${((i / 23) * 100).toFixed(1)}%`;
  return `linear-gradient(90deg,${Array.from({ length: 24 }, (_, i) => at(i)).join()}),repeating-conic-gradient(#999 0 25%,#fff 0 50%) 0 0/8px 8px`;
};

export function GradientEditor({ value, reverse, set, commit, extra = [] }: { value: Stops; reverse?: boolean; set(v: Stops): void; commit(): void; /** More presets, shown first. */ extra?: readonly Stops[] }) {
  const stops = value.colorStops ?? [], [sel, setSel] = useState(0), bar = useRef<HTMLDivElement>(null), s = stops[Math.min(sel, stops.length - 1)];
  const put = (list: ColorStop[]) => set({ name: 'Custom', colorStops: list, opacityStops: value.opacityStops });
  const patch = (i: number, p: Partial<ColorStop>) => put(stops.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const at = (e: { clientX: number }) => { const b = bar.current!.getBoundingClientRect(), t = clamp((e.clientX - b.left) / b.width, 0, 1); return reverse ? 1 - t : t; };
  const drag = (e: PointerEvent, i: number, list: ColorStop[]) => {
    const el = bar.current!, b = el.getBoundingClientRect(), y = e.clientY;
    let cur = list, moved = cur !== stops;
    e.preventDefault(); el.focus({ preventScroll: true });
    el.setPointerCapture(e.pointerId);
    el.onpointermove = m => {
      // Pull a stop well away from the bar to remove it.
      const gone = (m.clientY > b.bottom + 34 || m.clientY < b.top - 34) && list.length > 2;
      if (Math.abs(m.clientX - e.clientX) < 2 && Math.abs(m.clientY - y) < 2 && !moved) return;
      moved = true;
      cur = gone ? list.filter((_, j) => j !== i) : list.map((x, j) => (j === i ? { ...x, location: at(m) } : x));
      put(cur);
    };
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; if (moved) commit(); };
  };
  return (
    <div class="adj-grad">
      <div class="adj-chips">
        {[...extra, ...gradientPresets()].map(g => <button type="button" key={g.name} title={g.name} aria-label={g.name} class={g.name === value.name ? 'on' : ''} style={{ background: cssOf(g) }} onClick={() => { setSel(0); set(g); commit(); }} />)}
      </div>
      <div class="adj-gbar" tabIndex={-1} ref={bar} title="Click to add a color, drag it away to remove it">
        <div style={{ background: cssOf(value, reverse) }} onPointerDown={e => {
          if (e.button) return;
          const t = at(e), i = Math.round(t * 255) * 4, r = gradientRamp(value, 256), list = [...stops, { color: { r: r[i], g: r[i + 1], b: r[i + 2] }, location: t, midpoint: 0.5 }];
          setSel(list.length - 1); put(list); drag(e, list.length - 1, list);
        }} />
        {stops.map((x, i) => <button type="button" key={i} aria-label={`Color stop ${i + 1}`} class={x === s ? 'on' : ''} style={{ left: `${(reverse ? 1 - x.location : x.location) * 100}%`, '--c': `rgb(${Object.values(psdColor(x.color)).map(Math.round).join()})` }} onPointerDown={e => { setSel(i); drag(e, i, stops); }} />)}
      </div>
      {s && (
        <div class="k-row">
          <Swatch color={psdColor(s.color)} title="Stop Color" onInput={c => patch(stops.indexOf(s), { color: c })} onCommit={commit} />
          <Num label="Location" value={s.location * 100} min={0} max={100} unit="%" onInput={v => patch(stops.indexOf(s), { location: v / 100 })} onCommit={commit} />
          <Num label="Midpoint" title="Where the blend from the previous color reaches halfway" value={(s.midpoint ?? 0.5) * 100} min={5} max={95} unit="%" onInput={v => patch(stops.indexOf(s), { midpoint: v / 100 })} onCommit={commit} />
        </div>
      )}
    </div>
  );
}
