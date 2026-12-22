import type { CurvesAdjustment, CurvesAdjustmentChannel } from 'ag-psd';
import hand from 'lucide-static/icons/pointer.svg?raw';
import { useRef, useState } from 'preact/hooks';
import { curveValues } from '../../core/adjust/tone';
import { clamp } from '../../core/geom';
import type { RGB } from '../../core/model';
import { Btn, Num } from '../../ui/kit';
import { channelOf } from './auto';
import { ends, Histogram } from './histogram';
import { type Channel, CHANNELS, ChannelSel, type Dropper, Droppers, type EditorProps, Presets, useCanvasPick } from './parts';

type Pts = CurvesAdjustmentChannel;
const line = (): Pts => [{ input: 0, output: 0 }, { input: 255, output: 255 }];
const points = (...p: [number, number][]): Pts => p.map(([input, output]) => ({ input, output }));
const composite = (...p: [number, number][]): Partial<CurvesAdjustment> => ({ values: undefined, channels: [points(...p), line(), line(), line()] });
const PRESETS: [string, Partial<CurvesAdjustment>][] = [
  ['Default', composite([0, 0], [255, 255])], ['Darker', composite([0, 0], [130, 101], [255, 255])], ['Lighter', composite([0, 0], [101, 130], [255, 255])], ['Linear Contrast', composite([0, 0], [63, 56], [191, 199], [255, 255])],
  ['Medium Contrast', composite([0, 0], [32, 22], [64, 56], [128, 128], [192, 196], [255, 255])], ['Strong Contrast', composite([0, 0], [62, 41], [190, 212], [255, 255])], ['Negative', composite([0, 255], [255, 0])],
  ['Cross Process', { values: undefined, channels: [line(), points([0, 0], [88, 47], [170, 188], [221, 249], [255, 255]), points([0, 0], [65, 57], [184, 208], [255, 255]), points([0, 29], [255, 226])] }],
];
const COLORS = ['#e8e8e8', '#ff6b64', '#5fd068', '#6f9bff'], MAX = 16;
/** Hand-drawn maps have no points: take enough of them to follow the shape once the user edits it. */
const pointsOf = (a: CurvesAdjustment, i: number): Pts => {
  const map = a.values?.[i], p = a.channels?.[i];
  return map?.length ? Array.from({ length: 15 }, (_, k) => { const input = Math.round((k * 255) / 14); return { input, output: map[input] }; }) : p && p.length > 1 ? p : line();
};
const isLine = (p: Pts) => p.length === 2 && !p[0].input && !p[0].output && p[1].input === 255 && p[1].output === 255;

