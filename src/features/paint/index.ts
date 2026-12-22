// Registers this feature's tools and commands. Imported once by main.tsx.
import './paint.css';
import brush from 'lucide-static/icons/brush.svg?raw';
import pencil from 'lucide-static/icons/pencil.svg?raw';
import stamp from 'lucide-static/icons/stamp.svg?raw';
import bandage from 'lucide-static/icons/bandage.svg?raw';
import spot from 'lucide-static/icons/sparkles.svg?raw';
import history from 'lucide-static/icons/history.svg?raw';
import eraser from 'lucide-static/icons/eraser.svg?raw';
import droplet from 'lucide-static/icons/droplet.svg?raw';
import triangle from 'lucide-static/icons/triangle.svg?raw';
import smudge from 'lucide-static/icons/pointer.svg?raw';
import dodge from 'lucide-static/icons/lollipop.svg?raw';
import burn from 'lucide-static/icons/flame.svg?raw';
import sponge from 'lucide-static/icons/droplets.svg?raw';
import { brushOptions, openBrushPopup } from './BrushUI';
import { registerEyedropper } from './eyedropper';
import { registerFillCommands } from './fill';
import { registerFillTools } from './gradientTool';
import { registerStrokeTools } from './strokes';

export { BrushSettingsPanel as BrushSettings } from './BrushUI';
export { brushes, setBrush } from './settings';

// Order here is the order in the toolbar flyouts.
registerStrokeTools({ brush, pencil, clone: stamp, 'spot-heal': spot, heal: bandage, 'history-brush': history, eraser, 'blur-tool': droplet, 'sharpen-tool': triangle, smudge, dodge, burn, sponge }, brushOptions, openBrushPopup);
registerFillTools();
registerEyedropper();
registerFillCommands();
