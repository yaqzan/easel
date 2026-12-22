import { openDialog, type DialogProps } from '../../app/dialogs';
import { Session } from '../../app/session';
import { persisted, sessions } from '../../app/state';
import { clamp } from '../../core/geom';
import { newDoc, type RGB } from '../../core/model';
import { Btn, Dialog, Group, Num, Row, Sel, Swatch } from '../../ui/kit';
import { useState } from 'preact/hooks';
import { show } from './open';
import './io.css';

type Unit = 'px' | 'in' | 'cm' | 'mm';
type Back = 'white' | 'black' | 'transparent' | 'custom';
interface Settings { w: number; h: number; unit: Unit; ppi: number; back: Back; color: RGB }
const PER_INCH = { in: 1, cm: 2.54, mm: 25.4 };
const toPx = (v: number, u: Unit, ppi: number) => (u === 'px' ? v : (v / PER_INCH[u]) * ppi);
const convert = (v: number, from: Unit, to: Unit, ppi: number) => (to === 'px' ? Math.round(toPx(v, from, ppi)) : +((from === 'px' ? v / ppi : v / PER_INCH[from]) * PER_INCH[to]).toFixed(3));
const MAX = 30000, MAX_AREA = 3e8;

type Preset = readonly [name: string, w: number, h: number, unit: Unit, ppi: number];
const PRESETS: Record<string, readonly Preset[]> = {
  Photo: [['Landscape, 6 x 4 in', 6, 4, 'in', 300], ['Landscape, 7 x 5 in', 7, 5, 'in', 300], ['Landscape, 10 x 8 in', 10, 8, 'in', 300], ['Square, 8 x 8 in', 8, 8, 'in', 300], ['12 megapixels', 4000, 3000, 'px', 300]],
  Print: [['Letter', 8.5, 11, 'in', 300], ['Legal', 8.5, 14, 'in', 300], ['Tabloid', 11, 17, 'in', 300], ['A3', 297, 420, 'mm', 300], ['A4', 210, 297, 'mm', 300], ['A5', 148, 210, 'mm', 300]],
  Web: [['Square post', 1080, 1080, 'px', 72], ['Portrait post', 1080, 1350, 'px', 72], ['Story', 1080, 1920, 'px', 72], ['Video thumbnail', 1280, 720, 'px', 72], ['Share image', 1200, 630, 'px', 72], ['Icon', 512, 512, 'px', 72]],
  Screen: [['Full HD', 1920, 1080, 'px', 72], ['QHD', 2560, 1440, 'px', 72], ['Ultrawide', 3440, 1440, 'px', 72], ['4K', 3840, 2160, 'px', 72], ['Phone', 1170, 2532, 'px', 72], ['Tablet', 2048, 2732, 'px', 72]],
};
const last = persisted<Settings>('newDoc', { w: 1920, h: 1080, unit: 'px', ppi: 72, back: 'white', color: { r: 128, g: 128, b: 128 } });

/** Size of the picture on the clipboard, or null. */
async function clipboardSize(): Promise<{ w: number; h: number } | null> {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(t => t.startsWith('image/'));
      if (type) { const b = await createImageBitmap(await item.getType(type)), size = { w: b.width, h: b.height }; b.close(); return size; }
    }
  } catch { /* not allowed, or nothing usable there */ }
  return null;
}

