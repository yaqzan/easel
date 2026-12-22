import handIcon from 'lucide-static/icons/hand.svg?raw';
import rotateIcon from 'lucide-static/icons/rotate-ccw-square.svg?raw';
import zoomIcon from 'lucide-static/icons/search.svg?raw';
import zoomInIcon from 'lucide-static/icons/zoom-in.svg?raw';
import zoomOutIcon from 'lucide-static/icons/zoom-out.svg?raw';
import { signal } from '@preact/signals';
import { persisted, session } from '../../app/state';
import type { Session } from '../../app/session';
import { registerTool, type ToolEvent } from '../../app/tools';
import { dpr, fit, panBy, stageSize, xform, zoomAt, zoomStep } from '../../app/view';
import { Btn, Check, Num } from '../../ui/kit';
import { commandEntries, openMenu } from '../../ui/Menu';
import { pill, polygon } from './draw';

/** Hand, rotate view and zoom. They only touch the view, so they also work during a transform or crop. */
function fill(s: Session): void {
  const d = s.doc.peek(), { w, h } = stageSize.peek(), v = s.view.peek(), c = Math.abs(Math.cos(v.rot)), k = Math.abs(Math.sin(v.rot));
  zoomAt(s, Math.max(w / (d.width * c + d.height * k), h / (d.width * k + d.height * c)) * dpr());
  s.view.value = { ...s.view.peek(), cx: d.width / 2, cy: d.height / 2 };
}
const FitButtons = () => {
  const go = (f: (s: Session) => void) => () => { const s = session.peek(); if (s) f(s); };
  return <><Btn onClick={go(s => zoomAt(s, 1))}>100%</Btn><Btn onClick={go(fit)}>Fit Screen</Btn><Btn onClick={go(fill)}>Fill Screen</Btn></>;
};

let at: { x: number; y: number } | null = null;
registerTool({
  id: 'hand', name: 'Hand Tool', group: 'hand', icon: handIcon, cursor: () => (at ? 'grabbing' : 'grab'), Options: FitButtons,
  down(e) { at = { x: e.sx, y: e.sy }; },
  move(e, s) { if (at) { panBy(s, e.sx - at.x, e.sy - at.y); at = { x: e.sx, y: e.sy }; } },
  up() { at = null; }, cancel() { at = null; },
});

const zoomOut = signal(false), scrubby = persisted('zoom.scrubby', true);
let alt = false;
let zoom: { e: ToolEvent; z: number; moved: boolean; x: number; y: number } | null = null;
registerTool({
  id: 'zoom', name: 'Zoom Tool', group: 'zoom', icon: zoomIcon, cursor: () => (zoomOut.value !== alt ? 'zoom-out' : 'zoom-in'),
  Options: () => <>
    <Btn icon={zoomInIcon} title="Zoom in" active={!zoomOut.value} onClick={() => { zoomOut.value = false; }} /><Btn icon={zoomOutIcon} title="Zoom out" active={zoomOut.value} onClick={() => { zoomOut.value = true; }} />
    <Check checked={scrubby.value} onChange={v => { scrubby.value = v; }} title="Drag right to zoom in, left to zoom out">Scrubby Zoom</Check><FitButtons />
  </>,
  hover(e) { alt = e.alt; },
  down(e, s) { if (e.button) { openMenu(commandEntries(['view.fit', 'view.actual', null, 'view.zoomIn', 'view.zoomOut']), { x: e.raw.clientX, y: e.raw.clientY }); return; } alt = e.alt; zoom = { e, z: s.view.peek().zoom, moved: false, x: e.sx, y: e.sy }; },
  move(e, s) {
    if (!zoom) return;
    zoom.x = e.sx; zoom.y = e.sy; zoom.moved ||= Math.hypot(e.sx - zoom.e.sx, e.sy - zoom.e.sy) > 3;
    if (zoom.moved && scrubby.peek()) zoomAt(s, zoom.z * Math.exp((e.sx - zoom.e.sx) * 0.01), zoom.e.sx, zoom.e.sy);
  },
  up(e, s) {
    const z = zoom;
    zoom = null;
    if (!z) return;
    if (!z.moved) { zoomStep(s, zoomOut.peek() !== e.alt ? -1 : 1, e.sx, e.sy); return; }
    if (scrubby.peek()) return;
    // Marquee: fill the window with the dragged box.
    const { w, h } = stageSize.peek(), bw = Math.abs(e.sx - z.e.sx), bh = Math.abs(e.sy - z.e.sy), v = s.view.peek(), c = xform(v).toDoc((e.sx + z.e.sx) / 2, (e.sy + z.e.sy) / 2);
    s.view.value = { ...v, cx: c.x, cy: c.y };
    zoomAt(s, v.zoom * Math.min(w / Math.max(4, bw), h / Math.max(4, bh)));
  },
  cancel() { zoom = null; },
  overlay(g) {
    if (!zoom?.moved || scrubby.peek()) return;
    const { e, x, y } = zoom;
    polygon(g, [{ x: e.sx, y: e.sy }, { x, y: e.sy }, { x, y }, { x: e.sx, y }], '#fff');
  },
});

