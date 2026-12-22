import { BLEND_GLSL } from '../core/blend';

/** GLSL for the renderer. Compositing targets have row 0 = top of the document, so no flips until VIEW. */
const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray;
`;

/** Instanced document rects. aSrc / aMask = tile origin (document px) and array layer; aMask.z < 0 means constant coverage aMask.x. */
export const QUADS_VS = `${HEAD}
layout(location=0) in vec4 aRect; layout(location=1) in vec3 aSrc; layout(location=2) in vec3 aMask;
uniform ivec2 uOrigin; uniform vec2 uSize;
flat out vec3 vSrc, vMask;
void main() {
  vec2 p = aRect.xy + aRect.zw * vec2(gl_VertexID & 1, gl_VertexID >> 1) - vec2(uOrigin);
  vSrc = aSrc; vMask = aMask;
  gl_Position = vec4(p / uSize * 2. - 1., 0., 1.);
}`;
/** One big triangle; use the scissor to limit it. */
export const FULL_VS = `${HEAD}
void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4. - 1., 0., 1.); }`;

const COVER = `
uniform ivec2 uOrigin;
uniform sampler2DArray uMasks; uniform sampler2D uMaskT; uniform bool uUseMaskT;
flat in vec3 vSrc, vMask;
out vec4 o;
float cover(ivec2 p) {
  float m = vMask.z < 0. ? vMask.x : texelFetch(uMasks, ivec3(p + uOrigin - ivec2(vMask.xy), int(vMask.z)), 0).r;
  return uUseMaskT ? m * texelFetch(uMaskT, p, 0).r : m;
}`;

/** Where the source colour comes from: tiles, another target, or the backdrop run through an adjustment. */
export type Source = 'tiles' | 'target' | { glsl: string };
/**
 * Blend a source over uBack (a copy of the destination). With uDirect, fixed-function blending does the
 * mix and uBack isn't read: only right for normal mode, and what most layers use.
 */
export const paintFS = (s: Source) => `${HEAD}${COVER}${BLEND_GLSL}
uniform sampler2DArray uTiles; uniform sampler2D uBack, uSrc;
uniform int uMode; uniform float uOpacity, uFill; uniform bool uAtop, uSolid, uDirect;
${typeof s === 'object' ? `${/uniform\s+float\s+uP\b/.test(s.glsl) ? '' : 'uniform float uP[64];'} ${/uniform\s+sampler2D\s+uLut\b/.test(s.glsl) ? '' : 'uniform sampler2D uLut;'}
${s.glsl}
vec3 to8(vec3 c) { return floor(clamp(c, 0., 1.) * 255. + .501) / 255.; }` : ''}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float a = cover(p) * uOpacity;
  vec4 d = uDirect ? vec4(0.) : texelFetch(uBack, p, 0);
  vec3 b = d.a > 0. ? min(d.rgb / d.a, 1.) : vec3(0.);
  ${s === 'tiles' ? 'vec4 s = texelFetch(uTiles, ivec3(p + uOrigin - ivec2(vSrc.xy), int(vSrc.z)), 0);'
    : s === 'target' ? 'vec4 s = texelFetch(uSrc, p, 0); if (s.a > 0.) s.rgb /= s.a; if (uSolid && s.a > 0.) s.a = 1.;'
    : 'vec4 s = vec4(to8(adjust(to8(b))), d.a > 0. ? 1. : 0.);'}
  a *= s.a;
  if (uMode == 1) a = dissolves(a, p + uOrigin) ? 1. : 0.;
  if (a <= 0.) discard;
  if (uDirect) { o = vec4(s.rgb * a, a); return; }
  o.rgb = d.rgb * (1. - a) + a * d.a * blendRGB(uMode, b, s.rgb, uFill);
  o.a = d.a;
  if (!uAtop) { float w = (1. - d.a) * a * uFill; o.rgb += w * s.rgb; o.a += w; }
}`;

export const LERP_FS = `${HEAD}${COVER}${BLEND_GLSL}
uniform sampler2D uBack, uSrc, uShape; uniform float uOpacity; uniform bool uUseShape, uDissolve;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float w = cover(p) * uOpacity * (uUseShape ? texelFetch(uShape, p, 0).a : 1.);
  if (uDissolve) w = dissolves(w, p + uOrigin) ? 1. : 0.;
  if (w <= 0.) discard;
  o = mix(texelFetch(uBack, p, 0), texelFetch(uSrc, p, 0), w);
}`;

/** Raw tiles into a flat texture: premultiplied colour, or coverage. */
export const flattenFS = (ch: 1 | 4) => `${HEAD}
uniform ivec2 uOrigin; uniform sampler2DArray uTiles; flat in vec3 vSrc, vMask; out vec4 o;
void main() {
  if (vSrc.z < 0.) { o = vec4(vSrc.x); return; }
  vec4 c = texelFetch(uTiles, ivec3(ivec2(gl_FragCoord.xy) + uOrigin - ivec2(vSrc.xy), int(vSrc.z)), 0);
  o = ${ch === 4 ? 'vec4(c.rgb * c.a, c.a)' : 'vec4(c.r)'};
}`;

/** A flattened image seen through a matrix. uInv: document -> source px. Edges are antialiased; outside is uOutside. */
export const WARP_FS = `${HEAD}
uniform ivec2 uOrigin; uniform sampler2D uSrc; uniform mat3 uInv; uniform vec4 uRect; uniform float uOutside;
out vec4 o;
void main() {
  vec3 h = uInv * vec3(gl_FragCoord.xy + vec2(uOrigin), 1.);
  vec2 q = h.xy / h.z - uRect.xy, dx = dFdx(q), dy = dFdy(q);
  if (h.z <= 0.) { o = vec4(uOutside); return; }
  vec2 e = min(q, uRect.zw - q) / max(abs(dx) + abs(dy), 1e-6) + .5;
  o = mix(vec4(uOutside), textureGrad(uSrc, q / uRect.zw, dx / uRect.zw, dy / uRect.zw), clamp(e.x, 0., 1.) * clamp(e.y, 0., 1.));
}`;

/** Finished block to the document texture: straight 8-bit colour. */
export const FINISH_FS = `${HEAD}
uniform ivec2 uOrigin; uniform sampler2D uSrc; out vec4 o;
void main() {
  vec4 c = texelFetch(uSrc, ivec2(gl_FragCoord.xy) - uOrigin, 0);
  o = c.a * 255. < .5 ? vec4(0.) : vec4(c.rgb / c.a, c.a);
}`;

/** Half-size level; premultiplies when the source level is straight. */
export const HALVE_FS = `${HEAD}
uniform sampler2D uSrc; uniform bool uStraight; out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) * 2, mx = textureSize(uSrc, 0) - 1;
  o = vec4(0.);
  for (int i = 0; i < 4; i++) { vec4 c = texelFetch(uSrc, min(p + ivec2(i & 1, i >> 1), mx), 0); if (uStraight) c.rgb *= c.a; o += c; }
  o *= .25;
}`;

/**
 * Document to screen. A screen pixel averages the texels under it (box filter over a half-size level
 * chosen so that is at most 4x4 texels), which keeps edges steady while zooming and panning.
 */
export const VIEW_FS = `${HEAD}
uniform sampler2D uColor, uMask;
uniform bool uStraight, uNearest, uRotated, uSolo, uQuick;
uniform vec2 uDoc, uCentre, uAt; uniform mat2 uInv; uniform float uCanvasH, uZoom, uScale, uCheck;
out vec4 o;
vec4 box(sampler2D t, vec2 p, bool straight) {
  ivec2 size = textureSize(t, 0);
  if (uNearest) { vec4 c = texelFetch(t, clamp(ivec2(floor(p)), ivec2(0), size - 1), 0); if (straight) c.rgb *= c.a; return c; }
  p *= uScale;
  float half_ = .5 * uScale / uZoom * (uRotated ? 1.2 : 1.);
  vec2 lo = clamp(p - half_, vec2(0.), vec2(size) - .01), hi = clamp(p + half_, lo + .01, vec2(size));
  vec4 sum = vec4(0.); float total = 0.;
  ivec2 a = ivec2(floor(lo));
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
    ivec2 i = a + ivec2(x, y);
    vec2 w = min(hi, vec2(i + 1)) - max(lo, vec2(i));
    if (w.x <= 0. || w.y <= 0. || i.x >= size.x || i.y >= size.y) continue;
    vec4 c = texelFetch(t, i, 0);
    if (straight) c.rgb *= c.a;
    sum += c * w.x * w.y; total += w.x * w.y;
  }
  return sum / total;
}
void main() {
  vec2 f = vec2(gl_FragCoord.x, uCanvasH - gl_FragCoord.y), p = uInv * (f - uAt) + uCentre;
  vec2 e = min(p, uDoc - p) * uZoom + .5;
  if (!uRotated) e = step(vec2(.5), e);
  float cov = clamp(e.x, 0., 1.) * clamp(e.y, 0., 1.);
  if (cov <= 0.) { o = vec4(0.); return; }
  vec3 c;
  if (uSolo) c = vec3(box(uMask, p, false).r);
  else {
    vec4 s = box(uColor, p, uStraight);
    ivec2 k = ivec2(floor(f / uCheck));
    c = s.rgb + (1. - s.a) * ((k.x + k.y) % 2 == 0 ? 1. : .8);
    if (uQuick) c = mix(c, vec3(1., 0., 0.), .5 * (1. - box(uMask, p, false).r));
  }
  if (uZoom >= 8.) {
    vec2 g = (uRotated ? .5 - abs(fract(p) - .5) : fract(p)) * uZoom;
    g = uRotated ? clamp(1. - g, 0., 1.) : 1. - step(.999, g);
    c = mix(c, vec3(dot(c, vec3(.3, .59, .11)) > .5 ? 0. : 1.), .16 * max(g.x, g.y));
  }
  o = vec4(c * cov, cov);
}`;
/** Plain copy of a top-down screen image (software fallback). */
export const COPY_FS = `${HEAD}
uniform sampler2D uSrc; uniform float uCanvasH; out vec4 o;
void main() { o = texelFetch(uSrc, ivec2(gl_FragCoord.x, uCanvasH - gl_FragCoord.y), 0); }`;
