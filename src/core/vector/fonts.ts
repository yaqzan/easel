/**
 * PSD files name fonts by PostScript name ("Arial-BoldMT"); canvases want a CSS family, weight and slant.
 * With permission to list local fonts the mapping is exact (setLocalFonts); otherwise we use a table of
 * common names and read the rest from the name itself.
 */
export interface Face { family: string; style: string; weight: number; italic: boolean; stretch: string; /** PostScript name, when known. */ ps?: string }
export interface LocalFont { family: string; style: string; postscriptName: string }

const WORDS: readonly [RegExp, number][] = [
  [/thin|hairline/i, 100], [/(extra|ultra) ?light/i, 200], [/(semi|demi) ?light/i, 350], [/light/i, 300], [/(semi|demi) ?bold|\bsemibd|\bdemi\b/i, 600],
  [/(extra|ultra) ?bold/i, 800], [/bold/i, 700], [/(extra|ultra) ?black/i, 950], [/black|heavy/i, 900], [/medium/i, 500],
];
const weightOf = (s: string) => WORDS.find(w => w[0].test(s))?.[1] ?? 400;
const stretchOf = (s: string) => (/(extra|ultra) ?cond/i.test(s) ? 'extra-condensed' : /semi ?cond/i.test(s) ? 'semi-condensed' : /cond|narrow|compressed/i.test(s) ? 'condensed' : /semi ?(expanded|extended)/i.test(s) ? 'semi-expanded' : /expanded|extended|wide/i.test(s) ? 'expanded' : 'normal');
const face = (family: string, style: string, ps?: string): Face => ({ family, style, weight: weightOf(style), italic: /italic|oblique|slanted|\bit\b/i.test(style), stretch: stretchOf(style), ps });

/** Families that ship with Windows or are everywhere, with PostScript stems where they aren't just the name without spaces. "R|B|I|BI". */
const RIBBI = ['Regular', 'Bold', 'Italic', 'Bold Italic'] as const;
const four = (stem: string) => [stem, `${stem}-Bold`, `${stem}-Italic`, `${stem}-BoldItalic`].join('|');
const COMMON: Record<string, string> = {
  'Arial': 'ArialMT|Arial-BoldMT|Arial-ItalicMT|Arial-BoldItalicMT', 'Arial Black': 'Arial-Black', 'Arial Narrow': 'ArialNarrow|ArialNarrow-Bold|ArialNarrow-Italic|ArialNarrow-BoldItalic', 'Bahnschrift': 'Bahnschrift',
  'Book Antiqua': 'BookAntiqua|BookAntiqua-Bold|BookAntiqua-Italic|BookAntiqua-BoldItalic', 'Calibri': four('Calibri'), 'Calibri Light': 'Calibri-Light||Calibri-LightItalic', 'Cambria': four('Cambria'), 'Candara': four('Candara'),
  'Century Gothic': four('CenturyGothic'), 'Comic Sans MS': four('ComicSansMS'), 'Consolas': four('Consolas'), 'Constantia': four('Constantia'), 'Corbel': four('Corbel'),
  'Courier New': 'CourierNewPSMT|CourierNewPS-BoldMT|CourierNewPS-ItalicMT|CourierNewPS-BoldItalicMT', 'Ebrima': 'Ebrima|Ebrima-Bold', 'Franklin Gothic Medium': 'FranklinGothic-Medium||FranklinGothic-MediumItalic', 'Futura': 'Futura-Medium|Futura-Bold|Futura-MediumItalic',
  'Gabriola': 'Gabriola', 'Garamond': four('Garamond'), 'Georgia': four('Georgia'), 'Gill Sans MT': four('GillSansMT'), 'Helvetica': 'Helvetica|Helvetica-Bold|Helvetica-Oblique|Helvetica-BoldOblique', 'Helvetica Neue': four('HelveticaNeue'),
  'Impact': 'Impact', 'Ink Free': 'InkFree', 'Inter': 'Inter-Regular|Inter-Bold|Inter-Italic|Inter-BoldItalic', 'Lato': 'Lato-Regular|Lato-Bold|Lato-Italic|Lato-BoldItalic', 'Lucida Console': 'LucidaConsole', 'Lucida Sans Unicode': 'LucidaSansUnicode',
  'Malgun Gothic': 'MalgunGothic|MalgunGothicBold', 'Microsoft Sans Serif': 'MicrosoftSansSerif', 'Montserrat': 'Montserrat-Regular|Montserrat-Bold|Montserrat-Italic|Montserrat-BoldItalic', 'Open Sans': 'OpenSans-Regular|OpenSans-Bold|OpenSans-Italic|OpenSans-BoldItalic',
  'Oswald': 'Oswald-Regular|Oswald-Bold', 'Palatino Linotype': 'PalatinoLinotype-Roman|PalatinoLinotype-Bold|PalatinoLinotype-Italic|PalatinoLinotype-BoldItalic', 'Poppins': 'Poppins-Regular|Poppins-Bold|Poppins-Italic|Poppins-BoldItalic',
  'Roboto': 'Roboto-Regular|Roboto-Bold|Roboto-Italic|Roboto-BoldItalic', 'Rockwell': four('Rockwell'), 'Segoe Print': 'SegoePrint|SegoePrint-Bold', 'Segoe Script': 'SegoeScript|SegoeScript-Bold', 'Segoe UI': four('SegoeUI'),
  'Segoe UI Black': 'SegoeUIBlack||SegoeUIBlack-Italic', 'Segoe UI Light': 'SegoeUI-Light||SegoeUI-LightItalic', 'Segoe UI Semibold': 'SegoeUI-Semibold||SegoeUI-SemiboldItalic', 'Segoe UI Semilight': 'SegoeUI-Semilight||SegoeUI-SemilightItalic',
  'Sitka Text': four('SitkaText'), 'Sylfaen': 'Sylfaen', 'Symbol': 'SymbolMT', 'Tahoma': 'Tahoma|Tahoma-Bold', 'Times': 'Times-Roman|Times-Bold|Times-Italic|Times-BoldItalic',
  'Times New Roman': 'TimesNewRomanPSMT|TimesNewRomanPS-BoldMT|TimesNewRomanPS-ItalicMT|TimesNewRomanPS-BoldItalicMT', 'Trebuchet MS': 'TrebuchetMS|TrebuchetMS-Bold|TrebuchetMS-Italic|Trebuchet-BoldItalic', 'Verdana': four('Verdana'), 'Webdings': 'Webdings', 'Wingdings': 'Wingdings-Regular',
};
const builtIn = Object.entries(COMMON).flatMap(([family, names]) => names.split('|').flatMap((ps, i) => (ps ? [face(family, RIBBI[i], ps)] : [])));

