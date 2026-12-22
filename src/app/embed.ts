import type { EaselApi, Hooks } from '../../public/embed';
import { plug } from './gateway';

/**
 * This end of public/embed.js. The page around us gets a private channel, once. Who may put Easel in a frame
 * at all is up to the server's frame-ancestors policy, which the browser enforces before any of this runs.
 */
const VERSION = 1, HOOKS = ['beforeSave', 'save', 'onChange'] as const;
interface Message { id?: number; call?: string; args?: unknown[]; value?: unknown; error?: string }

export function connectHost(api: EaselApi): void {
  if (window.parent === window) return;
  const connect = (e: MessageEvent<{ easel?: string; version?: number; hooks?: string[] }>) => {
    if (e.source !== window.parent || e.data?.easel !== 'connect' || e.data.version !== VERSION || !e.ports[0]) return;
    removeEventListener('message', connect);
    wire(e.ports[0], api, e.data.hooks ?? []);
  };
  addEventListener('message', connect);
  window.parent.postMessage({ easel: 'ready', version: VERSION }, '*');
}

function wire(port: MessagePort, api: EaselApi, wanted: readonly string[]): void {
  const waiting = new Map<number, { resolve(v: never): void; reject(e: Error): void }>();
  let n = 0;
  port.onmessage = async ({ data: m }: MessageEvent<Message>) => {
    if (!m.call) { const w = waiting.get(m.id!); waiting.delete(m.id!); if (m.error != null) w?.reject(new Error(m.error)); else w?.resolve(m.value as never); return; }
    try {
      if (!Object.hasOwn(api, m.call)) throw new Error(`Easel has no "${m.call}".`);
      port.postMessage({ id: m.id, value: await (api[m.call as keyof EaselApi] as (...a: unknown[]) => Promise<unknown>)(...(m.args ?? [])) });
    } catch (e) { port.postMessage({ id: m.id, error: (e as Error).message }); }
  };
  const hooks: Hooks = {};
  for (const h of HOOKS) if (wanted.includes(h)) hooks[h] = h === 'onChange'
    ? docs => port.postMessage({ call: h, args: [docs] })
    : (arg: unknown) => new Promise<never>((resolve, reject) => { waiting.set(++n, { resolve, reject }); port.postMessage({ id: n, call: h, args: [arg] }); });
  plug(hooks);
  // What was already open when the host arrived.
  void api.documents().then(d => hooks.onChange?.(d));
}
