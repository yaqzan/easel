import { effect, signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { implemented } from '../app/commands';
import { canvasPick, dialogs } from '../app/dialogs';
import { promptFill, session, showExtras, showGrid, showGuides } from '../app/state';
import { borrowed, currentTool, getTool, modal, overlays, overlayTick, redrawOverlay, toolId, type Tool, type ToolEvent } from '../app/tools';
import { dpr, fit, panBy, stageSize, xform, zoomAt } from '../app/view';
import { activeLayer, activeLayers, findLayer, hasPixels, nextName, rasterLayer } from '../core/model';
import { maskPixels } from '../features/layers/merge';
import { createRenderer, transformPreview } from '../render';
import type { Session } from '../app/session';
import { overTab } from './carry';
import { guideDrag, type GuideDrag } from './guides';
import { commandEntries, openMenu } from './Menu';

/** Right click with a selection tool. The painting tools have their own popup; everything else ignores that button. */
const SELECTING = new Set(['marquee', 'lasso', 'wand']);
const selectionMenu = () => commandEntries(['select.none', 'select.inverse', 'select.feather', null, 'layer.viaCopy', 'layer.viaCut', 'layer.new', null, 'edit.freeTransform', 'edit.fill', ...(implemented('edit.promptFill') ? ['edit.promptFill' as const] : []), 'edit.stroke', null, 'select.all', 'select.colorRange']);

/** Pointer position over the stage in CSS px, for the ruler markers. */
export const pointerAt = signal<{ x: number; y: number } | null>(null);
let drag: { id: number; tool: Tool; from: ToolEvent } | null = null;
/** A tool has the mouse button down. */
export const dragging = () => drag !== null;
export function cancelDrag(): void {
  const s = session.peek(), t = drag?.tool;
  drag = null;
  if (s) t?.cancel?.(s);
  redrawOverlay();
}
/** What the move tool is dragging, for another document: the selected pixels, or the selected layers. */
function carriedLayers(s: Session) {
  const d = s.committed.peek(), l = activeLayer(d);
  return d.selection && d.active.length === 1 && l && hasPixels(l) ? [rasterLayer(nextName(d, 'Layer'), maskPixels(l.image, d.selection))] : activeLayers(d);
}
/** Dialogs own everything but the view: their canvas only zooms and pans. */
const toolNow = () => (dialogs.peek().length && borrowed.peek() !== 'zoom' ? getTool('hand') : currentTool());
const placed = new WeakSet<Session>();
/** First look at a document: whole image in view, small ones at 100%. Leaves a view someone already chose alone. */
function firstView(s: Session): void {
  if (placed.has(s)) return;
  placed.add(s);
  const v = s.view.peek(), d = s.doc.peek(), { w, h } = stageSize.peek();
  if (v.zoom === 1 && v.cx === d.width / 2 && v.cy === d.height / 2 && (d.width > w * dpr() || d.height > h * dpr())) fit(s);
}

/** The canvas area: GPU canvas + overlay canvas, pointer routing to tools, wheel zoom/pan. */
export function Stage() {
  const box = useRef<HTMLDivElement>(null), glc = useRef<HTMLCanvasElement>(null), ovc = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = box.current!, gl = glc.current!, ov = ovc.current!, og = ov.getContext('2d')!;
    const renderer = createRenderer(gl);
    let raf = 0, needGL = true, guide: GuideDrag | null = null;
    const frame = () => {
      raf = 0;
      const s = session.peek();
      if (needGL && s) {
        needGL = false;
        const d = s.doc.peek(), solo = s.soloMask.peek();
        renderer.render(d, s.view.peek(), { transforms: transformPreview.peek() ?? undefined, quickMask: s.quickMask.peek() ? d.selection : s.redMask.peek() ? activeLayer(d)?.mask?.image : undefined, soloMask: solo != null ? findLayer(d, solo)?.mask?.image : null });
      }
      if (!s) renderer.forget();
      const r = dpr();
      og.setTransform(r, 0, 0, r, 0, 0); og.clearRect(0, 0, ov.width, ov.height);
      // Chromium can keep showing the old overlay when a frame only clears it, so always paint something.
      og.fillStyle = 'rgba(0,0,0,0.004)'; og.fillRect(0, 0, 1, 1);
      if (!s) return;
      const v = xform(s.view.peek()), tool = drag?.tool ?? currentTool();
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
      const s = session.peek(); if (s && w > 50) firstView(s);
    };
    const ro = new ResizeObserver(size); ro.observe(el); size();
    const stop = [
      effect(() => { const s = session.value; if (s) firstView(s); if (s) { s.doc.value; s.view.value; s.quickMask.value; s.soloMask.value; s.redMask.value; } transformPreview.value; needGL = true; schedule(); }),
      effect(() => { overlayTick.value; showExtras.value; showGrid.value; showGuides.value; modal.value; schedule(); }),
      effect(() => { toolId.value; borrowed.value; modal.value; canvasPick.value; dialogs.value; session.value?.doc.value; setCursor(); schedule(); }),
    ];

    function setCursor() {
      const t = drag?.tool ?? toolNow(), s = session.peek();
      el.style.cursor = guide ? guide.cursor : canvasPick.value && !borrowed.value ? 'crosshair' : !s || !t ? 'default' : typeof t.cursor === 'function' ? t.cursor(s) : t.cursor ?? 'crosshair';
    }
    const ev = (e: PointerEvent, clicks = 1): ToolEvent => {
      const b = el.getBoundingClientRect(), sx = e.clientX - b.left, sy = e.clientY - b.top, p = xform(session.peek()!.view.peek()).toDoc(sx, sy);
      return { x: p.x, y: p.y, sx, sy, pressure: e.pointerType === 'pen' ? e.pressure : 1, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, button: e.button, clicks, raw: e };
    };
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
      if (canvasPick.peek() && !borrowed.peek()) { const t = ev(e); canvasPick.peek()!(t.x, t.y, e); return; }
      const t = toolNow();
      if (!t || drag) return;
      if (e.button === 2 && SELECTING.has(t.group)) { if (!modal.peek()) openMenu(selectionMenu(), { x: e.clientX, y: e.clientY }); return; }
      if (t.id === 'move' && e.button === 0 && !modal.peek()) { const p = ev(e, last.n); guide = guideDrag(s, p, p.clicks); if (guide) return; }
      const from = ev(e, last.n);
      drag = { id: e.pointerId, tool: t, from };
      t.down?.(from, s);
      setCursor();
    };
    el.onpointermove = e => {
      const s = session.peek();
      if (!s) return;
      const b = el.getBoundingClientRect(), at = { x: e.clientX - b.left, y: e.clientY - b.top };
      pointerAt.value = at;
      const old = touches.get(e.pointerId);
      if (old && touches.size === 2) {
        const other = [...touches].find(([k]) => k !== e.pointerId)![1];
        const d0 = Math.hypot(old.x - other.x, old.y - other.y), d1 = Math.hypot(e.clientX - other.x, e.clientY - other.y);
        panBy(s, (e.clientX - old.x) / 2, (e.clientY - old.y) / 2);
        if (d0 > 10) zoomAt(s, s.view.peek().zoom * d1 / d0, (e.clientX + other.x) / 2 - b.left, (e.clientY + other.y) / 2 - b.top);
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        return;
      }
      if (guide) { guide.move(at.x, at.y, e.shiftKey); return; }
      if (pan?.id === e.pointerId) { panBy(s, e.clientX - pan.x, e.clientY - pan.y); pan.x = e.clientX; pan.y = e.clientY; return; }
      if (canvasPick.peek() && !drag) { if (e.buttons & 1 && !borrowed.peek()) { const t = ev(e); canvasPick.peek()!(t.x, t.y, e); } return; }
      if (drag?.id === e.pointerId && drag.tool.id === 'move' && s.previewing && !modal.peek() && !s.quickMask.peek()) { const { from } = drag; overTab(e, () => { cancelDrag(); return { from: s, layers: carriedLayers(s), at: from }; }); }
      if (drag?.id === e.pointerId) { const list = e.getCoalescedEvents?.() ?? []; for (const c of list.length ? list : [e]) drag.tool.move?.(ev(c), s); redrawOverlay(); }
      else if (!drag && !dialogs.peek().length) { const t = currentTool(), p = ev(e); t?.hover?.(p, s); setCursor(); if (t?.id === 'move' && !modal.peek()) { const g = guideDrag(s, p, 0); if (g) el.style.cursor = g.cursor; } redrawOverlay(); }
    };
    const end = (e: PointerEvent, cancelled: boolean) => {
      touches.delete(e.pointerId);
      if (guide) { guide.end(cancelled); guide = null; setCursor(); return; }
      if (pan?.id === e.pointerId) { pan = null; setCursor(); return; }
      if (drag?.id !== e.pointerId) return;
      const { tool } = drag, s = session.peek();
      drag = null;
      if (s) { if (cancelled) tool.cancel?.(s); else tool.up?.(ev(e), s); }
      setCursor(); redrawOverlay();
    };
    el.onpointerup = e => end(e, false);
    el.onpointercancel = e => end(e, true);
    el.onpointerleave = () => { pointerAt.value = null; const s = session.peek(); if (s && !drag) { currentTool()?.leave?.(s); redrawOverlay(); } };
    el.oncontextmenu = e => e.preventDefault();
    const wheel = (e: WheelEvent) => {
      const s = session.peek();
      if (!s) return;
      e.preventDefault();
      const b = el.getBoundingClientRect(), k = e.deltaMode === 1 ? 30 : 1;
      // The wheel zooms at the pointer; Alt scrolls up and down, Shift sideways. A trackpad pinch arrives as Ctrl+wheel in small steps.
      const n = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * k;
      if (e.shiftKey) panBy(s, -n, 0);
      else if (e.altKey) panBy(s, 0, -n);
      else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) panBy(s, -n, 0);
      else zoomAt(s, s.view.peek().zoom * Math.exp(-n * (e.ctrlKey && Math.abs(n) < 50 ? 0.01 : 0.002)), e.clientX - b.left, e.clientY - b.top);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { stop.forEach(f => f()); ro.disconnect(); cancelAnimationFrame(raf); renderer.dispose(); el.removeEventListener('wheel', wheel); };
  }, []);

  const FillBar = promptFill.value?.Bar;
  return <div class="stage" ref={box}><canvas ref={glc} /><canvas ref={ovc} />{FillBar && <FillBar />}</div>;
}
