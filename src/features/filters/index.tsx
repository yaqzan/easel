// Registers every filter command. The table in core/filters decides which ones have a dialog.
import { signal } from '@preact/signals';
import { implement } from '../../app/commands';
import { openDialog } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { notify, persisted, withBusy } from '../../app/state';
import { defaults, FILTERS, type FilterId, type Values } from '../../core/filters';
import { isEmpty } from '../../core/geom';
import { FilterRun } from './engine';
import { filterDialog } from './FilterDialog';

/** Last-used settings by filter. */
const saved = persisted<Partial<Record<FilterId, Values>>>('filterSettings', {});
const last = signal<{ id: FilterId; p: Values } | null>(null);
const settings = (id: FilterId): Values => ({ ...defaults(FILTERS[id]), ...saved.peek()[id] });

function begin(s: Session, id: FilterId): FilterRun | null {
  const run = FilterRun.start(s, id);
  if (typeof run === 'string') { notify(run); return null; }
  return run;
}
async function apply(s: Session, id: FilterId, p: Values): Promise<void> {
  const run = begin(s, id);
  if (!run) return;
  if (isEmpty(run.region(p))) { notify('The selected area has nothing for this filter to work on.'); return; }
  last.value = { id, p };
  try { await withBusy(FILTERS[id].label, () => { run.set(p); return run.finish(); }); }
  catch (e) { run.cancel(); throw e; }
}
async function ask(s: Session, id: FilterId): Promise<void> {
  const run = begin(s, id);
  if (!run) return;
  if (isEmpty(run.region(settings(id)))) { notify('The selected area has nothing for this filter to work on.'); return; }
  const p = await openDialog(filterDialog(run, settings(id)));
  if (!p) return;
  saved.value = { ...saved.peek(), [id]: p };
  last.value = { id, p };
}
for (const [key, def] of Object.entries(FILTERS)) {
  const id = key as FilterId;
  implement(id, s => (def.params.length ? ask(s, id) : apply(s, id, {})));
}
implement('filter.last', { run: s => (last.value ? apply(s, last.value.id, last.value.p) : undefined), enabled: () => last.value !== null });
