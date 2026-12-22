import arrow from 'lucide-static/icons/corner-left-down.svg?raw';
import chevron from 'lucide-static/icons/chevron-right.svg?raw';
import eye from 'lucide-static/icons/eye.svg?raw';
import folder from 'lucide-static/icons/folder.svg?raw';
import folderOpen from 'lucide-static/icons/folder-open.svg?raw';
import link from 'lucide-static/icons/link.svg?raw';
import lock from 'lucide-static/icons/lock-keyhole.svg?raw';
import type { TargetedKeyboardEvent } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { Layer } from '../../core/model';
import { Icon } from '../../ui/kit';
import { LABELS } from './dialogs';
import { effectItems } from './EffectRows';
import { ADJUST } from './icons';
import { Thumb } from './thumb';

export interface RowProps {
  l: Layer; depth: number; on: boolean; main: boolean; target: 'pixels' | 'mask' | null; solo: boolean;
  /** An enclosing group is hidden. */ hidden: boolean;
  /** Something is clipped to it. */ base: boolean;
  renaming: boolean; open: boolean; background: boolean; w: number; h: number; onto: boolean; /** Thumbnails show the whole canvas. */ whole: boolean;
  onRename(text: string | null, step?: 1 | -1): void;
}
/** One layer. The panel handles every pointer event through data-part, so rows hold no handlers of their own. */
export function Row({ l, depth, on, main, target, solo, hidden, base, renaming, open, background, w, h, onto, whole, onRename }: RowProps) {
  const fx = effectItems(l.effects), full = l.lockAlpha && l.lockPixels && l.lockPosition, any = l.lockAlpha || l.lockPixels || l.lockPosition, label = LABELS.find(x => x[0] === l.label)?.[2];
  return (
    <>
      <div class={`lay-row${on ? ' on' : ''}${main ? ' main' : ''}${onto ? ' onto' : ''}${l.visible && !hidden ? '' : ' dim'}`} data-id={l.id} data-kind={l.kind}>
        <span class="eye" data-part="eye" style={label && l.label !== 'none' ? { background: label } : undefined}>{l.visible && <Icon svg={eye} size={15} />}</span>
        {depth > 0 && <span style={{ width: depth * 14 }} class="indent" />}
        {l.clip && <span class="clip"><Icon svg={arrow} size={13} /></span>}
        {l.kind === 'group' && <span class={`fold${l.open ? ' open' : ''}`} data-part="fold"><Icon svg={chevron} size={14} /></span>}
        <span class={`thumb${target === 'pixels' && l.kind !== 'group' ? ' target' : ''}`} data-part="thumb">
          {l.kind === 'group' ? <Icon svg={l.open ? folderOpen : folder} size={18} /> : l.kind === 'adjustment' ? <span class="kind"><Icon svg={ADJUST[l.adj.type].icon} size={17} /></span> : l.kind === 'text' ? <span class="kind text">T</span> : <Thumb image={l.image} w={w} h={h} whole={whole} />}
        </span>
        {l.mask && <>
          <span class={`link${l.mask.linked ? '' : ' off'}`} data-part="link" title={l.mask.linked ? 'Mask moves with the layer' : 'Mask is not linked'}><Icon svg={link} size={11} /></span>
          <span class={`thumb mask${target === 'mask' ? ' target' : ''}${solo ? ' solo' : ''}${l.mask.enabled ? '' : ' off'}`} data-part="mask" title="Layer mask"><Thumb image={l.mask.image} w={w} h={h} whole /></span>
        </>}
        {l.vectorMask && <span class={`thumb mask vector${l.vectorMask.enabled ? '' : ' off'}`} data-part="vmask" title="Vector mask"><Thumb image={l.vectorMask.image} w={w} h={h} whole /></span>}
        {renaming ? <NameField value={l.name} onDone={onRename} /> : <span class={`name${base ? ' base' : ''}${background ? ' bg' : ''}`} title={l.name}><span data-part="name">{l.name}</span></span>}
        {fx.length > 0 && <span class={`fx${l.effects?.disabled ? ' off' : ''}`} data-part="fx">fx</span>}
        {fx.length > 0 && <span class={`fxfold${open ? ' open' : ''}`} data-part="fxfold"><Icon svg={chevron} size={12} /></span>}
        {any && <span class={`lock${full ? '' : ' part'}`} data-part="lock" title={full ? 'Locked' : 'Partly locked'}><Icon svg={lock} size={12} /></span>}
      </div>
      {fx.length > 0 && open && (
        <div class="fx-list" data-id={l.id} style={{ paddingLeft: 44 + depth * 14 }}>
          <div data-fx="all" data-part="fx"><span class="fx-eye" data-part="fxeye">{!l.effects!.disabled && <Icon svg={eye} size={12} />}</span>Effects</div>
          {fx.map(f => <div key={f.key} data-fx={f.key} data-part="fx" class={l.effects!.disabled ? 'dim' : ''}><span class="fx-eye" data-part="fxeye">{f.on && <Icon svg={eye} size={12} />}</span>{f.name}</div>)}
        </div>
      )}
    </>
  );
}
function NameField({ value, onDone }: { value: string; onDone: RowProps['onRename'] }) {
  const ref = useRef<HTMLInputElement>(null), done = useRef(false);
  useLayoutEffect(() => { ref.current!.focus(); ref.current!.select(); }, []);
  const end = (text: string | null, step?: 1 | -1) => { if (!done.current) { done.current = true; onDone(text, step); } };
  const key = (e: TargetedKeyboardEvent<HTMLInputElement>) => {
    const v = e.currentTarget.value.trim();
    if (e.key === 'Enter') end(v); else if (e.key === 'Escape') { e.stopPropagation(); end(null); } else if (e.key === 'Tab') { e.preventDefault(); end(v, e.shiftKey ? -1 : 1); }
  };
  return <input type="text" class="name-field" data-part="rename" ref={ref} defaultValue={value} onKeyDown={key} onBlur={e => end(e.currentTarget.value.trim())} />;
}
