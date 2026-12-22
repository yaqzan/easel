import { dialogs } from '../app/dialogs';
import { session } from '../app/state';
import { Stage } from './Stage';

/** STUB shell. */
export function App() {
  return (
    <div class="app">
      <div class="workspace">{session.value ? <Stage /> : <p>Open a file</p>}</div>
      {dialogs.value.map(d => <d.C key={d.key} close={d.close as never} />)}
    </div>
  );
}
