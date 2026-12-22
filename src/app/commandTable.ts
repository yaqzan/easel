/**
 * Every command in the app: label, hotkeys (first one is shown in menus) and owner module.
 * Key names: Ctrl+Alt+Shift+X in that order, physical keys ("[", "=", "Delete", "F5", "Enter").
 * tests/commands.test.ts fails if an entry has no implementation or two share a hotkey.
 */
export interface CommandDef { label: string; keys?: string[]; needsDoc?: false; /** Still works during free transform/crop. */ duringModal?: true }
const c = (label: string, ...keys: string[]): CommandDef => ({ label, keys });

export const TABLE = {
  // --- io
  'file.new': { ...c('New...', 'Ctrl+N'), needsDoc: false },
  'file.open': { ...c('Open...', 'Ctrl+O'), needsDoc: false },
  'file.place': c('Place Image...'),
  'file.save': c('Save', 'Ctrl+S'),
  'file.saveAs': c('Save As PSD...', 'Ctrl+Shift+S'),
  'file.export': c('Export As...', 'Ctrl+Alt+Shift+W', 'Ctrl+Alt+Shift+S'),
  'file.quickExport': c('Quick Export as PNG'),
  'file.revert': c('Revert', 'F12'),
  'file.close': c('Close', 'Ctrl+W'),
  // --- layers module (shell)
  'edit.undo': { ...c('Undo', 'Ctrl+Z'), duringModal: true },
  'edit.redo': c('Redo', 'Ctrl+Shift+Z', 'Ctrl+Y'),
  'edit.toggleLast': c('Toggle Last State', 'Ctrl+Alt+Z'),
  // --- select
  'edit.cut': c('Cut', 'Ctrl+X'),
  'edit.copy': c('Copy', 'Ctrl+C'),
  'edit.copyMerged': c('Copy Merged', 'Ctrl+Shift+C'),
  'edit.paste': { ...c('Paste', 'Ctrl+V'), needsDoc: false },
  'edit.pasteInPlace': c('Paste in Place', 'Ctrl+Shift+V'),
  'edit.clear': c('Clear', 'Delete', 'Backspace'),
  // --- paint
  'edit.fill': c('Fill...', 'Shift+F5', 'Shift+Backspace'),
  'edit.promptFill': c('Fill with a Prompt...', 'Alt+G'), // only there when easel.config.js turns it on
  'edit.fillFg': c('Fill with Foreground', 'Alt+Backspace', 'Alt+Delete'),
  'edit.fillBg': c('Fill with Background', 'Ctrl+Backspace', 'Ctrl+Delete'),
  'edit.fillFgKeep': c('Fill Opaque Pixels with Foreground', 'Alt+Shift+Backspace', 'Alt+Shift+Delete'),
  'edit.fillBgKeep': c('Fill Opaque Pixels with Background', 'Ctrl+Shift+Backspace', 'Ctrl+Shift+Delete'),
  'edit.stroke': c('Stroke...'),
  // --- transform
  'edit.freeTransform': c('Free Transform', 'Ctrl+T'),
  'edit.transformAgain': c('Transform Again', 'Ctrl+Shift+T'),
  'edit.transformCopy': c('Free Transform a Copy', 'Ctrl+Alt+T'), 'edit.transformAgainCopy': c('Transform Again on a Copy', 'Ctrl+Alt+Shift+T'),
  'edit.scale': c('Scale'), 'edit.rotate': c('Rotate'), 'edit.skew': c('Skew'), 'edit.distort': c('Distort'), 'edit.perspective': c('Perspective'),
  'edit.rotate180': c('Rotate 180\u00b0'), 'edit.rotateCW': c('Rotate 90\u00b0 Clockwise'), 'edit.rotateCCW': c('Rotate 90\u00b0 Counter Clockwise'),
  'edit.flipH': c('Flip Horizontal'), 'edit.flipV': c('Flip Vertical'),
  'image.size': c('Image Size...', 'Ctrl+Alt+I'),
  'image.canvasSize': c('Canvas Size...', 'Ctrl+Alt+C'),
  'image.crop': c('Crop to Selection'), 'image.trim': c('Trim...'), 'image.revealAll': c('Reveal All'),
  'image.rotate180': c('180\u00b0'), 'image.rotateCW': c('90\u00b0 Clockwise'), 'image.rotateCCW': c('90\u00b0 Counter Clockwise'), 'image.rotateAny': c('Arbitrary...'),
  'image.flipH': c('Flip Canvas Horizontal'), 'image.flipV': c('Flip Canvas Vertical'),
  'layer.alignLeft': c('Left Edges'), 'layer.alignCenterH': c('Horizontal Centers'), 'layer.alignRight': c('Right Edges'),
  'layer.alignTop': c('Top Edges'), 'layer.alignCenterV': c('Vertical Centers'), 'layer.alignBottom': c('Bottom Edges'),
  'layer.distributeH': c('Distribute Horizontally'), 'layer.distributeV': c('Distribute Vertically'),
  // --- adjust (destructive, on the active layer)
  'adjust.levels': c('Levels...', 'Ctrl+L'), 'adjust.curves': c('Curves...', 'Ctrl+M'), 'adjust.hueSat': c('Hue/Saturation...', 'Ctrl+U'),
  'adjust.colorBalance': c('Color Balance...', 'Ctrl+B'), 'adjust.invert': c('Invert', 'Ctrl+I'), 'adjust.desaturate': c('Desaturate', 'Ctrl+Shift+U'),
  'adjust.blackWhite': c('Black & White...', 'Ctrl+Alt+Shift+B'), 'adjust.brightness': c('Brightness/Contrast...'), 'adjust.exposure': c('Exposure...'),
  'adjust.vibrance': c('Vibrance...'), 'adjust.photoFilter': c('Photo Filter...'), 'adjust.channelMixer': c('Channel Mixer...'),
  'adjust.selectiveColor': c('Selective Color...'), 'adjust.posterize': c('Posterize...'), 'adjust.threshold': c('Threshold...'), 'adjust.gradientMap': c('Gradient Map...'),
  'adjust.shadowsHighlights': c('Shadows/Highlights...'),
  'adjust.autoTone': c('Auto Tone', 'Ctrl+Shift+L'), 'adjust.autoContrast': c('Auto Contrast', 'Ctrl+Alt+Shift+L'), 'adjust.autoColor': c('Auto Color', 'Ctrl+Shift+B'),
  // --- adjust (new adjustment layers)
  'adjlayer.brightness': c('Brightness/Contrast'), 'adjlayer.levels': c('Levels'), 'adjlayer.curves': c('Curves'), 'adjlayer.exposure': c('Exposure'),
  'adjlayer.vibrance': c('Vibrance'), 'adjlayer.hueSat': c('Hue/Saturation'), 'adjlayer.colorBalance': c('Color Balance'), 'adjlayer.blackWhite': c('Black & White'),
  'adjlayer.photoFilter': c('Photo Filter'), 'adjlayer.channelMixer': c('Channel Mixer'), 'adjlayer.selectiveColor': c('Selective Color'),
  'adjlayer.invert': c('Invert'), 'adjlayer.posterize': c('Posterize'), 'adjlayer.threshold': c('Threshold'), 'adjlayer.gradientMap': c('Gradient Map'),
  'filllayer.solid': c('Solid Color...'), 'filllayer.gradient': c('Gradient...'),
  // --- layers module
  'layer.new': c('New Layer...', 'Ctrl+Shift+N'), 'layer.newQuick': c('New Layer (no dialog)', 'Ctrl+Alt+Shift+N'),
  'layer.viaCopy': c('Layer via Copy', 'Ctrl+J'), 'layer.viaCut': c('Layer via Cut', 'Ctrl+Shift+J'),
  'layer.duplicate': c('Duplicate Layer'), 'layer.delete': c('Delete Layer'), 'layer.rename': c('Rename Layer', 'F2'),
  'layer.group': c('Group Layers', 'Ctrl+G'), 'layer.ungroup': c('Ungroup Layers', 'Ctrl+Shift+G'), 'layer.newGroup': c('New Group'),
  'layer.clip': c('Create/Release Clipping Mask', 'Ctrl+Alt+G'),
  'layer.addMask': c('Reveal All'), 'layer.addMaskHide': c('Hide All'), 'layer.maskFromSelection': c('Reveal Selection'), 'layer.maskHideSelection': c('Hide Selection'),
  'layer.toggleMask': c('Enable/Disable Mask'), 'layer.applyMask': c('Apply Mask'), 'layer.deleteMask': c('Delete Mask'), 'layer.linkMask': c('Link/Unlink Mask'),
  'layer.mergeDown': c('Merge Down / Merge Layers', 'Ctrl+E'), 'layer.mergeVisible': c('Merge Visible', 'Ctrl+Shift+E'), 'layer.stampVisible': c('Stamp Visible', 'Ctrl+Alt+Shift+E'), 'layer.flatten': c('Flatten Image'),
  'layer.rasterize': c('Rasterize Layer'), 'layer.hide': c('Show/Hide Layers', 'Ctrl+,'), 'layer.lock': c('Lock/Unlock Layers', 'Ctrl+/'), 'layer.lockAlpha': c('Lock Transparent Pixels', '/'), 'layer.maskOverlay': c('Show Mask as Red Overlay', '\\'),
  'layer.front': c('Bring to Front', 'Ctrl+Shift+]'), 'layer.forward': c('Bring Forward', 'Ctrl+]'), 'layer.backward': c('Send Backward', 'Ctrl+['), 'layer.back': c('Send to Back', 'Ctrl+Shift+['),
  'layer.selectAbove': c('Select Layer Above', 'Alt+]'), 'layer.selectBelow': c('Select Layer Below', 'Alt+['), 'layer.selectAll': c('All Layers', 'Ctrl+Alt+A'),
  'layer.selectTop': c('Select Top Layer', 'Alt+.'), 'layer.selectBottom': c('Select Bottom Layer', 'Alt+,'), 'layer.extendAbove': c('Add Layer Above to Selection', 'Alt+Shift+]'), 'layer.extendBelow': c('Add Layer Below to Selection', 'Alt+Shift+['),
  'layer.fromBackground': c('Layer from Background'),
  // --- effects
  'layer.style': c('Blending Options / Layer Style...'), 'layer.dropShadow': c('Drop Shadow...'), 'layer.innerShadow': c('Inner Shadow...'), 'layer.outerGlow': c('Outer Glow...'), 'layer.innerGlow': c('Inner Glow...'),
  'layer.stroke': c('Stroke...'), 'layer.colorOverlay': c('Color Overlay...'), 'layer.gradientOverlay': c('Gradient Overlay...'), 'layer.bevel': c('Bevel & Emboss...'),
  'layer.copyStyle': c('Copy Layer Style'), 'layer.pasteStyle': c('Paste Layer Style'), 'layer.clearStyle': c('Clear Layer Style'),
  // --- select
  'select.all': c('All', 'Ctrl+A'), 'select.none': c('Deselect', 'Ctrl+D'), 'select.again': c('Reselect', 'Ctrl+Shift+D'), 'select.inverse': c('Inverse', 'Ctrl+Shift+I', 'Shift+F7'),
  'select.colorRange': c('Color Range...'), 'select.feather': c('Feather...', 'Shift+F6'), 'select.expand': c('Expand...'), 'select.contract': c('Contract...'), 'select.border': c('Border...'), 'select.smooth': c('Smooth...'),
  'select.grow': c('Grow'), 'select.similar': c('Similar'), 'select.fromLayer': c('Load Layer Transparency'), 'select.quickMask': { ...c('Edit in Quick Mask Mode', 'Q') },
  // --- filters
  'filter.last': c('Last Filter', 'Ctrl+Alt+F'),
  'filter.gaussian': c('Gaussian Blur...'), 'filter.box': c('Box Blur...'), 'filter.motion': c('Motion Blur...'), 'filter.radial': c('Radial Blur...'), 'filter.surface': c('Surface Blur...'), 'filter.average': c('Average'),
  'filter.sharpen': c('Sharpen'), 'filter.unsharp': c('Unsharp Mask...'), 'filter.highPass': c('High Pass...'),
  'filter.noise': c('Add Noise...'), 'filter.median': c('Median...'), 'filter.dust': c('Dust & Scratches...'), 'filter.maximum': c('Maximum...'), 'filter.minimum': c('Minimum...'),
  'filter.mosaic': c('Mosaic...'), 'filter.crystallize': c('Crystallize...'), 'filter.halftone': c('Color Halftone...'), 'filter.clouds': c('Clouds'), 'filter.vignette': c('Vignette...'),
  'filter.twirl': c('Twirl...'), 'filter.pinch': c('Pinch...'), 'filter.wave': c('Wave...'), 'filter.offset': c('Offset...'), 'filter.polar': c('Polar Coordinates...'),
  'filter.emboss': c('Emboss...'), 'filter.findEdges': c('Find Edges'), 'filter.oil': c('Oil Paint...'),
  // --- view (shell)
  'view.zoomIn': { ...c('Zoom In', 'Ctrl+=', 'Ctrl+Shift+='), duringModal: true }, 'view.zoomOut': { ...c('Zoom Out', 'Ctrl+-'), duringModal: true },
  'view.fit': { ...c('Fit on Screen', 'Ctrl+0'), duringModal: true }, 'view.actual': { ...c('100%', 'Ctrl+1', 'Ctrl+Alt+0'), duringModal: true }, 'view.resetRotation': { ...c('Reset Rotation'), duringModal: true },
  'view.rulers': { ...c('Rulers', 'Ctrl+R'), duringModal: true }, 'view.grid': { ...c('Grid', "Ctrl+'"), duringModal: true }, 'view.guides': { ...c('Guides', 'Ctrl+;'), duringModal: true },
  'view.extras': { ...c('Extras', 'Ctrl+H'), duringModal: true }, 'view.snap': { ...c('Snap', 'Ctrl+Shift+;'), duringModal: true }, 'view.clearGuides': c('Clear Guides'), 'view.newGuide': c('New Guide...'),
  'view.screenMode': { ...c('Screen Mode', 'F'), needsDoc: false }, 'view.fullscreen': { ...c('Full Screen (all hotkeys)', 'F11'), needsDoc: false },
  'view.panels': { ...c('Hide/Show Panels', 'Tab'), needsDoc: false },
  'window.nextDoc': c('Next Document', 'Ctrl+Tab'), 'window.color': { ...c('Color', 'F6'), needsDoc: false }, 'window.layers': { ...c('Layers', 'F7'), needsDoc: false }, 'window.properties': { ...c('Properties'), needsDoc: false }, 'window.history': { ...c('History'), needsDoc: false }, 'window.navigator': { ...c('Navigator', 'F8'), needsDoc: false },
  'color.swap': { ...c('Swap Colors', 'X'), needsDoc: false }, 'color.reset': { ...c('Default Colors', 'D'), needsDoc: false },
  'help.keys': { ...c('Keyboard Shortcuts...', 'Ctrl+Alt+Shift+K', 'F1'), needsDoc: false }, 'help.about': { ...c('About Easel'), needsDoc: false }, 'help.install': { ...c('Install as App...'), needsDoc: false },
} satisfies Record<string, CommandDef>;
type Raw = typeof TABLE;
export type CommandId = keyof Raw;

