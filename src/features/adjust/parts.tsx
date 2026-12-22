import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import pipette from 'lucide-static/icons/pipette.svg?raw';
import { canvasPick } from '../../app/dialogs';
import { notify } from '../../app/state';
import { clamp } from '../../core/geom';
import type { Adjustment, RGB } from '../../core/model';
import { Sel, type Option } from '../../ui/kit';
import type { HistogramData } from './histogram';

/** What each editor gets. set() previews, commit() ends the edit (one undo step in the Properties panel). */
export interface EditorProps<A extends Adjustment> {
  adj: A;
  set(p: Partial<A>): void;
  commit(): void;
  hist: HistogramData | null;
  /** The colour under a document point before this adjustment. */
  sample?(x: number, y: number): RGB | null;
}
export type Channel = 0 | 1 | 2 | 3;
export const CHANNELS = ['rgb', 'r', 'g', 'b'] as const;
const CHANNEL_NAMES: readonly Option<string>[] = [['0', 'RGB'], ['1', 'Red'], ['2', 'Green'], ['3', 'Blue']];
export const ChannelSel = ({ value, onChange }: { value: Channel; onChange(c: Channel): void }) => <Sel title="Channel" value={String(value)} options={CHANNEL_NAMES} onChange={v => onChange(+v as Channel)} />;

/** A dropdown of ready-made settings. Shows "Custom" once anything was changed. */
export function Presets<A extends Adjustment>({ list, adj, set, commit }: { list: readonly (readonly [string, Partial<A>])[] } & Pick<EditorProps<A>, 'adj' | 'set' | 'commit'>) {
  const cur = list.findIndex(([, p]) => (Object.keys(p) as (keyof A)[]).every(k => JSON.stringify(p[k]) === JSON.stringify(adj[k])));
  return <div class="k-row"><Sel label="Preset" width={170} value={String(cur)} options={[...(cur < 0 ? [['-1', 'Custom'] as const] : []), ...list.map(([n], i) => [String(i), n] as const)]} onChange={i => { if (+i >= 0) { set(list[+i][1]); commit(); } }} /></div>;
}

/** Drag triangles along a 0..255 scale. Returned values are clamped by the caller. */
export function Handles({ values, colors, title, onInput, onCommit, track }: { values: readonly number[]; colors: readonly string[]; title: string; onInput(i: number, v: number): void; onCommit(): void; track?: string }) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <div tabIndex={-1} class={`adj-handles${track ? ' tracked' : ''}`} title={title} ref={box} style={track ? { '--track': track } : undefined} onPointerDown={e => {
      if (e.button) return;
      const el = e.currentTarget, b = el.getBoundingClientRect(), at = (m: PointerEvent) => clamp(((m.clientX - b.left) / b.width) * 255, 0, 255), x = at(e);
      // Grab the nearest handle; of two on the same spot take the one that can still move this way.
      let i = 0;
      values.forEach((v, j) => { const d = Math.abs(v - x) - Math.abs(values[i] - x); if (d < 0 || (d === 0 && x > v)) i = j; });
      // Focus moves here so a number field that was being typed in shows the new value.
      e.preventDefault(); el.focus({ preventScroll: true });
      el.setPointerCapture(e.pointerId);
      const off = Math.abs(values[i] - x) < 8 ? values[i] - x : 0;
      if (!off) onInput(i, x);
      el.onpointermove = m => onInput(i, clamp(at(m) + off, 0, 255));
      el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; onCommit(); };
    }}>
      {values.map((v, i) => <i key={i} style={{ left: `${(clamp(v, 0, 255) / 255) * 100}%`, '--c': colors[i] }} />)}
    </div>
  );
}

/**
 * While `on`, canvas clicks go to `pick` instead of the current tool. `start` is true for the first
 * call of a press, `dy` is how far it has been dragged up. Esc ends it.
 */
export function useCanvasPick(on: boolean, off: () => void, pick: (x: number, y: number, start: boolean, dy: number) => void, done: () => void): void {
  const fn = useRef({ pick, done, off });
  fn.current = { pick, done, off };
  // Before the next click can arrive.
  useLayoutEffect(() => {
    if (!on) return;
    let y0 = 0;
    const mine = (x: number, y: number, e: PointerEvent) => {
      const start = e.type === 'pointerdown';
      if (start) { y0 = e.clientY; addEventListener('pointerup', () => fn.current.done(), { once: true }); }
      fn.current.pick(Math.floor(x), Math.floor(y), start, y0 - e.clientY);
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fn.current.off(); } };
    canvasPick.value = mine;
    addEventListener('keydown', key, true);
    return () => { if (canvasPick.peek() === mine) canvasPick.value = null; removeEventListener('keydown', key, true); };
  }, [on]);
}
export type Dropper = 'black' | 'gray' | 'white';
const TIPS: Record<Dropper, string> = { black: 'Click the image to set the black point', gray: 'Click something that should be neutral gray', white: 'Click the image to set the white point' };
/** Black, grey and white point eyedroppers. */
export function Droppers({ sample, onPick, commit }: { sample: EditorProps<Adjustment>['sample']; onPick(which: Dropper, c: RGB): void; commit(): void }) {
  const [mode, setMode] = useState<Dropper | null>(null);
  useCanvasPick(!!mode, () => setMode(null), (x, y) => {
    const c = sample?.(x, y);
    if (c && mode) onPick(mode, c); else notify('There are no pixels there to sample.');
  }, commit);
  if (!sample) return null;
  return <div class="adj-drops">{(['black', 'gray', 'white'] as const).map(m => <button type="button" key={m} class={`k-btn icon ${m}${mode === m ? ' active' : ''}`} title={TIPS[m]} aria-label={TIPS[m]} aria-pressed={mode === m} onClick={() => setMode(mode === m ? null : m)}><span class="k-icon" style={{ width: 14, height: 14 }} dangerouslySetInnerHTML={{ __html: pipette }} /></button>)}</div>;
}
