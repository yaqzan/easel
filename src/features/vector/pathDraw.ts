import type { BezierPath } from 'ag-psd';
import { showExtras } from '../../app/state';
import type { ViewXform } from '../../app/tools';
import type { Doc } from '../../core/model';
import { segments } from '../../core/vector';
import { workShown } from './pathOps';

/** Overlay drawing for paths, in CSS px. */
type G = CanvasRenderingContext2D;
const BLUE = '#1a8cff';
export function strokeOutline(g: G, v: ViewXform, paths: readonly BezierPath[], color = BLUE): void {
  g.beginPath();
  for (const p of paths) segments(p).forEach((s, i) => {
    const q = [0, 2, 4, 6].map(k => v.toScreen(s[k], s[k + 1]));
    if (!i) g.moveTo(q[0].x, q[0].y);
    g.bezierCurveTo(q[1].x, q[1].y, q[2].x, q[2].y, q[3].x, q[3].y);
  });
  g.lineJoin = 'round';
  g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 3; g.stroke();
  g.strokeStyle = color; g.lineWidth = 1.25; g.stroke();
}
/** Anchors as squares (filled when picked), and handles of picked ones and their neighbours. */
export function drawAnchors(g: G, v: ViewXform, paths: readonly BezierPath[], picked: (path: number, k: number) => boolean, handles = true): void {
  g.lineWidth = 1;
  paths.forEach((p, i) => {
    const n = p.knots.length;
    if (handles) p.knots.forEach((k, j) => {
      const near = picked(i, j) || ((!p.open || j > 0) && picked(i, (j + n - 1) % n)) || ((!p.open || j < n - 1) && picked(i, (j + 1) % n));
      if (!near) return;
      const a = v.toScreen(k.points[2], k.points[3]);
      for (const c of [0, 4]) {
        if (k.points[c] === k.points[2] && k.points[c + 1] === k.points[3]) continue;
        const h = v.toScreen(k.points[c], k.points[c + 1]);
        g.strokeStyle = BLUE; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(h.x, h.y); g.stroke();
        g.fillStyle = '#fff'; g.beginPath(); g.arc(h.x, h.y, 3, 0, 7); g.fill(); g.stroke();
      }
    });
    p.knots.forEach((k, j) => {
      const a = v.toScreen(k.points[2], k.points[3]), x = Math.round(a.x) - 3, y = Math.round(a.y) - 3;
      g.fillStyle = picked(i, j) ? BLUE : '#fff'; g.fillRect(x, y, 6, 6); g.strokeStyle = '#0b5cad'; g.strokeRect(x + 0.5, y + 0.5, 5, 5);
    });
  });
}
/** The work path, for tools that make or use one. */
export function drawWork(g: G, v: ViewXform, d: Doc): void { if (workShown(d) && showExtras.peek()) strokeOutline(g, v, d.path!); }
