import { takesSaves } from '../app/gateway';
import file from 'lucide-static/icons/file-plus-2.svg?raw';
import folder from 'lucide-static/icons/folder-open.svg?raw';
import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { run, shortcutLabel } from '../app/commands';
import { promptFill } from '../app/state';
import { Icon } from './kit';

/** What the workspace shows while no document is open. */
export function Home() {
  const Fills = promptFill.value?.Status;
  const [Recent, setRecent] = useState<ComponentType | null>(null);
  useEffect(() => { void import('../features/io/Recent').then(m => setRecent(() => m.RecentFiles)); }, []);
  return (
    <div class="home">
      <div class="home-in">
        <h1>Easel</h1>
        <div class="home-actions">
          <button type="button" onClick={() => void run('file.new')}><Icon svg={file} size={22} /><span>New</span><kbd>{shortcutLabel('file.new')}</kbd></button>
          <button type="button" onClick={() => void run('file.open')}><Icon svg={folder} size={22} /><span>Open</span><kbd>{shortcutLabel('file.open')}</kbd></button>
        </div>
        <p>Or drop a PSD or an image anywhere in this window. {takesSaves() ? 'What you save goes to the app this editor belongs to.' : 'Files stay on this computer.'}</p>
        {Recent && <Recent />}
      </div>
      {/* A fill can finish after its picture was closed or the page reloaded. */}
      {Fills && <div class="home-fills"><Fills /></div>}
    </div>
  );
}
