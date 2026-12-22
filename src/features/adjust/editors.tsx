import type { BlackAndWhiteAdjustment, BrightnessAdjustment, ChannelMixerAdjustment, CMYK, ColorBalanceAdjustment, ColorLookupAdjustment, ExposureAdjustment, GradientMapAdjustment, HueSaturationAdjustment, PhotoFilterAdjustment, PosterizeAdjustment, SelectiveColorAdjustment, ThresholdAdjustment, VibranceAdjustment } from 'ag-psd';
import { useState } from 'preact/hooks';
import { defaultGrayRow, defaultRange, HUE_RANGES, type HueRange, identityRow, SELECTIVE_RANGES, type SelectiveRange } from '../../core/adjust/mix';
import { psdColor, toHex } from '../../core/color';
import { clamp } from '../../core/geom';
import { Btn, Check, Num, Sel, Slider, Swatch, type Option } from '../../ui/kit';
import { GradientEditor } from '../effects/GradientEditor';
import { Histogram } from './histogram';
import { type EditorProps, Handles, Presets } from './parts';

/** The simpler editors: sliders, a selector or two. Levels and Curves have files of their own. */
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const names = <T extends string>(list: readonly T[]) => list.map((k): Option<T> => [k, cap(k)]);
const track = (...c: string[]) => `linear-gradient(90deg,${c.join()})`;
/** A slider bound to one numeric field. */
function field<A extends object>(a: A, set: (p: Partial<A>) => void, commit: () => void) {
  return (key: keyof A, label: string, min: number, max: number, o: { step?: number; unit?: string; track?: string; fallback?: number; disabled?: boolean } = {}) => (
    <Slider key={String(key)} label={label} min={min} max={max} step={o.step} unit={o.unit} track={o.track} disabled={o.disabled} value={(a[key] as number | undefined) ?? o.fallback ?? 0} onInput={v => set({ [key]: v } as Partial<A>)} onCommit={commit} />
  );
}

export function BrightnessEditor({ adj, set, commit }: EditorProps<BrightnessAdjustment>) {
  const f = field(adj, set, commit), old = !!adj.useLegacy;
  return <>
    {f('brightness', 'Brightness', old ? -100 : -150, old ? 100 : 150)}
    {f('contrast', 'Contrast', old ? -100 : -50, 100)}
    <Check checked={old} title="The plain add-and-scale version: strong settings clip to black and white" onChange={useLegacy => { set({ useLegacy, brightness: clamp(adj.brightness ?? 0, useLegacy ? -100 : -150, useLegacy ? 100 : 150), contrast: Math.max(adj.contrast ?? 0, useLegacy ? -100 : -50) }); commit(); }}>Use Legacy</Check>
  </>;
}

const stops = (exposure: number) => ({ exposure, offset: 0, gamma: 1 });
export function ExposureEditor(p: EditorProps<ExposureAdjustment>) {
  const f = field(p.adj, p.set, p.commit);
  return <>
    <Presets {...p} list={[['Default', stops(0)], ['Minus 1.0', stops(-1)], ['Minus 2.0', stops(-2)], ['Plus 1.0', stops(1)], ['Plus 2.0', stops(2)]]} />
    {f('exposure', 'Exposure', -20, 20, { step: 0.01 })}
    {f('offset', 'Offset', -0.5, 0.5, { step: 0.001 })}
    {f('gamma', 'Gamma Correction', 0.01, 9.99, { step: 0.01, fallback: 1 })}
  </>;
}

export function VibranceEditor({ adj, set, commit }: EditorProps<VibranceAdjustment>) {
  const f = field(adj, set, commit);
  return <>{f('vibrance', 'Vibrance', -100, 100)}{f('saturation', 'Saturation', -100, 100)}</>;
}

// ---- hue / saturation --------------------------------------------------------------------------------
const hsl = (h: number, s = 100, l = 50) => `hsl(${Math.round(h)} ${s}% ${l}%)`;
const rainbow = (from: number, to = from + 360) => track(...Array.from({ length: 13 }, (_, i) => hsl(from + ((to - from) * i) / 12)));
const master = (hue: number, saturation: number, lightness = 0): Partial<HueSaturationAdjustment> => ({ colorize: false, master: { hue, saturation, lightness } });
const tint = (hue: number, saturation: number): Partial<HueSaturationAdjustment> => ({ colorize: true, colorization: { hue, saturation, lightness: 0 } });
const HUE_PRESETS = [['Default', { ...master(0, 0), ...Object.fromEntries(HUE_RANGES.map((k, i) => [k, defaultRange(i)])) }], ['Cyanotype', tint(210, 35)], ['Increase Saturation', master(0, 20)], ['Increase Saturation More', master(0, 40)], ['Old Style', master(5, -45, 5)], ['Sepia', tint(35, 25)], ['Strong Saturation', master(0, 60)]] as const;
const mod = (v: number) => ((v % 360) + 360) % 360;

