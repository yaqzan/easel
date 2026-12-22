import alignBottom from 'lucide-static/icons/align-end-horizontal.svg?raw';
import alignH from 'lucide-static/icons/align-center-vertical.svg?raw';
import alignLeft from 'lucide-static/icons/align-start-vertical.svg?raw';
import alignRight from 'lucide-static/icons/align-end-vertical.svg?raw';
import alignTop from 'lucide-static/icons/align-start-horizontal.svg?raw';
import alignV from 'lucide-static/icons/align-center-horizontal.svg?raw';
import distH from 'lucide-static/icons/align-horizontal-space-between.svg?raw';
import distV from 'lucide-static/icons/align-vertical-space-between.svg?raw';
import moveIcon from 'lucide-static/icons/move.svg?raw';
import { isEnabled, run } from '../../app/commands';
import { TABLE, type CommandId } from '../../app/commandTable';
import type { Session } from '../../app/session';
import { notify, persisted, showExtras } from '../../app/state';
import { borrowed, modal, registerTool, type ToolEvent } from '../../app/tools';
import { panBy, xform } from '../../app/view';
import { contains, corners, translation, type Rect } from '../../core/geom';
import { activeLayer, activeLayers, cloneLayer, locate, rasterLayer, setImage, walk, type Doc, type Layer, type RasterLayer } from '../../core/model';
import { Btn, Check, Sel } from '../../ui/kit';
import { openMenu } from '../../ui/Menu';
import { isBackground } from '../layers/ops';
import { constrain45, handle, outline, pill } from './draw';
import { floatDoc, lift, moveMaskPixels, pasteOver, remember, visibleIn, type Float } from './float';
import { beginFrom, handleCursor } from './free';
import { join, lockReason, replaceLayers, setMask, transformBounds, transformLayer } from './layers';
import { layersAt, pickLayer } from './pick';
import { stitch } from './stitch';
import { drawHits, snapMove, targets, type Hit, type Targets } from './snap';

const autoSelect = persisted('move.autoSelect', true), pickKind = persisted<'layer' | 'group'>('move.pick', 'layer'), controls = persisted('move.controls', false);

/** Something movable. `at` builds the document for an offset: cheap while dragging, exact when final. */
interface Load { label: string; box: Rect | null; skip: Set<number>; at(dx: number, dy: number, final: boolean): Doc }

const same = (l: Layer) => l.name + (/ copy( \d+)?$/.test(l.name) ? '' : ' copy');
/** Copies go right above their originals, but never between a clipping base and what is clipped to it. */
function duplicate(d: Doc, layers: readonly Layer[]): { d: Doc; layers: Layer[] } {
  const copies = new Map(layers.map(l => [l.id, cloneLayer(l, same(l))])), wait: Layer[] = [];
  const go = (ls: readonly Layer[]): readonly Layer[] => {
    const out: Layer[] = [];
    for (const l of ls) {
      if (!l.clip) out.push(...wait.splice(0));
      const c = copies.get(l.id);
      out.push(l.kind === 'group' && !c ? { ...l, children: nested(l.children) } : l);
      if (c) { if (l.clip) out.push(c); else wait.push(c); }
    }
    out.push(...wait.splice(0));
    return out;
  };
  const nested = (ls: readonly Layer[]) => { const kept = wait.splice(0), r = go(ls); wait.push(...kept); return r; };
  const next = { ...d, layers: go(d.layers), active: [...copies.values()].map(l => l.id) };
  return { d: next, layers: [...copies.values()] };
}

