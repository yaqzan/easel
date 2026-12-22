import x from 'lucide-static/icons/x.svg?raw';
import pic from 'lucide-static/icons/image.svg?raw';
import { useEffect, useMemo } from 'preact/hooks';
import { notify } from '../../app/state';
import { Icon } from '../../ui/kit';
import { openFiles } from './open';
import { clearRecents, forget, loadRecents, type RecentFile, recents } from './recents';
import './io.css';

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000), rel = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  return m < 1 ? 'just now' : m < 60 ? rel.format(-m, 'minute') : m < 1440 ? rel.format(-Math.round(m / 60), 'hour') : m < 43200 ? rel.format(-Math.round(m / 1440), 'day') : new Date(t).toLocaleDateString();
};
async function reopen(r: RecentFile): Promise<void> {
  try {
    if (r.handle.queryPermission && (await r.handle.queryPermission({ mode: 'read' })) !== 'granted' && (await r.handle.requestPermission({ mode: 'read' })) !== 'granted') return;
    await openFiles([await r.handle.getFile()], [r.handle]);
  } catch (e) {
    if ((e as Error).name !== 'NotFoundError') throw e;
    await forget(r.id);
    notify(`"${r.name}" was moved or deleted, so it was taken off the list.`, 'error');
  }
}

/** Recently opened files for the home screen. */
export function RecentFiles() {
  useEffect(() => { void loadRecents(); }, []);
  if (!recents.value.length) return null;
  return (
    <section class="recent">
      <header><h2>Recent</h2><button type="button" onClick={() => void clearRecents()}>Clear list</button></header>
      <ul>{recents.value.map(r => <Item key={r.id} r={r} />)}</ul>
    </section>
  );
}
function Item({ r }: { r: RecentFile }) {
  const url = useMemo(() => r.thumb && URL.createObjectURL(r.thumb), [r.thumb]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return (
    <li>
      <button type="button" class="recent-open" title={`${r.name}, ${r.width} x ${r.height} px`} onClick={() => void reopen(r)}>
        <span class="recent-pic">{url ? <img src={url} alt="" /> : <Icon svg={pic} size={28} />}</span>
        <b>{r.name}</b><small>{ago(r.at)}</small>
      </button>
      <button type="button" class="recent-x" title="Remove from list" aria-label={`Remove ${r.name} from the list`} onClick={() => void forget(r.id)}><Icon svg={x} size={13} /></button>
    </li>
  );
}