export function HueEditor(p: EditorProps<HueSaturationAdjustment>) {
  const { adj, set, commit } = p, [range, setRange] = useState<'master' | HueRange>('master'), color = !!adj.colorize, i = HUE_RANGES.indexOf(range as HueRange);
  const r = i < 0 ? null : adj[HUE_RANGES[i]] ?? defaultRange(i), v = color ? adj.colorization ?? { hue: 0, saturation: 25, lightness: 0 } : r ?? adj.master ?? { hue: 0, saturation: 0, lightness: 0 };
  const patch = (q: Partial<typeof v>) => set(color ? { colorization: { ...v, ...q } } : r ? { [HUE_RANGES[i]]: { ...r, ...q } } : { master: { ...v, ...q } });
  const f = field(v, patch, commit), shown = color ? v.hue : r ? mod(r.b + mod(r.c - r.b) / 2 + r.hue) : 0, shift = color ? 0 : v.hue;
  return <>
    <Presets {...p} list={HUE_PRESETS} />
    <div class="k-row adj-spread">
      <Sel title="Colors to change" value={range} disabled={color} options={[['master', 'Master'], null, ...names(HUE_RANGES)]} onChange={x => setRange(x)} />
      <Check checked={color} title="Tint everything with one hue" onChange={colorize => { set({ colorize }); commit(); }}>Colorize</Check>
    </div>
    {f('hue', 'Hue', color ? 0 : -180, color ? 360 : 180, { track: color ? rainbow(0) : rainbow((r ? shown - shift : 0) - 180) })}
    {f('saturation', 'Saturation', color ? 0 : -100, 100, { track: r || color ? track('#808080', hsl(shown)) : track('#808080', '#b0726e', '#f02318') })}
    {f('lightness', 'Lightness', -100, 100, { track: track('#000', '#808080', '#fff') })}
    {!color && <HueRangeBar r={r} shift={v.hue} set={patch} commit={commit} />}
  </>;
}
type Range = NonNullable<HueSaturationAdjustment['reds']>;
/** The hue wheel laid flat (180 to 180, red in the middle): before on top, after below, and the range's four markers between. */
function HueRangeBar({ r, shift, set, commit }: { r: Range | null; shift: number; set(p: Partial<Range>): void; commit(): void }) {
  const at = (h: number) => mod(h + 180) / 360 * 100;
  const down = (e: PointerEvent & { currentTarget: HTMLElement }) => {
    if (!r || e.button) return;
    const el = e.currentTarget, b = el.getBoundingClientRect(), hue = (m: PointerEvent) => ((m.clientX - b.left) / b.width) * 360 - 180, h0 = hue(e), keys = ['a', 'b', 'c', 'd'] as const;
    const gap = (k: (typeof keys)[number]) => Math.abs(mod(r[k] - h0 + 180) - 180), near = keys.reduce((x, k) => (gap(k) < gap(x) ? k : x)), one = gap(near) < 7;
    if (!one && mod(h0 - r.a) > mod(r.d - r.a)) return;
    el.setPointerCapture(e.pointerId); e.preventDefault(); el.focus({ preventScroll: true });
    let moved = false;
    el.onpointermove = m => {
      const d = Math.round(hue(m) - h0);
      moved = true;
      if (!one) { set({ a: mod(r.a + d), b: mod(r.b + d), c: mod(r.c + d), d: mod(r.d + d) }); return; }
      // Keep the markers in order: each may move between its neighbours.
      const rel = keys.map(k => mod(r[k] - r.a)), j = keys.indexOf(near), next = clamp(rel[j] + d, j ? rel[j - 1] : rel[3] - 359, j < 3 ? rel[j + 1] : 359);
      set({ [near]: mod(r.a + next) });
    };
    el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; if (moved) commit(); };
  };
  return (
    <div tabIndex={-1} class={`adj-hues${r ? ' on' : ''}`} title={r ? 'Which hues are changed: drag the bar to move the range, the outer markers to soften it' : undefined} onPointerDown={down}>
      <div style={{ background: rainbow(-180) }} />
      <div class="marks">{r && [[r.b, r.c, 'full'], [r.a, r.b, 'fade'], [r.c, r.d, 'fade']].flatMap(([from, to, cls], j) => {
        // A range may run off one end and come back at the other.
        const x = at(from as number), w = (mod((to as number) - (from as number)) / 360) * 100;
        return [<b key={j} class={cls as string} style={{ left: `${x}%`, width: `${Math.min(w, 100 - x)}%` }} />, x + w > 100 && <b key={`${j}w`} class={cls as string} style={{ left: 0, width: `${x + w - 100}%` }} />];
      })}{r && (['a', 'b', 'c', 'd'] as const).map(k => <i key={k} class={k === 'a' || k === 'd' ? 'edge' : ''} style={{ left: `${at(r[k])}%` }} />)}</div>
      <div style={{ background: r ? shiftedRainbow(r) : rainbow(shift - 180) }} />
    </div>
  );
}
function shiftedRainbow(r: Range): string {
  const w = [r.b, r.c, r.d].map(x => mod(x - r.a));
  return track(...Array.from({ length: 37 }, (_, i) => { const h = i * 10 - 180, t = mod(h - r.a), k = t < w[0] ? t / w[0] : t <= w[1] ? 1 : t < w[2] ? (w[2] - t) / (w[2] - w[1]) : 0; return hsl(h + k * r.hue, clamp(100 + k * Math.min(0, r.saturation), 0, 100)); }));
}