let local: Face[] | null = null;
const faces = new Map<string, Face>(), present = new Map<string, boolean>();
/** Exact names from queryLocalFonts(). */
export function setLocalFonts(list: readonly LocalFont[]): void { local = list.map(f => face(f.family, f.style, f.postscriptName)); faces.clear(); present.clear(); }
export const hasLocalFonts = () => local !== null;

/** The face for a PostScript name. */
export function fontFace(ps: string): Face {
  let f = faces.get(ps);
  if (!f) faces.set(ps, (f = local?.find(l => l.ps === ps) ?? builtIn.find(b => b.ps === ps) ?? parse(ps)));
  return f;
}
function parse(ps: string): Face {
  const [stem, ...rest] = ps.replace(/^[A-Z]{6}\+/, '').split('-'), style = words(rest.join(' ').replace(/(PS)?MT$/, ''));
  const family = words(stem.replace(/(PS)?(MT|Std|Pro)?$/, m => (/Std|Pro/.test(m) ? ' ' + m : ''))).trim();
  // "MyriadPro" is the family "Myriad Pro"; prefer whatever spelling is really installed.
  const name = [family, stem, stem.replace(/([a-z])([A-Z])/g, '$1 $2')].find(fontInstalled) ?? family;
  return face(name, style || 'Regular', ps);
}
const words = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').replace(/_/g, ' ').trim();

/** The PostScript name to store for a family and style: what fontFace() maps back. */
export function psName(family: string, style: string): string {
  const all = facesOf(family), want = face(family, style);
  const hit = all.find(f => f.style === style) ?? all.find(f => f.weight === want.weight && f.italic === want.italic && f.stretch === want.stretch);
  if (hit?.ps) return hit.ps;
  const ps = `${family.replace(/ /g, '')}-${style.replace(/ /g, '')}`;
  faces.set(ps, { ...want, ps });
  return ps;
}
/** Styles to offer for a family, lightest first. */
export function facesOf(family: string): Face[] {
  const own = (local ?? builtIn).filter(f => f.family === family);
  return (own.length ? own : RIBBI.map(s => face(family, s))).sort((a, b) => a.weight - b.weight || +a.italic - +b.italic);
}
/** Installed families: everything when we may ask the system, else the common ones that are really there. */
export function fontFamilies(): string[] {
  return [...new Set(local ? local.map(f => f.family) : Object.keys(COMMON).filter(fontInstalled))].sort((a, b) => a.localeCompare(b));
}

/** Windows quietly swaps these for a lookalike. */
const ALIAS: Record<string, string> = { Helvetica: 'Arial', Times: 'Times New Roman' };
let probe: OffscreenCanvasRenderingContext2D | null = null;
/** A family is installed when text set in it doesn't measure like each of two different fallbacks. */
export function fontInstalled(family: string): boolean {
  let v = present.get(family);
  if (v === undefined) {
    if (local?.some(f => f.family === family)) v = true;
    else {
      const g = (probe ??= new OffscreenCanvas(1, 1).getContext('2d')!);
      const w = (f: string) => { g.font = `72px ${f}`; return g.measureText('mmMwWLli10@&gQ').width; };
      v = ['monospace', 'serif'].some(b => w(`${quote(family)}, ${b}`) !== w(b)) && !(ALIAS[family] && w(quote(family)) === w(quote(ALIAS[family])));
    }
    present.set(family, v);
  }
  return v;
}
export const quote = (family: string) => `"${family.replace(/["\\]/g, '')}"`;
/** CSS font shorthand for a face at a size in px. Missing fonts fall back to a plain sans. */
export const cssFont = (f: Face, px: number) => `${f.italic ? 'italic' : 'normal'} ${f.weight} ${px}px ${quote(f.family)}, Arial, sans-serif`;
