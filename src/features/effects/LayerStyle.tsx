import type { Color, EffectContour, EffectSolidGradient, GradientStyle, LayerEffectBevel, LayerEffectGradientOverlay, LayerEffectInnerGlow, LayerEffectsInfo, LayerEffectsOuterGlow, LayerEffectStroke, UnitsValue } from 'ag-psd';
import down from 'lucide-static/icons/arrow-down.svg?raw';
import up from 'lucide-static/icons/arrow-up.svg?raw';
import plus from 'lucide-static/icons/plus.svg?raw';
import trash from 'lucide-static/icons/trash-2.svg?raw';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { DialogProps } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { psdColor } from '../../core/color';
import { globalLight, withGlobalLight } from '../../core/effects/light';
import { solidGradient } from '../../core/gradient';
import { findLayer, updateLayer, type BlendMode, type Doc, type Layer } from '../../core/model';
import { Btn, Check, Dialog, Group, Icon, Sel, Swatch, type Option } from '../../ui/kit';
import { CurveSlider, Dial } from '../filters/controls';
import { BLENDS } from '../layers/act';
import { CONTOURS, fresh, KINDS, px, type EffectKey } from './defaults';
import { GradientChip } from './GradientEditor';

export interface Style { effects: LayerEffectsInfo | null; blend: BlendMode; opacity: number; fill: number }
export const styleOf = (l: Layer): Style => ({ effects: l.effects, blend: l.blend, opacity: l.opacity, fill: l.fill });

/** What the dialog edits: one effect of the style, as loose fields. */
type Fx = Record<string, unknown> & { enabled?: boolean };
type Set = (p: Fx) => void;
const listOf = (e: LayerEffectsInfo | null, k: EffectKey): Fx[] => { const v = e?.[k]; return (Array.isArray(v) ? v : v ? [v] : []) as unknown as Fx[]; };
const withList = (e: LayerEffectsInfo | null, k: EffectKey, l: Fx[]): LayerEffectsInfo => ({ ...e, [k]: KINDS.find(x => x.key === k)!.many ? l : l[0] });

// ---- controls -----------------------------------------------------------------------------------

const Pct = ({ e, set, k, label, max = 100, min = 0, d = 1 }: { e: Fx; set: Set; k: string; label: string; max?: number; min?: number; d?: number }) =>
  <CurveSlider label={label} min={min} max={max} unit="%" value={Math.round(((e[k] as number) ?? d) * 100)} onInput={v => set({ [k]: v / 100 })} />;
const Px = ({ e, set, k, label, max = 250, min = 0, unit = ' px' }: { e: Fx; set: Set; k: string; label: string; max?: number; min?: number; unit?: string }) =>
  <CurveSlider label={label} min={min} max={Math.max(max, (e[k] as UnitsValue)?.value ?? 0)} unit={unit} curve={max > 100 ? 2 : 1} value={(e[k] as UnitsValue)?.value ?? 0} onInput={v => set({ [k]: { ...px(v), units: (e[k] as UnitsValue)?.units ?? 'Pixels' } })} />;
const Mode = ({ e, set, k = 'blendMode', label = 'Blend Mode', children }: { e: Fx; set: Set; k?: string; label?: string; children?: ComponentChildren }) =>
  <div class="k-row"><Sel label={label} value={(e[k] as BlendMode) ?? 'normal'} options={BLENDS} onChange={v => set({ [k]: v })} />{children}</div>;
