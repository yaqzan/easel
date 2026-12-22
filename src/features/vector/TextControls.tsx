import alignCenter from 'lucide-static/icons/text-align-center.svg?raw';
import alignJustify from 'lucide-static/icons/text-align-justify.svg?raw';
import alignLeft from 'lucide-static/icons/text-align-start.svg?raw';
import alignRight from 'lucide-static/icons/text-align-end.svg?raw';
import boldIcon from 'lucide-static/icons/bold.svg?raw';
import capsIcon from 'lucide-static/icons/case-upper.svg?raw';
import italicIcon from 'lucide-static/icons/italic.svg?raw';
import panelIcon from 'lucide-static/icons/settings-2.svg?raw';
import smallCapsIcon from 'lucide-static/icons/case-sensitive.svg?raw';
import strikeIcon from 'lucide-static/icons/strikethrough.svg?raw';
import subIcon from 'lucide-static/icons/subscript.svg?raw';
import superIcon from 'lucide-static/icons/superscript.svg?raw';
import underlineIcon from 'lucide-static/icons/underline.svg?raw';
import type { Justification, LayerTextData, TextStyle } from 'ag-psd';
import { useEffect, useRef, useState } from 'preact/hooks';
import { fg } from '../../app/state';
import { psdColor } from '../../core/color';
import type { RGB } from '../../core/model';
import { clearTextCaches, facesOf, fontFace, fontFamilies, hasLocalFonts, psName, quote, setLocalFonts } from '../../core/vector';
import { Btn, Icon, Num, Sel, Swatch } from '../../ui/kit';
import { Popover } from './Popover';
import { applyPara, applyStyle, applyText, defaults, fontsTick, textTarget } from './textEdit';

type AA = NonNullable<LayerTextData['antiAlias']>;
const AAS: readonly [AA, string][] = [['none', 'None'], ['sharp', 'Sharp'], ['crisp', 'Crisp'], ['strong', 'Strong'], ['smooth', 'Smooth']];

interface FontAccess { queryLocalFonts?(): Promise<{ family: string; style: string; postscriptName: string }[]> }
let asked = false;
/** Ask for the full font list. Without permission the common fonts that are installed stay on offer. */
async function loadFonts(): Promise<void> {
  const w = window as FontAccess;
  if (asked || hasLocalFonts() || !w.queryLocalFonts) return;
  asked = true;
  try { const list = await w.queryLocalFonts(); if (list.length) { setLocalFonts(list); clearTextCaches(); fontsTick.value++; } } catch { /* denied */ }
}
/** Once allowed, later visits get the list without asking. */
export async function loadFontsIfAllowed(): Promise<void> {
  try { if ((await navigator.permissions.query({ name: 'local-fonts' as PermissionName })).state === 'granted') await loadFonts(); } catch { /* unknown permission */ }
}

/** Current values and setters for the layer (or selection, or defaults for new text) the controls act on. */
function useType(layerId?: number) {
  fontsTick.value;
  const t = textTarget(layerId), d = defaults.value, st: TextStyle = t?.style ?? { ...d.style, fillColor: fg.value }, k = t?.scale ?? 1;
  const put = (p: Partial<TextStyle>, step: string, live = false) => applyStyle(p, step, live, layerId);
  return {
    t, st, k, put, face: st.font ? fontFace(st.font.name) : null, just: t?.para.justification ?? d.justification, aa: t?.text.antiAlias ?? d.antiAlias,
    para: (p: { justification?: Justification }) => applyPara(p, false, layerId),
    /** Live + final handlers for a number. */
    num: (key: keyof TextStyle, unit = 1, extra: Partial<TextStyle> = {}) => ({ onInput: (v: number) => put({ [key]: v / unit, ...extra }, key, true), onCommit: (v: number) => { if (Number.isFinite(v)) put({ [key]: v / unit, ...extra }, key); } }),
  };
}
type T = ReturnType<typeof useType>;

