import { persisted, session } from '../../app/state';
import { Btn, Num, Sel } from '../../ui/kit';
import { clearPath, currentPaths, fillPath, pathToMask, pathToSelection, pathToShape, strokePath } from './pathOps';
import { setDefault, shapeDefaults, type Mode } from './shape';
import { ShapePaints } from './ShapeControls';

const opts = persisted('path', { feather: 0, stroke: 5 });
/** What can be done with a path once it is drawn. */
export function PathBar() {
  const s = session.value, d = s?.doc.value, has = !!d && !!currentPaths(d), o = opts.value;
  return (
    <>
      <span class="k-label">Make</span>
      <Btn disabled={!has} title="Turn the path into a selection (Ctrl+Enter)" onClick={() => s && pathToSelection(s, o.feather)}>Selection</Btn>
      <Num label="Feather" title="Softness of the selection edge" unit=" px" min={0} max={250} step={0.5} value={o.feather} onInput={feather => { opts.value = { ...o, feather }; }} />
      <Btn disabled={!has} title="Mask the active layer with the path" onClick={() => s && pathToMask(s)}>Mask</Btn>
      <Btn disabled={!d?.path?.length} title="Turn the path into a shape layer" onClick={() => s && pathToShape(s)}>Shape</Btn>
      <Btn disabled={!has} title="Fill the path with the foreground color on the active layer" onClick={() => s && fillPath(s)}>Fill</Btn>
      <Btn disabled={!has} title="Draw along the path with the foreground color on the active layer" onClick={() => s && strokePath(s, o.stroke)}>Stroke</Btn>
      <Num title="Stroke width" unit=" px" min={0.5} max={1000} step={0.5} value={o.stroke} onInput={stroke => { opts.value = { ...o, stroke }; }} />
      <Btn disabled={!d?.path?.length} title="Remove the work path" onClick={() => s && clearPath(s)}>Delete path</Btn>
    </>
  );
}
export function PenBar() {
  const m = shapeDefaults.value.penMode;
  return <><Sel title="What the pen makes" value={m} options={[['path', 'Path'], ['shape', 'Shape']]} onChange={v => setDefault({ penMode: v as Mode })} />{m === 'shape' && <ShapePaints />}<PathBar /></>;
}