const Colour = ({ e, set, k = 'color' }: { e: Fx; set: Set; k?: string }) => <Swatch title="Color" color={psdColor(e[k] as Color | undefined)} onInput={c => set({ [k]: c })} />;
const Flag = ({ e, set, k, d = false, children }: { e: Fx; set: Set; k: string; d?: boolean; children: ComponentChildren }) => <Check checked={(e[k] as boolean | undefined) ?? d} onChange={v => set({ [k]: v })}>{children}</Check>;
function Contour({ e, set, k = 'contour', label = 'Contour' }: { e: Fx; set: Set; k?: string; label?: string }) {
  const c = e[k] as EffectContour | undefined, i = !c?.curve?.length ? 0 : CONTOURS.findIndex(x => x.name === c.name && JSON.stringify(x.curve.map(p => [p.x, p.y])) === JSON.stringify(c.curve.map(p => [p.x, p.y])));
  const own = i < 0 && !(c!.curve.length === 2 && c!.curve[0].y === 0 && c!.curve[1].y === 255), options: Option<string>[] = CONTOURS.map((x, n) => [String(n), x.name] as const);
  return <div class="k-row"><Sel label={label} value={own ? 'own' : String(Math.max(0, i))} options={own ? [['own', c!.name || 'Custom'], ...options] : options} onChange={v => { if (v !== 'own') set({ [k]: CONTOURS[+v] }); }} /></div>;
}
/** The angle, shared by the whole document while Use Global Light is on. */
const Light = ({ e, set }: { e: Fx; set: Set }) => <><Dial value={(e.angle as number) ?? 120} onInput={angle => set({ angle })} /><div class="k-row"><Flag e={e} set={set} k="useGlobalLight">Use Global Light</Flag></div></>;
const STYLES: readonly Option<GradientStyle>[] = [['linear', 'Linear'], ['radial', 'Radial'], ['angle', 'Angle'], ['reflected', 'Reflected'], ['diamond', 'Diamond']];
const plain = (g: unknown): EffectSolidGradient => ((g as EffectSolidGradient | undefined)?.type === 'solid' ? (g as EffectSolidGradient) : solidGradient('Black, White', { r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }));
/** Gradient settings; `type` or `style` names the field that holds the shape. */
function Gradient({ e, set, g, setG, styleKey, burst }: { e: Fx; set: Set; g: unknown; setG(g: EffectSolidGradient): void; styleKey: string; burst?: boolean }) {
  return (
    <>
      <div class="k-row"><span class="k-label">Gradient</span><GradientChip value={plain(g)} reverse={!!e.reverse} onInput={setG} /></div>
      <div class="k-row"><Sel label="Style" value={(e[styleKey] as GradientStyle) ?? 'linear'} options={burst ? [...STYLES, ['shape burst', 'Shape Burst']] : STYLES} onChange={v => set({ [styleKey]: v })} /><Flag e={e} set={set} k="reverse">Reverse</Flag></div>
      <div class="k-row"><Flag e={e} set={set} k="align" d>Align with Layer</Flag><Flag e={e} set={set} k="dither">Dither</Flag></div>
      <Dial value={(e.angle as number) ?? 90} onInput={angle => set({ angle })} />
      <Pct e={e} set={set} k="scale" label="Scale" min={10} max={150} />
    </>
  );
}

