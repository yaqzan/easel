// Quick look at the running app: node tests/smoke.mjs <url> <out.png|-> [js to eval | path to .js file]. Prints page errors and the result.
import { chromium } from 'playwright';
import { existsSync, readFileSync } from 'node:fs';
const [url, out, arg] = process.argv.slice(2);
const js = arg && existsSync(arg) ? readFileSync(arg, 'utf8') : arg;
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const die = setTimeout(() => { console.log('TIMEOUT'); b.close(); process.exit(2); }, 55000);
try {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => ['error', 'warning'].includes(m.type()) && console.log(m.type(), m.text()));
  await p.goto(url, { waitUntil: 'load' });
  await p.waitForFunction(() => window.easel, null, { timeout: 15000 });
  if (js) console.log(JSON.stringify(await p.evaluate(js)));
  await p.waitForTimeout(400);
  if (out && out !== '-') await p.screenshot({ path: out });
} finally { clearTimeout(die); await b.close(); }
