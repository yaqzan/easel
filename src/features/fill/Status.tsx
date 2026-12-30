import { useEffect, useRef, useState } from 'preact/hooks';
import { dialogs } from '../../app/dialogs';
import { openMenu } from '../../ui/Menu';
import { Btn } from '../../ui/kit';
import type { Job } from './contract';
import { add, added, adding, again, AWAY, away, cancel, fileOf, jobs, loadStatus, now, remove, status } from './jobs';
import { brief, detail, short, title, unfinished, usual } from './words';

const waits = (j: Job): boolean => j.state === 'done' && !added.value.includes(j.id);
/** What the status bar says about all fills together. */
function summary(list: readonly Job[]): string {
  const going = list.filter(unfinished), fresh = list.filter(waits).length;
  if (going.length) {
    const first = going.find(j => j.state === 'working') ?? going.at(-1)!;
    return `Fill: ${away.value ? 'the server is not answering' : brief(first, now.value)}${going.length > 1 ? ` (+${going.length - 1})` : ''}`;
  }
  if (fresh) return fresh > 1 ? `${fresh} fills ready` : 'Fill ready';
  if (list[0].state === 'failed') return 'Fill failed';
  return list.length > 1 ? `${list.length} fills` : '1 fill';
}

/** The button in the status bar and the list it opens. */
export function Status() {
  const list = jobs.value, [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), any = list.length > 0;
  useEffect(() => { if (!any) setOpen(false); }, [any]);
  useEffect(() => {
    if (!open) return;
    void loadStatus();
    const away = (e: PointerEvent) => { const t = e.target as Element; if (!box.current?.contains(t) && !t.closest('.menu,.menu-back')) setOpen(false); };
    // Before everything else, or Esc would also end what is going on underneath. A menu opened from here closes first.
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.menu')) { e.preventDefault(); e.stopImmediatePropagation(); setOpen(false); } };
    addEventListener('pointerdown', away, true); addEventListener('keydown', esc, true);
    return () => { removeEventListener('pointerdown', away, true); removeEventListener('keydown', esc, true); };
  }, [open]);
  if (!any) return null;
  return (
    <div class="fill-status" ref={box} inert={dialogs.value.length > 0}>
      <button type="button" class={list.some(waits) ? 'fresh' : ''} aria-expanded={open} onClick={() => setOpen(!open)}>{summary(list)}</button>
      {open && <div class="fill-panel" role="region" aria-label="Fills">
        {away.value && <p class="bad">{AWAY}</p>}
        <ul>{list.map(j => <Item key={j.id} j={j} />)}</ul>
      </div>}
    </div>
  );
}

function Item({ j }: { j: Job }) {
  const st = status.value, name = st?.models.find(m => m.id === j.model)?.name ?? j.model, others = st?.models.filter(m => m.ready && (m.reference || !j.reference)) ?? [], fresh = waits(j);
  const more = (e: MouseEvent) => openMenu(others.map(m => ({ label: `With ${usual(m, st!.loaded)}`, run: () => void again(j, m.id) })), e.currentTarget as Element);
  return (
    <li class={fresh ? 'fresh' : ''}>
      <img src={fileOf(j, j.state === 'done' ? 'result' : 'picture')} alt="" loading="lazy" />
      <div>
        <b title={title(j)}>{title(j)}</b>
        <p class={j.state === 'failed' ? 'bad' : ''}>{short(j.document.name, 34)}. {name}{j.reference && ' with a reference photo'}. {detail(j, now.value)}{j.state === 'done' && (fresh ? '. Not added yet' : '. Added')}</p>
        <span class="fill-acts">
          {j.state === 'done' && <Btn primary={fresh} disabled={adding.value != null} onClick={() => void add(j)}>{adding.value === j.id ? 'Adding' : 'Add as layer'}</Btn>}
          {unfinished(j) ? <Btn onClick={() => void cancel(j)}>Cancel</Btn> : <>
            <span><Btn onClick={() => void again(j)}>{j.state === 'done' ? 'Another one' : 'Try again'}</Btn>{others.length > 1 && <Btn title="Choose the model" onClick={more}>{'\u25be'}</Btn>}</span>
            <Btn onClick={() => void remove(j)}>Delete</Btn>
          </>}
        </span>
      </div>
    </li>
  );
}
