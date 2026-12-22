import icon from 'lucide-static/icons/pipette.svg?raw';
import type { Session } from '../../app/session';
import { bg, fg, persisted } from '../../app/state';
import { borrowed, registerTool, toolId, type ToolEvent } from '../../app/tools';
import { compositeDoc } from '../../core/composite';
import { css } from '../../core/color';
import { activeLayer, docRect, hasPixels, type RGB } from '../../core/model';
import { intersect, isEmpty } from '../../core/geom';
import { averageColor } from '../../core/selection/flood';
import { Check, Sel } from '../../ui/kit';
import { capsLock, pointer, track } from './cursor';
import { isBrushTool } from './settings';
import { brushCursor, endResize, moveResize, startResize } from './strokes';

const opts = persisted('eyedropper', { size: '1', layer: 'all', ring: true });
const set = (p: Partial<typeof opts.value>) => { opts.value = { ...opts.peek(), ...p }; };
let ring: { was: RGB; now: RGB } | null = null, target = fg;

function pick(e: ToolEvent, s: Session): RGB | null {
  const n = +opts.peek().size, h = n >> 1, d = s.doc.peek(), r = intersect({ x: Math.floor(e.x) - h, y: Math.floor(e.y) - h, w: n, h: n }, docRect(d)), l = activeLayer(d);
  if (isEmpty(r)) return null;
  const [R, G, B, A] = averageColor(opts.peek().layer === 'current' && l && hasPixels(l) ? l.image.read(r) : compositeDoc(d, r));
  return A ? { r: Math.round(R), g: Math.round(G), b: Math.round(B) } : null;
}
function sample(e: ToolEvent, s: Session) { const c = pick(e, s); if (c && ring) { ring.now = c; target.value = c; } }

function Options() {
  const o = opts.value;
  return (
    <div class="pt-row">
      <Sel label="Sample Size" value={o.size} options={[['1', 'Point Sample'], ['3', '3 by 3 Average'], ['5', '5 by 5 Average'], ['11', '11 by 11 Average'], ['31', '31 by 31 Average']]} onChange={size => set({ size })} />
      <Sel label="Sample" value={o.layer} options={[['all', 'All Layers'], ['current', 'Current Layer']]} onChange={layer => set({ layer })} />
      <Check checked={o.ring} onChange={v => set({ ring: v })}>Show Sampling Ring</Check>
    </div>
  );
}
export function registerEyedropper() {
  registerTool({
    id: 'eyedropper', name: 'Eyedropper Tool', icon, group: 'eyedropper', Options, cursor: 'crosshair',
    down(e, s) {
      track(e);
      // Alt turns a brush into the eyedropper, but Alt+right-drag still resizes that brush.
      const under = toolId.peek();
      if (e.button === 2) { if (borrowed.peek() && e.alt && isBrushTool(under)) startResize(under, e, s); return; }
      if (e.button !== 0) return;
      target = e.alt && !borrowed.peek() ? bg : fg;
      ring = { was: target.peek(), now: target.peek() };
      sample(e, s);
    },
    move(e, s) { track(e); if (!moveResize(e)) sample(e, s); },
    up() { endResize(); ring = null; },
    cancel() { endResize(); if (ring) target.value = ring.was; ring = null; },
    hover: track,
    leave() { pointer.at = null; },
    key(e) { if (!ring) return false; if (e.key === 'Escape') { target.value = ring.was; ring = null; } return true; },
    overlay(g, v) {
      const under = toolId.peek(), p = pointer.at;
      if (borrowed.peek() && isBrushTool(under) && !ring) { brushCursor(g, v, under, true); return; }
      if (!ring || !p || !opts.peek().ring || capsLock.peek()) return;
      // New colour above, the one it replaces below, in a grey ring that keeps neighbours from skewing the eye.
      const arc = (r: number, w: number, c: string, a = 0, b = 2 * Math.PI) => { g.beginPath(); g.arc(p.sx, p.sy, r, a, b); g.lineWidth = w; g.strokeStyle = c; g.stroke(); };
      arc(48, 14, '#8c8c8c'); arc(34, 14, css(ring.now), Math.PI, 2 * Math.PI); arc(34, 14, css(ring.was), 0, Math.PI);
      arc(55, 1, '#000a'); arc(27, 1, '#000a');
    },
  });
}
