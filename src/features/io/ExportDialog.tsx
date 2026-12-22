import { useEffect, useRef, useState } from 'preact/hooks';
import { notify, persisted } from '../../app/state';
import { openDialog, type DialogProps } from '../../app/dialogs';
import type { Session } from '../../app/session';
import type { RGB } from '../../core/model';
import { Check, Dialog, Group, Num, Row, Sel, Slider, Swatch } from '../../ui/kit';
import { ask, free, job, lean } from './client';
import { baseOf, download, pickSave, writeTo } from './files';
import type { EncodeOptions, Encoded, Format } from './protocol';
import './io.css';

const KIND: Record<Format, [label: string, mime: string]> = { png: ['PNG', 'image/png'], jpg: ['JPG', 'image/jpeg'], webp: ['WebP', 'image/webp'], avif: ['AVIF', 'image/avif'] };
interface Prefs { format: Format; quality: number; transparent: boolean; matte: RGB }
const prefs = persisted<Prefs>('export', { format: 'png', quality: 90, transparent: true, matte: { r: 255, g: 255, b: 255 } });
const bytes = (n: number) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);
const MAX_SIDE = 16384;

/** Let the user choose where, then write. The picker comes first: it needs the click that is happening now. */
async function deliver(name: string, format: Format, make: () => Promise<Encoded>): Promise<boolean> {
  if (!free()) return false;
  const [label, mime] = KIND[format], h = await pickSave(`${name}.${format}`, label, mime, format === 'jpg' ? ['jpg', 'jpeg'] : [format]);
  if (!h) return false;
  const done = await job(`Exporting ${label}`, async () => { const { blob } = await make(); if (h === 'download') download(blob, `${name}.${format}`); else await writeTo(h, blob); return true; });
  if (done) notify(`Exported ${h === 'download' ? `${name}.${format}` : h.name}`);
  return !!done;
}
export async function quickExport(s: Session): Promise<void> {
  const doc = lean(s.committed.peek());
  await deliver(baseOf(s.name.peek()), 'png', async () => { await ask('flatten', { doc }); const r = await ask('encode', { format: 'png', quality: 100, width: doc.width, height: doc.height, matte: null, ppi: doc.ppi }); await ask('release', {}); return r; });
}
export async function exportAs(s: Session): Promise<void> {
  const doc = lean(s.committed.peek());
  const ready = await job('Preparing export', async () => { await ask('flatten', { doc }); return { avif: await ask('canEncode', { format: 'avif' }) }; });
  if (!ready) return;
  try { await openDialog<true>(p => <ExportDialog {...p} name={baseOf(s.name.peek())} width={doc.width} height={doc.height} ppi={doc.ppi} avif={ready.avif} />); }
  finally { void ask('release', {}); }
}

function ExportDialog({ close, name, width, height, ppi, avif }: DialogProps<true> & { name: string; width: number; height: number; ppi: number; avif: boolean }) {
  const p = prefs.value, format = p.format === 'avif' && !avif ? 'png' : p.format, top = MAX_SIDE / Math.max(width, height);
  const [scale, setScale] = useState(Math.min(1, top)), [out, setOut] = useState<(Encoded & { url: string; key: string }) | null>(null), [error, setError] = useState(''), [full, setFull] = useState(false);
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const o: EncodeOptions = { format, quality: p.quality, width: w, height: h, matte: format !== 'jpg' && p.transparent ? null : p.matte, ppi: Math.round(ppi * scale * 100) / 100 };
  const key = JSON.stringify(o), wanted = useRef(key), url = useRef('');
  wanted.current = key;
  const patch = (x: Partial<Prefs>) => { prefs.value = { ...p, ...x }; };
  const resize = (k: number) => { if (k > 0) setScale(Math.min(k, top)); };

  useEffect(() => {
    // Wait for the slider to rest, and drop results that settings have moved past.
    const t = setTimeout(() => {
      if (wanted.current !== key) return;
      ask('encode', o).then(r => {
        if (wanted.current !== key) return;
        URL.revokeObjectURL(url.current); url.current = URL.createObjectURL(r.blob);
        setError(''); setOut({ ...r, url: url.current, key });
      }, (e: Error) => { if (wanted.current === key) setError(e.message); });
    }, 160);
    return () => clearTimeout(t);
  }, [key]);
  useEffect(() => () => { wanted.current = ''; URL.revokeObjectURL(url.current); }, []);

  const current = out?.key === key ? out : null;
  const go = async () => { if (await deliver(name, format, async () => current ?? ask('encode', o))) close(true); };
  return (
    <Dialog title="Export As" width={900} okLabel="Export..." onOk={() => void go().catch(e => { console.error(e); setError((e as Error).message); })} onCancel={() => close(null)}>
      <div class="io-export">
        <div class={`io-preview${full ? ' full' : ''}`} title={full ? 'Click to fit' : 'Click for full size'} onClick={() => setFull(!full)}>{out && <img src={out.url} alt="Preview of the exported picture" draggable={false} />}</div>
        <div class="io-fields">
          <Row><Sel<Format> label="Format" value={format} options={(['png', 'jpg', 'webp', ...(avif ? ['avif'] : [])] as Format[]).map(f => [f, KIND[f][0]])} onChange={f => patch({ format: f })} /></Row>
          {format !== 'png' && <Slider label="Quality" min={1} max={100} value={p.quality} onInput={quality => patch({ quality })} />}
          {format !== 'jpg' && <Row><Check checked={p.transparent} onChange={transparent => patch({ transparent })}>Transparency</Check></Row>}
          {(format === 'jpg' || !p.transparent) && <Row><span class="k-label">Matte</span><Swatch color={p.matte} title="Color behind see-through areas" onInput={matte => patch({ matte })} /></Row>}
          <Group title="Image size">
            <Row><Num label="Scale" unit="%" width={60} value={scale * 100} min={0.1} step={0.1} onInput={v => resize(v / 100)} /></Row>
            <Row><Num label="W" unit=" px" width={74} value={w} min={1} onInput={v => resize(v / width)} /><Num label="H" unit=" px" width={74} value={h} min={1} onInput={v => resize(v / height)} /></Row>
          </Group>
          <p class="io-size">{error ? <span class="bad">{error}</span> : current ? <><b>{bytes(current.blob.size)}</b> {current.width} x {current.height} px</> : 'Working out the size...'}</p>
          {top < 1 && <p class="io-note">Exports are limited to {MAX_SIDE} px a side.</p>}
        </div>
      </div>
    </Dialog>
  );
}
