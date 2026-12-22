import { effect } from '@preact/signals';
import type { DocumentInfo, EaselApi, OpenInput } from '../../../public/embed';
import { dialogs } from '../../app/dialogs';
import { isAsking, judge, tellChange } from '../../app/gateway';
import type { Session } from '../../app/session';
import { activeId, busy, removeSession, session, sessions } from '../../app/state';
import { modal } from '../../app/tools';
import { job } from './client';
import { load, placeOne, show } from './open';
import { render, requestFor } from './output';
import { close, save } from './save';

/** Easel driven from outside: by the app around it, or by easel.config.js. The contract is public/embed.d.ts. */
interface Origin { id: string; meta: unknown }
const origins = new WeakMap<Session, Origin>();
export function idOf(s: Session): Origin { let o = origins.get(s); if (!o) origins.set(s, (o = { id: `easel-${s.id}`, meta: undefined })); return o; }

const describe = (s: Session): DocumentInfo => { const d = s.committed.value, { id, meta } = idOf(s); return { id, name: s.name.value, width: d.width, height: d.height, dirty: s.dirty.value, active: s.id === activeId.value, meta }; };
const list = (): DocumentInfo[] => sessions.value.map(describe);
function find(id?: string): Session {
  const s = id == null ? session.peek() : sessions.peek().find(x => idOf(x).id === id);
  if (!s) throw new Error(id == null ? 'No document is open.' : `No open document has the id "${id}".`);
  return s;
}
function fileOf({ data, name }: Pick<OpenInput, 'data' | 'name'>): File {
  if (typeof name !== 'string' || !name) throw new Error('A name with a file extension is needed, such as "photo.psd".');
  if (!(data instanceof Blob || data instanceof ArrayBuffer || ArrayBuffer.isView(data))) throw new Error('data has to be a Blob, a File, an ArrayBuffer or a typed array.');
  return new File([data as BlobPart], name, { type: data instanceof Blob ? data.type : '' });
}

/** Resolves when no job, dialog or unfinished crop is in the way; text and transforms in progress are applied. */
async function idle(): Promise<void> {
  for (;;) {
    await new Promise<void>(ok => { let done = false; const stop = effect(() => { if (busy.value || dialogs.value.length || (modal.value && !modal.value.autoCommit)) return; if (!done) { done = true; queueMicrotask(() => stop()); ok(); } }); });
    if (modal.peek()) await modal.peek()!.commit();
    if (!busy.peek() && !dialogs.peek().length && !modal.peek()) return;
  }
}
/** One call at a time, in the order they came. */
let last: Promise<unknown> = Promise.resolve();
function turn<T>(fn: () => Promise<T>): Promise<T> {
  // The save that is being asked about can't finish until the hook answers, so a call from inside one would never get its turn.
  if (isAsking()) return Promise.reject(new Error('Easel is waiting for one of your hooks to answer. Answer first, then call.'));
  const mine = last.then(idle).then(fn);
  last = mine.catch(() => {});
  return mine;
}
const must = <T>(v: T | undefined): T => { if (v === undefined) throw new Error('Easel was busy with something else.'); return v; };

export const api: EaselApi = {
  open: input => turn(async () => {
    const f = fileOf(input), twin = input.id != null && sessions.peek().find(x => idOf(x).id === input.id);
    if (twin) { activeId.value = twin.id; return describe(twin); }
    const s = must(await job(`Opening ${f.name}`, () => load(f, null)));
    if (input.id != null || input.meta !== undefined) origins.set(s, { id: input.id ?? idOf(s).id, meta: input.meta });
    await show(s);
    return describe(s);
  }),
  place: (input, id) => turn(async () => {
    const s = find(id);
    must((await placeOne(fileOf(input), s)) || undefined);
    return describe(s);
  }),
  read: ({ documentId, format = 'psd', quality } = {}) => turn(async () => {
    const s = find(documentId), d = s.committed.peek();
    return must(await job('Reading', async () => {
      const r = await judge(requestFor(s, d, { reason: 'read', format }));
      if (!r) throw new Error('A rule refused this.');
      return { name: r.name, format: r.format, data: (await render(d, r.format, r.quality ?? quality, r.name)).blob };
    }));
  }),
  save: id => turn(() => save(find(id))),
  close: (id, { force = false } = {}) => turn(async () => { const s = find(id); if (!force) return close(s); removeSession(s); return true; }),
  documents: async () => list(),
};

let told = '';
effect(() => {
  const docs = list(), key = JSON.stringify(docs.map(({ meta: _, ...d }) => d));
  if (key === told) return;
  told = key;
  queueMicrotask(() => tellChange(docs));
});
