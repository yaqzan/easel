import { useState } from 'preact/hooks';
import type { DialogProps } from '../../app/dialogs';
import { openDialog } from '../../app/dialogs';
import type { BlendMode, LayerColor } from '../../core/model';
import { Btn, Check, Dialog, Num, Row, Sel } from '../../ui/kit';
import { BLENDS } from './act';

export const LABELS: readonly (readonly [LayerColor, string, string])[] = [
  ['none', 'No Color', 'transparent'], ['red', 'Red', '#a5443f'], ['orange', 'Orange', '#b3702c'], ['yellow', 'Yellow', '#a8983a'], ['green', 'Green', '#567a3f'],
  ['seafoam', 'Seafoam', '#3d8a78'], ['blue', 'Blue', '#3f6da5'], ['indigo', 'Indigo', '#4b52a8'], ['violet', 'Violet', '#76539c'], ['magenta', 'Magenta', '#a0457f'], ['fuchsia', 'Fuchsia', '#b0487c'], ['gray', 'Gray', '#7a7a7a'],
];

export interface NewLayer { name: string; clip: boolean; label: LayerColor; blend: BlendMode; opacity: number }
export const askNewLayer = (name: string, canClip: boolean) => openDialog<NewLayer>(({ close }: DialogProps<NewLayer>) => {
  const [v, setV] = useState<NewLayer>({ name, clip: false, label: 'none', blend: 'normal', opacity: 1 });
  const set = (p: Partial<NewLayer>) => setV(o => ({ ...o, ...p }));
  return (
    <Dialog title="New Layer" width={420} onOk={() => close({ ...v, name: v.name.trim() || name })} onCancel={() => close(null)}>
      <Row><label class="grow-field">Name <input type="text" autofocus value={v.name} onFocus={e => e.currentTarget.select()} onInput={e => set({ name: e.currentTarget.value })} /></label></Row>
      <Row><Check checked={v.clip} disabled={!canClip} onChange={clip => set({ clip })}>Use previous layer to create clipping mask</Check></Row>
      <Row><Sel label="Color" value={v.label} options={LABELS.map(l => [l[0], l[1]] as const)} onChange={label => set({ label })} /></Row>
      <Row gap={14}><Sel label="Mode" value={v.blend} options={BLENDS} onChange={blend => set({ blend })} /><Num label="Opacity" unit="%" min={0} max={100} value={v.opacity * 100} onInput={o => set({ opacity: o / 100 })} /></Row>
    </Dialog>
  );
});

/** A question with buttons. Resolves the chosen value, or null. */
export const ask = <T extends string>(title: string, text: string, choices: readonly (readonly [T, string])[]) => openDialog<T>(({ close }: DialogProps<T>) => (
  <Dialog title={title} width={400} onOk={() => close(choices[0][0])} okLabel={choices[0][1]} onCancel={() => close(null)} side={choices.slice(1).map(c => <Btn key={c[0]} onClick={() => close(c[0])}>{c[1]}</Btn>)}>
    <p class="dlg-text">{text}</p>
  </Dialog>
));

export const askGuide = (w: number, h: number) => openDialog<{ axis: 'x' | 'y'; at: number }>(({ close }: DialogProps<{ axis: 'x' | 'y'; at: number }>) => {
  const [axis, setAxis] = useState<'x' | 'y'>('x'), [at, setAt] = useState(Math.round(w / 2));
  return (
    <Dialog title="New Guide" onOk={() => close({ axis, at })} onCancel={() => close(null)}>
      <Row gap={14}>{(['y', 'x'] as const).map(a => <label key={a} class="k-check"><input type="radio" name="axis" checked={axis === a} onChange={() => { setAxis(a); setAt(Math.round((a === 'x' ? w : h) / 2)); }} />{a === 'x' ? 'Vertical' : 'Horizontal'}</label>)}</Row>
      <Row><Num label="Position" unit=" px" width={80} value={at} min={0} max={axis === 'x' ? w : h} onInput={setAt} /></Row>
    </Dialog>
  );
});
