/** Puts each old save where the game keeps it, presses Continue in a real browser, and watches it for errors. */
import { readFileSync, mkdirSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { chromium } from 'playwright';
const arg = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const base = arg('url') ?? 'http://localhost:5187/RAILaVOID/', shots = arg('shots');
if (shots) mkdirSync(shots, { recursive: true });
const saves = JSON.parse(brotliDecompressSync(readFileSync(new URL('../../src/sim/fixtures/old-saves.json.br', import.meta.url))));
const only = arg('only')?.split(',');
const options = { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio'] };
const browser = await chromium.launch(options).catch(e => { if (!/Executable doesn't exist/.test(e.message)) throw e; return chromium.launch({ ...options, channel: 'chrome' }); });
let bad = 0;
for (const [name, json] of Object.entries(saves)) {
  if (only && !only.includes(name)) continue;
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } }), page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(json => { window.__RAIL_SKIP_OPENING = true; if (!sessionStorage.seeded) { sessionStorage.seeded = 1; localStorage.setItem('railavoid.save.v1', json); localStorage.setItem('railavoid.meta.v1', '{"introSeen":true}'); } }, json);
  try {
    await page.goto(base);
    await page.waitForFunction(() => !!window.__RAIL);
    await page.getByRole('button', { name: 'Continue saved run' }).click();
    const want = JSON.parse(json).state;
    await page.waitForFunction(([seed, time]) => window.__RAIL.state.seed === seed && window.__RAIL.state.time >= time, [want.seed, want.time]);
    await page.waitForTimeout(2500);
    const now = await page.evaluate(() => ({ phase: window.__RAIL.state.phase, time: window.__RAIL.state.time }));
    if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
    if (errors.length) bad++;
    console.log(name.padEnd(28), `${want.phase} -> ${now.phase}`.padEnd(26), `+${(now.time - want.time).toFixed(1)}s`, errors.length ? `ERRORS ${errors.slice(0, 3).join(' | ')}` : 'ok');
  } catch (e) { bad++; console.log(name.padEnd(28), 'FAILED', String(e).split('\n')[0], errors.slice(0, 3)); }
  await context.close();
}
await browser.close();
process.exitCode = bad ? 1 : 0;