/** What a drag with the move tool would move right now, or a sentence saying why nothing can. */
function load(s: Session, copy: boolean): Load | string {
  const d = s.committed.peek(), l = activeLayer(d), ls = activeLayers(d), skip = new Set<number>();
  const sel = d.selection;
  if (s.quickMask.peek()) {
    if (!sel) return 'The quick mask is empty.';
    return { label: 'Move', box: sel.bounds(), skip, at: (x, y) => ({ ...d, selection: sel.translate(x, y) }) };
  }
  if (!l) return 'Select a layer first.';
  walk(ls, c => { skip.add(c.id); });
  if (s.editMask.peek() && l.mask && ls.length === 1 && (sel || !l.mask.linked)) {
    const mask = l.mask.image, why = lockReason(d, [l]);
    if (why) return why;
    if (!sel) return { label: 'Move', box: mask.bounds(), skip, at: (x, y) => setMask(d, l.id, { image: mask.translate(x, y) }) };
    return { label: 'Move', box: sel.bounds(), skip: new Set(), at: (x, y) => ({ ...setMask(d, l.id, { image: moveMaskPixels(mask, sel, i => i.translate(x, y)) }), selection: sel.translate(x, y) }) };
  }
  if (sel && ls.length === 1 && l.kind === 'raster') {
    if (!l.visible) return `"${l.name}" is hidden.`;
    if (l.lockPixels || (l.lockPosition && !isBackground(d, l))) return `"${l.name}" is locked.`;
    if (!visibleIn(l.image, sel)) return 'The selected area is empty on this layer.';
    const f = lift(d, l, copy);
    if (!f.image.bounds()) return 'The selected area is empty on this layer.';
    return moveFloat(d, l, f);
  }
  const why = lockReason(d, ls);
  if (why && !copy) return why;
  const from = copy ? duplicate(d, ls) : { d, layers: ls };
  const free = copy ? from.layers.map((x, i) => ({ ...x, lockPosition: false, lockAlpha: x.lockAlpha && !isBackground(d, ls[i]) }) as Layer) : from.layers;
  return { label: copy ? 'Duplicate Layer' : 'Move', box: free.reduce<Rect | null>((r, x) => join(r, transformBounds(x)), null), skip: copy ? new Set(free.map(x => x.id)) : skip, at: (x, y) => replaceLayers(from.d, free.map(n => transformLayer(n, translation(x, y)))) };
}
function moveFloat(d: Doc, l: RasterLayer, f: Float): Load {
  const sel = d.selection!, piece = rasterLayer(l.name, f.image);
  return {
    label: 'Move', box: f.image.bounds(), skip: new Set(),
    at(x, y, final) {
      const image = f.image.translate(x, y), selection = sel.translate(x, y);
      if (!final) return { ...floatDoc(d, l, f, { ...piece, image }), selection };
      const next = { ...setImage(d, l.id, pasteOver(f.hole, image, l.lockAlpha)), selection };
      remember(next, l.id, { hole: f.hole, image }, selection);
      return next;
    },
  };
}

interface Drag { s: Session; from: ToolEvent; what: Load; t: Targets; dx: number; dy: number; hits: Hit[]; last: ToolEvent; queued: boolean; live: boolean }
/** Why the thing just pressed can't move. Said only if it is dragged: a click to select it is fine. */
let refusal: string | null = null;
/** Where the button went down, until it moves; and what to do if it never does. */
let press: ToolEvent | null = null, click: (() => void) | null = null;
/** Pushing the canvas around: the last pointer position. */
let pan: ToolEvent | null = null;
/** What a press here would take hold of. A selected layer can be held by its faintest pixel, and text by the gaps between its letters. */
function under(d: Doc, e: ToolEvent): Layer | null {
  const hit = pickLayer(d, e.x, e.y, pickKind.peek() === 'group');
  if (hit) return hit;
  return activeLayers(d).find(l => {
    if (l.kind === 'group' || l.kind === 'adjustment' || !l.visible || l.lockPosition) return false;
    const b = l.kind === 'text' && l.image.bounds();
    return b ? contains(b, e.x, e.y) : l.image.at(Math.floor(e.x), Math.floor(e.y), 3) > 0;
  }) ?? null;
}
/** Is the layer, or a group it is in, selected? */
function selected(d: Doc, l: Layer): boolean {
  for (let at = locate(d, l.id); at; at = at.parent && locate(d, at.parent.id)) if (d.active.includes(at.layer.id)) return true;
  return false;
}
let drag: Drag | null = null, forward: ReturnType<typeof beginFrom> = null;

