import { options, type VNode } from 'preact';

/** Preact 11 no longer turns style={{ width: 20 }} into 20px. Everything here is written that way, so put it back. */
const UNITLESS = /^(--|flex|order|opacity|zIndex|z-index|fontWeight|font-weight|lineHeight|line-height|zoom|scale|gridRow|gridColumn|grid-row|grid-column|columns|columnCount|aspectRatio|aspect-ratio|tabSize|animationIterationCount|fill|stroke)/;
const old = options.vnode;
options.vnode = (v: VNode) => {
  const style = typeof v.type === 'string' ? (v.props as { style?: unknown }).style : null;
  if (style && typeof style === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(style)) out[k] = typeof x === 'number' && x !== 0 && !UNITLESS.test(k) ? `${x}px` : x;
    (v.props as { style?: unknown }).style = out;
  }
  old?.(v);
};