/** Extra keys that always work, for chords a browser tab won't hand over. Shown in menus while in a tab. */
export const fallbackKeys: Partial<Record<CommandId, string[]>> = {
  'file.new': ['Alt+N'], 'file.close': ['Alt+W'], 'edit.freeTransform': ['Alt+T'], 'edit.transformAgain': ['Alt+R'], 'layer.new': ['Alt+L'], 'window.nextDoc': ['Ctrl+`'],
};

/** Menu bar. null = separator; [label, items] = submenu. */
export type MenuItem = CommandId | null | readonly [string, readonly MenuItem[]];
export const MENUS: readonly (readonly [string, readonly MenuItem[]])[] = [
  ['File', ['file.new', 'file.open', null, 'file.save', 'file.saveAs', 'file.revert', null, 'file.export', 'file.quickExport', null, 'file.place', null, 'file.close']],
  ['Edit', ['edit.undo', 'edit.redo', 'edit.toggleLast', null, 'edit.cut', 'edit.copy', 'edit.copyMerged', 'edit.paste', 'edit.pasteInPlace', 'edit.clear', null, 'edit.fill', 'edit.promptFill', 'edit.stroke', ['Quick Fill', ['edit.fillFg', 'edit.fillBg', 'edit.fillFgKeep', 'edit.fillBgKeep']], null, 'edit.freeTransform',
    ['Transform', ['edit.transformAgain', null, 'edit.scale', 'edit.rotate', 'edit.skew', 'edit.distort', 'edit.perspective', null, 'edit.rotate180', 'edit.rotateCW', 'edit.rotateCCW', null, 'edit.flipH', 'edit.flipV']]]],
  ['Image', [['Adjustments', ['adjust.brightness', 'adjust.levels', 'adjust.curves', 'adjust.exposure', null, 'adjust.vibrance', 'adjust.hueSat', 'adjust.colorBalance', 'adjust.blackWhite', 'adjust.photoFilter', 'adjust.channelMixer', null, 'adjust.invert', 'adjust.posterize', 'adjust.threshold', 'adjust.gradientMap', 'adjust.selectiveColor', null, 'adjust.shadowsHighlights', null, 'adjust.desaturate']],
    null, 'adjust.autoTone', 'adjust.autoContrast', 'adjust.autoColor', null, 'image.size', 'image.canvasSize', ['Image Rotation', ['image.rotate180', 'image.rotateCW', 'image.rotateCCW', 'image.rotateAny', null, 'image.flipH', 'image.flipV']], 'image.crop', 'image.trim', 'image.revealAll']],
  ['Layer', ['layer.new', 'layer.duplicate', 'layer.delete', 'layer.rename', null, 'layer.viaCopy', 'layer.viaCut', 'layer.fromBackground', null,
    ['Layer Style', ['layer.style', null, 'layer.bevel', 'layer.stroke', 'layer.innerShadow', 'layer.innerGlow', 'layer.colorOverlay', 'layer.gradientOverlay', 'layer.outerGlow', 'layer.dropShadow', null, 'layer.copyStyle', 'layer.pasteStyle', 'layer.clearStyle']],
    ['New Fill Layer', ['filllayer.solid', 'filllayer.gradient']],
    ['New Adjustment Layer', ['adjlayer.brightness', 'adjlayer.levels', 'adjlayer.curves', 'adjlayer.exposure', null, 'adjlayer.vibrance', 'adjlayer.hueSat', 'adjlayer.colorBalance', 'adjlayer.blackWhite', 'adjlayer.photoFilter', 'adjlayer.channelMixer', null, 'adjlayer.invert', 'adjlayer.posterize', 'adjlayer.threshold', 'adjlayer.gradientMap', 'adjlayer.selectiveColor']], null,
    ['Layer Mask', ['layer.addMask', 'layer.addMaskHide', 'layer.maskFromSelection', 'layer.maskHideSelection', null, 'layer.toggleMask', 'layer.linkMask', 'layer.applyMask', 'layer.deleteMask']], 'layer.clip', null,
    'layer.newGroup', 'layer.group', 'layer.ungroup', 'layer.hide', 'layer.lock', null, ['Arrange', ['layer.front', 'layer.forward', 'layer.backward', 'layer.back']],
    ['Align', ['layer.alignTop', 'layer.alignCenterV', 'layer.alignBottom', null, 'layer.alignLeft', 'layer.alignCenterH', 'layer.alignRight']], ['Distribute', ['layer.distributeH', 'layer.distributeV']], null,
    'layer.rasterize', 'layer.mergeDown', 'layer.mergeVisible', 'layer.stampVisible', 'layer.flatten']],
  ['Select', ['select.all', 'select.none', 'select.again', 'select.inverse', null, 'layer.selectAll', 'layer.selectAbove', 'layer.selectBelow', null, 'select.colorRange', null, ['Modify', ['select.border', 'select.smooth', 'select.expand', 'select.contract', 'select.feather']], null, 'select.grow', 'select.similar', 'select.fromLayer', null, 'select.quickMask']],
  ['Filter', ['filter.last', null, ['Blur', ['filter.average', 'filter.box', 'filter.gaussian', 'filter.motion', 'filter.radial', 'filter.surface']], ['Distort', ['filter.pinch', 'filter.polar', 'filter.twirl', 'filter.wave']], ['Noise', ['filter.noise', 'filter.dust', 'filter.median']],
    ['Pixelate', ['filter.halftone', 'filter.crystallize', 'filter.mosaic']], ['Render', ['filter.clouds', 'filter.vignette']], ['Sharpen', ['filter.sharpen', 'filter.unsharp']], ['Stylize', ['filter.emboss', 'filter.findEdges', 'filter.oil']], ['Other', ['filter.highPass', 'filter.maximum', 'filter.minimum', 'filter.offset']]]],
  ['View', ['view.zoomIn', 'view.zoomOut', 'view.fit', 'view.actual', 'view.resetRotation', null, 'view.screenMode', 'view.fullscreen', null, 'view.extras', 'view.rulers', 'view.grid', 'view.guides', 'view.snap', null, 'view.newGuide', 'view.clearGuides']],
  ['Window', ['window.color', 'window.properties', 'window.layers', 'window.history', 'window.navigator', null, 'view.panels', 'window.nextDoc']],
  ['Help', ['help.keys', 'help.install', 'help.about']],
];
