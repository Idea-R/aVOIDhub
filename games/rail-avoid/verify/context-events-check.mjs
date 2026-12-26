/** The Rail Shrine and every contextual event, opened in the context its text describes. */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
const base = process.argv.find(a => a.startsWith('--url='))?.slice(6) ?? 'http://localhost:5178/RAILaVOID';
const out = path.resolve(process.argv.find(a => a.startsWith('--out='))?.slice(6) ?? 'verify/screenshots/context-events');
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio'] });
const page = await browser.newPage();
const errors = [], failures = [], results = [];
page.on('pageerror', e => errors.push(e.message));
const assert = (ok, message) => { if (!ok) failures.push(message); };
await page.addInitScript(() => {
  window.__RAIL_SKIP_OPENING = true;
  // Banners last 4.5 s and re-queue behind the route chooser. Record each one drawn on screen instead of racing it.
  window.__banners = [];
  const watch = () => {
    for (const n of document.querySelectorAll('#ui .rv-ann-body')) {
      const r = n.getBoundingClientRect();
      if (r.width && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && !window.__banners.includes(n.textContent)) window.__banners.push(n.textContent);
    }
    requestAnimationFrame(watch);
  };
  requestAnimationFrame(watch);
});

// context: what the world must look like; pick: the option clicked, with the resource it must move
const cases = [
  { id: 'node_shrine', context: {}, options: 4, pick: 2, delta: { scrap: -10, rails: 25 } },
  { id: 'weather_rain', context: { weather: 'rain' }, options: 3, pick: 0, delta: { food: 7 } },
  { id: 'weather_ashfall', context: { weather: 'ashfall' }, options: 3, pick: 1, delta: { coal: 8 } },
  { id: 'night_lamps', context: { night: true }, options: 3, pick: 0, delta: { ammo: -12 } },
  { id: 'line_central', context: { line: 0 }, options: 3, pick: 1, delta: { rails: -6, scrap: 12 } },
  { id: 'line_northern', context: { line: 1 }, options: 3, pick: 0, delta: { food: -6, scrap: 12 } },
  { id: 'line_southern', context: { line: 2 }, options: 3, pick: 0, delta: { scrap: -5, food: 10 } },
];

async function open(c, poor) {
  await page.evaluate(({ c, poor }) => {
    const R = window.__RAIL;
    R.ctx.settings.setMeta({ introSeen: true });
    R.ctx.settings.set({ showTutorial: false, reducedMotion: true, largeText: false, uiScale: .75 });
    R.newRun(12345);
    const s = R.state, p = s.route.path;
    s.train.stopped = false; s.train.stopReason = 'none'; s.train.routeIndex = p.length - 2; s.train.progress = .5;
    s.train.passengers = 4;
    for (const k of ['scrap', 'rails', 'coal', 'ammo', 'food']) s.train.resources[k] = poor ? 0 : 25;
    if (c.context.weather) R.setWeather(c.context.weather);
    R.setTime(c.context.night ? .75 : .25);
    const [a, b] = [p.at(-2), p.at(-1)].map(q => q.join(','));
    const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (c.context.line === undefined) delete s.route.railLines[edge]; else s.route.railLines[edge] = c.context.line;
    if (c.id.startsWith('node_')) { R.triggerEvent(c.id); return; }
    // Ordinary scheduling, not a forced id: exhaust the shared draw so only the local event is left.
    s.usedEvents = ['stowaway', 'sickness', 'hungry', 'volunteer', 'childs_map', 'mutiny', 'salvage', 'engineer', 'birthday', 'fire_drill', 'medic_offer', 'ammo_cache', 'mechanic', 'void_sermon'];
    R.triggerEvent();
  }, { c, poor });
  await page.waitForFunction(id => window.__RAIL.state.activeEvent?.defId === id && document.querySelectorAll('#ui .rv-event .rv-option').length, c.id, { timeout: 10000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    const img = document.querySelector('#ui .rv-event-scene img');
    if (img) await img.decode().catch(() => {});
  });
  await page.waitForTimeout(700);
}
const measure = () => page.evaluate(() => {
  const card = document.querySelector('#ui .rv-event').getBoundingClientRect();
  const img = document.querySelector('#ui .rv-event-scene img');
  return {
    scene: img ? [img.naturalWidth, img.naturalHeight] : null,
    card: [card.left, card.top, card.right, card.bottom].map(Math.round),
    options: [...document.querySelectorAll('#ui .rv-event .rv-option')].map(n => {
      const r = n.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      return {
        text: n.innerText, disabled: n.disabled,
        inView: r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
        inCard: r.top >= card.top - 1 && r.bottom <= card.bottom + 1 && r.left >= card.left - 1 && r.right <= card.right + 1,
        overflow: Math.max(n.scrollWidth - n.clientWidth, n.scrollHeight - n.clientHeight),
        reachable: n.disabled || n.contains(document.elementFromPoint(x, y)),
      };
    }),
  };
});

