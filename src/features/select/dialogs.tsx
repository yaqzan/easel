import pipette from 'lucide-static/icons/pipette.svg?raw';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { canvasPick, openDialog, type DialogProps } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { fg } from '../../app/state';
import type { RGB } from '../../core/model';
import { averageColor, rangeValue, readSource } from '../../core/selection';
import type { Pixels } from '../../core/tiles';
import { Btn, Check, Dialog, Num, Row, Sel, Slider } from '../../ui/kit';
import { visibleSource } from './sample';

/** Amounts used last time, per dialog. */
const remembered: Record<string, number> = {};
let atBounds = false;
export interface Amount { value: number; atBounds: boolean }
/** One-number dialog: "Expand Selection / Expand By: 10 pixels". */
export function askAmount(title: string, label: string, initial: number, o: { min?: number; max: number; step?: number; bounds?: boolean }): Promise<Amount | null> {
  return openDialog<Amount>(({ close }: DialogProps<Amount>) => {
    const [v, setV] = useState(remembered[title] ?? initial), [b, setB] = useState(atBounds);
    return (
      <Dialog title={title} onCancel={() => close(null)} onOk={() => { remembered[title] = v; if (o.bounds) atBounds = b; close({ value: v, atBounds: !!o.bounds && b }); }}>
        <Row><Num label={label} value={v} min={o.min ?? 1} max={o.max} step={o.step ?? 1} width={64} onInput={setV} /><span class="k-label">pixels</span></Row>
        {o.bounds && <Check checked={b} onChange={setB}>Apply effect at canvas bounds</Check>}
      </Dialog>
    );
  });
}

export interface Range { plus: RGB[]; minus: RGB[]; fuzziness: number; invert: boolean }
type Pick = 'new' | 'add' | 'subtract';
let fuzz = 40;
/** Color Range: click the canvas or the preview to sample; Shift adds a colour, Alt takes one away. */
export function askColorRange(s: Session): Promise<Range | null> {
  const d = s.committed.peek(), src = visibleSource(d), k = Math.max(d.width / 300, d.height / 220), w = Math.max(1, Math.round(d.width / k)), h = Math.max(1, Math.round(d.height / k));
  // Average of a few rows' worth of pixels per preview pixel: enough to read shapes, quick to build.
  const small = new Uint8ClampedArray(w * h * 4), n = Math.max(1, Math.min(3, Math.floor(k)));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = averageColor(readSource(src, { x: Math.floor((x + 0.5) * k - n / 2), y: Math.floor((y + 0.5) * k - n / 2), w: n, h: n }, d.width, d.height));
    small.set(c, (y * w + x) * 4);
  }
  return openDialog<Range>(({ close }: DialogProps<Range>) => <ColorRange {...{ d, src, k, w, h, small, close }} />);
}
function ColorRange({ d, src, k, w, h, small, close }: { d: { width: number; height: number }; src: Parameters<typeof readSource>[0]; k: number; w: number; h: number; small: Pixels; close(r: Range | null): void }) {
  const [r, setR] = useState<Range>({ plus: [fg.peek()], minus: [], fuzziness: fuzz, invert: false });
  const [pick, setPick] = useState<Pick>('new'), [show, setShow] = useState<'selection' | 'image'>('selection');
  const cv = useRef<HTMLCanvasElement>(null), mode = useRef(pick); mode.current = pick;
  const sample = (x: number, y: number, e: MouseEvent) => {
    cv.current?.closest<HTMLElement>('.k-dlg')?.focus(); // clicking the canvas took it, and Enter/Esc belong to the dialog
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= d.width || y >= d.height) return;
    const [red, g, b, a] = averageColor(readSource(src, { x, y, w: 1, h: 1 }, d.width, d.height)), c = { r: red, g, b }, how = e.shiftKey ? 'add' : e.altKey ? 'subtract' : mode.current;
    if (!a) return;
    setR(o => how === 'new' ? { ...o, plus: [c], minus: [] } : how === 'add' ? { ...o, plus: [...o.plus, c].slice(-64) } : { ...o, minus: [...o.minus, c].slice(-64) });
  };
  useEffect(() => { canvasPick.value = sample; return () => { canvasPick.value = null; }; }, []);
  const image = useMemo(() => {
    const o = new ImageData(w, h);
    if (show === 'image') { o.data.set(small); return o; }
    for (let i = 0; i < o.data.length; i += 4) {
      let v = rangeValue(small[i], small[i + 1], small[i + 2], r.plus, r.minus, r.fuzziness); if (r.invert) v = 1 - v;
      o.data[i] = o.data[i + 1] = o.data[i + 2] = 255 * v * small[i + 3] / 255; o.data[i + 3] = 255;
    }
    return o;
  }, [r, show]);
  useEffect(() => { cv.current!.getContext('2d')!.putImageData(image, 0, 0); }, [image]);
  const tip = (p: Pick, title: string, sign: string) => <Btn title={title} active={pick === p} icon={sign ? undefined : pipette} onClick={() => setPick(p)}>{sign && <><span class="k-icon" style={{ width: 14, height: 14 }} dangerouslySetInnerHTML={{ __html: pipette }} />{sign}</>}</Btn>;
  return (
    <Dialog modeless title="Color Range" onCancel={() => close(null)} onOk={() => { fuzz = r.fuzziness; close(r); }}
      side={<><Check checked={r.invert} onChange={invert => setR({ ...r, invert })}>Invert</Check><Row gap={3}>{tip('new', 'Sample a color', '')}{tip('add', 'Add to sample (Shift)', '+')}{tip('subtract', 'Subtract from sample (Alt)', '-')}</Row></>}>
      <Slider label="Fuzziness" value={r.fuzziness} min={0} max={200} onInput={fuzziness => setR({ ...r, fuzziness })} />
      <canvas ref={cv} width={w} height={h} style={{ display: 'block', margin: '8px auto', cursor: 'crosshair', background: '#000', touchAction: 'none' }}
        onPointerDown={e => { const b = e.currentTarget.getBoundingClientRect(); sample((e.clientX - b.left) * k, (e.clientY - b.top) * k, e); }} />
      <Row><Sel<'selection' | 'image'> label="Preview" value={show} options={[['selection', 'Selection'], ['image', 'Image']]} onChange={setShow} /></Row>
    </Dialog>
  );
}
