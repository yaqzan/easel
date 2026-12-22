import type { TargetedPointerEvent } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { DialogProps } from '../../app/dialogs';
import { notify } from '../../app/state';
import { FILTERS, type Param, type Values } from '../../core/filters';
import type { Pixels } from '../../core/tiles';
import { Btn, Check, Dialog, Sel } from '../../ui/kit';
import { CurveSlider, Dial } from './controls';
import type { FilterRun } from './engine';

const PANE = 230;

/** 1:1 look at the result. Drag to move around; while the button is down it shows the original. */
function Pane({ run, values }: { run: FilterRun; values: Values }) {
  const ref = useRef<HTMLCanvasElement>(null), at = useRef(run.centre), held = useRef(false);
  const area = () => ({ x: Math.round(at.current.x - PANE / 2), y: Math.round(at.current.y - PANE / 2), w: PANE, h: PANE });
  const draw = (px: Pixels) => {
    const g = ref.current?.getContext('2d');
    if (!g) return;
    const d = new ImageData(PANE, PANE), mono = px.length === PANE * PANE;
    for (let i = 0; i < PANE * PANE; i++) {
      const a = mono ? 1 : px[i * 4 + 3] / 255, back = (((i % PANE) >> 3) + ((i / PANE) >> 3)) & 1 ? 204 : 255;
      for (let c = 0; c < 3; c++) d.data[i * 4 + c] = mono ? px[i] : px[i * 4 + c] * a + back * (1 - a);
      d.data[i * 4 + 3] = 255;
    }
    g.putImageData(d, 0, 0);
  };
  const look = () => run.look(area(), px => { if (!held.current) draw(px); });
  useEffect(look, [values]);
  const down = (e: TargetedPointerEvent<HTMLCanvasElement>) => {
    const el = e.currentTarget, from = { x: e.clientX, y: e.clientY, ...{ cx: at.current.x, cy: at.current.y } };
    el.setPointerCapture(e.pointerId);
    held.current = true; draw(run.original(area()));
    el.onpointermove = m => { at.current = { x: from.cx - (m.clientX - from.x), y: from.cy - (m.clientY - from.y) }; draw(run.original(area())); };
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; held.current = false; look(); };
  };
  return <canvas ref={ref} width={PANE} height={PANE} onPointerDown={down} title="Drag to look around. Hold to see the original." style={{ display: 'block', margin: '0 auto 8px', border: '1px solid var(--line)', cursor: 'grab', touchAction: 'none' }} />;
}

export function Control({ p, v, set }: { p: Param; v: Values; set(k: string, x: Values[string]): void }) {
  switch (p.kind) {
    case 'slider': return <CurveSlider label={p.label} min={p.min} max={p.max} step={p.step} unit={p.unit} curve={p.curve} value={v[p.key] as number} onInput={x => set(p.key, x)} />;
    case 'angle': return <Dial label={p.label} value={v[p.key] as number} onInput={x => set(p.key, x)} />;
    case 'select': return <div class="k-row"><Sel label={p.label} value={v[p.key] as string} options={p.options} onChange={x => set(p.key, x)} /></div>;
    case 'check': return <div class="k-row"><Check checked={v[p.key] as boolean} onChange={x => set(p.key, x)}>{p.label}</Check></div>;
    case 'seed': return <div class="k-row"><Btn onClick={() => set(p.key, Math.floor(Math.random() * 1e6))}>{p.label}</Btn></div>;
  }
}

/** Every filter's dialog, built from its parameter table. Closes with the values once the result is committed. */
export const filterDialog = (run: FilterRun, initial: Values) => function FilterDialog({ close }: DialogProps<Values>) {
  const def = FILTERS[run.id], [v, setV] = useState(initial), [on, setOn] = useState(true), [working, setWorking] = useState(false);
  // Before the pane asks for its part, so it sees the new values.
  const shown = useRef<Values | null>(null);
  if (shown.current !== v) { shown.current = v; run.set(v); }
  useEffect(() => { run.preview(on); }, [on]);
  useEffect(() => { const stop = run.s.view.subscribe(() => run.pump()); return () => { stop(); if (!done.current) run.cancel(); }; }, []);
  const done = useRef(false);
  const ok = async () => {
    setWorking(true);
    try { await run.finish(); done.current = true; close(v); }
    catch (e) { setWorking(false); notify(`${def.label} failed: ${(e as Error).message}`, 'error'); }
  };
  return (
    <Dialog title={def.label} modeless width={390} onOk={ok} okDisabled={working} onCancel={() => close(null)} side={<Check checked={on} onChange={setOn}>Preview</Check>}>
      <Pane run={run} values={v} />
      {/* Everything above and below takes 400 px: on a low window the settings scroll instead of running off the bottom. */}
      <div style={{ maxHeight: 'calc(100vh - 400px)', overflowY: 'auto' }}>{def.params.map(p => <Control key={p.key} p={p} v={v} set={(k, x) => setV(o => ({ ...o, [k]: x }))} />)}</div>
    </Dialog>
  );
};
