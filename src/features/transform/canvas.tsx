import linkIcon from 'lucide-static/icons/link-2.svg?raw';
import { useState } from 'preact/hooks';
import { implement } from '../../app/commands';
import { openDialog, type DialogProps } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { bg, fg, notify, persisted, session, withBusy } from '../../app/state';
import { compositeDoc } from '../../core/composite';
import { mul, rotation, scaling, translation, union, type Rect } from '../../core/geom';
import { docRect, layerBounds, type RGB } from '../../core/model';
import type { ResizeMethod } from '../../core/resample';
import { Btn, Check, Dialog, Group, Num, Row, Sel, Swatch } from '../../ui/kit';
import { applyCanvas, cropTo, hull, sizeProblem } from './doc';
import { isBackground } from './layers';

/** Image Size, Canvas Size, Trim, Reveal All and whole-image rotation. */
type Unit = 'px' | 'percent' | 'in' | 'cm' | 'mm';
const UNITS: readonly [Unit, string][] = [['px', 'Pixels'], ['percent', 'Percent'], ['in', 'Inches'], ['cm', 'Centimeters'], ['mm', 'Millimeters']];
const perUnit = (u: Unit, ppi: number, whole: number) => ({ px: 1, percent: whole / 100, in: ppi, cm: ppi / 2.54, mm: ppi / 25.4 })[u];
const round = (n: number) => Math.max(1, Math.round(n));
const size = (w: number, h: number) => { const m = (w * h * 4) / 1048576; return m < 1 ? `${Math.round(m * 1024)} KB` : `${m.toFixed(1)} MB`; };

const styles = persisted('size.styles', true), method = persisted<ResizeMethod | 'auto'>('size.method', 'auto');
function ImageSize({ close }: DialogProps<void>) {
  const s = session.peek()!, d = s.committed.peek();
  const [w, setW] = useState(d.width), [h, setH] = useState(d.height), [ppi, setPpi] = useState(d.ppi), [unit, setUnit] = useState<Unit>('px'), [link, setLink] = useState(true), [resample, setResample] = useState(true);
  const ratio = d.width / d.height, step = unit === 'px' ? 1 : 0.01;
  // Without resampling the pixels stay; print size and resolution trade off against each other.
  const print = !resample, k = (whole: number) => perUnit(unit, ppi, whole);
  const width = (v: number) => { if (print) { if (v > 0) setPpi((d.width / v) * (k(d.width) / ppi)); return; } const n = Math.max(1, v * k(d.width)); setW(n); if (link) setH(Math.max(1, n / ratio)); };
  const height = (v: number) => { if (print) { if (v > 0) setPpi((d.height / v) * (k(d.height) / ppi)); return; } const n = Math.max(1, v * k(d.height)); setH(n); if (link) setW(Math.max(1, n * ratio)); };
  const resolution = (v: number) => { const p = Math.max(1, v); if (resample && unit !== 'px' && unit !== 'percent') { setW((w * p) / ppi); setH((h * p) / ppi); } setPpi(p); };
  const units = print ? UNITS.filter(u => u[0] !== 'px' && u[0] !== 'percent') : UNITS, W = round(w), H = round(h), bad = sizeProblem(W, H);
  const ok = () => {
    close();
    if (W === d.width && H === d.height) { if (Math.abs(ppi - d.ppi) > 1e-6) s.commit('Image Size', { ...d, ppi }); return; }
    const sx = W / d.width, sy = H / d.height, q = method.peek() === 'auto' ? (sx * sy < 1 ? 'lanczos' : 'bicubicSmoother') : method.peek() as ResizeMethod;
    void applyCanvas(s, 'Image Size', scaling(sx, sy), W, H, { q, ppi, styles: styles.peek() ? Math.sqrt(sx * sy) : undefined });
  };
  return (
    <Dialog title="Image Size" onOk={ok} onCancel={() => close()} okDisabled={!!bad} width={430}>
      <Row><span class="k-label" style={{ width: 82 }}>Image Size:</span>{size(W, H)}{(W !== d.width || H !== d.height) && <span class="k-label">(was {size(d.width, d.height)})</span>}</Row>
      <Row><span class="k-label" style={{ width: 82 }}>Dimensions:</span>{W} px x {H} px</Row>
      <Row>
        <Btn icon={linkIcon} title="Keep width and height in proportion" active={link || print} disabled={print} onClick={() => { setLink(!link); if (!link) setH(w / ratio); }} />
        <div>
          <Row><span class="k-label" style={{ width: 46 }}>Width:</span><Num value={w / k(d.width)} step={step} min={0} width={80} onInput={width} /></Row>
          <Row><span class="k-label" style={{ width: 46 }}>Height:</span><Num value={h / k(d.height)} step={step} min={0} width={80} onInput={height} /></Row>
        </div>
        <Sel value={unit} options={units} onChange={v => setUnit(v)} width={110} />
      </Row>
      <Row><span class="k-label" style={{ width: 82 }}>Resolution:</span><Num value={ppi} step={0.01} min={1} max={9999} width={80} onInput={resolution} /><span class="k-label">pixels per inch</span></Row>
      <Row>
        <Check checked={resample} onChange={v => { setResample(v); if (!v) { setW(d.width); setH(d.height); if (unit === 'px' || unit === 'percent') setUnit('in'); } }}>Resample:</Check>
        <Sel value={method.value} disabled={!resample} onChange={v => { method.value = v; }} options={[['auto', 'Automatic'], null, ['bicubicSmoother', 'Bicubic Smoother (enlargement)'], ['bicubicSharper', 'Bicubic Sharper (reduction)'], ['bicubic', 'Bicubic (smooth gradients)'], ['lanczos', 'Lanczos (fine detail)'], ['nearest', 'Nearest Neighbor (hard edges)'], ['bilinear', 'Bilinear']]} />
      </Row>
      <Row><Check checked={styles.value} disabled={!resample} onChange={v => { styles.value = v; }}>Scale Styles</Check></Row>
      {bad && <Row>{bad}</Row>}
    </Dialog>
  );
}

