import { effect } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { canvasPick, dialogs } from '../app/dialogs';
import { session, showExtras } from '../app/state';
import { borrowed, currentTool, getTool, modal, overlays, overlayTick, redrawOverlay, toolId, type ToolEvent } from '../app/tools';
import { dpr, panBy, stageSize, xform, zoomAt } from '../app/view';
import { findLayer } from '../core/model';
import { createRenderer, transformPreview } from '../render';

/** The canvas area: GPU canvas + overlay canvas, pointer routing to tools, wheel zoom/pan. */
export function Stage() {
  const box = useRef<HTMLDivElement>(null), glc = useRef<HTMLCanvasElement>(null), ovc = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = box.current!, gl = glc.current!, ov = ovc.current!, og = ov.getContext('2d')!;
    const renderer = createRenderer(gl);
    let raf = 0, needGL = true;
    const frame = () => {
      raf = 0;
      const s = session.peek();
      if (needGL && s) {
        needGL = false;
        const d = s.doc.peek(), solo = s.soloMask.peek();
        renderer.render(d, s.view.peek(), { transforms: transformPreview.peek() ?? undefined, quickMask: s.quickMask.peek() ? d.selection : undefined, soloMask: solo != null ? findLayer(d, solo)?.mask?.image : null });
      }
      const r = dpr();
      og.setTransform(r, 0, 0, r, 0, 0); og.clearRect(0, 0, ov.width, ov.height);
      if (!s) return;
      const v = xform(s.view.peek()), tool = currentTool();
      let drawn = false;
      const drawTool = () => { drawn = true; if (tool?.overlay) { og.save(); tool.overlay(og, v, s); og.restore(); } };
      for (const o of overlays) { if (o.order >= 50 && !drawn) drawTool(); og.save(); o.draw(og, v, s); og.restore(); }
      if (!drawn) drawTool();
    };
    const schedule = () => { raf ||= requestAnimationFrame(frame); };
    const size = () => {
      const w = el.clientWidth, h = el.clientHeight, r = dpr();
      for (const c of [gl, ov]) { c.width = Math.max(1, Math.round(w * r)); c.height = Math.max(1, Math.round(h * r)); }
      stageSize.value = { w, h }; needGL = true; schedule();
    };
    const ro = new ResizeObserver(size); ro.observe(el); size();
    const stop = [
      effect(() => { const s = session.value; if (s) { s.doc.value; s.view.value; s.quickMask.value; s.soloMask.value; } transformPreview.value; needGL = true; schedule(); }),
      effect(() => { overlayTick.value; showExtras.value; modal.value; schedule(); }),
      effect(() => { toolId.value; borrowed.value; modal.value; session.value?.doc.value; setCursor(); schedule(); }),
    ];

    function setCursor() {
      const t = currentTool(), s = session.peek();
      el.style.cursor = canvasPick.value ? 'crosshair' : !s || !t ? 'default' : typeof t.cursor === 'function' ? t.cursor(s) : t.cursor ?? 'crosshair';
    }
    const ev = (e: PointerEvent, clicks = 1): ToolEvent => {
      const b = el.getBoundingClientRect(), sx = e.clientX - b.left, sy = e.clientY - b.top, p = xform(session.peek()!.view.peek()).toDoc(sx, sy);
      return { x: p.x, y: p.y, sx, sy, pressure: e.pointerType === 'pen' ? e.pressure : 1, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, button: e.button, clicks, raw: e };
    };
    let drag: { id: number; tool: NonNullable<ReturnType<typeof currentTool>> } | null = null;
    let pan: { id: number; x: number; y: number } | null = null, last = { t: 0, x: 0, y: 0, n: 0 };
    const touches = new Map<number, { x: number; y: number }>();

    el.onpointerdown = e => {
      const s = session.peek();
      if (!s) return;
      (document.activeElement as HTMLElement | null)?.blur?.();
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      if (e.pointerType === 'touch') {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.size === 2) { if (drag) { drag.tool.cancel?.(s); drag = null; } return; }
      }
      if (e.button === 1) { pan = { id: e.pointerId, x: e.clientX, y: e.clientY }; el.style.cursor = 'grabbing'; return; }
      const near = e.timeStamp - last.t < 400 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 5;
      last = { t: e.timeStamp, x: e.clientX, y: e.clientY, n: near ? last.n + 1 : 1 };
      if (canvasPick.peek()) { const t = ev(e); canvasPick.peek()!(t.x, t.y, e); return; }
      const t = dialogs.peek().length ? getTool('hand') : currentTool();
      if (!t || drag) return;
      drag = { id: e.pointerId, tool: t };
      t.down?.(ev(e, last.n), s);
      setCursor();
    };
    el.onpointermove = e => {
      const s = session.peek();
      if (!s) return;
      const old = touches.get(e.pointerId);
      if (old && touches.size === 2) {
        const other = [...touches].find(([k]) => k !== e.pointerId)![1], b = el.getBoundingClientRect();
        const d0 = Math.hypot(old.x - other.x, old.y - other.y), d1 = Math.hypot(e.clientX - other.x, e.clientY - other.y);
        panBy(s, (e.clientX - old.x) / 2, (e.clientY - old.y) / 2);
        if (d0 > 10) zoomAt(s, s.view.peek().zoom * d1 / d0, (e.clientX + other.x) / 2 - b.left, (e.clientY + other.y) / 2 - b.top);
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        return;
      }
      if (pan?.id === e.pointerId) { panBy(s, e.clientX - pan.x, e.clientY - pan.y); pan.x = e.clientX; pan.y = e.clientY; return; }
      if (canvasPick.peek()) { if (e.buttons & 1) { const t = ev(e); canvasPick.peek()!(t.x, t.y, e); } return; }
      if (drag?.id === e.pointerId) { const list = e.getCoalescedEvents?.() ?? []; for (const c of list.length ? list : [e]) drag.tool.move?.(ev(c), s); redrawOverlay(); }
      else if (!drag && !dialogs.peek().length) { currentTool()?.hover?.(ev(e), s); setCursor(); redrawOverlay(); }
    };
    const end = (e: PointerEvent, cancelled: boolean) => {
      touches.delete(e.pointerId);
      if (pan?.id === e.pointerId) { pan = null; setCursor(); return; }
      if (drag?.id !== e.pointerId) return;
      const { tool } = drag, s = session.peek();
      drag = null;
      if (s) { if (cancelled) tool.cancel?.(s); else tool.up?.(ev(e), s); }
      setCursor(); redrawOverlay();
    };
    el.onpointerup = e => end(e, false);
    el.onpointercancel = e => end(e, true);
    el.onpointerleave = () => { const s = session.peek(); if (s && !drag) { currentTool()?.leave?.(s); redrawOverlay(); } };
    el.oncontextmenu = e => e.preventDefault();
    const wheel = (e: WheelEvent) => {
      const s = session.peek();
      if (!s) return;
      e.preventDefault();
      const b = el.getBoundingClientRect(), k = e.deltaMode === 1 ? 30 : 1;
      // Alt+wheel zooms (Photoshop); Ctrl+wheel too, because that is what trackpad pinch sends.
      if (e.altKey || (e.ctrlKey && Math.abs(e.deltaY) < 50)) zoomAt(s, s.view.peek().zoom * Math.exp(-(e.deltaY || e.deltaX) * k * (e.ctrlKey ? 0.01 : 0.002)), e.clientX - b.left, e.clientY - b.top);
      else if (e.ctrlKey || e.shiftKey) panBy(s, -(e.deltaY || e.deltaX) * k, 0);
      else panBy(s, -e.deltaX * k, -e.deltaY * k);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { stop.forEach(f => f()); ro.disconnect(); cancelAnimationFrame(raf); renderer.dispose(); el.removeEventListener('wheel', wheel); };
  }, []);

  return <div class="stage" ref={box}><canvas ref={glc} /><canvas ref={ovc} /></div>;
}
