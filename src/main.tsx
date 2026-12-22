import { render } from 'preact';
import './ui/px';
import './ui/style.css';
import './features/layers';
import './features/select';
import './features/paint';
import './features/transform';
import './features/vector';
import './features/adjust';
import './features/filters';
import './features/effects';
import { api } from './features/io';
import type { Config } from '../public/embed';
import { connectHost } from './app/embed';
import { plug } from './app/gateway';
import * as model from './core/model';
import { Session } from './app/session';
import * as state from './app/state';
import * as tools from './app/tools';
import * as commands from './app/commands';
import * as view from './app/view';
import * as composite from './core/composite';
import { TileImage } from './core/tiles';
import { App } from './ui/App';
import { watchDocuments } from './ui/documents';
import { installHotkeys } from './ui/hotkeys';

/** Console and test hook: the whole app is drivable from here. */
export const easel = { model, Session, state, tools, commands, view, composite, TileImage, api };
declare global { interface Window { easel: typeof easel } }

const root = document.getElementById('app')!;
/** The host's rules. Without them Easel doesn't start: better than saving things they would have stopped. */
async function settings(): Promise<Config | null> {
  try {
    const { default: c } = await import(/* @vite-ignore */ new URL('easel.config.js', document.baseURI).href) as { default?: Config };
    if (!c || typeof c !== 'object') throw new Error('It has no default export.');
    for (const [k, v] of Object.entries(c)) if (k === 'fill') { if (typeof v !== 'boolean') throw new Error('"fill" has to be true or false.'); } else if (!['beforeSave', 'save', 'onChange', 'start'].includes(k) || typeof v !== 'function') throw new Error(`"${k}" is not one of its settings, or not a function.`);
    return c;
  } catch (e) {
    console.error('easel.config.js', e);
    render(<div class="no-start"><p>Easel's settings (easel.config.js) could not be read, so it did not start.</p><p class="dim">{(e as Error).message}</p><button type="button" class="k-btn" onClick={() => location.reload()}>Try again</button></div>, root);
    return null;
  }
}
const config = await settings();
if (config) {
  plug(config);
  installHotkeys();
  watchDocuments();
  render(<App />, root);
  window.easel = easel;
  connectHost(api);
  // Not awaited: its code imports this file's, which only counts as loaded once this file is done.
  if (config.fill) import('./features/fill').then(m => { state.promptFill.value = m; }, e => { console.error('fill', e); state.notify('Fill with a Prompt could not be loaded. Reload the page to try again.', 'error'); });
  Promise.resolve().then(() => config.start?.(api)).catch((e: Error) => { console.error('easel.config.js start', e); state.notify(`Starting up failed. ${e.message}`, 'error'); });
}
