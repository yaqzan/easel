import { effect, signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { dialogs } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { notify, persisted, session } from '../../app/state';
import { getTool, modal, ready, toolId } from '../../app/tools';
import { stageSize, xform } from '../../app/view';
import { clamp, corners, rectOfPoints } from '../../core/geom';
import { drawing } from '../select/ants';
import { isSoft, planFill } from './crop';
import { AWAY, away, loadStatus, pickReference, type Reference, send, status } from './jobs';
import { Live } from './Live';
import { short, usual } from './words';

/** The prompt at the selection. Not a dialog: everything else keeps working around it. */
const open = signal<{ s: Session; n: number } | null>(null);
const chosen = persisted('fillModel', '');
const prompts = new WeakMap<Session, string>(), references = new WeakMap<Session, Reference>();
let n = 0;
/** Again while it is open: back to the text field. */
export function openBar(s: Session): void {
  if (!s.committed.peek().selection?.bounds()) { notify('Select the area to change first, or press Ctrl+A for the whole picture.'); return; }
  open.value = { s, n: ++n };
}
effect(() => { const o = open.value; if (o && (session.value !== o.s || !o.s.committed.value.selection)) open.value = null; });

export function Bar() {
  const o = open.value;
  return <><Live />{o ? <Prompt key={o.s.id} s={o.s} n={o.n} /> : <Offer />}</>;
}

const GAP = 10, EDGE = 8;
/** Under the selection, above it when there is no room, and always all of it on screen. */
function useAtSelection(s: Session | null) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current, b = s?.committed.peek().selection?.bounds();
    if (!s || !el || !b) return;
    const view = xform(s.view.peek(), stageSize.peek()), w = el.offsetWidth, h = el.offsetHeight, r = rectOfPoints(corners(b).map(p => view.toScreen(p.x, p.y))), under = r.y + r.h + GAP, over = r.y - GAP - h;
    el.style.left = `${clamp(r.x + (r.w - w) / 2, EDGE, Math.max(EDGE, view.w - w - EDGE))}px`;
    el.style.top = `${clamp(under + h + EDGE <= view.h || over < EDGE ? under : over, EDGE, Math.max(EDGE, view.h - h - EDGE))}px`;
  });
  return box;
}

/** The same tools whose right click has a selection menu. */
const SELECTING = new Set(['marquee', 'lasso', 'wand']);
/** A button at the selection that opens the prompt, so it can be found without the menus. Out of the way while the pointer is down on the canvas. */
function Offer() {
  const s = session.value, [down, setDown] = useState(false);
  const show = !!s && !down && !drawing.value && !modal.value && !dialogs.value.length && !s.quickMask.value && s.doc.value === s.committed.value
    && SELECTING.has(getTool(toolId.value)?.group ?? '') && !!s.committed.value.selection?.bounds();
  if (show) { s.view.value; stageSize.value; } // Follows pan, zoom and resize.
  const box = useAtSelection(show ? s : null);
  useEffect(() => {
    const press = (e: PointerEvent) => { const t = e.target as Element; if (t.closest('.stage') && !t.closest('.fill-offer,.fill-live')) setDown(true); }, lift = () => setDown(false);
    addEventListener('pointerdown', press, true); addEventListener('pointerup', lift, true); addEventListener('pointercancel', lift, true);
    return () => { removeEventListener('pointerdown', press, true); removeEventListener('pointerup', lift, true); removeEventListener('pointercancel', lift, true); };
  }, []);
  if (!show) return null;
  return (
    <div class="fill-offer" ref={box} onPointerDown={e => e.stopPropagation()}>
      <button type="button" class="k-btn" title="Fill the selection with a prompt (Alt+G)" onClick={() => openBar(s)}>Fill with a Prompt</button>
    </div>
  );
}

