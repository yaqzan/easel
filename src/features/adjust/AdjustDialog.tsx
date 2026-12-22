import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { openDialog, type DialogProps } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { bg, fg, notify } from '../../app/state';
import { defaultAdjustment } from '../../core/adjust';
import type { PixelOp } from '../../core/adjust/ops';
import { defaultShadowsHighlights, type ShadowsHighlights, toneBase, toneMap } from '../../core/adjust/shadows';
import { solidGradient } from '../../core/gradient';
import type { Adjustment } from '../../core/model';
import { Btn, Check, Dialog, Group, Slider } from '../../ui/kit';
import { AdjustEditor, TITLES } from './AdjustEditor';
import { sampleImage } from './below';
import { computeHistogram } from './histogram';
import { LiveEdit } from './live';

/** Starting settings; a gradient map begins with the current colours. */
export function initial(type: Adjustment['type']): Adjustment {
  const a = defaultAdjustment(type);
  return a.type === 'gradient map' ? { ...a, ...pickStops() } : a;
}
const pickStops = () => { const { name, colorStops, opacityStops } = solidGradient('Foreground to Background', fg.peek(), bg.peek()); return { name, colorStops, opacityStops }; };

/** Frame shared by every live dialog: OK, Cancel, Reset and a Preview box that P toggles. */
function LiveDialog({ live, title, close, onReset, width, children }: { live: LiveEdit; title: string; close(ok: true | null): void; onReset(): void; width?: number; children: ComponentChildren }) {
  const [on, setOn] = useState(true), [working, setWorking] = useState(false), closed = useRef(false);
  const end = (ok: true | null) => { closed.current = true; close(ok); };
  useEffect(() => { live.show(on); }, [on]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.code !== 'KeyP' || e.ctrlKey || e.metaKey || e.altKey || e.repeat || [...document.querySelectorAll('.k-dlg')].at(-1)?.getAttribute('aria-label') !== title) return;
      e.preventDefault(); setOn(v => !v);
    };
    addEventListener('keydown', key, true);
    return () => { removeEventListener('keydown', key, true); if (!closed.current) live.cancel(); };
  }, []);
  const ok = async () => {
    setWorking(true);
    if (!(await live.finish(title))) notify(`The layer changed while ${title} was open, so nothing was applied.`, 'error');
    end(true);
  };
  return (
    <Dialog title={title} modeless width={width} onOk={ok} okDisabled={working} onCancel={() => { live.cancel(); end(null); }} side={<><Btn onClick={onReset}>Reset</Btn><Check checked={on} title="Show the result on the canvas (P)" onChange={setOn}>Preview</Check></>}>
      {children}
    </Dialog>
  );
}

/** Adjust the layer, mask or quick mask being edited. */
export function openAdjust(s: Session, type: Adjustment['type']): void {
  const live = LiveEdit.start(s);
  if (typeof live === 'string') { notify(live); return; }
  const { image, selection } = live.target;
  void openDialog<true>(function AdjustDialog({ close }: DialogProps<true>) {
    const [adj, setAdj] = useState(() => initial(type)), hist = useMemo(() => computeHistogram(image, selection), []), sample = useMemo(() => sampleImage(image), []);
    useLayoutEffect(() => { live.set({ kind: 'adjust', adj }); }, [adj]);
    return <LiveDialog live={live} title={TITLES[type]} close={close} width={400} onReset={() => setAdj(initial(type))}><AdjustEditor adj={adj} histogram={hist} sample={sample} onInput={setAdj} onCommit={setAdj} /></LiveDialog>;
  });
}

export function openShadows(s: Session): void {
  const live = LiveEdit.start(s, 'shadows');
  if (typeof live === 'string') { notify(live); return; }
  void openDialog<true>(function ShadowsDialog({ close }: DialogProps<true>) {
    const [p, setP] = useState(defaultShadowsHighlights), base = useMemo(() => toneBase(live.target.image), []), map = useMemo(() => toneMap(base, p), [p.shadowRadius, p.highlightRadius]);
    useLayoutEffect(() => { live.set({ kind: 'shadows', p, map } satisfies PixelOp); }, [p, map]);
    const f = (k: keyof ShadowsHighlights, label: string, title: string, min = 0, max = 100, unit = '%') => <Slider label={<span title={title}>{label}</span>} min={min} max={max} unit={unit} value={p[k]} onInput={v => setP(o => ({ ...o, [k]: v }))} />;
    const range = 'How far from black or white the change reaches', near = 'How large an area decides whether a pixel is in shadow or light';
    return (
      <LiveDialog live={live} title="Shadows/Highlights" close={close} width={400} onReset={() => setP(defaultShadowsHighlights())}>
        <div class="adj">
          <Group title="Shadows">{f('shadows', 'Amount', 'How much to lighten dark areas')}{f('shadowTone', 'Tone', range)}{f('shadowRadius', 'Radius', near, 1, 500, ' px')}</Group>
          <Group title="Highlights">{f('highlights', 'Amount', 'How much to darken bright areas')}{f('highlightTone', 'Tone', range)}{f('highlightRadius', 'Radius', near, 1, 500, ' px')}</Group>
          <Group title="Adjustments">{f('color', 'Color', 'Color strength in the changed areas', -100, 100, '')}{f('midtone', 'Midtone', 'Contrast of the middle tones', -100, 100, '')}</Group>
        </div>
      </LiveDialog>
    );
  });
}