// ---- the rest --------------------------------------------------------------------------------------------
type Tone = 'shadows' | 'midtones' | 'highlights';
export function BalanceEditor({ adj, set, commit }: EditorProps<ColorBalanceAdjustment>) {
  const [tone, setTone] = useState<Tone>('midtones'), v = adj[tone] ?? { cyanRed: 0, magentaGreen: 0, yellowBlue: 0 }, f = field(v, q => set({ [tone]: { ...v, ...q } }), commit);
  const pair = (a: string, b: string) => `${a} \u2194 ${b}`;
  return <>
    <Sel label="Tone" value={tone} options={names(['shadows', 'midtones', 'highlights'] as const)} onChange={x => setTone(x)} />
    {f('cyanRed', pair('Cyan', 'Red'), -100, 100, { track: track('#00b7c7', '#808080', '#e0261c') })}
    {f('magentaGreen', pair('Magenta', 'Green'), -100, 100, { track: track('#c71cb4', '#808080', '#23b52f') })}
    {f('yellowBlue', pair('Yellow', 'Blue'), -100, 100, { track: track('#d8c81a', '#808080', '#2a4fe0') })}
    <Check checked={!!adj.preserveLuminosity} onChange={preserveLuminosity => { set({ preserveLuminosity }); commit(); }}>Preserve Luminosity</Check>
  </>;
}

const bw = (...v: number[]): Partial<BlackAndWhiteAdjustment> => Object.fromEntries(HUE_RANGES.map((k, i) => [k, v[i]]));
const BW_PRESETS = [['Default', bw(40, 60, 40, 60, 20, 80)], ['Blue Filter', bw(0, 0, 0, 110, 110, 110)], ['Darker', bw(20, 40, 20, 40, 0, 60)], ['Green Filter', bw(10, 110, 110, 110, 0, 0)], ['High Contrast Blue', bw(-50, -50, -50, 150, 150, 150)], ['High Contrast Red', bw(120, 120, -10, -50, -50, 120)], ['Infrared', bw(-40, 235, 144, -68, -3, -107)], ['Lighter', bw(60, 80, 60, 80, 40, 100)], ['Maximum Black', bw(0, 0, 0, 0, 0, 0)], ['Maximum White', bw(100, 100, 100, 100, 100, 100)], ['Red Filter', bw(120, 110, -10, -50, 0, 120)], ['Yellow Filter', bw(120, 110, 40, -30, 0, 70)]] as const;
const BW_TRACKS = [0, 60, 120, 180, 240, 300].map(h => track('#000', hsl(h), '#fff'));
export function BlackWhiteEditor(p: EditorProps<BlackAndWhiteAdjustment>) {
  const { adj, set, commit } = p, f = field(adj, set, commit), t = psdColor(adj.tintColor, { r: 225, g: 211, b: 179 });
  return <>
    <Presets {...p} list={BW_PRESETS} />
    <div class="k-row"><Check checked={!!adj.useTint} onChange={useTint => { set({ useTint, tintColor: t }); commit(); }}>Tint</Check><Swatch color={t} title="Tint Color" onInput={tintColor => set({ tintColor, useTint: true })} onCommit={commit} /></div>
    {HUE_RANGES.map((k, i) => f(k, cap(k), -200, 300, { track: BW_TRACKS[i] }))}
  </>;
}