function Prompt({ s, n }: { s: Session; n: number }) {
  const box = useAtSelection(s), field = useRef<HTMLInputElement>(null), [text, setText] = useState(prompts.get(s) ?? ''), [sending, setSending] = useState(false), [ref, setRef] = useState(references.get(s) ?? null), [reading, setReading] = useState(false);
  const d = s.committed.value, b = d.selection?.bounds(), st = status.value;
  s.view.value; stageSize.value; // Follows pan, zoom and resize.
  // Not every model can look at a second picture. The choice made for other fills stays.
  const usable = st?.models.filter(m => m.ready && (m.reference || !ref)), model = usable?.find(m => m.id === chosen.value) ?? usable?.[0];
  const close = () => { open.value = null; };

  // Before the next key can arrive, which would otherwise be a shortcut.
  useLayoutEffect(() => { field.current!.focus(); field.current!.select(); }, [n]);
  useEffect(() => {
    void loadStatus();
    const retry = setInterval(() => { if (!status.peek() || away.peek()) void loadStatus(); }, 5000);
    // After a click on the canvas Esc still closes the bar, unless a stroke, transform or dialog took it.
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && e.target === document.body && !dialogs.peek().length) close(); };
    addEventListener('keydown', esc);
    return () => { clearInterval(retry); removeEventListener('keydown', esc); };
  }, []);
  if (!b) return null;

  const go = async () => {
    if (!st || !model || sending || reading || !ready()) return;
    setSending(true);
    const ok = await send(s, text.trim(), model.id, st, ref);
    setSending(false);
    if (!ok) return;
    if (open.peek()?.s === s) close();
    notify('Working on it. You can keep editing.');
  };
  const pick = async () => {
    setReading(true);
    const r = await pickReference();
    setReading(false);
    if (r) { references.set(s, r); setRef(r); }
    field.current?.focus();
  };
  const drop = () => { references.delete(s); setRef(null); field.current!.focus(); };
  const plan = st && planFill(d, b, !!text.trim() && !ref, st), problem = away.value ? AWAY : st && !model ? 'No model is installed yet.' : null;
  return (
    <div class="fill-bar" role="group" aria-label="Fill with a prompt" ref={box} inert={dialogs.value.length > 0} onPointerDown={e => e.stopPropagation()} onContextMenu={e => { if (e.target === field.current) e.stopPropagation(); }}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
        else if (e.key === 'Enter' && e.target === field.current && !e.isComposing) { e.preventDefault(); void go(); }
        // Tab and the keys of a list or button mean themselves here, not the editor's shortcuts.
        else if (e.key === 'Tab' || e.target !== field.current) e.stopPropagation();
      }}>
      <div>
        <input type="text" ref={field} value={text} aria-label="What should be there" placeholder={ref ? 'Empty shows the rest of what is hidden' : model?.ask ?? 'What should be there?'} maxLength={1000} spellcheck={false}
          onInput={e => { setText(e.currentTarget.value); prompts.set(s, e.currentTarget.value); }} />
        {ref ? <span class="fill-ref" title={`Reference photo: ${ref.name}`}><img src={`data:image/png;base64,${ref.png}`} alt="Reference photo" /><button type="button" class="k-x" aria-label="Take the reference photo out" onClick={drop}>&times;</button></span>
          : st?.models.some(m => m.ready && m.reference) && <button type="button" class="k-btn" title="Pick another photo that shows what the missing part looks like" disabled={reading || sending} onClick={pick}>{reading ? 'Reading' : 'Reference photo'}</button>}
        <select aria-label="Model" title={model?.note ?? 'Model'} value={model?.id} disabled={!st} onChange={e => { chosen.value = e.currentTarget.value; field.current!.focus(); }}>
          {st ? st.models.map(m => <option key={m.id} value={m.id} disabled={!m.ready || (!!ref && !m.reference)}>{!ref || !m.ready ? usual(m, st.loaded) : m.reference ? m.name : `${m.name}, takes no photo`}</option>) : <option>Model</option>}
        </select>
        <button type="button" class="k-btn primary" disabled={!model || sending || reading} onClick={go}>{sending ? 'Sending' : text.trim() || ref ? 'Fill' : 'Remove'}</button>
        <button type="button" class="k-x" aria-label="Close" onClick={close}>&times;</button>
      </div>
      {problem ? <p class="bad">{problem}</p> : model && <p>{ref ? `Goes by what "${short(ref.name, 30)}" shows. Select everything that is in the way.` : model.note}{plan && isSoft(plan) && ` This area is drawn at ${plan.width} x ${plan.height} px, so it will look soft at full size.`}</p>}
    </div>
  );
}
