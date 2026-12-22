import { useEffect, useRef } from 'preact/hooks';
import { session } from '../app/state';
import { stageSize, xform, zoomAt, zoomStep } from '../app/view';
import { compositeDoc } from '../core/composite';
import type { Doc } from '../core/model';
import { enqueue, fitBox, shrinkDoc } from '../features/layers/thumb';

/** Miniature of a document, redrawn shortly after it changes. */
export function DocThumb({ d, max, maxH = max }: { d: Doc; max: number; maxH?: number }) {
  const ref = useRef<HTMLCanvasElement>(null), box = fitBox(d.width, d.height, max, maxH), last = useRef<unknown>(null);
  useEffect(() => {
    const cv = ref.current!, key = [d.layers, box.w, box.h];
    if (Array.isArray(last.current) && key.every((k, i) => k === (last.current as unknown[])[i])) return;
    last.current = key;
    enqueue(cv, () => {
      const px = compositeDoc(shrinkDoc(d, box.w, box.h));
      for (let i = 0; i < px.length; i += 4) {
        const a = px[i + 3] / 255, p = i >> 2, back = ((((p % box.w) >> 2) + (((p / box.w) | 0) >> 2)) & 1) ? 203 : 255;
        if (a < 1) { for (let c = 0; c < 3; c++) px[i + c] = px[i + c] * a + back * (1 - a); px[i + 3] = 255; }
      }
      cv.getContext('2d')!.putImageData(new ImageData(px, box.w, box.h), 0, 0);
    });
  });
  return <canvas ref={ref} width={box.w} height={box.h} style={{ width: box.w, height: box.h }} />;
}

/** Overview with a box for the visible part: drag to pan, slider to zoom. */
export function NavigatorPanel() {
  const s = session.value, area = useRef<HTMLDivElement>(null);
  if (!s) return null;
  const d = s.doc.value, v = s.view.value, size = stageSize.value, W = 250, H = 118, box = fitBox(d.width, d.height, W, H), k = box.w / d.width, scale = xform(v, size).scale;
  const w = size.w / scale * k, h = size.h / scale * k;
  // Unrotated, the frame stops at the picture's edge so all four sides stay visible.
  const x0 = v.cx * k - w / 2, y0 = v.cy * k - h / 2, l = v.rot ? x0 : Math.max(0, x0), t = v.rot ? y0 : Math.max(0, y0);
  const frame = v.rot ? { left: x0, top: y0, width: w, height: h, transform: `rotate(${-v.rot}rad)` } : { left: l, top: t, width: Math.max(4, Math.min(box.w, x0 + w) - l), height: Math.max(4, Math.min(box.h, y0 + h) - t) };
  const pan = (e: PointerEvent) => { const b = area.current!.getBoundingClientRect(); s.view.value = { ...s.view.peek(), cx: (e.clientX - b.left) / k, cy: (e.clientY - b.top) / k }; };
  return (
    <div class="nav">
      <div class="nav-view" onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); pan(e); }} onPointerMove={e => { if (e.buttons & 1) pan(e); }}>
        <div class="nav-in" ref={area}>
          <DocThumb d={d} max={W} maxH={H} />
          <i class="nav-box" style={frame} />
        </div>
      </div>
      <div class="nav-zoom">
        <button type="button" aria-label="Zoom out" onClick={() => zoomStep(s, -1)}>&minus;</button>
        <input type="range" class="k-range" aria-label="Zoom" min={-6} max={6} step={0.01} value={Math.log2(v.zoom)} onInput={e => zoomAt(s, 2 ** +e.currentTarget.value)} />
        <button type="button" aria-label="Zoom in" onClick={() => zoomStep(s, 1)}>+</button>
      </div>
    </div>
  );
}
