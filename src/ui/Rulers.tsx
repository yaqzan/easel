import { effect } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { dialogs } from '../app/dialogs';
import { session, showGuides } from '../app/state';
import { dpr, stageSize, xform } from '../app/view';
import { dragGuide, rulerOrigin, setOrigin, tickStep } from './guides';
import { pointerAt } from './Stage';

export const RULER = 18;

/** One ruler. Dragging out of it makes a guide; numbers follow zoom and pan (rotation is ignored). */
function Ruler({ axis }: { axis: 'x' | 'y' }) {
  const ref = useRef<HTMLCanvasElement>(null), across = axis === 'x';
  useEffect(() => {
    const el = ref.current!, g = el.getContext('2d')!;
    let raf = 0;
    const draw = () => {
      raf = 0;
      const s = session.peek(), r = dpr(), { w, h } = stageSize.peek(), len = across ? w : h;
      const W = Math.round((across ? len : RULER) * r), H = Math.round((across ? RULER : len) * r);
      if (el.width !== W || el.height !== H) { el.width = W; el.height = H; }
      g.setTransform(r, 0, 0, r, 0, 0);
      g.fillStyle = '#3a3a3a'; g.fillRect(0, 0, across ? len : RULER, across ? RULER : len);
      if (!s) return;
      const v = xform({ ...s.view.peek(), rot: 0 }), o = rulerOrigin.peek()[axis], at = (p: number) => (across ? v.toScreen(p + o, 0).x : v.toScreen(0, p + o).y);
      const from = (across ? v.toDoc(0, 0).x : v.toDoc(0, 0).y) - o, { major, minor } = tickStep(v.scale), n = Math.round(major / minor);
      g.strokeStyle = '#8b8b8b'; g.fillStyle = '#b9b9b9'; g.font = '9px "Segoe UI", system-ui, sans-serif'; g.lineWidth = 1; g.beginPath();
      for (let k = Math.floor(from / major) * n; ; k++) {
        const q = at(k * minor);
        if (q > len) break;
        const p = Math.round(q) + 0.5, big = k % n === 0, size = big ? RULER : n % 2 === 0 && k % (n / 2) === 0 ? 7 : 4;
        if (across) { g.moveTo(p, RULER); g.lineTo(p, RULER - size); } else { g.moveTo(RULER, p); g.lineTo(RULER - size, p); }
        if (!big) continue;
        const text = String(Math.round(k * minor));
        if (across) g.fillText(text, p + 2, 9);
        else [...text].forEach((c, i) => g.fillText(c, 2, p + 9 + i * 8.5));
      }
      g.stroke();
      const m = pointerAt.peek();
      if (m) { const p = Math.round(across ? m.x : m.y) + 0.5; g.strokeStyle = '#e8e8e8'; g.setLineDash([1, 1]); g.beginPath(); if (across) { g.moveTo(p, 0); g.lineTo(p, RULER); } else { g.moveTo(0, p); g.lineTo(RULER, p); } g.stroke(); g.setLineDash([]); }
    };
    const stop = effect(() => { session.value?.view.value; stageSize.value; rulerOrigin.value; pointerAt.value; raf ||= requestAnimationFrame(draw); });
    return () => { stop(); cancelAnimationFrame(raf); };
  }, []);
  return (
    <canvas ref={ref} class={`ruler ruler-${axis}`} onPointerDown={e => {
      const s = session.peek(), el = e.currentTarget;
      if (!s || e.button || dialogs.peek().length) return;
      const own = across !== e.altKey ? 'y' : 'x';
      showGuides.value = true;
      const d = dragGuide(s, own, s.committed.peek().guides[own].length), box = document.querySelector('.stage')!.getBoundingClientRect();
      el.setPointerCapture(e.pointerId); el.style.cursor = d.cursor;
      el.onpointermove = m => { d.move(m.clientX - box.left, m.clientY - box.top, m.shiftKey); pointerAt.value = { x: m.clientX - box.left, y: m.clientY - box.top }; };
      el.onpointerup = el.onpointercancel = u => { el.onpointermove = el.onpointerup = el.onpointercancel = null; el.style.cursor = ''; d.end(u.type === 'pointercancel'); };
    }} />
  );
}
/** The corner: drag it onto the image to set where the rulers read zero, double click to reset. */
export function Rulers() {
  return (
    <>
      <div class="ruler-corner" title="Drag to move the zero point. Double click to reset." onDblClick={() => session.peek() && setOrigin(session.peek()!, { x: 0, y: 0 })} onPointerDown={e => {
        const s = session.peek(), el = e.currentTarget, box = document.querySelector('.stage')!.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY;
        if (!s || e.button) return;
        el.setPointerCapture(e.pointerId);
        el.onpointermove = m => { if (Math.hypot(m.clientX - x0, m.clientY - y0) < 4) return; const p = xform({ ...s.view.peek(), rot: 0 }).toDoc(m.clientX - box.left, m.clientY - box.top); setOrigin(s, { x: Math.round(p.x), y: Math.round(p.y) }); };
        el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; };
      }} />
      <Ruler axis="x" /><Ruler axis="y" />
    </>
  );
}