const PANES: Record<EffectKey, (p: { e: Fx; set: Set }) => ComponentChildren> = {
  dropShadow: p => <><Mode {...p}><Colour {...p} /></Mode><Pct {...p} k="opacity" label="Opacity" /><Light {...p} /><Px {...p} k="distance" label="Distance" max={500} /><Px {...p} k="choke" label="Spread" max={100} unit="%" /><Px {...p} k="size" label="Size" /><Contour {...p} /><div class="k-row"><Flag {...p} k="layerConceals" d>Layer Knocks Out Drop Shadow</Flag></div></>,
  innerShadow: p => <><Mode {...p}><Colour {...p} /></Mode><Pct {...p} k="opacity" label="Opacity" /><Light {...p} /><Px {...p} k="distance" label="Distance" max={500} /><Px {...p} k="choke" label="Choke" max={100} unit="%" /><Px {...p} k="size" label="Size" /><Contour {...p} /></>,
  outerGlow: p => <Glow {...p} />,
  innerGlow: p => <Glow {...p} inner />,
  bevel: p => <>
    <div class="k-row"><Sel label="Style" value={(p.e.style as NonNullable<LayerEffectBevel['style']>) ?? 'inner bevel'} options={[['outer bevel', 'Outer Bevel'], ['inner bevel', 'Inner Bevel'], ['emboss', 'Emboss'], ['pillow emboss', 'Pillow Emboss'], ...(p.e.style === 'stroke emboss' ? [['stroke emboss', 'Stroke Emboss'] as const] : [])]} onChange={style => p.set({ style })} /></div>
    <div class="k-row"><Sel label="Technique" value={(p.e.technique as NonNullable<LayerEffectBevel['technique']>) ?? 'smooth'} options={[['smooth', 'Smooth'], ['chisel hard', 'Chisel Hard'], ['chisel soft', 'Chisel Soft']]} onChange={technique => p.set({ technique })} /></div>
    <Pct {...p} k="strength" label="Depth" min={1} max={1000} />
    <div class="k-row"><Sel label="Direction" value={(p.e.direction as 'up' | 'down') ?? 'up'} options={[['up', 'Up'], ['down', 'Down']]} onChange={direction => p.set({ direction })} /></div>
    <Px {...p} k="size" label="Size" /><Px {...p} k="soften" label="Soften" max={16} />
    <Group title="Shading"><Light {...p} /><CurveSlider label="Altitude" min={0} max={90} unit={'\u00b0'} value={(p.e.altitude as number) ?? 30} onInput={altitude => p.set({ altitude })} /><Contour {...p} label="Gloss Contour" />
      <Mode {...p} k="highlightBlendMode" label="Highlight"><Colour {...p} k="highlightColor" /></Mode><Pct {...p} k="highlightOpacity" label="Opacity" /><Mode {...p} k="shadowBlendMode" label="Shadow"><Colour {...p} k="shadowColor" /></Mode><Pct {...p} k="shadowOpacity" label="Opacity" /></Group>
  </>,
  solidFill: p => <><Mode {...p}><Colour {...p} /></Mode><Pct {...p} k="opacity" label="Opacity" /></>,
  gradientOverlay: p => <><Mode {...p} /><Pct {...p} k="opacity" label="Opacity" /><Gradient {...p} g={(p.e as LayerEffectGradientOverlay).gradient} setG={gradient => p.set({ gradient })} styleKey="type" /></>,
  satin: p => <><Mode {...p}><Colour {...p} /></Mode><Pct {...p} k="opacity" label="Opacity" /><Dial value={(p.e.angle as number) ?? 19} onInput={angle => p.set({ angle })} /><Px {...p} k="distance" label="Distance" /><Px {...p} k="size" label="Size" /><Contour {...p} /><div class="k-row"><Flag {...p} k="invert">Invert</Flag></div></>,
  stroke: ({ e, set }) => {
    const s = e as LayerEffectStroke, g = (s.gradient ?? {}) as Fx;
    return <>
      <Px e={e} set={set} k="size" label="Size" min={1} />
      <div class="k-row"><Sel label="Position" value={s.position ?? 'outside'} options={[['outside', 'Outside'], ['inside', 'Inside'], ['center', 'Center']]} onChange={position => set({ position })} /></div>
      <Mode e={e} set={set} /><Pct e={e} set={set} k="opacity" label="Opacity" />
      <Group title="Fill"><div class="k-row"><Sel label="Fill Type" value={s.fillType ?? 'color'} options={s.pattern ? [['color', 'Color'], ['gradient', 'Gradient'], ['pattern', 'Pattern']] : [['color', 'Color'], ['gradient', 'Gradient']]}
        onChange={fillType => set({ fillType, ...(fillType === 'gradient' && !s.gradient && { gradient: { ...plain(null), style: 'linear', angle: 90, scale: 1, align: true } }) })} />{(s.fillType ?? 'color') === 'color' && <Colour e={e} set={set} />}</div>
        {s.fillType === 'gradient' && <Gradient e={g} set={q => set({ gradient: { ...g, ...q } })} g={s.gradient} setG={n => set({ gradient: { ...g, ...n } })} styleKey="style" burst />}
        {s.fillType === 'pattern' && <p class="ls-note">Pattern strokes are kept in the file but not drawn here.</p>}</Group>
    </>;
  },
};
function Glow({ e, set, inner }: { e: Fx; set: Set; inner?: boolean }) {
  const g = e as LayerEffectsOuterGlow & LayerEffectInnerGlow;
  return (
    <>
      <Mode e={e} set={set} /><Pct e={e} set={set} k="opacity" label="Opacity" /><Pct e={e} set={set} k="noise" label="Noise" d={0} />
      <div class="k-row"><Sel label="Fill" value={g.gradient ? 'gradient' : 'color'} options={[['color', 'Color'], ['gradient', 'Gradient']]} onChange={v => set({ gradient: v === 'gradient' ? solidGradient('Custom', psdColor(g.color), psdColor(g.color), 1, 0) : undefined })} />
        {g.gradient ? <GradientChip value={plain(g.gradient)} onInput={gradient => set({ gradient })} /> : <Colour e={e} set={set} />}</div>
      <Group title="Elements"><div class="k-row"><Sel label="Technique" value={g.technique ?? 'softer'} options={[['softer', 'Softer'], ['precise', 'Precise']]} onChange={technique => set({ technique })} />
        {inner && <Sel label="Source" value={g.source ?? 'edge'} options={[['center', 'Center'], ['edge', 'Edge']]} onChange={source => set({ source })} />}</div>
        <Px e={e} set={set} k="choke" label={inner ? 'Choke' : 'Spread'} max={100} unit="%" /><Px e={e} set={set} k="size" label="Size" /></Group>
      <Group title="Quality"><Contour e={e} set={set} /><Pct e={e} set={set} k="range" label="Range" min={1} d={0.5} /></Group>
    </>
  );
}

