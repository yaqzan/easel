import { implement } from '../../app/commands';
import { dialogs } from '../../app/dialogs';
import { notify, session, sessions } from '../../app/state';
import { modal } from '../../app/tools';
import { exportAs, quickExport } from './ExportDialog';
import { pickFiles } from './files';
import { newDocument } from './NewDialog';
import { openFiles, placeFiles } from './open';
import { close, revert, save } from './save';

export { newDocument, openFiles, placeFiles };
export { api } from './api';

implement('file.new', newDocument);
implement('file.open', async () => { const p = await pickFiles(true); await openFiles(p.map(x => x.file), p.map(x => x.handle)); });
implement('file.place', async s => { const p = await pickFiles(true); await placeFiles(p.map(x => x.file), s); });
implement('file.save', async s => { await save(s); });
implement('file.saveAs', async s => { await save(s, true); });
implement('file.export', exportAs);
implement('file.quickExport', quickExport);
implement('file.revert', { run: revert, enabled: s => !!s.saved.value && s.dirty.value });
implement('file.close', async s => { await close(s); });

/** Files dropped on the picture become layers; anywhere else they open as documents. */
const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
addEventListener('dragover', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer!.dropEffect = dialogs.peek().length ? 'none' : 'copy';
});
addEventListener('drop', async e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  if (dialogs.peek().length) return;
  const onPicture = !!session.peek() && !!(e.target as Element).closest?.('.stage');
  // Both lists have to be asked for before the first await; the browser empties them after the event.
  const items = [...e.dataTransfer!.items].filter(i => i.kind === 'file'), files = items.map(i => i.getAsFile());
  const handles = await Promise.all(items.map(i => i.getAsFileSystemHandle?.().catch(() => null) ?? null));
  const good = files.flatMap((file, i) => (file && handles[i]?.kind !== 'directory' ? [{ file, handle: handles[i] as FileSystemFileHandle | null }] : []));
  if (!good.length) { notify('Drop files, not folders.'); return; }
  if (onPicture && modal.peek()) { if (!modal.peek()!.autoCommit) { notify(`Finish or cancel ${modal.peek()!.name} first.`); return; } await modal.peek()!.commit(); }
  await (onPicture ? placeFiles(good.map(g => g.file)) : openFiles(good.map(g => g.file), good.map(g => g.handle)));
});

// Text being typed, a transform or a crop box isn't in the document yet, but it is work too.
addEventListener('beforeunload', e => { if (modal.peek() || sessions.peek().some(s => s.dirty.peek())) e.preventDefault(); });

/** Files double-clicked in the system's file manager, once Easel is installed. */
declare global { interface Window { launchQueue?: { setConsumer(fn: (p: { files: readonly FileSystemFileHandle[] }) => void): void } } }
window.launchQueue?.setConsumer(async ({ files }) => {
  if (files.length) await openFiles(await Promise.all(files.map(h => h.getFile())), files);
});