export function CurvesEditor({ adj, set, commit, hist, sample }: EditorProps<CurvesAdjustment>) {
  const [ch, setCh] = useState<Channel>(0), [sel, setSel] = useState(-1), [fine, setFine] = useState(false), [target, setTarget] = useState(false), svg = useRef<SVGSVGElement>(null);
  const all = [0, 1, 2, 3].map(i => pointsOf(adj, i)), pts = all[ch], point = pts[sel];
  const put = (list: readonly Pts[]) => set({ values: undefined, channels: [...list, ...(adj.channels ?? []).slice(4)] });
  const setPts = (p: Pts) => put(all.map((x, i) => (i === ch ? p : x)));
  /** Move point i, kept between its neighbours. */
  const moved = (p: Pts, i: number, input: number, output: number): Pts => p.map((q, j) => (j === i ? { input: Math.round(clamp(input, i ? p[i - 1].input + 2 : 0, i < p.length - 1 ? p[i + 1].input - 2 : 255)), output: Math.round(clamp(output, 0, 255)) } : q));
  const insert = (p: Pts, input: number, output: number): [Pts, number] => {
    const near = p.findIndex(q => Math.abs(q.input - input) < 4);
    if (near >= 0 || p.length >= MAX) return [p, near];
    const i = p.findIndex(q => q.input > input), at = i < 0 ? p.length : i;
    return [[...p.slice(0, at), { input: Math.round(input), output: Math.round(output) }, ...p.slice(at)], at];
  };
  const remove = (i: number) => { if (pts.length > 2 && i >= 0) { setPts(pts.filter((_, j) => j !== i)); setSel(-1); commit(); } };
  const down = (e: PointerEvent) => {
    if (e.button) return;
    if (e.altKey) { setFine(!fine); return; }
    const el = svg.current!, b = el.getBoundingClientRect(), at = (m: PointerEvent) => [((m.clientX - b.left) / b.width) * 255, 255 - ((m.clientY - b.top) / b.height) * 255];
    const [x, y] = at(e), hit = pts.findIndex(p => Math.hypot(p.input - x, p.output - y) < 11);
    e.preventDefault(); el.focus({ preventScroll: true });
    const [base, i] = hit >= 0 ? [pts, hit] : insert(pts, x, y);
    if (i < 0) return;
    const off = hit >= 0 ? [pts[hit].input - x, pts[hit].output - y] : [0, 0];
    let cur = base, changed = base !== pts;
    if (changed) setPts(base);
    setSel(i);
    el.setPointerCapture(e.pointerId);
    el.onpointermove = m => {
      const [mx, my] = at(m);
      // Dragging an inner point off the graph removes it.
      const gone = base.length > 2 && (mx < -20 || mx > 275 || my < -20 || my > 275);
      const next = gone ? base.filter((_, j) => j !== i) : moved(base, i, mx + off[0], my + off[1]);
      if (next.length === cur.length && next.every((p, j) => p.input === cur[j].input && p.output === cur[j].output)) return;
      changed = true; cur = next; setPts(next); setSel(gone ? -1 : i);
    };
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; if (changed) commit(); };
  };
  const key = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, number[]>)[e.key], k = e.shiftKey ? 10 : 1;
    if (e.key === 'Delete' || e.key === 'Backspace') remove(sel);
    else if (d && point) { setPts(moved(pts, sel, point.input + d[0] * k, point.output + d[1] * k)); }
    else if (e.key === '+' || e.key === '=') setSel((sel + 1) % pts.length);
    else if (e.key === '-') setSel((sel - 1 + pts.length) % pts.length);
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  // Drag on the image itself: press picks the tone, up and down bends the curve there.
  const grab = useRef<{ p: Pts; i: number; out: number } | null>(null);
  useCanvasPick(target, () => setTarget(false), (x, y, start, dy) => {
    if (start) {
      const c = sample?.(x, y);
      grab.current = null;
      if (!c) return;
      const v = ch ? channelOf(c, ch - 1) : Math.round(0.3 * c.r + 0.59 * c.g + 0.11 * c.b), [p, i] = insert(pts, v, curveValues(pts)[v]);
      if (i < 0) return;
      grab.current = { p, i, out: p[i].output }; setSel(i); setPts(p);
    } else if (grab.current) { const { p, i, out } = grab.current; setPts(moved(p, i, p[i].input, out + dy)); }
  }, commit);
  const drop = (which: Dropper, c: RGB) => {
    const lum = [0.3, 0.59, 0.11].reduce((s, k, j) => s + k * curveValues(all[j + 1])[channelOf(c, j)], 0);
    put(all.map((p, i) => {
      if (!i) return p;
      const v = channelOf(c, i - 1);
      if (which === 'black') return [{ input: Math.min(v, 253), output: 0 }, ...p.slice(1).filter(q => q.input > v + 1)];
      if (which === 'white') return [...p.slice(0, -1).filter(q => q.input < v - 1), { input: Math.max(v, 2), output: 255 }];
      const [q, j] = insert(p, clamp(v, 4, 251), lum);
      return j < 0 ? p : moved(q, j, q[j].input, lum);
    }).map(p => (p.length > 1 ? p : line())));
    setSel(-1);
  };
  const auto = () => { const [lo, hi] = ends(hist!.rgb); put(all.map((p, i) => (i ? p : [{ input: lo, output: 0 }, { input: hi, output: 255 }]))); setSel(-1); commit(); };
  const path = (i: number) => { const m = adj.values?.[i], v = m?.length ? m : curveValues(all[i]); let d = ''; for (let x = 0; x < 256; x++) d += `${x ? 'L' : 'M'}${x} ${(255 - v[x]).toFixed(1)}`; return d; };
  const n = fine ? 10 : 4, grid = Array.from({ length: n - 1 }, (_, i) => ((i + 1) * 255) / n);
  return (
    <>
      <Presets list={PRESETS} adj={adj} set={set} commit={() => { setSel(-1); commit(); }} />
      <div class="k-row adj-spread">
        <ChannelSel value={ch} onChange={c => { setCh(c); setSel(-1); }} />
        <Btn title="Stretch to full contrast" disabled={!hist?.count} onClick={auto}>Auto</Btn>
        {sample && <Btn icon={hand} active={target} title="Adjust on the image: press on a tone and drag up or down" onClick={() => setTarget(!target)} />}
        <Droppers sample={sample} onPick={drop} commit={commit} />
      </div>
      <div class="adj-curve">
        <Histogram data={hist} channel={CHANNELS[ch]} />
        <svg ref={svg} viewBox="0 0 255 255" tabindex={0} role="application" aria-label="Curve. Click to add a point, drag to move it, Delete removes it, Alt-click changes the grid." onPointerDown={down} onKeyDown={key} onKeyUp={e => { if (e.key.startsWith('Arrow') && point) commit(); }}>
          <path class="grid" d={grid.map(v => `M${v} 0V255M0 ${v}H255`).join('')} /><path class="grid" d="M0 255L255 0" />
          {!ch && [1, 2, 3].map(i => !isLine(all[i]) && <path key={i} class="line thin" d={path(i)} stroke={COLORS[i]} />)}
          <path class="line" d={path(ch)} stroke={COLORS[ch]} />
          {!adj.values?.[ch]?.length && pts.map((p, i) => <rect key={i} class={i === sel ? 'on' : ''} x={p.input - 3.5} y={251.5 - p.output} width={7} height={7} />)}
        </svg>
      </div>
      <div class="k-row adj-spread">
        <Num label="Input" value={point?.input ?? NaN} disabled={!point} min={0} max={255} onInput={v => point && setPts(moved(pts, sel, v, point.output))} onCommit={() => point && commit()} />
        <Num label="Output" value={point?.output ?? NaN} disabled={!point} min={0} max={255} onInput={v => point && setPts(moved(pts, sel, point.input, v))} onCommit={() => point && commit()} />
        <Btn title="Remove the selected point (Delete)" disabled={!point || pts.length < 3} onClick={() => remove(sel)}>Remove</Btn>
      </div>
    </>
  );
}
