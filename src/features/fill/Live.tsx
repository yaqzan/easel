import { signal } from '@preact/signals';
import { Fragment } from 'preact';
import { useRef } from 'preact/hooks';
import { dialogs } from '../../app/dialogs';
import { session, sessions } from '../../app/state';
import { stageSize, xform } from '../../app/view';
import { clamp } from '../../core/geom';
import { Btn } from '../../ui/kit';
import type { Job } from './contract';
import { add, added, adding, AWAY, away, cancel, fileOf, jobs, now, origin } from './jobs';
import { clock, detail, short, title, unfinished } from './words';

/** Notes the person closed. The fill itself stays in the list. */
const closed = signal<ReadonlySet<string>>(new Set());

/** Saved as a PSD and opened again, it is still the same picture. */
const stem = (name: string) => name.replace(/\.[^.]*$/, '');

/** What is happening to a fill, said on the picture where it will go. */
export function Live() {
  // A failure is only news to a page that saw it at work. A result not added yet shows also after a reload.
  const seen = useRef(new Set<string>()), s = session.value, list = jobs.value;
  for (const j of list) if (unfinished(j)) seen.current.add(j.id);
  if (!s) return null;
  const d = s.committed.value, name = s.name.value, open = sessions.value;
  // The document a fill was sent from; after a reload, or once that one is closed, one with the same name (extension aside) and size.
  const here = (j: Job) => {
    const from = origin.get(j.id);
    if (from != null && open.some(x => x.id === from)) return from === s.id;
    if (stem(j.document.name) !== stem(name) || j.document.width !== d.width || j.document.height !== d.height) return false;
    origin.set(j.id, s.id);
    return true;
  };
  // The list is newest first: a failure that was tried again is old news.
  const retried = (j: Job, i: number) => list.slice(0, i).some(k => k.document.name === j.document.name && k.rect.x === j.rect.x && k.rect.y === j.rect.y && k.rect.w === j.rect.w && k.rect.h === j.rect.h);
  const mine = list.filter((j, i) => !closed.value.has(j.id) && here(j)
    && (unfinished(j) || (j.state === 'failed' && seen.current.has(j.id) && !retried(j, i)) || (j.state === 'done' && !added.value.includes(j.id))));
  if (!mine.length) return null;
  const view = xform(s.view.value, stageSize.value);
  return (
    <div class="fill-live" inert={dialogs.value.length > 0}>
      {mine.map((j, i) => {
        const { x, y, w, h } = j.rect, o = view.toScreen(x, y), across = view.toScreen(x + 1, y), downward = view.toScreen(x, y + 1), mid = view.toScreen(x + w / 2, y + h / 2);
        return <Fragment key={j.id}>
          {unfinished(j) && <div class="fill-area" style={{ width: w, height: h, maskImage: `url(${fileOf(j, 'paste')})`, transform: `matrix(${across.x - o.x},${across.y - o.y},${downward.x - o.x},${downward.y - o.y},${o.x},${o.y})` }} />}
          <Note j={j} left={clamp(mid.x, 224, Math.max(224, view.w - 224))} top={clamp(mid.y, 34, Math.max(34, view.h - 34 - (mine.length - 1) * 62)) + i * 62} />
        </Fragment>;
      })}
    </div>
  );
}

function Note({ j, left, top }: { j: Job; left: number; top: number }) {
  const step = /(\d+) of (\d+)/.exec(j.phase), busy = unfinished(j);
  const words = away.value && busy ? AWAY
    : j.state === 'waiting' ? `${j.phase}${j.ahead ? `, ${j.ahead} ahead` : ''}. ${clock(Math.max(0, now.value - j.created))} so far`
    : j.state === 'done' ? 'Fill ready' : j.state === 'failed' ? `The fill didn't work. ${j.error ?? ''}` : detail(j, now.value);
  return (
    <div class="fill-note" role="status" style={{ left, top }} title={title(j)} onPointerDown={e => e.stopPropagation()}>
      <div>
        <b>{short(title(j), 24)}</b>
        <span class={j.state === 'failed' ? 'bad' : ''}>{words}</span>
        {j.state === 'done' && <Btn primary disabled={adding.value != null} onClick={() => void add(j)}>{adding.value === j.id ? 'Adding' : 'Add as layer'}</Btn>}
        {busy && <Btn onClick={() => void cancel(j)}>Cancel</Btn>}
        <button type="button" class="k-x" aria-label="Hide this note" title="Hide this note. The fill carries on" onClick={() => { closed.value = new Set([...closed.peek(), j.id]); }}>&times;</button>
      </div>
      {busy && !away.value && <i class={step ? '' : 'loop'}><u style={step ? { width: `${100 * Number(step[1]) / Number(step[2])}%` } : undefined} /></i>}
    </div>
  );
}
