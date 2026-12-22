import sun from 'lucide-static/icons/sun.svg?raw';
import levels from 'lucide-static/icons/chart-no-axes-column.svg?raw';
import curves from 'lucide-static/icons/chart-spline.svg?raw';
import aperture from 'lucide-static/icons/aperture.svg?raw';
import droplets from 'lucide-static/icons/droplets.svg?raw';
import palette from 'lucide-static/icons/palette.svg?raw';
import scale from 'lucide-static/icons/scale.svg?raw';
import contrast from 'lucide-static/icons/contrast.svg?raw';
import camera from 'lucide-static/icons/camera.svg?raw';
import shuffle from 'lucide-static/icons/shuffle.svg?raw';
import invert from 'lucide-static/icons/blend.svg?raw';
import posterize from 'lucide-static/icons/chart-no-axes-column-increasing.svg?raw';
import threshold from 'lucide-static/icons/square-split-horizontal.svg?raw';
import gradient from 'lucide-static/icons/panel-top.svg?raw';
import selective from 'lucide-static/icons/swatch-book.svg?raw';
import table from 'lucide-static/icons/grid-3x3.svg?raw';
import type { CommandId } from '../../app/commandTable';
import type { Adjustment } from '../../core/model';

/** Icon for each kind of adjustment, and the command that adds one. */
export const ADJUST: Record<Adjustment['type'], { icon: string; id?: CommandId }> = {
  'brightness/contrast': { icon: sun, id: 'adjlayer.brightness' }, levels: { icon: levels, id: 'adjlayer.levels' }, curves: { icon: curves, id: 'adjlayer.curves' }, exposure: { icon: aperture, id: 'adjlayer.exposure' },
  vibrance: { icon: droplets, id: 'adjlayer.vibrance' }, 'hue/saturation': { icon: palette, id: 'adjlayer.hueSat' }, 'color balance': { icon: scale, id: 'adjlayer.colorBalance' }, 'black & white': { icon: contrast, id: 'adjlayer.blackWhite' },
  'photo filter': { icon: camera, id: 'adjlayer.photoFilter' }, 'channel mixer': { icon: shuffle, id: 'adjlayer.channelMixer' }, invert: { icon: invert, id: 'adjlayer.invert' }, posterize: { icon: posterize, id: 'adjlayer.posterize' },
  threshold: { icon: threshold, id: 'adjlayer.threshold' }, 'gradient map': { icon: gradient, id: 'adjlayer.gradientMap' }, 'selective color': { icon: selective, id: 'adjlayer.selectiveColor' }, 'color lookup': { icon: table },
};
export const ADJUST_ORDER = Object.values(ADJUST).filter(a => a.id) as { icon: string; id: CommandId }[];
