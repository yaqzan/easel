import { persisted, showPanels } from '../app/state';

export type PanelId = 'color' | 'swatches' | 'navigator' | 'properties' | 'adjustments' | 'layers' | 'history';
/** Dock groups, top to bottom. The last one takes the space that is left. */
export const GROUPS: readonly (readonly PanelId[])[] = [['color', 'swatches', 'navigator'], ['properties', 'adjustments'], ['layers', 'history']];
export const TITLES: Record<PanelId, string> = { color: 'Color', swatches: 'Swatches', navigator: 'Navigator', properties: 'Properties', adjustments: 'Adjustments', layers: 'Layers', history: 'History' };

export const dock = persisted('dock', { width: 304, heights: [186, 206, 0], tab: ['color', 'properties', 'layers'] as PanelId[], closed: [false, false, false] });
const groupOf = (id: PanelId) => GROUPS.findIndex(g => g.includes(id));
const at = <T,>(list: readonly T[], i: number, v: T) => list.map((x, k) => (k === i ? v : x));

export const panelOpen = (id: PanelId) => { const g = groupOf(id), d = dock.value; return showPanels.value && d.tab[g] === id && !d.closed[g]; };
export function showPanel(id: PanelId): void { const g = groupOf(id), d = dock.peek(); showPanels.value = true; dock.value = { ...d, tab: at(d.tab, g, id), closed: at(d.closed, g, false) }; }
export function togglePanel(id: PanelId): void { if (panelOpen(id)) collapse(groupOf(id), true); else showPanel(id); }
export function collapse(g: number, closed: boolean): void { dock.value = { ...dock.peek(), closed: at(dock.peek().closed, g, closed) }; }
export function setHeight(g: number, h: number): void { dock.value = { ...dock.peek(), heights: at(dock.peek().heights, g, Math.max(80, h)) }; }
