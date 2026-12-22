import { persisted, notify, removeSession } from '../../app/state';
import { openDialog, type DialogProps } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { docRect, type Doc } from '../../core/model';
import { lossesIn } from '../../core/psd/losses';
import { Btn, Dialog, Slider } from '../../ui/kit';
import { ask, free, job, lean } from './client';
import { baseOf, canWrite, download, extOf, infoOf, isPsdName, pickSave, writeTo } from './files';
import { keepJpegMetadata } from './metadata';
import type { Format } from './protocol';
import { remember } from './recents';

const FLAT: Record<string, Format> = { jpg: 'jpg', jpeg: 'jpg', jfif: 'jpg', png: 'png', webp: 'webp' };

/** True when the document is just a picture, so its own format still holds everything. */
function plain(d: Doc, format: Format): boolean {
  const [l] = d.layers;
  if (d.layers.length !== 1 || l.kind !== 'raster' || l.mask || l.vectorMask || l.effects || l.clip || !l.visible || l.opacity < 1 || l.fill < 1 || l.blend !== 'normal') return false;
  if (d.guides.x.length || d.guides.y.length || d.path?.length) return false;
  if (format !== 'jpg') return true;
  const px = l.image.read(docRect(d));
  for (let i = 3; i < px.length; i += 4) if (px[i] !== 255) return false;
  return true;
}

/** Returns false when the user cancelled or nothing could be written. */
export async function save(s: Session): Promise<boolean> {
  if (!free('nothing was saved')) return false;
  const h = s.file, d = s.committed.peek();
  if (!h) return saveAs(s);
  if (!s.dirty.peek()) { notify('No changes to save.'); return true; }
  const format = FLAT[extOf(h.name)];
  if (!isPsdName(h.name) && !(format && plain(d, format))) return saveAs(s);
  // Losses the last save already had were agreed to then.
  const about = infoOf(s), before = s.saved.peek(), old = before && lossesIn(before), lost = [...about.lost, ...[...lossesIn(d)].filter(([k]) => !old?.has(k)).map(([, text]) => text)];
  if (lost.length) {
    const a = await openDialog<'over' | 'as'>(p => <LostDialog {...p} name={h.name} lost={lost} />);
    if (!a) return false;
    if (a === 'as') return saveAs(s);
  }
  if (format && format !== 'png' && about.quality == null) {
    const q = await openDialog<number>(p => <QualityDialog {...p} name={h.name} />);
    if (q == null) return false;
    about.quality = q;
  }
  if (!(await canWrite(h))) return false;
  const ok = await job(`Saving ${h.name}`, () => (format ? writePicture(s, d, h, format) : writePsd(s, d, h)));
  if (ok) about.lost = [];
  return !!ok;
}

export async function saveAs(s: Session): Promise<boolean> {
  if (!free('nothing was saved')) return false;
  const d = s.committed.peek(), big = Math.max(d.width, d.height) > 30000, ext = big ? 'psb' : 'psd', name = `${baseOf(s.name.peek())}.${ext}`;
  const h = await pickSave(name, big ? 'Large PSD document' : 'PSD document', 'image/vnd.adobe.photoshop', big ? ['psb'] : ['psd', 'psb']);
  if (!h) return false;
  const ok = await job(`Saving ${name}`, () => writePsd(s, d, h, name));
  if (!ok) return false;
  s.name.value = h === 'download' ? name : h.name;
  if (h !== 'download') s.file = h;
  infoOf(s).lost = [];
  return true;
}

async function writePsd(s: Session, d: Doc, h: FileSystemFileHandle | 'download', name = s.name.peek()): Promise<true> {
  const { bytes, thumb } = await ask('savePsd', { doc: lean(d), psb: extOf(h === 'download' ? name : h.name) === 'psb', name });
  if (h === 'download') download(bytes, name);
  else { await writeTo(h, bytes); void remember(h, thumb, d.width, d.height); }
  // Edits made while the file was being written still count as unsaved.
  s.saved.value = d;
  notify(h === 'download' ? `Downloaded ${name}` : `Saved ${h.name}`);
  return true;
}
async function writePicture(s: Session, d: Doc, h: FileSystemFileHandle, format: Format): Promise<true> {
  await ask('flatten', { doc: lean(d) });
  let { blob } = await ask('encode', { format, quality: infoOf(s).quality ?? 90, width: d.width, height: d.height, matte: null, ppi: d.ppi });
  await ask('release', {});
  if (format === 'jpg') blob = await keepJpegMetadata(blob, new Uint8Array(await (await h.getFile()).arrayBuffer()), d.ppi);
  await writeTo(h, blob);
  void remember(h, null, d.width, d.height);
  s.saved.value = d;
  notify(`Saved ${h.name}`);
  return true;
}

/** Returns false when the user decides to keep the document open. */
export async function close(s: Session): Promise<boolean> {
  if (s.dirty.peek()) {
    const a = await openDialog<'save' | 'drop'>(p => <CloseDialog {...p} name={s.name.peek()} />);
    if (!a || (a === 'save' && !(await save(s)))) return false;
    if (a === 'save' && s.dirty.peek()) { notify('Edited while saving, so it stays open. Save again to keep the last edits.'); return false; }
  }
  removeSession(s);
  return true;
}
export function revert(s: Session): void {
  const d = s.saved.peek();
  if (d) s.commit('Revert', d);
}

function CloseDialog({ name, close }: DialogProps<'save' | 'drop'> & { name: string }) {
  return (
    <Dialog title="Easel" width={440} okLabel="Save" onOk={() => close('save')} onCancel={() => close(null)} side={<Btn onClick={() => close('drop')}>Don't save</Btn>}>
      <p class="io-ask">Save changes to "{name}" before closing?</p>
    </Dialog>
  );
}
function LostDialog({ name, lost, close }: DialogProps<'over' | 'as'> & { name: string; lost: string[] }) {
  return (
    <Dialog title="Save over the original?" width={480} okLabel="Save As..." onOk={() => close('as')} onCancel={() => close(null)} side={<Btn onClick={() => close('over')}>Overwrite</Btn>}>
      <p class="io-ask">"{name}" has things Easel can't write back. Saving over it removes:</p>
      <ul class="io-lost">{lost.map(l => <li key={l}>{l}</li>)}</ul>
      <p class="io-ask">Save As keeps the original and makes a new file.</p>
    </Dialog>
  );
}
const lastQuality = persisted('jpgQuality', 90);
function QualityDialog({ name, close }: DialogProps<number> & { name: string }) {
  const q = lastQuality.value;
  return (
    <Dialog title={`${/\.webp$/i.test(name) ? 'WebP' : 'JPEG'} Options`} width={360} onOk={() => close(q)} onCancel={() => close(null)}>
      <Slider label="Quality" min={1} max={100} value={q} onInput={v => { lastQuality.value = v; }} />
      <p class="io-note">Higher looks better and makes a bigger file.</p>
    </Dialog>
  );
}