const FILTERS: readonly (readonly [string, string])[] = [['Warming (85)', 'ec8a00'], ['Warming (LBA)', 'fa9600'], ['Warming (81)', 'ebb113'], ['Cooling (80)', '006dff'], ['Cooling (LBB)', '005dff'], ['Cooling (82)', '00b5ff'], ['Red', 'ea1a1a'], ['Orange', 'f38417'], ['Yellow', 'f9e31c'], ['Green', '19c919'], ['Cyan', '1dcbea'], ['Blue', '1d35ea'], ['Violet', '9b1dea'], ['Magenta', 'e318e3'], ['Sepia', 'ac7a33'], ['Deep Red', 'ff0000'], ['Deep Blue', '0022cd'], ['Deep Emerald', '008c00'], ['Deep Yellow', 'ffd500'], ['Underwater', '00c2b1']];
export function PhotoFilterEditor({ adj, set, commit }: EditorProps<PhotoFilterAdjustment>) {
  const c = psdColor(adj.color), hex = toHex({ r: clamp(c.r, 0, 255), g: clamp(c.g, 0, 255), b: clamp(c.b, 0, 255) }), known = FILTERS.some(x => x[1] === hex);
  return <>
    <div class="k-row">
      <Sel label="Filter" value={known ? hex : ''} options={[...(known ? [] : [['', 'Custom'] as const]), ...FILTERS.map(([n, h]) => [h, n] as const)]} onChange={h => { if (h) { set({ color: rgb(h) }); commit(); } }} />
      <Swatch color={c} title="Filter Color" onInput={color => set({ color })} onCommit={commit} />
    </div>
    {field(adj, set, commit)('density', 'Density', 1, 100, { unit: '%', fallback: 25, track: track('#fff', `#${hex}`) })}
    <Check checked={adj.preserveLuminosity !== false} onChange={preserveLuminosity => { set({ preserveLuminosity }); commit(); }}>Preserve Luminosity</Check>
  </>;
}
const rgb = (h: string) => ({ r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4), 16) });

type Out = 'red' | 'green' | 'blue';
const mono = (red: number, green: number, blue: number): Partial<ChannelMixerAdjustment> => ({ monochrome: true, gray: { red, green, blue, constant: 0 } });
const MIX_PRESETS = [['Default', { monochrome: false, red: identityRow(0), green: identityRow(1), blue: identityRow(2) }], ['Black & White Infrared', mono(-70, 200, -30)], ['Black & White with Blue Filter', mono(0, 0, 100)], ['Black & White with Green Filter', mono(0, 100, 0)], ['Black & White with Orange Filter', mono(50, 50, 0)], ['Black & White with Red Filter', mono(100, 0, 0)], ['Black & White with Yellow Filter', mono(34, 66, 0)]] as const;
export function MixerEditor(p: EditorProps<ChannelMixerAdjustment>) {
  const { adj, set, commit } = p, [out, setOut] = useState<Out>('red'), key = adj.monochrome ? 'gray' : out;
  const v = adj[key] ?? (key === 'gray' ? defaultGrayRow() : identityRow(['red', 'green', 'blue'].indexOf(key))), f = field(v, q => set({ [key]: { ...v, ...q } }), commit), total = v.red + v.green + v.blue;
  return <>
    <Presets {...p} list={MIX_PRESETS} />
    <div class="k-row adj-spread">
      {adj.monochrome ? <span class="k-label">Output: Gray</span> : <Sel label="Output" value={out} options={names(['red', 'green', 'blue'] as const)} onChange={x => setOut(x)} />}
      <Check checked={!!adj.monochrome} onChange={monochrome => { set({ monochrome, gray: adj.gray ?? defaultGrayRow(), red: adj.red ?? identityRow(0), green: adj.green ?? identityRow(1), blue: adj.blue ?? identityRow(2) }); commit(); }}>Monochrome</Check>
    </div>
    {f('red', 'Red', -200, 200, { unit: '%', track: track('#00b7c7', '#808080', '#e0261c') })}
    {f('green', 'Green', -200, 200, { unit: '%', track: track('#c71cb4', '#808080', '#23b52f') })}
    {f('blue', 'Blue', -200, 200, { unit: '%', track: track('#d8c81a', '#808080', '#2a4fe0') })}
    <p class={`adj-note${total > 100 ? ' warn' : ''}`} title="Above 100% bright areas may clip to white">Total: {Math.round(total)}%{total > 100 ? ', bright areas may clip' : ''}</p>
    {f('constant', 'Constant', -200, 200, { unit: '%', track: track('#000', '#fff') })}
  </>;
}

