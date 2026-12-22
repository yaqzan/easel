import './vector.css';
import { registerTool } from '../../app/tools';
import { pathTools } from './pathEdit';
import { penTool } from './pen';
import { shapeTools } from './shapeTools';
import { loadFontsIfAllowed } from './TextControls';
import { typeTool } from './typeTool';

for (const t of [penTool, typeTool, ...pathTools, ...shapeTools]) registerTool(t);
void loadFontsIfAllowed();

export { openTextEditor, rasterizeLayer, ShapeProperties, TextProperties } from './Properties';
