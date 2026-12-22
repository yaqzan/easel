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
import './features/io';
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

installHotkeys();
watchDocuments();
render(<App />, document.getElementById('app')!);

/** Console and test hook: the whole app is drivable from here. */
export const easel = { model, Session, state, tools, commands, view, composite, TileImage };
declare global { interface Window { easel: typeof easel } }
window.easel = easel;
