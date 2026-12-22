import chevron from 'lucide-static/icons/chevron-down.svg?raw';
import { useSignalEffect } from '@preact/signals';
import type { ComponentType } from 'preact';
import { useRef } from 'preact/hooks';
import { dialogs } from '../app/dialogs';
import { LayersPanel } from '../features/layers/Panel';
import { ColorPanel, SwatchesPanel } from './Color';
import { HistoryPanel } from './History';
import { NavigatorPanel } from './Navigator';
import { AdjustmentsPanel, PropertiesPanel } from './Properties';
import { Icon } from './kit';
import { collapse, dock, GROUPS, heightOf, setHeight, showPanel, TITLES, type PanelId } from './panels';

const PANELS: Record<PanelId, ComponentType> = { color: ColorPanel, swatches: SwatchesPanel, navigator: NavigatorPanel, properties: PropertiesPanel, adjustments: AdjustmentsPanel, layers: LayersPanel, history: HistoryPanel };

/** Right-hand panels: tabbed groups. Drag the left edge for width, the gaps for height; double-click a tab folds its group. */
export function Dock() {
  const d = dock.value, ref = useRef<HTMLElement>(null);
  // Not read while rendering: that would keep a closed document's panels, and all its pixels, alive.
  useSignalEffect(() => { const el = ref.current; if (el) el.inert = dialogs.value.length > 0; });
  return (
    <aside class="dock" ref={ref} style={{ width: d.width }}>
      <div class="dock-edge" onPointerDown={e => {
        const el = e.currentTarget, x = e.clientX, w = d.width;
        el.setPointerCapture(e.pointerId);
        el.onpointermove = m => { dock.value = { ...dock.peek(), width: Math.max(240, Math.min(560, w + x - m.clientX)) }; };
        el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; };
      }} />
      {GROUPS.map((ids, g) => {
        const closed = d.closed[g], last = g === GROUPS.length - 1, P = PANELS[d.tab[g]];
        return (
          <section key={g} class={`group${closed ? ' closed' : ''}${last ? ' last' : ''}`} style={!last && !closed ? { height: heightOf(d.heights[g], g > 0 && d.closed[g - 1]) } : undefined}>
            <header onDblClick={() => collapse(g, !closed)}>
              {ids.map(id => <button key={id} type="button" role="tab" aria-selected={!closed && d.tab[g] === id} class={d.tab[g] === id ? 'active' : ''} onClick={() => showPanel(id)}>{TITLES[id]}</button>)}
              <button type="button" class={`fold-group${closed ? ' shut' : ''}`} title={closed ? 'Expand' : 'Collapse'} aria-label={closed ? 'Expand' : 'Collapse'} onClick={() => collapse(g, !closed)}><Icon svg={chevron} size={13} /></button>
            </header>
            {!closed && <div class={`panel panel-${d.tab[g]}`}><P /></div>}
            {!closed && !last && <div class="group-edge" onPointerDown={e => {
              const el = e.currentTarget, y = e.clientY, h = el.parentElement!.offsetHeight;
              el.setPointerCapture(e.pointerId);
              el.onpointermove = m => setHeight(g, h + m.clientY - y);
              el.onpointerup = el.onpointercancel = () => { el.onpointermove = el.onpointerup = el.onpointercancel = null; };
            }} />}
          </section>
        );
      })}
    </aside>
  );
}