type Fill = 'fg' | 'bg' | 'white' | 'black' | 'gray' | 'other';
const GREY = (v: number): RGB => ({ r: v, g: v, b: v });
const ARROWS = ['\u2196', '\u2191', '\u2197', '\u2190', '\u2022', '\u2192', '\u2199', '\u2193', '\u2198'];
function CanvasSize({ close }: DialogProps<void>) {
  const s = session.peek()!, d = s.committed.peek();
  const [w, setW] = useState(d.width), [h, setH] = useState(d.height), [unit, setUnit] = useState<Unit>('px'), [relative, setRelative] = useState(false), [anchor, setAnchor] = useState(4);
  const [fill, setFill] = useState<Fill>('bg'), [other, setOther] = useState<RGB>(GREY(255));
  const colour = { fg: fg.peek(), bg: bg.peek(), white: GREY(255), black: GREY(0), gray: GREY(128), other }[fill], paper = !!d.layers[0] && isBackground(d.layers[0]);
  const W = round(w), H = round(h), bad = sizeProblem(W, H), k = (whole: number) => perUnit(unit, d.ppi, whole), off = (whole: number) => (relative ? whole : 0), step = unit === 'px' ? 1 : 0.01;
  const ok = () => {
    close();
    if (W === d.width && H === d.height) return;
    const x = Math.floor(((W - d.width) * (anchor % 3)) / 2), y = Math.floor(((H - d.height) * Math.floor(anchor / 3)) / 2);
    void applyCanvas(s, 'Canvas Size', translation(x, y), W, H, { extend: colour });
  };
  const print = (n: number) => `${(n / perUnit(unit === 'percent' ? 'px' : unit, d.ppi, n)).toFixed(step === 1 || unit === 'percent' ? 0 : 2)} ${unit === 'percent' ? 'px' : unit}`;
  return (
    <Dialog title="Canvas Size" onOk={ok} onCancel={() => close()} okDisabled={!!bad} width={420}>
      <Group title={`Current Size: ${size(d.width, d.height)}`}><Row><span class="k-label" style={{ width: 50 }}>Width:</span>{print(d.width)}</Row><Row><span class="k-label" style={{ width: 50 }}>Height:</span>{print(d.height)}</Row></Group>
      <Group title={`New Size: ${size(W, H)}`}>
        <Row>
          <div>
            <Row><span class="k-label" style={{ width: 50 }}>Width:</span><Num value={(w - off(d.width)) / k(d.width)} step={step} width={80} onInput={v => setW(Math.max(1, v * k(d.width) + off(d.width)))} /></Row>
            <Row><span class="k-label" style={{ width: 50 }}>Height:</span><Num value={(h - off(d.height)) / k(d.height)} step={step} width={80} onInput={v => setH(Math.max(1, v * k(d.height) + off(d.height)))} /></Row>
          </div>
          <Sel value={unit} options={UNITS} onChange={v => setUnit(v)} width={110} />
        </Row>
        <Row><Check checked={relative} onChange={setRelative}>Relative</Check></Row>
        <Row><span class="k-label" style={{ width: 50 }}>Anchor:</span><Anchor value={anchor} onChange={setAnchor} grow={[W >= d.width, H >= d.height]} /></Row>
      </Group>
      <Row>
        <Sel label="Canvas extension color:" value={fill} disabled={!paper} title={paper ? undefined : 'Only used when the image has a Background layer; otherwise new areas are transparent'} onChange={v => setFill(v)}
          options={[['fg', 'Foreground'], ['bg', 'Background'], null, ['white', 'White'], ['black', 'Black'], ['gray', 'Gray'], ['other', 'Other...']]} />
        {paper && <Swatch color={colour} title="Canvas extension color" onInput={c => { setOther(c); setFill('other'); }} />}
      </Row>
      {bad && <Row>{bad}</Row>}
    </Dialog>
  );
}
/** Which part of the old canvas stays put; arrows show where it grows or shrinks. */
function Anchor({ value, onChange, grow }: { value: number; onChange(v: number): void; grow: [boolean, boolean] }) {
  const ax = value % 3, ay = Math.floor(value / 3);
  const label = (i: number) => {
    let dx = (i % 3) - ax, dy = Math.floor(i / 3) - ay;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) return '';
    if (!grow[0]) dx = -dx;
    if (!grow[1]) dy = -dy;
    return ARROWS[(dy + 1) * 3 + dx + 1];
  };
  return (
    <span style={{ display: 'grid', gridTemplateColumns: 'repeat(3,26px)', gap: 1 }}>
      {Array.from({ length: 9 }, (_, i) => <button key={i} type="button" class={`k-btn${i === value ? ' active' : ''}`} aria-label={`Anchor ${i + 1}`} aria-pressed={i === value} style={{ padding: 0, width: 26 }} onClick={() => onChange(i)}>{label(i)}</button>)}
    </span>
  );
}

