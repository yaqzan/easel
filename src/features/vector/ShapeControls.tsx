import type { GradientStyle, VectorContent } from 'ag-psd';
import { fg } from '../../app/state';
import { css, psdColor } from '../../core/color';
import { gradientRamp } from '../../core/gradient';
import type { RGB, Shape, ShapeStroke } from '../../core/model';
import { scaling, translation, type Rect } from '../../core/geom';
import { livePaths, liveShape, pathBounds, transformPaths } from '../../core/vector';
import { Btn, Check, Num, Sel, Swatch } from '../../ui/kit';
import { Popover } from './Popover';
import { editLive, editShape, gradientFill, newFill, newStroke, setDefault, shapeDefaults, shapeLayer, type Mode } from './shape';

type Gradient = Exclude<VectorContent, { type: 'color' } | { type: 'pattern' }>;
const rampCss = (g: Gradient) => { const r = gradientRamp(g.type === 'solid' ? g : {}, 24, g.reverse); return `linear-gradient(90deg,${Array.from({ length: 24 }, (_, i) => css({ r: r[i * 4], g: r[i * 4 + 1], b: r[i * 4 + 2] }, r[i * 4 + 3] / 255)).join(',')})`; };
const chipStyle = (c: VectorContent | null) => (!c ? undefined : { background: c.type === 'color' ? css(psdColor(c.color)) : c.type === 'pattern' ? '#808080' : rampCss(c) });
const Chip = ({ c }: { c: VectorContent | null }) => <i class={`v-chip${c ? '' : ' none'}`} style={chipStyle(c)} />;
const STYLES: readonly [GradientStyle, string][] = [['linear', 'Linear'], ['radial', 'Radial'], ['angle', 'Angle'], ['reflected', 'Reflected'], ['diamond', 'Diamond']];

/** The settings on show belong to the active shape layer, or to the next shape when there is none. */
function useShape(layerId?: number) {
  const l = shapeLayer(layerId), d = shapeDefaults.value, fill = l ? l.shape.fill : newFill(), stroke = l ? l.shape.stroke : d.stroke;
  return {
    l, fill, stroke,
    setFill(f: VectorContent | null, live = false) {
      if (!live) { if (f?.type === 'color') { setDefault({ fill: 'fg' }); if (!l) fg.value = psdColor(f.color); } else setDefault({ fill: f }); }
      if (l) editShape({ fill: f }, live, layerId, 'Edit Shape Fill');
    },
    setStroke(s: ShapeStroke | null, live = false) {
      if (!live) setDefault({ stroke: s });
      if (l) editShape({ stroke: s }, live, layerId, 'Edit Shape Stroke');
    },
  };
}
type X = ReturnType<typeof useShape>;

