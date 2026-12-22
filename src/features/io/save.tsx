import { judge, offer, takesSaves } from '../../app/gateway';
import { persisted, notify, removeSession } from '../../app/state';
import { openDialog, type DialogProps } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { docRect, type Doc } from '../../core/model';
import { lossesIn } from '../../core/psd/losses';
import { Btn, Dialog, Slider } from '../../ui/kit';
import { free, job } from './client';
import { canWrite, download, extOf, infoOf, pickSave, writeTo } from './files';
import { pressed, render, requestFor, type Made } from './output';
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

/**
 * Save, or Save As. The file goes past the rules first, then to an app that takes files, and only then to disk:
 * back over the opened file when it can still hold everything, else wherever the user picks.
 * Returns false when it was refused or cancelled, or nothing could be written.
 */
export async function save(s: Session, as = false): Promise<boolean> {
  if (!free('nothing was saved')) return false;
  const d = s.committed.peek(), about = infoOf(s), old = s.file, managed = takesSaves();
  if (!old && !managed) as = true;
  if (!as && !s.dirty.peek()) { notify('No changes to save.'); return true; }
  const own = extOf(old?.name ?? s.name.peek()), flat = FLAT[own], psd = own === 'psb' || Math.max(d.width, d.height) > 30000 ? 'psb' : 'psd';
  // Losses the last save already had were agreed to then.
  const before = s.saved.peek(), known = before && lossesIn(before), lost = [...about.lost, ...[...lossesIn(d)].filter(([k]) => !known?.has(k)).map(([, text]) => text)];
  const asked = requestFor(s, d, { reason: as ? 'saveAs' : 'save', format: !as && flat && plain(d, flat) ? flat : psd, lost }), r = await job('Checking', () => judge(asked));
  if (typeof r !== 'object') { if (r) notify(r, 'error'); return false; }
  // A rule can ask for a flat picture of a document with layers. That is a copy: it never replaces the original, and the layers stay unsaved.
  const copy = r.format !== 'psd' && r.format !== 'psb' && !plain(d, r.format);
  const same = (n: string) => (FLAT[extOf(n)] ?? extOf(n)) === r.format, over = !as && !copy && old && same(old.name) && r.name === asked.name ? old : null;
  if (lost.length && (over || (managed && !as))) {
    const a = await openDialog<'over' | 'as'>(p => <LostDialog {...p} name={over?.name ?? r.name} lost={lost} managed={managed && !over} />);
    if (!a) return false;
    if (a === 'as') return save(s, true);
  }
  if ((r.format === 'jpg' || r.format === 'webp') && (r.quality ?? about.quality) == null) {
    const q = managed ? lastQuality.peek() : await openDialog<number>(p => <QualityDialog {...p} name={r.name} />);
    if (q == null) return false;
    about.quality = q;
  }
  const label = `Saving ${over?.name ?? r.name}`;
  let made: Made | undefined;
  const make = async () => (made ??= await render(d, r.format, r.quality ?? about.quality, r.name, r.format === 'jpg' ? (await over?.getFile().catch(() => undefined)) ?? about.source : undefined));
  // Edits made while the file was on its way still count as unsaved.
  const kept = (text: string) => { if (copy) text = `${text.replace(/[^.!?]$/, '$&.')} It is a flat copy, so this document still counts as unsaved.`; else { s.saved.value = d; about.lost = []; } notify(text); };
  if (managed) {
    const told = await job(label, async () => offer(r, (await make()).blob));
    if (told == null) return false;
    if (told) { kept(told); return true; }
  }
  if (!(await pressed(r.name))) return false;
  if (over && !(await canWrite(over))) return false;
  const h = over ?? (await pickSave(r.name, r.format));
  if (!h) return false;
  if (r.format === 'psd' && h !== 'download' && extOf(h.name) === 'psb') { r.format = 'psb'; made = undefined; }
  const ok = await job(label, async () => {
    const { blob, thumb } = await make();
    if (h === 'download') download(blob, r.name); else { await writeTo(h, blob); void remember(h, thumb, d.width, d.height); }
    return true;
  });
  if (!ok) return false;
  if (!over && !copy) { s.name.value = h === 'download' ? r.name : h.name; if (h !== 'download') s.file = h; }
  kept(h === 'download' ? `Downloaded ${r.name}.` : `Saved ${h.name}.`);
  return true;
}

/** Returns false when the user decides to keep the document open. */
export async function close(s: Session): Promise<boolean> {
  if (s.dirty.peek()) {
    const a = await openDialog<'save' | 'drop'>(p => <CloseDialog {...p} name={s.name.peek()} />);
    if (!a || (a === 'save' && !(await save(s)))) return false;
    if (a === 'save' && s.dirty.peek()) { notify('Not everything in it is saved, so it stays open.'); return false; }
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
function LostDialog({ name, lost, managed, close }: DialogProps<'over' | 'as'> & { name: string; lost: string[]; /** Another app keeps the file, so there is no original on disk to spare. */ managed: boolean }) {
  return (
    <Dialog title="Save over the original?" width={480} okLabel={managed ? 'Save' : 'Save As...'} onOk={() => close(managed ? 'over' : 'as')} onCancel={() => close(null)} side={!managed && <Btn onClick={() => close('over')}>Overwrite</Btn>}>
      <p class="io-ask">"{name}" has things Easel can't write back. Saving over it removes:</p>
      <ul class="io-lost">{lost.map(l => <li key={l}>{l}</li>)}</ul>
      {!managed && <p class="io-ask">Save As keeps the original and makes a new file.</p>}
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