function FontList({ now, pick }: { now?: string; pick(family: string): void }) {
  const [q, setQ] = useState(''), [at, setAt] = useState(-1), ul = useRef<HTMLUListElement>(null), input = useRef<HTMLInputElement>(null);
  fontsTick.value;
  const all = fontFamilies(), words = q.toLowerCase().split(/\s+/), list = all.filter(f => words.every(w => f.toLowerCase().includes(w)));
  useEffect(() => { input.current?.focus(); const i = all.indexOf(now ?? ''); setAt(i); ul.current?.children[i]?.scrollIntoView({ block: 'center' }); }, [all.length]);
  const go = (i: number) => { const k = Math.max(0, Math.min(list.length - 1, i)); setAt(k); ul.current?.children[k]?.scrollIntoView({ block: 'nearest' }); };
  return (
    <div class="v-fonts">
      <input type="search" ref={input} value={q} placeholder="Search fonts" aria-label="Search fonts" onInput={e => { setQ(e.currentTarget.value); setAt(0); }}
        onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); go(at + 1); } else if (e.key === 'ArrowUp') { e.preventDefault(); go(at - 1); } else if (e.key === 'Enter' && list[at]) { e.preventDefault(); pick(list[at]); } }} />
      <ul ref={ul} role="listbox" aria-label="Fonts">{list.map((f, i) => (
        <li key={f} role="option" aria-selected={f === now} class={`${i === at ? 'at' : ''}${f === now ? ' on' : ''}`} onPointerMove={() => i !== at && setAt(i)} onClick={() => pick(f)}><span>{f}</span><b style={{ fontFamily: quote(f) }}>Sample</b></li>
      ))}</ul>
      {!list.length && <p class="v-note">No font matches.</p>}
      {!hasLocalFonts() && <p class="v-note">Showing common fonts. Allow font access in the browser to list every installed font.</p>}
    </div>
  );
}
function FontFields({ x, wide }: { x: T; wide?: boolean }) {
  const styles = x.face ? facesOf(x.face.family) : [], cur = x.face && (styles.find(s => s.ps && s.ps === x.face!.ps) ?? styles.find(s => s.weight === x.face!.weight && s.italic === x.face!.italic && s.stretch === x.face!.stretch));
  const pick = (family: string) => {
    // Keep bold or italic when the new family has it.
    const list = facesOf(family), f = list.find(s => s.weight === x.face?.weight && s.italic === x.face?.italic) ?? list.find(s => s.weight === 400 && !s.italic) ?? list[0];
    x.put({ font: { name: psName(family, f.style) } }, 'font');
  };
  return (
    <>
      <Popover class={`v-font${wide ? ' wide' : ''}`} width={290} title="Font" onOpen={() => void loadFonts()} label={<><span>{x.face?.family ?? 'Mixed'}</span><i>{'\u25be'}</i></>}>
        {close => <FontList now={x.face?.family} pick={f => { pick(f); close(); }} />}
      </Popover>
      <Sel title="Font style" width={wide ? 122 : 104} value={cur?.style ?? x.face?.style ?? ''} disabled={!x.face} options={[...(x.face && !cur ? [[x.face.style, x.face.style] as const] : []), ...styles.map(s => [s.style, s.style] as const)]}
        onChange={v => x.put({ font: { name: psName(x.face!.family, v) } }, 'font')} />
    </>
  );
}
const Size = ({ x }: { x: T }) => <Num label="Size" title="Font size in pixels" unit=" px" width={58} min={0.1} max={9999} step={0.5} value={(x.st.fontSize ?? NaN) * x.k} {...x.num('fontSize', x.k)} />;
const Smoothing = ({ x, layerId }: { x: T; layerId?: number }) => <Sel title="Edge smoothing" label="Edges" value={AAS.some(a => a[0] === x.aa) ? x.aa : 'smooth'} options={AAS} onChange={v => applyText({ antiAlias: v }, 'edges', layerId)} />;
function Align({ x, all }: { x: T; all?: boolean }) {
  const b = (j: Justification, icon: string, title: string) => <Btn icon={icon} title={title} active={x.just === j} onClick={() => x.para({ justification: j })} />;
  return <span class="v-seg">{b('left', alignLeft, 'Align left')}{b('center', alignCenter, 'Align center')}{b('right', alignRight, 'Align right')}{all && b('justify-left', alignJustify, 'Justify (box text)')}</span>;
}
const Color = ({ x }: { x: T }) => <Swatch title="Text color" color={psdColor(x.st.fillColor)} onInput={c => { if (x.t) x.put({ fillColor: c }, 'color', true); }} onCommit={(c: RGB) => { if (x.t) x.put({ fillColor: c }, 'color'); else fg.value = c; }} />;
function Character({ x }: { x: T }) {
  const { st, k } = x, pct = (key: 'horizontalScale' | 'verticalScale', label: string) => <Num label={label} unit="%" width={56} min={1} max={1000} value={(st[key] ?? NaN) * 100} {...x.num(key, 100)} />;
  // Leaving the field untouched must not turn automatic leading into a number.
  const touched = useRef(false), auto = st.autoLeading !== false || !st.leading, toggle = (key: 'fauxBold' | 'fauxItalic' | 'underline' | 'strikethrough', icon: string, title: string) => <Btn icon={icon} title={title} active={!!st[key]} onClick={() => x.put({ [key]: !st[key] }, key)} />;
  const oneOf = (key: 'fontCaps' | 'fontBaseline', v: number, icon: string, title: string) => <Btn icon={icon} title={title} active={st[key] === v} onClick={() => x.put({ [key]: st[key] === v ? 0 : v }, key)} />;
  return (
    <>
      <div class="v-grid">
        <Num label="Leading" title="Space between baselines. 0 is automatic." unit={auto ? ' auto' : ' px'} width={64} min={0} max={9999} step={0.5} value={(auto ? (st.fontSize ?? NaN) * (x.t?.para.autoLeading ?? 1.2) : st.leading ?? NaN) * k}
          onInput={v => { touched.current = true; x.put({ autoLeading: !v, leading: v / k }, 'leading', true); }} onCommit={v => { if (touched.current) x.put({ autoLeading: auto || !v, leading: auto ? 0 : v / k }, 'leading'); touched.current = false; }} />
        <Num label="Tracking" title="Space between letters, in thousandths of the size" width={56} min={-1000} max={10000} value={st.tracking ?? NaN} {...x.num('tracking')} />
        {pct('verticalScale', 'Height')}{pct('horizontalScale', 'Width')}
        <Num label="Baseline" title="Raise or lower the letters" unit=" px" width={64} min={-9999} max={9999} step={0.5} value={(st.baselineShift ?? NaN) * k} {...x.num('baselineShift', k)} />
      </div>
      <span class="v-seg">
        {toggle('fauxBold', boldIcon, 'Faux bold')}{toggle('fauxItalic', italicIcon, 'Faux italic')}{oneOf('fontCaps', 2, capsIcon, 'All caps')}{oneOf('fontCaps', 1, smallCapsIcon, 'Small caps')}
        {oneOf('fontBaseline', 1, superIcon, 'Superscript')}{oneOf('fontBaseline', 2, subIcon, 'Subscript')}{toggle('underline', underlineIcon, 'Underline')}{toggle('strikethrough', strikeIcon, 'Strikethrough')}
      </span>
    </>
  );
}

/** Options bar of the type tool. */
export function TextBar() {
  const x = useType();
  return <><FontFields x={x} /><Size x={x} /><Smoothing x={x} /><Align x={x} /><Color x={x} /><Popover title="Character settings" width={300} label={<><Icon svg={panelIcon} />Character</>}>{() => <div class="v-props"><Character x={x} /></div>}</Popover></>;
}
/** Properties panel for a text layer. */
export function TextProperties({ layerId }: { layerId: number }) {
  const x = useType(layerId);
  if (!x.t) return null;
  return (
    <div class="v-props">
      <FontFields x={x} wide />
      <div class="v-row"><Size x={x} /><Color x={x} /></div>
      <Character x={x} />
      <div class="v-row"><Align x={x} all={x.t.text.shapeType === 'box'} /></div>
      <Smoothing x={x} layerId={layerId} />
    </div>
  );
}