function step(d: Drag): void {
  d.queued = false;
  if (drag !== d) return;
  const e = d.last, { scale } = xform(d.s.view.peek());
  let dx = e.x - d.from.x, dy = e.y - d.from.y;
  if (!d.live && Math.hypot(e.sx - d.from.sx, e.sy - d.from.sy) < 3) return;
  d.live = true;
  if (e.shift) ({ x: dx, y: dy } = constrain45(dx, dy));
  dx = Math.round(dx); dy = Math.round(dy);
  d.hits = [];
  if (!e.ctrl && d.what.box) {
    const r = snapMove(d.what.box, dx, dy, d.t, scale);
    // A constrained drag may only snap along its own direction.
    if (!e.shift || (!dx && r.dx === dx) || (!dy && r.dy === dy)) ({ dx, dy, hits: d.hits } = r);
  }
  if (dx === d.dx && dy === d.dy && d.s.previewing) return;
  d.dx = dx; d.dy = dy;
  d.s.preview(d.what.at(dx, dy, false));
}
const drop = () => { drag?.s.preview(null); drag = null; refusal = null; press = click = pan = null; };

const ALIGN: [CommandId, string][] = [['layer.alignLeft', alignLeft], ['layer.alignCenterH', alignH], ['layer.alignRight', alignRight], ['layer.alignTop', alignTop], ['layer.alignCenterV', alignV], ['layer.alignBottom', alignBottom], ['layer.distributeH', distH], ['layer.distributeV', distV]];
const Options = () => <>
  <Check checked={autoSelect.value} onChange={v => { autoSelect.value = v; }} title="Click any part of the picture to select its layer. Hold Ctrl to turn this around for one click.">Auto-Select:</Check>
  <Sel value={pickKind.value} options={[['layer', 'Layer'], ['group', 'Group']]} onChange={v => { pickKind.value = v; }} />
  <Check checked={controls.value} onChange={v => { controls.value = v; }}>Show Transform Controls</Check>
  <span class="k-row" style={{ gap: 2 }}>{ALIGN.map(([id, icon]) => <Btn key={id} icon={icon} disabled={!isEnabled(id)} title={(id.startsWith('layer.align') ? 'Align ' : '') + TABLE[id].label} onClick={() => void run(id)} />)}</span>
</>;

/** Bounds shown by Show Transform Controls. */
function box(s: Session): Rect | null {
  if (!controls.value || !showExtras.value || modal.value) return null;
  const d = s.doc.value;
  return activeLayers(d).reduce<Rect | null>((r, l) => join(r, transformBounds(l)), null);
}
let cursor: string | null = null, burst = { at: 0, n: 0 };

