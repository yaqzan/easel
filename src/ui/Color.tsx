import pipette from 'lucide-static/icons/pipette.svg?raw';
import plus from 'lucide-static/icons/plus.svg?raw';
import { effect, signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { canvasPick, openDialog, pickColor, providePicker, type DialogProps } from '../app/dialogs';
import { bg, fg, persisted, session } from '../app/state';
import { compositeDoc } from '../core/composite';
import { css, fromHex, hsbToRgb, rgbToHsb, toHex } from '../core/color';
import { clamp } from '../core/geom';
import type { RGB } from '../core/model';
import { Btn, Dialog, Icon, Num, Sel } from './kit';
import { openMenu } from './Menu';

const same = (a: RGB, b: RGB) => a.r === b.r && a.g === b.g && a.b === b.b;
type HSB = { h: number; s: number; b: number };
/** Hue and saturation survive a trip through grey or black, where RGB forgets them. */
function keepHue(c: RGB, was: HSB): HSB {
  if (same(hsbToRgb(was.h, was.s, was.b), c)) return was;
  const n = rgbToHsb(c);
  return { h: n.s === 0 ? was.h : n.h, s: n.b === 0 ? was.s : n.s, b: n.b };
}
/** Drag inside an element, reporting 0..1 positions. */
const track = (fn: (x: number, y: number) => void) => ({
  onPointerDown: (e: PointerEvent) => { const el = e.currentTarget as HTMLElement; el.setPointerCapture(e.pointerId); at(e, el, fn); },
  onPointerMove: (e: PointerEvent) => { if (e.buttons & 1) at(e, e.currentTarget as HTMLElement, fn); },
});
const at = (e: PointerEvent, el: HTMLElement, fn: (x: number, y: number) => void) => { const b = el.getBoundingClientRect(); fn(clamp((e.clientX - b.left) / b.width, 0, 1), clamp((e.clientY - b.top) / b.height, 0, 1)); };

const toCmyk = ({ r, g, b }: RGB) => { const k = 1 - Math.max(r, g, b) / 255, f = (v: number) => (k >= 1 ? 0 : Math.round((1 - v / 255 - k) / (1 - k) * 100)); return { c: f(r), m: f(g), y: f(b), k: Math.round(k * 100) }; };
const fromCmyk = (c: { c: number; m: number; y: number; k: number }): RGB => { const f = (v: number) => Math.round(255 * (1 - v / 100) * (1 - c.k / 100)); return { r: f(c.c), g: f(c.m), b: f(c.y) }; };

interface EyeDropperCtor { new(): { open(): Promise<{ sRGBHex: string }> } }

function Picker({ close, initial, title, onChange }: DialogProps<RGB> & { initial: RGB; title: string; onChange?(c: RGB): void }) {
  const [hsb, setHsb] = useState<HSB>(() => rgbToHsb(initial)), [hex, setHex] = useState<string | null>(null), [cmyk, setCmyk] = useState<ReturnType<typeof toCmyk> | null>(null);
  const start = useRef(initial).current, rgb = hsbToRgb(hsb.h, hsb.s, hsb.b), ref = useRef(hsb); ref.current = hsb;
  const put = (v: HSB, keepCmyk = false) => { ref.current = v; setHsb(v); if (!keepCmyk) setCmyk(null); onChange?.(hsbToRgb(v.h, v.s, v.b)); };
  const putRgb = (c: RGB, keepCmyk = false) => put(keepHue(c, ref.current), keepCmyk);
  useEffect(() => {
    // Clicking the picture samples it.
    const was = canvasPick.peek();
    canvasPick.value = (x, y) => { const s = session.peek(), d = s?.doc.peek(); if (!d || x < 0 || y < 0 || x >= d.width || y >= d.height) return; const p = compositeDoc(d, { x: Math.floor(x), y: Math.floor(y), w: 1, h: 1 }); if (p[3]) putRgb({ r: p[0], g: p[1], b: p[2] }); };
    return () => { canvasPick.value = was; };
  }, []);
  const Dropper = (window as { EyeDropper?: EyeDropperCtor }).EyeDropper, c = cmyk ?? toCmyk(rgb);
  const field = (label: string, value: number, max: number, fn: (v: number) => void, unit = '') => <Num key={label} label={label} value={value} min={0} max={max} unit={unit} width={52} onInput={fn} />;
  return (
    <Dialog title={title} modeless width={620} onOk={() => close(rgb)} onCancel={() => close(null)}
      side={Dropper && <Btn icon={pipette} title="Pick a colour anywhere on the screen" onClick={async () => { try { const r = await new Dropper().open(), v = fromHex(r.sRGBHex); if (v) putRgb(v); } catch { /* cancelled */ } }}>Screen</Btn>}>
      <div class="picker">
        <div class="sb" style={{ '--hue': css(hsbToRgb(hsb.h, 1, 1)) }} {...track((x, y) => put({ ...ref.current, s: x, b: 1 - y }))}><i style={{ left: `${hsb.s * 100}%`, top: `${(1 - hsb.b) * 100}%` }} /></div>
        <div class="hue" {...track((_x, y) => put({ ...ref.current, h: (1 - y) * 360 % 360 }))}><i style={{ top: `${(1 - hsb.h / 360) * 100}%` }} /></div>
        <div class="pick-side">
          <div class="pick-chips"><span><i style={{ background: css(rgb) }} title="New" /><i style={{ background: css(start) }} title="Current (click to go back)" onClick={() => putRgb(start)} /></span><div>new<br /><br />current</div></div>
          <div class="pick-fields">
            {field('H', Math.round(hsb.h), 360, v => put({ ...ref.current, h: v % 360 }), '\u00b0')}{field('C', c.c, 100, v => { const n = { ...c, c: v }; setCmyk(n); putRgb(fromCmyk(n), true); }, '%')}
            {field('S', Math.round(hsb.s * 100), 100, v => put({ ...ref.current, s: v / 100 }), '%')}{field('M', c.m, 100, v => { const n = { ...c, m: v }; setCmyk(n); putRgb(fromCmyk(n), true); }, '%')}
            {field('B', Math.round(hsb.b * 100), 100, v => put({ ...ref.current, b: v / 100 }), '%')}{field('Y', c.y, 100, v => { const n = { ...c, y: v }; setCmyk(n); putRgb(fromCmyk(n), true); }, '%')}
            {field('R', rgb.r, 255, v => putRgb({ ...rgb, r: v }))}{field('K', c.k, 100, v => { const n = { ...c, k: v }; setCmyk(n); putRgb(fromCmyk(n), true); }, '%')}
            {field('G', rgb.g, 255, v => putRgb({ ...rgb, g: v }))}<span />
            {field('B ', rgb.b, 255, v => putRgb({ ...rgb, b: v }))}
          </div>
          <label class="hex"># <input type="text" autofocus maxLength={7} value={hex ?? toHex(rgb)} onFocus={e => e.currentTarget.select()} onInput={e => { setHex(e.currentTarget.value); const v = fromHex(e.currentTarget.value); if (v) putRgb(v); }} onBlur={() => setHex(null)} /></label>
        </div>
      </div>
    </Dialog>
  );
}
providePicker(async (initial, title = 'Color Picker', onChange) => {
  const c = await openDialog<RGB>(p => <Picker {...p} initial={initial} title={title} onChange={onChange} />);
  if (c) remember(c);
  return c;
});

// ---- Color panel ---------------------------------------------------------------------------------

/** Which of the two colours the panel edits. */
const editing = signal<'fg' | 'bg'>('fg');
const mode = persisted<'hsb' | 'rgb'>('colorMode', 'hsb');
export function ColorPanel() {
  const target = editing.value === 'fg' ? fg : bg, c = target.value, hsbRef = useRef<HSB>(rgbToHsb(c)), v = (hsbRef.current = keepHue(c, hsbRef.current));
  const putHsb = (n: HSB) => { hsbRef.current = n; target.value = hsbToRgb(n.h, n.s, n.b); };
  const g = (...cs: RGB[]) => `linear-gradient(to right,${cs.map(x => css(x)).join()})`;
  const rows: [string, number, number, string, (n: number) => void][] = mode.value === 'hsb' ? [
    ['H', v.h, 360, g(...[0, 60, 120, 180, 240, 300, 360].map(h => hsbToRgb(h, 1, 1))), h => putHsb({ ...v, h: Math.min(h, 359.99) })],
    ['S', v.s * 100, 100, g(hsbToRgb(v.h, 0, v.b), hsbToRgb(v.h, 1, v.b)), s => putHsb({ ...v, s: s / 100 })],
    ['B', v.b * 100, 100, g(hsbToRgb(v.h, v.s, 0), hsbToRgb(v.h, v.s, 1)), b => putHsb({ ...v, b: b / 100 })],
  ] : (['r', 'g', 'b'] as const).map(k => [k.toUpperCase(), c[k], 255, g({ ...c, [k]: 0 }, { ...c, [k]: 255 }), (n: number) => { target.value = { ...c, [k]: Math.round(n) }; }]);
  const chip = (k: 'fg' | 'bg', sig: typeof fg, name: string) => (
    <button type="button" class={`chip ${k}${editing.value === k ? ' edit' : ''}`} style={{ background: css(sig.value) }} title={`${name} (click again for the picker)`} aria-label={name}
      onClick={async () => { if (editing.peek() !== k) { editing.value = k; return; } const was = sig.peek(); sig.value = await pickColor(was, `Color Picker (${name})`) ?? was; }} />
  );
  return (
    <div class="color-panel">
      <div class="colors">{chip('bg', bg, 'Background Color')}{chip('fg', fg, 'Foreground Color')}</div>
      <div>{rows.map(([label, value, max, bar, fn]) => (
        <div class="c-row" key={label}><span class="k-label">{label}</span><input type="range" class="k-range tracked" aria-label={label} style={{ '--track': bar }} min={0} max={max} step={0.5} value={value} onInput={e => fn(+e.currentTarget.value)} /><Num value={Math.round(value)} min={0} max={max} width={48} onInput={fn} /></div>
      ))}</div>
      <div class="ramp" title="Click for the foreground colour, Alt+click for the background" {...ramp} />
      <div class="c-mode"><Sel value={mode.value} options={[['hsb', 'HSB Sliders'], ['rgb', 'RGB Sliders']]} onChange={m => { mode.value = m; }} />
        <label class="hex"># <input type="text" value={toHex(c)} maxLength={7} aria-label="Hex colour" onFocus={e => e.currentTarget.select()} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} onBlur={e => { const n = fromHex(e.currentTarget.value); if (n) target.value = n; else e.currentTarget.value = toHex(target.peek()); }} /></label></div>
    </div>
  );
}
const onRamp = (alt: boolean) => (x: number, y: number) => { const c = hsbToRgb(x * 359.9, y < 0.5 ? y * 2 : 1, y < 0.5 ? 1 : 2 - y * 2); (alt ? bg : editing.peek() === 'fg' ? fg : bg).value = c; };
const ramp = {
  onPointerDown: (e: PointerEvent) => { const el = e.currentTarget as HTMLElement; el.setPointerCapture(e.pointerId); at(e, el, onRamp(e.altKey)); },
  onPointerMove: (e: PointerEvent) => { if (e.buttons & 1) at(e, e.currentTarget as HTMLElement, onRamp(e.altKey)); },
};

// ---- Swatches ------------------------------------------------------------------------------------

const DEFAULTS = ['000000', '333333', '666666', '999999', 'cccccc', 'ffffff', 'ff0000', 'ff8000', 'ffff00', '80ff00', '00ff00', '00ff80', '00ffff', '0080ff', '0000ff', '8000ff', 'ff00ff', 'ff0080',
  'f7977a', 'f9ad81', 'fdc68a', 'fff79a', 'c4df9b', 'a2d39c', '82ca9d', '7bcdc8', '6ecff6', '7ea7d8', '8493ca', '8882be', 'a187be', 'bc8dbf', 'f49ac2', 'f6989d',
  '9e0b0f', 'a0410d', 'a36209', 'aba000', '598527', '1a7b30', '007236', '00746b', '0076a3', '004b80', '003471', '1b1464', '440e62', '630460', '9e005d', '9e0039', 'c69c6d', 'a67c52', '8c6239', '754c24', '603913'];
const swatches = persisted<string[]>('swatches', DEFAULTS), recent = persisted<string[]>('recentColors', []);
function remember(c: RGB): void { const h = toHex(c); recent.value = [h, ...recent.peek().filter(x => x !== h)].slice(0, 14); }
// Colours chosen any other way (eyedropper, sliders) count once they have stayed for a moment.
let settle = 0, first = true;
effect(() => { const c = fg.value; if (first) { first = false; return; } clearTimeout(settle); settle = setTimeout(() => remember(c), 1200) as unknown as number; });

export function SwatchesPanel() {
  const use = (h: string, e: MouseEvent) => { (e.altKey || e.ctrlKey ? bg : fg).value = fromHex(h)!; };
  const chip = (h: string, i: number, own: boolean) => (
    <button key={own ? i : h} type="button" style={{ background: `#${h}` }} title={`#${h}${own ? ' (Alt+click: background, right click: remove)' : ''}`} aria-label={`#${h}`} onClick={e => use(h, e)}
      onContextMenu={e => { e.preventDefault(); if (own) openMenu([{ label: 'Remove Swatch', run: () => { swatches.value = swatches.peek().filter((_, k) => k !== i); } }, null, { label: 'Restore Default Swatches', run: () => { swatches.value = DEFAULTS; } }], { x: e.clientX, y: e.clientY }); }} />
  );
  return (
    <div>
      {recent.value.length > 0 && <><div class="sw-title">Recent</div><div class="swatches">{recent.value.map((h, i) => chip(h, i, false))}</div></>}
      <div class="sw-title">Swatches<button type="button" class="mini-btn" title="Add the foreground colour" aria-label="Add the foreground colour" onClick={() => { swatches.value = [...swatches.peek(), toHex(fg.peek())]; }}><Icon svg={plus} size={14} /></button></div>
      <div class="swatches">{swatches.value.map((h, i) => chip(h, i, true))}</div>
    </div>
  );
}
