import clipIcon from 'lucide-static/icons/corner-left-down.svg?raw';
import eyeOff from 'lucide-static/icons/eye-off.svg?raw';
import eye from 'lucide-static/icons/eye.svg?raw';
import resetIcon from 'lucide-static/icons/rotate-ccw.svg?raw';
import trash from 'lucide-static/icons/trash-2.svg?raw';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Session } from '../../app/session';
import { session } from '../../app/state';
import { defaultAdjustment } from '../../core/adjust';
import { type Adjustment, type AdjustLayer, docRect, findLayer, type Layer, locate, removeLayers, updateLayer } from '../../core/model';
import { Btn } from '../../ui/kit';
import { AdjustEditor, TITLES } from './AdjustEditor';
import { average, belowReader, layersBelow, patches } from './below';
import { computeHistogram, type HistogramData } from './histogram';

const USES_HISTOGRAM = new Set<Adjustment['type']>(['levels', 'curves', 'threshold']);
/** Histogram of what is under the layer. Built a patch at a time between frames, again only when something below changed. */
function useHistogramBelow(s: Session, id: number, on: boolean): HistogramData | null {
  const [hist, setHist] = useState<HistogramData | null>(null), seen = useRef<readonly Layer[]>([]), d = s.committed.value;
  const under = on ? layersBelow(d, id) : [], same = under.length === seen.current.length && under.every((l, i) => l === seen.current[i]);
  if (!same) seen.current = under;
  const list = seen.current, clipped = findLayer(d, id)?.clip;
  useEffect(() => {
    if (!on) return;
    const read = belowReader(d, id), todo = patches(d), parts: Uint8ClampedArray[] = [];
    let timer = setTimeout(function next() {
      const r = todo.pop();
      if (r) { parts.push(read(r)); timer = setTimeout(next, 0); return; }
      const all = new Uint8ClampedArray(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) { all.set(p, at); at += p.length; }
      setHist(computeHistogram(all));
    }, 60);
    return () => clearTimeout(timer);
  }, [list, clipped, on]);
  return hist;
}

/** Everything the Properties panel shows for an adjustment layer. */
export function AdjustmentProperties({ layerId }: { layerId: number }) {
  const s = session.value, l = s && findLayer(s.doc.value, layerId);
  return s && l?.kind === 'adjustment' ? <Body key={`${s.id}/${layerId}/${l.adj.type}`} s={s} l={l} /> : null;
}
function Body({ s, l }: { s: Session; l: AdjustLayer }) {
  const { id, adj } = l, title = TITLES[adj.type], hist = useHistogramBelow(s, id, USES_HISTOGRAM.has(adj.type));
  const base = () => s.committed.peek(), at = locate(s.doc.value, id), canClip = l.clip || (at?.index ?? 0) > 0;
  const saved = () => { const o = findLayer(base(), id); return o?.kind === 'adjustment' ? o.adj : null; };
  const commit = (a: Adjustment) => {
    // Leaving a field without changing it ends an edit too: that must not add a step.
    if (JSON.stringify(a) === JSON.stringify(saved())) { s.preview(null); return; }
    s.commit(`Modify ${title} Layer`, updateLayer<AdjustLayer>(base(), id, { adj: a }));
  };
  // Leaving mid-edit (another layer picked, document switched) keeps what was on screen.
  const pending = useRef<Adjustment | null>(null), finish = useRef(commit);
  finish.current = commit;
  useEffect(() => () => { if (pending.current && s.previewing && saved()) finish.current(pending.current); }, []);
  return (
    <div class="adj-props">
      <header>{title}</header>
      <AdjustEditor adj={adj} histogram={hist}
        sample={(x, y) => average(belowReader(base(), id), 4, x, y, docRect(base()))}
        onInput={a => { pending.current = a; s.preview(updateLayer<AdjustLayer>(base(), id, { adj: a })); }}
        onCommit={a => { pending.current = null; commit(a); }} />
      <footer>
        <Btn icon={clipIcon} active={l.clip} disabled={!canClip} title={l.clip ? 'Affects only the layer below. Click to affect all layers below' : 'Affects all layers below. Click to clip to the layer below'} onClick={() => s.commit(l.clip ? 'Release Clipping Mask' : 'Create Clipping Mask', updateLayer(base(), id, { clip: !l.clip }))} />
        <Btn icon={resetIcon} title="Reset to the starting settings" onClick={() => commit(defaultAdjustment(adj.type))} />
        <Btn icon={l.visible ? eye : eyeOff} title={l.visible ? 'Hide this adjustment' : 'Show this adjustment'} onClick={() => s.amend(updateLayer(base(), id, { visible: !l.visible }))} />
        <Btn icon={trash} title="Delete this adjustment layer" onClick={() => {
          const d = base(), here = locate(d, id), next = removeLayers(d, [id]), near = here && (here.siblings[here.index - 1] ?? here.siblings[here.index + 1] ?? here.parent);
          s.commit('Delete Layer', { ...next, active: near ? [near.id] : [] });
        }} />
      </footer>
    </div>
  );
}
