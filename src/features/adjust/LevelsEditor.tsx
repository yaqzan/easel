import type { LevelsAdjustment, LevelsAdjustmentChannel } from 'ag-psd';
import { useState } from 'preact/hooks';
import { defaultLevels, levelsTable } from '../../core/adjust/tone';
import { clamp } from '../../core/geom';
import type { RGB } from '../../core/model';
import { Btn, Num } from '../../ui/kit';
import { autoContrast, autoTone, channelOf, gammaFor } from './auto';
import { Histogram } from './histogram';
import { type Channel, CHANNELS, ChannelSel, type Dropper, Droppers, type EditorProps, Handles, Presets } from './parts';

const composite = (p: Partial<LevelsAdjustmentChannel>): Partial<LevelsAdjustment> => ({ channels: [{ ...defaultLevels(), ...p }, defaultLevels(), defaultLevels(), defaultLevels()] });
const PRESETS = [
  ['Default', composite({})], ['Darker', composite({ shadowInput: 15 })], ['Increase Contrast 1', composite({ shadowInput: 10, highlightInput: 245 })], ['Increase Contrast 2', composite({ shadowInput: 20, highlightInput: 235 })],
  ['Increase Contrast 3', composite({ shadowInput: 30, highlightInput: 225 })], ['Lighten Shadows', composite({ midtoneInput: 1.6, shadowInput: 5 })], ['Lighter', composite({ highlightInput: 230 })], ['Midtones Brighter', composite({ midtoneInput: 1.25 })], ['Midtones Darker', composite({ midtoneInput: 0.75 })],
] as const;

export function LevelsEditor({ adj, set, commit, hist, sample }: EditorProps<LevelsAdjustment>) {
  const [ch, setCh] = useState<Channel>(0), all = [0, 1, 2, 3].map(i => adj.channels?.[i] ?? defaultLevels()), c = all[ch];
  const put = (list: readonly LevelsAdjustmentChannel[]) => set({ channels: [...list, ...(adj.channels ?? []).slice(4)] });
  const patch = (p: Partial<LevelsAdjustmentChannel>) => put(all.map((x, i) => (i === ch ? { ...x, ...p } : x)));
  const span = c.highlightInput - c.shadowInput, mid = c.shadowInput + span * 0.5 ** c.midtoneInput;
  const input = (i: number, v: number) => patch(
    i === 0 ? { shadowInput: Math.round(clamp(v, 0, c.highlightInput - 2)) } : i === 2 ? { highlightInput: Math.round(clamp(v, c.shadowInput + 2, 255)) }
      : { midtoneInput: +clamp(gammaFor((v - c.shadowInput) / span, 0.5), 0.1, 9.99).toFixed(2) });
  const drop = (which: Dropper, p: RGB) => put(all.map((x, i) => {
    if (!i) return x;
    const v = channelOf(p, i - 1);
    if (which === 'black') return { ...x, shadowInput: Math.min(v, x.highlightInput - 2), shadowOutput: 0 };
    if (which === 'white') return { ...x, highlightInput: Math.max(v, x.shadowInput + 2), highlightOutput: 255 };
    // The clicked colour should come out grey, as bright as it is now.
    const u = (y: LevelsAdjustmentChannel, w: number) => clamp((w - y.shadowInput) / (y.highlightInput - y.shadowInput), 0.004, 0.996);
    const lum = [0.3, 0.59, 0.11].reduce((s, k, j) => s + k * levelsTable(all[j + 1])[channelOf(p, j)], 0) / 255;
    return { ...x, midtoneInput: +gammaFor(u(x, v), clamp(lum, 0.02, 0.98)).toFixed(2) };
  }));
  return (
    <>
      <Presets list={PRESETS} adj={adj} set={set} commit={commit} />
      <div class="k-row adj-spread">
        <ChannelSel value={ch} onChange={setCh} />
        <Btn title="Stretch to full contrast. Alt-click does each channel on its own, which also removes color casts." disabled={!hist?.count} onClick={e => { set((e.altKey ? autoTone : autoContrast)(hist!)); commit(); }}>Auto</Btn>
        <Droppers sample={sample} onPick={drop} commit={commit} />
      </div>
      <Histogram data={hist} channel={CHANNELS[ch]} />
      <Handles title="Input levels: black point, midtones, white point" values={[c.shadowInput, mid, c.highlightInput]} colors={['#000', '#888', '#fff']} onInput={input} onCommit={commit} />
      <div class="k-row adj-spread">
        <Num title="Black point" value={c.shadowInput} min={0} max={c.highlightInput - 2} onInput={v => patch({ shadowInput: Math.round(v) })} onCommit={commit} />
        <Num title="Midtones" value={c.midtoneInput} step={0.01} min={0.1} max={9.99} onInput={midtoneInput => patch({ midtoneInput })} onCommit={commit} />
        <Num title="White point" value={c.highlightInput} min={c.shadowInput + 2} max={255} onInput={v => patch({ highlightInput: Math.round(v) })} onCommit={commit} />
      </div>
      <Handles title="Output levels: darkest and lightest result" track="linear-gradient(90deg,#000,#fff)" values={[c.shadowOutput, c.highlightOutput]} colors={['#000', '#fff']} onInput={(i, v) => patch(i ? { highlightOutput: Math.round(v) } : { shadowOutput: Math.round(v) })} onCommit={commit} />
      <div class="k-row adj-spread">
        <Num label="Output" title="Darkest result" value={c.shadowOutput} min={0} max={255} onInput={v => patch({ shadowOutput: Math.round(v) })} onCommit={commit} />
        <Num title="Lightest result" value={c.highlightOutput} min={0} max={255} onInput={v => patch({ highlightOutput: Math.round(v) })} onCommit={commit} />
      </div>
    </>
  );
}