const NAME: Record<SelectiveRange, string> = { reds: 'Reds', yellows: 'Yellows', greens: 'Greens', cyans: 'Cyans', blues: 'Blues', magentas: 'Magentas', whites: 'Whites', neutrals: 'Neutrals', blacks: 'Blacks' };
const CHIP: Record<SelectiveRange, string> = { reds: '#e0261c', yellows: '#e8d51f', greens: '#23b52f', cyans: '#1fc4d6', blues: '#2a4fe0', magentas: '#d322bf', whites: '#fff', neutrals: '#808080', blacks: '#000' };
export function SelectiveEditor({ adj, set, commit }: EditorProps<SelectiveColorAdjustment>) {
  const [k, setK] = useState<SelectiveRange>('reds'), v: CMYK = adj[k] ?? { c: 0, m: 0, y: 0, k: 0 }, f = field(v, q => set({ [k]: { ...v, ...q } }), commit);
  return <>
    <div class="adj-ranges" role="radiogroup" aria-label="Colors">{SELECTIVE_RANGES.map(r => { const c = adj[r]; return <button type="button" key={r} role="radio" aria-checked={r === k} title={NAME[r]} aria-label={NAME[r]} class={`${r === k ? 'on' : ''}${c && (c.c || c.m || c.y || c.k) ? ' used' : ''}`} style={{ background: CHIP[r] }} onClick={() => setK(r)} />; })}<span>{NAME[k]}</span></div>
    {f('c', 'Cyan', -100, 100, { unit: '%', track: track('#e0261c', '#808080', '#00b7c7') })}
    {f('m', 'Magenta', -100, 100, { unit: '%', track: track('#23b52f', '#808080', '#c71cb4') })}
    {f('y', 'Yellow', -100, 100, { unit: '%', track: track('#2a4fe0', '#808080', '#d8c81a') })}
    {f('k', 'Black', -100, 100, { unit: '%', track: track('#fff', '#000') })}
    <Sel label="Method" title="Relative changes the ink that is there; Absolute adds a fixed amount" value={adj.mode === 'absolute' ? 'absolute' : 'relative'} options={names(['relative', 'absolute'] as const)} onChange={mode => { set({ mode }); commit(); }} />
  </>;
}

export const PosterizeEditor = ({ adj, set, commit }: EditorProps<PosterizeAdjustment>) => field(adj, set, commit)('levels', 'Levels', 2, 255, { fallback: 4 });

export function ThresholdEditor({ adj, set, commit, hist }: EditorProps<ThresholdAdjustment>) {
  const v = adj.level ?? 128, put = (x: number) => set({ level: Math.round(clamp(x, 1, 255)) });
  return <>
    <Histogram data={hist} channel="lum" />
    <Handles title="Darker than this turns black, the rest white" values={[v]} colors={['#999']} onInput={(_, x) => put(x)} onCommit={commit} />
    <Num label="Threshold Level" value={v} min={1} max={255} onInput={put} onCommit={commit} />
  </>;
}

export const GradientMapEditor = ({ adj, set, commit }: EditorProps<GradientMapAdjustment>) => <>
  {!!adj.colorStops?.length && <GradientEditor value={{ type: 'solid', name: adj.name ?? 'Custom', colorStops: adj.colorStops, opacityStops: adj.opacityStops ?? [] }} onInput={({ name, colorStops, opacityStops }) => set({ name, colorStops, opacityStops, gradientType: 'solid' })} onCommit={commit} />}
  <div class="k-row adj-spread">
    <Check checked={!!adj.reverse} onChange={reverse => { set({ reverse }); commit(); }}>Reverse</Check>
    {adj.gradientType === 'noise' && <Btn title="Noise gradients are kept in the file but not drawn" onClick={() => { set({ gradientType: 'solid', colorStops: [{ color: { r: 0, g: 0, b: 0 }, location: 0, midpoint: 0.5 }, { color: { r: 255, g: 255, b: 255 }, location: 1, midpoint: 0.5 }] }); commit(); }}>Replace noise gradient</Btn>}
  </div>
</>;
export const LookupEditor = ({ adj }: EditorProps<ColorLookupAdjustment>) => <p class="adj-note">{adj.name || adj.lut3DFileName ? `"${(adj.name || adj.lut3DFileName)!.replace(/\0/g, '')}" is` : 'This lookup table is'} kept in the file and saved back unchanged, but its effect isn't shown here.</p>;
export const InvertEditor = () => <p class="adj-note">Invert has no settings.</p>;