try {
  await page.goto(`${base}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__RAIL?.ready && window.__RAIL.view, null, { timeout: 45000 });
  for (const [width, height] of [[1280, 720], [390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const c of cases) {
      const at = `${c.id} ${width}x${height}`;
      await open(c, false);
      const m = await measure();
      results.push({ at, scene: m.scene, card: m.card, clipped: m.options.filter(o => !o.inView || !o.inCard || o.overflow > 1).length });
      assert(m.options.length === c.options, `${at}: ${m.options.length} choices`);
      for (const [i, o] of m.options.entries()) assert(o.inView && o.inCard && o.overflow <= 1 && o.reachable && !o.disabled, `${at}: choice ${i + 1} clipped or blocked ${JSON.stringify(o)}`);
      if (c.id === 'node_shrine') assert(!!m.scene, `${at}: no illustration (needs the sceneFor line in src/ui/eventModal.ts)`);
      await page.screenshot({ path: path.join(out, `${c.id}-${width}x${height}.png`) });
      const before = await page.evaluate(() => { window.__banners.length = 0; return { ...window.__RAIL.state.train.resources }; });
      await page.locator('#ui .rv-event .rv-option').nth(c.pick).click();
      const after = await page.evaluate(() => ({ phase: window.__RAIL.state.phase, log: window.__RAIL.state.log.at(-1).text, res: { ...window.__RAIL.state.train.resources } }));
      assert(after.phase === 'running', `${at}: still ${after.phase} after choosing`);
      // a frame of travel may already have burned a little coal
      for (const [k, v] of Object.entries(c.delta)) assert(Math.abs(after.res[k] - before[k] - v) < 1.5, `${at}: ${k} moved ${after.res[k] - before[k]}, expected ${v}`);
      const outcome = after.log.split(': ').slice(1).join(': ');
      await page.waitForFunction(text => window.__banners.includes(text), outcome, { timeout: 8000 }).catch(() => failures.push(`${at}: outcome not shown: ${outcome}`));
      if (width === 390 && c.id === 'line_central') await page.screenshot({ path: path.join(out, `outcome-${c.id}-${width}x${height}.png`) });
      // the same event with empty stores: costs are refused in the interface, with a reason, and something stays free
      await open(c, true);
      const p = await measure();
      for (const [i, o] of p.options.entries()) {
        const costs = /-\d+ (scrap|rails|coal|ammo|food)/.test(o.text);
        assert(o.disabled === costs && (!costs || /Requires \d+/.test(o.text)), `${at}: empty stores, choice ${i + 1} ${JSON.stringify(o)}`);
        assert(o.inView && o.inCard && o.overflow <= 1, `${at}: empty stores, choice ${i + 1} clipped`);
      }
      assert(p.options.some(o => !o.disabled), `${at}: no free choice`);
      if (c.id === 'line_northern') await page.screenshot({ path: path.join(out, `unaffordable-${c.id}-${width}x${height}.png`) });
    }
  }
} catch (error) {
  failures.push(String(error));
  await page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
} finally { await browser.close(); }
if (errors.length) failures.push(`browser errors: ${errors.join('; ')}`);
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ results, failures }, null, 2));
console.log(JSON.stringify({ results, failures }, null, 1));
if (failures.length) process.exitCode = 1;
else console.log('PASS shrine and contextual events: context, choices, costs and outcomes');