function FillPanel({ x }: { x: X }) {
  const f = x.fill, g = f && f.type === 'solid' ? f : null, stops = g?.colorStops ?? [];
  const stop = (i: number, color: RGB, live: boolean) => x.setFill({ ...g!, colorStops: stops.map((s, k) => (k === i ? { ...s, color } : s)) }, live);
  return (
    <div class="v-paint-panel">
      <span class="v-seg">
        <Btn active={!f} onClick={() => x.setFill(null)}>None</Btn>
        <Btn active={f?.type === 'color'} onClick={() => x.setFill({ type: 'color', color: fg.peek() })}>Solid</Btn>
        <Btn active={!!g} onClick={() => { if (!g) x.setFill(gradientFill()); }}>Gradient</Btn>
      </span>
      {f?.type === 'color' && <span class="v-row"><Swatch title="Fill color" color={psdColor(f.color)} onInput={c => x.setFill({ type: 'color', color: c }, true)} onCommit={c => x.setFill({ type: 'color', color: c })} />Color</span>}
      {g && <>
        <div class="v-ramp" style={{ background: rampCss(g) }} />
        <span class="v-row">{stops.map((s, i) => <Swatch key={i} size={18} title={`Color at ${Math.round(s.location * 100)}%`} color={psdColor(s.color)} onInput={c => stop(i, c, true)} onCommit={c => stop(i, c, false)} />)}</span>
        <Btn title="Replace with the gradient picked for the Gradient tool" onClick={() => { const c = gradientFill(); if (c.type === 'solid') x.setFill({ ...g, name: c.name, colorStops: c.colorStops, opacityStops: c.opacityStops }); }}>Use current gradient</Btn>
        <Sel label="Style" value={g.style ?? 'linear'} options={STYLES} onChange={style => x.setFill({ ...g, style })} />
        <span class="v-row">
          <Num label="Angle" unit={'\u00b0'} min={-360} max={360} value={g.angle ?? 90} onInput={v => x.setFill({ ...g, angle: v }, true)} onCommit={v => x.setFill({ ...g, angle: v })} />
          <Num label="Scale" unit="%" min={10} max={1000} value={(g.scale ?? 1) * 100} onInput={v => x.setFill({ ...g, scale: v / 100 }, true)} onCommit={v => x.setFill({ ...g, scale: v / 100 })} />
        </span>
        <Check checked={!!g.reverse} onChange={v => x.setFill({ ...g, reverse: v })}>Reverse</Check>
      </>}
    </div>
  );
}
type Dash = 'solid' | 'dashed' | 'dotted' | 'custom';
const DASHES: Record<string, number[] | undefined> = { solid: undefined, dashed: [4, 2], dotted: [1, 1] };
const dashKind = (d?: number[]): Dash => (!d?.length ? 'solid' : (['dashed', 'dotted'] as const).find(k => JSON.stringify(DASHES[k]) === JSON.stringify(d)) ?? 'custom');
function StrokePanel({ x }: { x: X }) {
  const s = x.stroke, kind = dashKind(s?.dash), put = (p: Partial<ShapeStroke>, live = false) => x.setStroke({ ...s!, ...p }, live);
  const num = (i: number, v: number) => { const d = [...(s!.dash ?? [4, 2])]; d[i] = v; return { dash: d }; };
  return (
    <div class="v-paint-panel">
      <span class="v-seg"><Btn active={!s} onClick={() => x.setStroke(null)}>None</Btn><Btn active={!!s} onClick={() => { if (!s) x.setStroke(newStroke()); }}>Solid</Btn></span>
      {s && <>
        <span class="v-row"><Swatch title="Stroke color" color={s.color} onInput={color => put({ color }, true)} onCommit={color => put({ color })} />Color</span>
        <Sel label="Align" value={s.align} options={[['inside', 'Inside'], ['center', 'Center'], ['outside', 'Outside']]} onChange={align => put({ align })} />
        <Sel label="Line" value={kind} options={[['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['custom', 'Custom']]} onChange={k => put({ dash: k === 'custom' ? [4, 2] : DASHES[k] })} />
        {kind !== 'solid' && <span class="v-row" title="In multiples of the stroke width">
          <Num label="Dash" min={0} max={100} step={0.1} value={s.dash![0]} onInput={v => put(num(0, v), true)} onCommit={v => put(num(0, v))} />
          <Num label="Gap" min={0} max={100} step={0.1} value={s.dash![1] ?? s.dash![0]} onInput={v => put(num(1, v), true)} onCommit={v => put(num(1, v))} />
        </span>}
      </>}
    </div>
  );
}
/** Fill and stroke chips with their panels, and the stroke width. */
function Paints({ x }: { x: X }) {
  const s = x.stroke, w = (v: number): ShapeStroke | null => (v > 0 ? { ...(s ?? newStroke()), width: v } : null);
  return (
    <>
      <span class="v-row"><span class="k-label">Fill</span><Popover class="v-paint" title="Fill" label={<Chip c={x.fill} />}>{() => <FillPanel x={x} />}</Popover></span>
      <span class="v-row"><span class="k-label">Stroke</span><Popover class="v-paint" title="Stroke" label={<Chip c={s && { type: 'color', color: s.color }} />}>{() => <StrokePanel x={x} />}</Popover></span>
      <Num title="Stroke width" unit=" px" min={0} max={1000} step={0.5} value={s?.width ?? 0} onInput={v => x.setStroke(w(v), true)} onCommit={v => x.setStroke(w(v))} />
    </>
  );
}

/** Radius / sides / star for the active shape if it still is one, else for the next one drawn. */
function LiveFields({ type, layerId }: { type?: string; layerId?: number }) {
  const l = shapeLayer(layerId), live = l && liveShape(l.shape), d = shapeDefaults.value, kind = type ?? live?.type, on = live?.type === kind ? live : null;
  const put = (key: 'radius' | 'sides' | 'star', v: number, preview: boolean) => { if (!preview && type) setDefault({ [key]: v }); if (on) editLive({ [key]: v }, preview, layerId); else if (preview && type) setDefault({ [key]: v }); };
  const both = (key: 'radius' | 'sides' | 'star', k = 1) => ({ onInput: (v: number) => put(key, v * k, true), onCommit: (v: number) => put(key, v * k, false) });
  if (kind === 'rect') return <Num label="Radius" title="Corner radius" unit=" px" min={0} max={5000} value={on?.radius ?? (on ? 0 : d.radius)} {...both('radius')} />;
  if (kind === 'polygon') return <><Num label="Sides" min={3} max={100} width={34} value={on?.sides ?? d.sides} {...both('sides')} /><Num label="Star" title="Inner points as a share of the radius. 0 makes a plain polygon." unit="%" min={0} max={99} value={((on ? on.star ?? 0 : d.star)) * 100} {...both('star', 0.01)} /></>;
  return null;
}
export function ShapeBar({ type }: { type: 'rect' | 'ellipse' | 'polygon' | 'line' }) {
  const x = useShape(), d = shapeDefaults.value;
  return (
    <>
      <Sel title="What drawing makes" value={d.mode} options={[['shape', 'Shape'], ['path', 'Path'], ['pixels', 'Pixels']]} onChange={mode => setDefault({ mode: mode as Mode })} />
      {d.mode !== 'path' && <Paints x={x} />}
      <LiveFields type={type} />
      {type === 'line' && <>
        <Num label="Weight" unit=" px" min={0.5} max={1000} step={0.5} value={d.weight} onInput={weight => setDefault({ weight })} />
        <Check checked={d.arrowStart} onChange={arrowStart => setDefault({ arrowStart })}>Arrow at start</Check><Check checked={d.arrowEnd} onChange={arrowEnd => setDefault({ arrowEnd })}>Arrow at end</Check>
      </>}
    </>
  );
}
export const ShapePaints = () => <Paints x={useShape()} />;

/** Polygons don't touch every side of their rect, so scale the rect by how much the outline should change. */
function resized(s: Shape, l: NonNullable<Shape['live']>, want: Rect, now: Rect): Shape {
  const kx = want.w / now.w, ky = want.h / now.h, live = { ...l, rect: { x: want.x + (l.rect.x - now.x) * kx, y: want.y + (l.rect.y - now.y) * ky, w: l.rect.w * kx, h: l.rect.h * ky } };
  return { ...s, live, paths: livePaths(live)!.map((q, i) => ({ ...q, operation: s.paths[i].operation })) };
}
/** Properties panel for a shape layer. */
export function ShapeProperties({ layerId }: { layerId: number }) {
  const x = useShape(layerId), b = x.l && pathBounds(x.l.shape.paths);
  if (!x.l) return null;
  const box = (key: 'x' | 'y' | 'w' | 'h', label: string) => {
    const go = (v: number, live: boolean) => editShape(s => {
      const o = pathBounds(s.paths), n = o && { ...o, [key]: v };
      if (!o || !n || Math.abs(o[key] - v) < 0.005 || (o.w <= 0 && key === 'w') || (o.h <= 0 && key === 'h')) return s;
      const m = key === 'x' ? translation(v - o.x, 0) : key === 'y' ? translation(0, v - o.y) : scaling(key === 'w' ? v / o.w : 1, key === 'h' ? v / o.h : 1, o.x, o.y), l = liveShape(s);
      // Resizing keeps corner radii; the rect is rebuilt instead of stretched.
      if (l) return resized(s, l, n, o);
      return { ...s, paths: transformPaths(s.paths, m) };
    }, live, layerId, key === 'x' || key === 'y' ? 'Move' : 'Resize Shape');
    return <Num label={label} unit=" px" width={64} min={key === 'w' || key === 'h' ? 0.1 : -99999} max={99999} step={0.1} value={b?.[key] ?? NaN} onInput={v => go(v, true)} onCommit={v => go(v, false)} />;
  };
  return (
    <div class="v-props">
      <div class="v-grid">{box('w', 'W')}{box('x', 'X')}{box('h', 'H')}{box('y', 'Y')}</div>
      <div class="v-row"><Paints x={x} /></div>
      <div class="v-row"><LiveFields layerId={layerId} /></div>
    </div>
  );
}