interface TrimBy { from: 'alpha' | 'topLeft' | 'bottomRight'; top: boolean; bottom: boolean; left: boolean; right: boolean }
function TrimDialog({ close }: DialogProps<TrimBy>) {
  const [t, set] = useState<TrimBy>({ from: 'alpha', top: true, bottom: true, left: true, right: true });
  const radio = (from: TrimBy['from'], label: string) => <Row><label class="k-check"><input type="radio" name="trim" checked={t.from === from} onChange={() => set({ ...t, from })} />{label}</label></Row>;
  const side = (k: 'top' | 'bottom' | 'left' | 'right', label: string) => <span style={{ width: 90 }}><Check checked={t[k]} onChange={v => set({ ...t, [k]: v })}>{label}</Check></span>;
  return (
    <Dialog title="Trim" onOk={() => close(t)} onCancel={() => close(null)}>
      <Group title="Based On">{radio('alpha', 'Transparent Pixels')}{radio('topLeft', 'Top Left Pixel Color')}{radio('bottomRight', 'Bottom Right Pixel Color')}</Group>
      <Group title="Trim Away"><Row>{side('top', 'Top')}{side('left', 'Left')}</Row><Row>{side('bottom', 'Bottom')}{side('right', 'Right')}</Row></Group>
    </Dialog>
  );
}
/** Bounds of everything that differs from the background being trimmed. */
export function trimBounds(px: Uint8ClampedArray, w: number, h: number, by: TrimBy): Rect | null {
  const p = new Uint32Array(px.buffer, px.byteOffset, w * h), key = p[by.from === 'bottomRight' ? p.length - 1 : 0];
  const blank = by.from === 'alpha' || key >>> 24 === 0 ? (v: number) => v >>> 24 === 0 : (v: number) => v === key;
  const row = (y: number) => { for (let x = 0; x < w; x++) if (!blank(p[y * w + x])) return false; return true; };
  let y0 = 0, y1 = h, x0 = 0, x1 = w;
  while (y0 < h && row(y0)) y0++;
  if (y0 === h) return null;
  while (row(y1 - 1)) y1--;
  const col = (x: number) => { for (let y = y0; y < y1; y++) if (!blank(p[y * w + x])) return false; return true; };
  while (col(x0)) x0++;
  while (col(x1 - 1)) x1--;
  if (!by.top) y0 = 0; if (!by.bottom) y1 = h; if (!by.left) x0 = 0; if (!by.right) x1 = w;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function RotateDialog({ close }: DialogProps<number>) {
  const [a, setA] = useState(0), [dir, setDir] = useState<'cw' | 'ccw'>('cw');
  return (
    <Dialog title="Rotate Canvas" onOk={() => close(dir === 'cw' ? a : -a)} onCancel={() => close(null)}>
      <Row><Num label="Angle:" value={a} step={0.01} min={-359.99} max={359.99} unit={'\u00b0'} width={70} onInput={setA} /><Sel value={dir} options={[['cw', 'Clockwise'], ['ccw', 'Counter Clockwise']]} onChange={v => setDir(v)} /></Row>
    </Dialog>
  );
}
const rotateCanvas = (s: Session, deg: number) => {
  const d = s.committed.peek(), r = rotation((deg * Math.PI) / 180), b = hull(d, r);
  return applyCanvas(s, 'Rotate Canvas', mul(translation(-b.x, -b.y), r), b.w, b.h, { extend: deg % 90 ? bg.peek() : null });
};

implement('image.size', async () => { await openDialog(ImageSize); });
implement('image.canvasSize', async () => { await openDialog(CanvasSize); });
implement('image.crop', {
  enabled: s => !!s.committed.value.selection,
  async run(s) { const r = s.committed.peek().selection?.bounds(); if (r) await cropTo(s, 'Crop', r, { crop: true, extend: bg.peek() }); else notify('Make a selection first.'); },
});
implement('image.trim', async s => {
  const by = await openDialog(TrimDialog);
  if (!by) return;
  const d = s.committed.peek(), r = await withBusy('Trim', () => trimBounds(compositeDoc(d), d.width, d.height, by));
  if (!r) notify('The image is all one color, so nothing would be left.');
  else if (r.w === d.width && r.h === d.height) notify('There is nothing to trim.');
  else await cropTo(s, 'Trim', r, { crop: true });
});
implement('image.revealAll', s => {
  const d = s.committed.peek(), r = d.layers.reduce<Rect | null>((a, l) => union(a, layerBounds(l)), docRect(d))!;
  if (r.w === d.width && r.h === d.height) { notify('Nothing is hidden outside the canvas.'); return; }
  return cropTo(s, 'Reveal All', r, { extend: bg.peek() });
});
implement('image.rotate180', s => rotateCanvas(s, 180));
implement('image.rotateCW', s => rotateCanvas(s, 90));
implement('image.rotateCCW', s => rotateCanvas(s, -90));
implement('image.rotateAny', async s => { const a = await openDialog(RotateDialog); if (a && a % 360) await rotateCanvas(s, a); });
implement('image.flipH', s => { const d = s.committed.peek(); return applyCanvas(s, 'Flip Canvas Horizontal', [-1, 0, d.width, 0, 1, 0, 0, 0, 1], d.width, d.height); });
implement('image.flipV', s => { const d = s.committed.peek(); return applyCanvas(s, 'Flip Canvas Vertical', [1, 0, 0, 0, -1, d.height, 0, 0, 1], d.width, d.height); });
