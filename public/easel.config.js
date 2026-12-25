/**
 * Settings for whoever hosts this copy of Easel. Read once, before Easel starts; if it can't be read, Easel
 * doesn't start, so a typo can't switch your rules off. Nothing is set here by default.
 * Every option, with examples: docs/embedding.md, "Rules for your own copy".
 *
 * @type {import('./embed').Config}
 */
export default {
  // beforeSave: r => (r.width * r.height > 50e6 ? 'Keep pictures under 50 megapixels.' : true),
  // save: async f => { if (f.reason !== 'save') return false; const r = await fetch(`/files/${f.documentId}`, { method: 'PUT', body: f.data }); if (!r.ok) throw new Error(`the server answered ${r.status}`); },
  // start: async easel => { easel.open({ data: await (await fetch('/inbox/next')).blob(), name: 'next.psd' }); },
};
