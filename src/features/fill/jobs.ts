import { signal } from '@preact/signals';
import { dialogs } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { busy, notify, persisted, session, sessions } from '../../app/state';
import { modal, ready } from '../../app/tools';
import { TileImage } from '../../core/tiles';
import { dragging } from '../../ui/Stage';
import { ask, lean } from '../io/client';
import { pickFiles } from '../io/files';
import { readFlat } from '../io/open';
import type { Job, NewJob, Status } from './contract';
import { planFill } from './crop';
import { withFill } from './pixels';
import { short, title, unfinished } from './words';

/** Fills live on the server. This page hands them over, watches them, and collects what it wants. */
export const jobs = signal<readonly Job[]>([]);
export const status = signal<Status | null>(null);
export const away = signal(false);
export const AWAY = "The fill server isn't answering.";
/** Unix seconds at the last look, for elapsed and remaining time. */
export const now = signal(Date.now() / 1000);
/** Fills that went into a document. */
export const added = persisted<readonly string[]>('fillsAdded', []);

class NoAnswer extends Error {}
async function call<T>(path: string, method = 'GET', body?: unknown, signal: AbortSignal = AbortSignal.timeout(60_000)): Promise<T> {
  let r: Response, v: T & { error?: string };
  try {
    r = await fetch(`gen/${path}`, { method, signal, cache: 'no-store', ...(method !== 'GET' && { headers: { 'X-Easel': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }) });
    v = await r.json();
  } catch (e) { throw new NoAnswer(AWAY, { cause: e }); }
  if (!r.ok) throw new Error(v.error || AWAY);
  return v;
}
/** Anything that starts from a click: what went wrong is said, not thrown. */
const tell = (e: unknown): void => { console.error(e); notify((e as Error).message, 'error'); };

export async function loadStatus(): Promise<void> {
  try { status.value = await call<Status>('status'); away.value = false; } catch (e) { console.warn(e); away.value = true; }
}

// ---- following -----------------------------------------------------------------------------------

let timer = 0, looking: AbortController | null = null;
/** Ask how things are, and keep asking while anything is unfinished or the server is away. */
export async function look(): Promise<void> {
  clearTimeout(timer);
  // An answer from before a change must not undo it.
  looking?.abort();
  const mine = looking = new AbortController();
  try {
    const r = await call<{ jobs: Job[] }>('jobs', 'GET', undefined, AbortSignal.any([mine.signal, AbortSignal.timeout(15_000)]));
    if (looking !== mine) return;
    away.value = false;
    take(r.jobs);
  } catch (e) {
    if (looking !== mine) return;
    if (!away.peek()) console.warn(e);
    away.value = true;
  }
  if (away.peek() || jobs.peek().some(unfinished)) timer = window.setTimeout(look, away.peek() || document.hidden ? 20_000 : 2_000);
}
export function follow(): void {
  addEventListener('focus', () => void look());
  // Another tab of Easel added one.
  addEventListener('storage', e => { if (e.key === 'easel.fillsAdded' && e.newValue) added.value = JSON.parse(e.newValue) as string[]; });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void look(); });
  void look();
}
function take(list: readonly Job[]): void {
  const before = new Map(jobs.peek().map(j => [j.id, j]));
  jobs.value = list;
  now.value = Date.now() / 1000;
  if (added.peek().some(id => !list.some(j => j.id === id))) added.value = added.peek().filter(id => list.some(j => j.id === id));
  for (const j of list) {
    const was = before.get(j.id);
    if (!was || !unfinished(was)) continue;
    if (j.state === 'done') notify(`Fill ready: ${short(title(j))}`);
    if (j.state === 'failed') notify(`The fill didn't work. ${j.error ?? ''}`, 'error');
  }
}
/** Show what a change came back with at once, then look again. */
function changed(j: Job): void {
  const list = jobs.peek();
  take(list.some(x => x.id === j.id) ? list.map(x => (x.id === j.id ? j : x)) : [j, ...list]);
  void look();
}

// ---- changing ------------------------------------------------------------------------------------

