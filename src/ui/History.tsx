import brush from 'lucide-static/icons/brush.svg?raw';
import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import type { Session } from '../app/session';
import { session } from '../app/state';
import { ready } from '../app/tools';
import { goTo } from '../features/layers/act';
import { openedDoc } from './documents';
import { Icon } from './kit';
import { DocThumb } from './Navigator';

/** Which state the History Brush paints from, by entry id (0 = as opened). Entries change identity when layers are selected, ids don't. */
const sources = signal<ReadonlyMap<number, number>>(new Map());

export function HistoryPanel() {
  const s = session.value, list = useRef<HTMLDivElement>(null), at = s?.index.value;
  useEffect(() => { list.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }, [at, s?.history.value.length]);
  if (!s) return <div class="hist" />;
  const h = s.history.value, src = sources.value.get(s.id) ?? 0, opened = openedDoc(s);
  const source = (id: number, d = opened) => { s.brushSource.value = d; sources.value = new Map(sources.peek()).set(s.id, id); };
  const restore = (x: Session) => {
    if (!ready()) return;
    if (x.history.peek()[0].doc.layers === opened.layers || x.history.peek().length < 2) goTo(x, 0); else x.commit('Restore Opened State', opened);
  };
  return (
    <div class="hist" ref={list}>
      <div class="hist-row snap hist-end">
        <span class="hist-src" title="Paint from here with the History Brush" onClick={() => source(0)}>{src === 0 && <Icon svg={brush} size={13} />}</span>
        <DocThumb d={opened} max={34} /><span onClick={() => restore(s)}>{s.name.value}</span>
      </div>
      {h.map((e, i) => (
        <div key={e.id} class={`hist-row${i === at ? ' on' : i > at! ? ' later' : ''}`}>
          <span class="hist-src" title="Paint from here with the History Brush" onClick={() => source(e.id, e.doc)}>{src === e.id && <Icon svg={brush} size={13} />}</span>
          <span style={{ flex: 1 }} onClick={() => { if (ready()) goTo(s, i); }}>{e.label}</span>
        </div>
      ))}
    </div>
  );
}