const deg = (r: number) => { const d = (((r * 180) / Math.PI) % 360 + 540) % 360 - 180; return Math.round(d * 10) / 10; };
let turn: { a: number; rot: number } | null = null;
const centreAngle = (e: ToolEvent) => { const { w, h } = stageSize.peek(); return Math.atan2(e.sy - h / 2, e.sx - w / 2); };
const setRot = (s: Session, rot: number) => { s.view.value = { ...s.view.peek(), rot }; };
registerTool({
  id: 'rotate', name: 'Rotate View Tool', group: 'rotate', icon: rotateIcon, cursor: () => (turn ? 'grabbing' : 'grab'),
  Options: () => {
    const s = session.value;
    return s && <><Num label="Rotation Angle" value={deg(s.view.value.rot)} unit={'\u00b0'} step={0.1} width={58} onInput={v => setRot(s, (v * Math.PI) / 180)} /><Btn onClick={() => setRot(s, 0)}>Reset View</Btn></>;
  },
  down(e, s) { turn = { a: centreAngle(e), rot: s.view.peek().rot }; },
  move(e, s) {
    if (!turn) return;
    const r = turn.rot + centreAngle(e) - turn.a, step = Math.PI / 12;
    setRot(s, e.shift ? Math.round(r / step) * step : r);
  },
  up() { turn = null; }, cancel(s) { if (turn) setRot(s, turn.rot); turn = null; },
  overlay(g, v) {
    if (!turn) return;
    g.translate(v.w / 2, v.h / 2);
    for (const [c, w] of [['#0008', 4], ['#fff', 1.5]] as const) {
      g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.arc(0, 0, 58, 0, 7);
      for (let i = 0; i < 24; i++) { const a = v.rot + (i * Math.PI) / 12, k = i % 6 ? 53 : 46; g.moveTo(Math.cos(a) * k, Math.sin(a) * k); g.lineTo(Math.cos(a) * 58, Math.sin(a) * 58); }
      g.stroke();
    }
    g.rotate(v.rot);
    g.fillStyle = '#e5484d'; g.beginPath(); g.moveTo(0, -44); g.lineTo(8, 0); g.lineTo(-8, 0); g.fill();
    g.fillStyle = '#f4f4f4'; g.beginPath(); g.moveTo(0, 44); g.lineTo(8, 0); g.lineTo(-8, 0); g.fill();
    g.rotate(-v.rot); g.translate(-v.w / 2, -v.h / 2);
    pill(g, v, v.w / 2 - 22, v.h / 2 + 68, [`${deg(v.rot)}\u00b0`]);
  },
});