/** Which open document a fill came from, so that a rename (Save As) doesn't lose track of it. */
export const origin = new Map<string, Session['id']>();
/** A photo to go by. `png` is base64, the way NewJob takes it. */
export interface Reference { name: string; png: string }
/** Its longest side. As a square it stays under what the model can take; bigger ones spill out of the card's memory. */
const REFERENCE_SIDE = 1024;
/** Let the person pick one. Null when they don't, or when it can't be read, and then says why. */
export async function pickReference(): Promise<Reference | null> {
  try {
    const [p] = await pickFiles(false);
    if (!p) return null;
    const { image, width, height } = await readFlat(p.file, { w: REFERENCE_SIDE, h: REFERENCE_SIDE });
    return { name: p.file.name, png: await ask('fillReference', { pixels: image.read({ x: 0, y: 0, w: width, h: height }), width, height }) };
  } catch (e) { tell(e); return null; }
}
/** Send the selected area of a document as it is now. False, and says why, when that failed. */
export async function send(s: Session, prompt: string, model: string, limits: Status, reference: Reference | null): Promise<boolean> {
  const d = s.committed.peek(), sel = d.selection?.bounds();
  if (!sel) return false;
  try {
    const plan = planFill(d, sel, !!prompt && !reference, limits), { rect } = plan;
    const selection = d.selection!.read(rect), whole = selection.every(v => v === 255), parts = await ask('fillParts', { doc: lean(d), plan, selection });
    const id = crypto.randomUUID(), path = `jobs/${id}`, job: NewJob = { prompt, model, ...parts, ...(reference && { reference: reference.png }), whole, rect, document: { name: s.name.peek(), width: d.width, height: d.height } };
    origin.set(id, s.id);
    // The id is ours, so a second try after a dropped answer can't start the job twice.
    changed(await call<Job>(path, 'PUT', job).catch(async e => { if (!(e instanceof NoAnswer)) throw e; await new Promise(r => setTimeout(r, 1000)); return call<Job>(path, 'PUT', job); }));
    return true;
  } catch (e) { tell(e); return false; }
}
export const cancel = (j: Job): Promise<void> => call<Job>(`jobs/${j.id}/cancel`, 'POST').then(changed, tell);
export const again = (j: Job, model = j.model): Promise<void> => {
  const id = crypto.randomUUID(), from = origin.get(j.id);
  if (from != null) origin.set(id, from);
  return call<Job>(`jobs/${j.id}/again`, 'POST', { id, model }).then(changed, tell);
};
export const remove = (j: Job): Promise<void> => call(`jobs/${j.id}`, 'DELETE').then(() => { take(jobs.peek().filter(x => x.id !== j.id)); void look(); }, tell);

// ---- collecting ----------------------------------------------------------------------------------

export const fileOf = (j: Job, file: 'result' | 'paste' | 'picture'): string => `gen/jobs/${j.id}/${file}.png`;
async function picture(j: Job, file: 'result' | 'paste' | 'picture'): Promise<Blob> {
  const r = await fetch(fileOf(j, file), { signal: AbortSignal.timeout(60_000) }).catch(() => null);
  if (!r?.ok) throw new Error(r ? 'The pictures of this fill are gone.' : AWAY);
  return r.blob();
}
/** Half a brush stroke, an open dialog or a transform would lose the layer again when it ends, so let it end first. */
async function settled(s: Session): Promise<void> {
  while (s.previewing || dragging() || modal.peek() || dialogs.peek().length || busy.peek()) await new Promise(r => setTimeout(r, 100));
}
export const adding = signal<string | null>(null);
/** Put a finished fill into the document on screen, where it was selected. */
export async function add(j: Job): Promise<void> {
  const s = session.peek();
  if (!s) { notify('Open a picture first, then add the fill to it.'); return; }
  if (adding.peek() || !ready()) return;
  adding.value = j.id;
  try {
    const [result, paste, sent] = await Promise.all([picture(j, 'result'), picture(j, 'paste'), picture(j, 'picture')]);
    const { image, mask } = await ask('fillLayer', { picture: sent, result, paste, rect: j.rect });
    for (const i of [image, mask]) Object.setPrototypeOf(i, TileImage.prototype);
    await settled(s);
    if (!sessions.peek().includes(s)) return;
    const d = s.committed.peek(), was = j.document;
    s.editMask.value = false;
    s.commit('Fill with a Prompt', withFill(d, j.prompt || j.reference ? short(title(j)) : 'Removed', image, mask));
    added.value = [...added.peek().filter(id => id !== j.id), j.id];
    if (d.width !== was.width || d.height !== was.height) notify(`This fill was made for a picture of ${was.width} x ${was.height} px, and this one is ${d.width} x ${d.height} px. It was added at its old position.`);
  } catch (e) { tell(e); } finally { adding.value = null; }
}
