/**
 * Easel inside another app. Plain JavaScript, no dependencies:
 *
 *   import { mountEasel } from 'https://your-easel.example/embed.js';
 *   const easel = await mountEasel(document.querySelector('#editor'), { save: async file => upload(file) });
 *   await easel.open({ data: blob, name: 'photo.psd', id: '42' });
 *
 * Types and the full contract: embed.d.ts. Guide: README, "Use Easel in your own app".
 */
const VERSION = 1, HOOKS = ['beforeSave', 'save', 'onChange'], CALLS = ['open', 'place', 'read', 'save', 'close', 'documents'];

export function mountEasel(container, options = {}) {
  const src = new URL(options.src ?? './', options.src ? document.baseURI : import.meta.url), wait = options.timeout ?? 20000;
  const iframe = document.createElement('iframe');
  Object.assign(iframe, { src: src.href, title: 'Easel', allow: 'clipboard-read; clipboard-write; fullscreen; local-fonts; keyboard-map' });
  iframe.style.cssText = 'display:block;width:100%;height:100%;border:0';

  const waiting = new Map();
  let port = null, calls = 0, gone = false;
  const giveUp = why => { for (const w of waiting.values()) w.reject(new Error(why)); waiting.clear(); };
  const call = (name, args) => new Promise((resolve, reject) => {
    if (gone) { reject(new Error('This Easel was taken out of the page.')); return; }
    waiting.set(++calls, { resolve, reject });
    port.postMessage({ id: calls, call: name, args });
  });
  const heard = async ({ data: m }) => {
    const to = port;
    if (!m.call) { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error != null) w?.reject(new Error(m.error)); else w?.resolve(m.value); return; }
    try {
      let value = await options[m.call](...m.args);
      // Whatever an upload resolves to (a Response, say) only means: stored.
      if (m.call === 'save' && value !== false && typeof value !== 'string') value = undefined;
      if (m.id) to.postMessage({ id: m.id, value });
    } catch (e) { console.error(`Easel: ${m.call} failed`, e); if (m.id) to.postMessage({ id: m.id, error: String(e?.message ?? e) }); }
  };
  const destroy = () => {
    gone = true; port?.close(); iframe.remove(); removeEventListener('message', hello);
    giveUp('Easel was taken out of the page.');
  };
  let hello = () => {};

  return new Promise((resolve, reject) => {
    const fail = text => { clearTimeout(timer); destroy(); reject(new Error(text)); };
    // Stays on: a frame that is reloaded, or moved to another place in the page, starts over and needs its hooks again.
    hello = e => {
      if (e.source !== iframe.contentWindow || e.origin !== src.origin || e.data?.easel !== 'ready') return;
      if (e.data.version !== VERSION) { fail(`embed.js speaks version ${VERSION}, this Easel version ${e.data.version}. Load embed.js from the same place as Easel.`); return; }
      clearTimeout(timer);
      port?.close();
      giveUp('Easel was reloaded.');
      const channel = new MessageChannel();
      port = channel.port1; port.onmessage = heard;
      iframe.contentWindow.postMessage({ easel: 'connect', version: VERSION, hooks: HOOKS.filter(h => typeof options[h] === 'function') }, src.origin, [channel.port2]);
      resolve({ ...Object.fromEntries(CALLS.map(n => [n, (...args) => call(n, args)])), iframe, destroy });
    };
    const timer = setTimeout(() => fail(`Easel at ${src.href} did not answer. Is it running, and does its frame-ancestors policy allow ${location.origin}?`), wait);
    addEventListener('message', hello);
    container.append(iframe);
  });
}