registerTool({
  id: 'move', name: 'Move Tool', group: 'move', icon: moveIcon, Options, cursor: () => (pan ? 'grabbing' : cursor ?? 'move'),
  down(e, s) {
    if (modal.peek()) return;
    if (e.button) {
      // Every layer under the pointer, to reach one that others cover.
      const { active } = s.committed.peek(), under = layersAt(s.committed.peek(), e.x, e.y);
      if (under.length) openMenu(under.map(l => ({ label: l.name, checked: active.includes(l.id), run: () => s.setActive([l.id]) })), { x: e.raw.clientX, y: e.raw.clientY });
      return;
    }
    if (box(s) && (forward = beginFrom(e, s))) return;
    const d = s.committed.peek();
    // Ctrl flips auto-select, unless Ctrl is what brought the move tool up. Selected pixels belong to the active layer, so there it takes a real Ctrl+click.
    const flip = e.ctrl && borrowed.peek() !== 'move', auto = d.selection ? flip : autoSelect.peek() !== flip;
    click = null;
    if (auto && !s.quickMask.peek()) {
      const hit = under(d, e);
      const on = (ids: readonly number[]) => () => s.setActive(ids);
      if (!hit) {
        // Background: a drag pushes the whole canvas around, a click selects what is here. With a key held it's still about the selected layers.
        const locked = layersAt(d, e.x, e.y)[0];
        if (locked && !e.shift && !e.alt) click = on([locked.id]);
        if (!e.shift && !e.alt && !e.ctrl) { press = pan = e; return; }
      } else if (selected(d, hit)) {
        // Part of the selection already: a drag takes all of it along, a click narrows it down.
        if (e.shift) { if (d.active.includes(hit.id)) click = on(d.active.filter(i => i !== hit.id)); }
        else if (d.active.length > 1 || d.active[0] !== hit.id) click = on([hit.id]);
      } else s.setActive(e.shift ? [...d.active, hit.id] : [hit.id]);
    }
    press = e; cursor = null;
    const what = load(s, e.alt);
    if (typeof what === 'string') { refusal = what; return; }
    drag = { s, from: e, what, t: targets(s.committed.peek(), xform(s.view.peek()).scale, what.skip), dx: 0, dy: 0, hits: [], last: e, queued: false, live: false };
  },
  move(e, s) {
    if (forward) { forward.move(e, s); return; }
    if (press && Math.hypot(e.sx - press.sx, e.sy - press.sy) >= 3) { press = click = null; if (refusal) notify(refusal); refusal = null; }
    if (pan) { if (!press) { panBy(s, e.sx - pan.sx, e.sy - pan.sy); pan = e; } return; }
    const d = drag;
    if (!d) return;
    d.last = e;
    // Several samples arrive per frame; only the newest matters.
    if (!d.queued) { d.queued = true; queueMicrotask(() => step(d)); }
  },
  up(e, s) {
    if (forward) { forward.up(e, s); forward = null; return; }
    const d = drag, then = click;
    if (!d) { drop(); then?.(); return; }
    d.last = e; step(d);
    const next = d.live && (d.dx || d.dy) ? d.what.at(d.dx, d.dy, true) : null;
    drop();
    if (next) s.commit(d.what.label, next); else if (!d.live) then?.();
  },
  cancel(s) { if (forward) { forward.cancel(s); forward = null; } drop(); },
  deactivate: drop,
  hover(e, s) {
    cursor = box(s) ? handleCursor(e, s) : null;
    const d = s.committed.peek();
    if (!cursor && autoSelect.peek() && !d.selection && !modal.peek() && !s.quickMask.peek() && !e.shift && !e.alt && !e.ctrl && !under(d, e)) cursor = 'grab';
  },
  key(e, s) {
    const dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (e.key === 'Escape' && drag) { drop(); return true; }
    if (!dir || modal.peek()) return false;
    const n = e.shiftKey ? 10 : 1, what = load(s, e.altKey);
    if (typeof what === 'string') { notify(what); return true; }
    // A run of presses is one undo step; a pause starts the next.
    if (performance.now() - burst.at > 800) burst.n++;
    burst.at = performance.now();
    s.commit(e.altKey ? what.label : 'Nudge', what.at(dir[0] * n, dir[1] * n, true), e.altKey ? undefined : `${burst.n}`);
    return true;
  },
  overlay(g, v, s) {
    // What is selected, unless a pixel selection already shows its own outline. Not for a Ctrl that may just be the start of Ctrl+S.
    const d = s.doc.peek();
    if (showExtras.peek() && !modal.peek() && !d.selection && !s.quickMask.peek() && (drag?.live || borrowed.peek() !== 'move')) stitch(g, v, d, activeLayers(d), !!drag?.live);
    const b = drag?.live ? null : box(s);
    if (b) {
      const q = corners(b).map(p => v.toScreen(p.x, p.y));
      outline(g, q);
      q.forEach((p, i) => { const n = q[(i + 1) % 4]; handle(g, p); handle(g, { x: (p.x + n.x) / 2, y: (p.y + n.y) / 2 }); });
    }
    if (!drag?.live) return;
    const { what, dx, dy, last, hits } = drag;
    if (what.box && showExtras.peek()) drawHits(g, v, hits, { ...what.box, x: what.box.x + dx, y: what.box.y + dy }, s.doc.peek());
    pill(g, v, last.sx + 16, last.sy + 18, [`\u0394X ${dx} px`, `\u0394Y ${dy} px`]);
  },
});
