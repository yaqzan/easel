import { useEffect, useRef, useState } from 'preact/hooks';
import { run } from '../app/commands';
import type { Session } from '../app/session';
import { dialogs } from '../app/dialogs';
import { busy, notice, promptFill, session, sessions } from '../app/state';
import { modal } from '../app/tools';
import { zoomAt } from '../app/view';
import { activeLayer } from '../core/model';
import { switchTo } from './documents';

const pct = (z: number) => { const p = z * 100; return p >= 100 ? String(Math.round(p * 10) / 10) : String(+p.toFixed(p < 10 ? 2 : 1)); };
const close = (s: Session) => { if (switchTo(s)) void run('file.close'); };

function Tab({ s }: { s: Session }) {
  const on = session.value === s, l = activeLayer(s.panels.value), part = s.quickMask.value ? 'Quick Mask/8' : s.editMask.value && l?.mask ? 'Layer Mask/8' : 'RGB/8';
  const text = `${s.name.value} @ ${pct(s.view.value.zoom)}% (${l ? `${l.name.length > 26 ? `${l.name.slice(0, 25)}...` : l.name}, ` : ''}${part})${s.dirty.value || (on && modal.value) ? ' *' : ''}`;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (on) ref.current!.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [on, text]);
  return (
    <div class={`tab${on ? ' active' : ''}`} ref={ref} data-doc={s.id} role="tab" aria-selected={on} title={text} onPointerDown={e => { if (e.button === 0 && !(e.target as Element).closest('button')) switchTo(s); if (e.button === 1) e.preventDefault(); }} onAuxClick={e => { if (e.button === 1) close(s); }}>
      <span>{text}</span><button type="button" aria-label={`Close ${s.name.value}`} onClick={() => close(s)}>&times;</button>
    </div>
  );
}
export const Tabs = () => <div class="tabs" role="tablist" inert={dialogs.value.length > 0} onWheel={e => { e.currentTarget.scrollLeft += e.deltaY; }}>{sessions.value.map(s => <Tab key={s.id} s={s} />)}</div>;

export function StatusBar() {
  const s = session.value, Fills = promptFill.value?.Status;
  return (
    <div class="statusbar">
      {s && <ZoomField s={s} />}
      {s && <span class="doc-size">{s.doc.value.width} x {s.doc.value.height} px ({+s.doc.value.ppi.toFixed(2)} ppi)</span>}
      <span class="status-msg" role="status">{busy.value ? `${busy.value}...` : <Notice />}</span>
      {Fills && <Fills />}
    </div>
  );
}
function ZoomField({ s }: { s: Session }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input class="zoom-field" type="text" aria-label="Zoom" title="Zoom" value={text ?? `${pct(s.view.value.zoom)}%`} onFocus={e => { setText(pct(s.view.peek().zoom)); const t = e.currentTarget; requestAnimationFrame(() => { if (document.activeElement === t) t.select(); }); }}
      onInput={e => setText(e.currentTarget.value)} onBlur={() => setText(null)}
      onKeyDown={e => { if (e.key !== 'Enter') return; const v = parseFloat(e.currentTarget.value); if (v > 0) zoomAt(s, v / 100); e.currentTarget.blur(); }} />
  );
}
/** The latest notice, gone after a few seconds. */
function useNotice(ms: number) {
  const n = notice.value, [gone, setGone] = useState(0);
  useEffect(() => { if (!n) return; const t = setTimeout(() => setGone(n.at), ms); return () => clearTimeout(t); }, [n]);
  return n && n.at !== gone ? n : null;
}
const Notice = () => <>{useNotice(6000)?.text}</>;
/** Messages also float over the canvas, where the eyes are. */
export function Toast() {
  const n = useNotice(notice.value?.kind === 'error' ? 9000 : 3500);
  return n && <div class={`toast ${n.kind}`} role={n.kind === 'error' ? 'alert' : undefined} onClick={() => { notice.value = null; }}>{n.text}</div>;
}
export const Busy = () => (busy.value ? <div class="busy"><i />{busy.value}...</div> : null);
