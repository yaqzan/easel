import { dialogs } from '../app/dialogs';
import { screenMode, session, sessions, showPanels, showRulers } from '../app/state';
import { carried } from './carry';
import { Busy, StatusBar, Tabs, Toast } from './DocBar';
import { Dock } from './Dock';
import { Home } from './Home';
import { Popup } from './Menu';
import { MenuBar } from './MenuBar';
import { OptionsBar } from './OptionsBar';
import { Rulers } from './Rulers';
import { Stage } from './Stage';
import { Toolbar } from './Toolbar';

/** The whole window. Screen mode 1 drops tabs and status, 2 leaves only the picture on black. */
export function App() {
  const mode = session.value ? screenMode.value : 0, bare = mode === 2, panels = showPanels.value && !bare, rulers = showRulers.value && !bare;
  return (
    <div class={`app mode-${mode}`}>
      {!bare && <MenuBar />}
      {panels && <OptionsBar />}
      <div class="body">
        {panels && <Toolbar />}
        <main class="center">
          {mode === 0 && sessions.value.length > 0 && <Tabs />}
          {session.value ? <div class={`canvas-area${rulers ? ' ruled' : ''}`}>{rulers && <Rulers />}<Stage key="stage" /></div> : <Home />}
          <Toast /><Busy />
          {mode === 0 && session.value && <StatusBar />}
        </main>
        {panels && <Dock />}
      </div>
      {dialogs.value.map(d => <d.C key={d.key} close={d.close as never} />)}
      {carried.value && <div class="lay-ghost" style={{ left: carried.value.x + 12, top: carried.value.y + 8 }}>{carried.value.text}</div>}
      <Popup />
    </div>
  );
}