// ---- dialog -------------------------------------------------------------------------------------

type Page = { key: EffectKey; i: number } | null;
/** Effect names as the layers panel writes them: "stroke" or "stroke.1". */
export function pageOf(name: string | undefined): Page { const [k, i] = (name ?? '').split('.'), key = KINDS.find(x => x.key === k)?.key; return key ? { key, i: +(i ?? 0) || 0 } : null; }

export const layerStyleDialog = (s: Session, id: number, start: Page) => function LayerStyleDialog({ close }: DialogProps<true>) {
  const first = useRef<Doc>(s.committed.peek()).current, layer = findLayer(first, id)!;
  const begin = (): { v: Style; light: ReturnType<typeof globalLight> } => {
    const light = globalLight(first), v = styleOf(layer);
    // Coming from a menu command ("Drop Shadow..."), that effect starts ticked.
    if (start) { const l = listOf(v.effects, start.key); v.effects = withList({ ...v.effects, disabled: false }, start.key, l.length ? l.map((x, i) => (i === start.i ? { ...x, enabled: true } : x)) : [fresh(start.key, first) as Fx]); }
    return { v, light };
  };
  const [st, setSt] = useState(begin), [page, setPage] = useState<Page>(start), [on, setOn] = useState(true), { v, light } = st, styled = layer.kind !== 'adjustment';
  const result = (d: Doc) => withGlobalLight(updateLayer(d, id, l => ({ ...l, ...v }) as Layer), light);
  useEffect(() => { s.preview(on ? result(s.committed.peek()) : null); }, [st, on]);
  useEffect(() => () => { s.preview(null); }, []);
  const patch = (p: Partial<Style>) => setSt(o => ({ ...o, v: { ...o.v, ...p } }));
  const setList = (key: EffectKey, f: (l: Fx[]) => Fx[]) => setSt(o => ({ ...o, v: { ...o.v, effects: withList({ ...o.v.effects, disabled: false }, key, f(listOf(o.v.effects, key))) } }));
  const show = (key: EffectKey, i: number) => { setPage({ key, i }); setList(key, l => (l.length ? l.map((x, n) => (n === i ? { ...x, enabled: true } : x)) : [fresh(key, first) as Fx])); };
  const tick = (key: EffectKey, i: number, enabled: boolean) => { if (enabled) show(key, i); else setList(key, l => l.map((x, n) => (n === i ? { ...x, enabled } : x))); };
  const edit = (p: Fx) => {
    const { key, i } = page!, one = listOf(v.effects, key)[i];
    // The global light is one setting: changing it here turns it everywhere, and ticking the box adopts it.
    const adopts = p.useGlobalLight === true, turns = one?.useGlobalLight && (p.angle !== undefined || p.altitude !== undefined);
    if (turns) setSt(o => ({ ...o, light: { angle: (p.angle as number) ?? o.light.angle, altitude: (p.altitude as number) ?? o.light.altitude } }));
    setList(key, l => l.map((x, n) => (n === i ? { ...x, ...p, ...(adopts && { angle: light.angle, ...(key === 'bevel' && { altitude: light.altitude }) }) } : x)));
  };
  const add = (key: EffectKey) => { const l = listOf(v.effects, key), i = page?.key === key ? page.i : 0; setList(key, q => (q.length ? [...q.slice(0, i), { ...q[i], enabled: true }, ...q.slice(i)] : [fresh(key, first) as Fx])); setPage({ key, i: l.length ? i : 0 }); };
  const remove = () => { const { key, i } = page!; setList(key, l => l.filter((_, n) => n !== i)); setPage({ key, i: Math.max(0, i - 1) }); };
  const move = (by: 1 | -1) => { const { key, i } = page!; setList(key, l => { const n = [...l]; [n[i], n[i + by]] = [n[i + by], n[i]]; return n; }); setPage({ key, i: i + by }); };
  const ok = () => {
    s.preview(null);
    const d = s.committed.peek();
    if (findLayer(d, id) && JSON.stringify([v, light]) !== JSON.stringify([styleOf(layer), globalLight(first)])) s.commit('Layer Style', result(d));
    close(true);
  };
  const cur = page && listOf(v.effects, page.key)[page.i], many = page ? listOf(v.effects, page.key).length : 0, Pane = page && PANES[page.key];
  return (
    <Dialog title="Layer Style" modeless width={640} onOk={ok} onCancel={() => close(null)} side={<Check checked={on} onChange={setOn}>Preview</Check>}>
      <div class="ls">
        <div class="ls-list" role="list">
          <div class={`ls-row${page ? '' : ' on'}`} role="listitem"><button type="button" class="ls-name" onClick={() => setPage(null)}>Blending Options</button></div>
          {styled && KINDS.flatMap(({ key, name, many: multi }) => {
            const l = listOf(v.effects, key);
            return (l.length ? l : [null]).map((e, i) => (
              <div key={`${key}${i}`} class={`ls-row${page?.key === key && page.i === i ? ' on' : ''}`} role="listitem">
                <input type="checkbox" aria-label={name} checked={!!e && e.enabled !== false} onChange={x => tick(key, i, x.currentTarget.checked)} />
                <button type="button" class="ls-name" onClick={() => show(key, i)}>{name}</button>
                {multi && <button type="button" class="ls-mini" title={`Add another ${name}`} aria-label={`Add another ${name}`} onClick={() => add(key)}><Icon svg={plus} size={14} /></button>}
              </div>
            ));
          })}
          {v.effects?.patternOverlay && <p class="ls-note" style={{ padding: '0 8px' }}>This layer also has a Pattern Overlay. It is kept in the file but not drawn here.</p>}
          {page && many > 1 && <div class="ls-foot"><Btn icon={up} title="Move effect up" disabled={!page.i} onClick={() => move(-1)} /><Btn icon={down} title="Move effect down" disabled={page.i >= many - 1} onClick={() => move(1)} /><Btn icon={trash} title="Delete effect" onClick={remove} /></div>}
        </div>
        <div class="ls-pane">
          <h3>{page ? KINDS.find(k => k.key === page.key)!.name : 'Blending Options'}</h3>
          {!page && <>
            <div class="k-row"><Sel label="Blend Mode" value={v.blend} options={layer.kind === 'group' ? [['pass through', 'Pass Through'], null, ...BLENDS] : BLENDS} onChange={blend => patch({ blend })} /></div>
            <CurveSlider label="Opacity" min={0} max={100} unit="%" value={Math.round(v.opacity * 100)} onInput={x => patch({ opacity: x / 100 })} />
            <CurveSlider label="Fill Opacity" min={0} max={100} unit="%" value={Math.round(v.fill * 100)} onInput={x => patch({ fill: x / 100 })} />
            {!!v.effects && styled && <div class="k-row"><Check checked={!v.effects.disabled} onChange={x => patch({ effects: { ...v.effects, disabled: !x } })}>Show Effects</Check></div>}
            {!styled && <p class="ls-note">Adjustment layers have no pixels of their own, so effects don't apply to them.</p>}
          </>}
          {cur && Pane && <Pane e={cur} set={edit} />}
        </div>
      </div>
    </Dialog>
  );
};