function NewDialog({ close, name: suggested }: DialogProps<Settings & { name: string }> & { name: string }) {
  const [s, set] = useState(last.value), [name, setName] = useState(suggested), [tab, setTab] = useState('Screen'), [note, setNote] = useState('');
  const w = Math.round(toPx(s.w, s.unit, s.ppi)), h = Math.round(toPx(s.h, s.unit, s.ppi));
  const tooBig = w > MAX || h > MAX || w * h > MAX_AREA, bad = !(w >= 1 && h >= 1) || tooBig;
  const patch = (p: Partial<Settings>) => set({ ...s, ...p });
  const size = (label: string, k: 'w' | 'h') => <Num label={label} width={74} value={s[k]} min={s.unit === 'px' ? 1 : 0.01} step={s.unit === 'px' ? 1 : 0.01} onInput={v => patch({ [k]: v })} />;
  const pasteSize = async () => { const c = await clipboardSize(); if (c) { patch({ ...c, unit: 'px', ppi: 72 }); setNote(''); } else setNote('There is no picture on the clipboard.'); };
  return (
    <Dialog title="New Document" width={690} okLabel="Create" okDisabled={bad} onOk={() => { last.value = s; close({ ...s, w, h, name }); }} onCancel={() => close(null)}>
      <div class="io-new">
        <div>
          <div class="io-tabs">{Object.keys(PRESETS).map(t => <Btn key={t} active={t === tab} onClick={() => setTab(t)}>{t}</Btn>)}<Btn title="Use the size of the picture on the clipboard" onClick={() => void pasteSize()}>Clipboard</Btn></div>
          <div class="io-presets">{PRESETS[tab].map(([n, pw, ph, unit, ppi]) => {
            const on = s.w === pw && s.h === ph && s.unit === unit && s.ppi === ppi;
            return <button type="button" key={n} class={on ? 'on' : ''} onClick={() => patch({ w: pw, h: ph, unit, ppi })}><i style={{ aspectRatio: `${pw}/${ph}`, [pw > ph ? 'width' : 'height']: 34 }} /><b>{n}</b><small>{pw} x {ph} {unit}</small></button>;
          })}</div>
          {note && <p class="io-note">{note}</p>}
        </div>
        <div class="io-fields">
          <label class="k-label">Name<input type="text" value={name} onInput={e => setName(e.currentTarget.value)} /></label>
          <Row>{size('W', 'w')}{size('H', 'h')}</Row>
          <Row>
            <Sel<Unit> value={s.unit} options={[['px', 'Pixels'], ['in', 'Inches'], ['cm', 'Centimeters'], ['mm', 'Millimeters']]} onChange={unit => patch({ unit, w: convert(s.w, s.unit, unit, s.ppi), h: convert(s.h, s.unit, unit, s.ppi) })} />
            <Btn title="Swap width and height" onClick={() => patch({ w: s.h, h: s.w })}>Swap</Btn>
          </Row>
          <Row><Num label="Resolution" width={56} value={s.ppi} min={1} max={9999} onInput={v => patch({ ppi: clamp(v, 1, 9999) })} /><span class="k-label">pixels/inch</span></Row>
          <Group title="Background">
            <Row><Sel<Back> value={s.back} options={[['white', 'White'], ['black', 'Black'], ['transparent', 'Transparent'], ['custom', 'Custom']]} onChange={back => patch({ back })} />
              {s.back === 'custom' && <Swatch color={s.color} title="Background color" onInput={color => patch({ color })} />}</Row>
          </Group>
          <p class={`io-note${tooBig ? ' bad' : ''}`}>{tooBig ? 'That is too large. The limit is 30000 px a side and 300 megapixels.' : `${w} x ${h} px`}</p>
        </div>
      </div>
    </Dialog>
  );
}

/** Ask for a size and open an empty document. */
export async function newDocument(): Promise<void> {
  let n = 1;
  while (sessions.peek().some(s => s.name.peek() === `Untitled-${n}`)) n++;
  const r = await openDialog<Settings & { name: string }>(p => <NewDialog {...p} name={`Untitled-${n}`} />);
  if (!r) return;
  const back = { white: { r: 255, g: 255, b: 255 }, black: { r: 0, g: 0, b: 0 }, transparent: null, custom: r.color }[r.back];
  await show(new Session(r.name.trim() || `Untitled-${n}`, newDoc(r.w, r.h, back, r.ppi), 'New'));
}
