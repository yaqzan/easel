import check from 'lucide-static/icons/check.svg?raw';
import ban from 'lucide-static/icons/ban.svg?raw';
import { dialogs } from '../app/dialogs';
import { getTool, modal, toolId } from '../app/tools';
import { Btn, Icon } from './kit';

/** Settings of the current tool, or of the modal operation that has taken over the canvas. */
export function OptionsBar() {
  const m = modal.value, t = getTool(toolId.value), Options = m?.Options ?? t?.Options;
  return (
    <div class="optionsbar" inert={dialogs.value.length > 0}>
      <span class="opt-tool" title={t?.name}>{t && <Icon svg={t.icon} size={18} />}</span>
      <div class="opt-body" onWheel={e => { e.currentTarget.scrollLeft += e.deltaY || e.deltaX; }}>{Options && <Options key={m?.Options ? 'modal' : t?.id} />}</div>
      {m && <div class="opt-end"><Btn icon={ban} title="Cancel (Esc)" onClick={() => m.cancel()} /><Btn icon={check} title="Commit (Enter)" onClick={() => m.commit()} /></div>}
    </div>
  );
}
