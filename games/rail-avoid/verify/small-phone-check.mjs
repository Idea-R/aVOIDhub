#!/usr/bin/env node
/**
 * On the smallest phones, upright and on their side, opening the train must not hide the controls beside it: at a paused stop
 * (Resume journey, Depart now, the top bar) and while choosing a route (every stop, or none at all while the train is open).
 *   node verify/small-phone-check.mjs [--url=http://localhost:5178/RAILaVOID] [--out=verify/screenshots/small-phone] [--size=320x568]
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const opt = (name, def) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const base = opt('url', 'http://localhost:5178/RAILaVOID').replace(/\/$/, ''), onlySize = opt('size', '');
const out = path.resolve(opt('out', 'verify/screenshots/small-phone'));
fs.mkdirSync(out, { recursive: true });
const SIZES = [[320, 568], [360, 640], [390, 844], [568, 320], [667, 375], [844, 390]].filter(s => !onlySize || s.join('x') === onlySize);
const TIERS = [{ name: 'normal', uiScale: .75, largeText: false }, { name: 'large', uiScale: 1.1, largeText: true }];
const FORKS = [{ name: 'opening fork', seed: 1, options: 3 }, { name: 'later fork', seed: 12345, from: [117, 21], at: [118, 21], options: 3 }];
const failures = [], errors = [], results = [];
const need = (ok, message) => { if (!ok) failures.push(message); };
const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--mute-audio'] });
const shut = thing => Promise.race([thing.close().catch(() => {}), new Promise(r => setTimeout(r, 5000))]);

async function open([width, height]) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket(/.*/, () => {});
  await page.addInitScript(() => { window.__RAIL_SKIP_OPENING = true; });
  await page.goto(`${base}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__RAIL?.ready && window.__RAIL.view);
  await page.evaluate(() => { const R = window.__RAIL; R.ctx.settings.setMeta({ introSeen: true }); R.ctx.settings.set({ showTutorial: false, reducedMotion: true }); });
  return { context, page };
}
async function run(page, tier, seed) {
  await page.evaluate(({ tier, seed }) => {
    const R = window.__RAIL;
    R.ctx.settings.set({ uiScale: tier.uiScale, largeText: tier.largeText });
    R.newRun(seed); R.invulnerable?.(true); R.pause();
    R.state.eventCooldown = 999; R.state.weather.timer = 999; R.state.boss.defeated.push('boss_wagon');
    for (const n of [1, 2]) R.state.bounties.push({ id: `b${n}`, kind: 'kill', fromId: 'x', fromName: 'Meridian Junction', status: 'active', target: 'hound', targetName: 'Void Hound', count: 12, progress: 0, expiresAt: 1e9, reward: { marks: 5, rails: 8, scrap: 0 }, title: 'Cull 12 Void Hounds', desc: 'Meridian Junction will pay for 12 void hound kills.' });
  }, { tier, seed });
}
const STOPS = { settlement: { stopReason: 'settlement', stopTimer: -20 }, 'no route': { stopReason: 'no_route' }, 'service stop': { stopReason: 'settlement', stopTimer: -20 } };
/** Paused beside a town, or out of track, with the stop bar up. */
async function stop(page, tier, why) {
  await run(page, tier, 12345);
  await page.evaluate(why => {
    const s = window.__RAIL.state;
    s.route.path = Object.keys(s.route.railLines).map(e => e.split('|').map(p => p.split(',').map(Number)).sort((p, q) => p[0] - q[0])).find(([a, b]) => a[0] >= 48 && b[0] <= 66 && a[0] < b[0]);
    Object.assign(s.train, { routeIndex: 1, progress: 0, stopped: true, moving: false }, why);
  }, STOPS[why]);
  if (why === 'service stop') { // held at a staffed town, the tallest stop bar there is
    const held = await page.evaluate(() => {
      const R = window.__RAIL, s = R.state, edges = Object.keys(s.route.railLines).map(e => e.split('|').map(p => p.split(',').map(Number)));
      for (const town of s.settlements.filter(t => ['village', 'depot', 'mine', 'farm', 'fuel', 'clinic', 'market'].includes(t.type) && !t.consumed)) {
        const e = edges.find(e => e.some(([c, r]) => c === town.col && r === town.row)); if (!e) continue;
        const from = e.find(([c, r]) => c !== town.col || r !== town.row);
        town.visited = true; s.route.path = [from, [town.col, town.row]]; s.train.routeIndex = 1; s.train.cars[2].hp *= .5;
        if (R.sim.setServiceHold(true)) return true;
      }
      return false;
    });
    need(held, 'no town for a service stop, so this proves nothing');
    await page.waitForFunction(() => document.querySelector('.rv-service-row')?.checkVisibility());
  }
  await page.waitForFunction(() => document.querySelector('.rv-stop')?.checkVisibility() && document.querySelector('.rv-paused-callout')?.checkVisibility());
}
async function fork(page, tier, f) {
  await run(page, tier, f.seed);
  await page.evaluate(f => {
    const s = window.__RAIL.state;
    if (f.at) { s.route.path = [f.from, f.at]; Object.assign(s.train, { routeIndex: 1, progress: 0, stopped: true, moving: false, stopReason: 'junction' }); }
  }, f);
  await page.waitForFunction(n => document.querySelectorAll('.rv-jm-endpoint').length === n && document.querySelector('.rv-junction').checkVisibility(), f.options);
}
const toggle = async (page, sel = '.rv-train-toggle') => { await page.evaluate(q => document.querySelector(q).click(), sel); await page.waitForTimeout(250); };

/** Which controls cannot be tapped where they are, how much of the train can be seen, and whether the zones overlap. */
const measure = page => page.evaluate(() => {
  const box = n => n.getBoundingClientRect(), q = s => document.querySelector(s);
  const name = n => (n.getAttribute('aria-label') || n.textContent).trim().slice(0, 40);
  const lost = [];
  for (const n of document.querySelectorAll('#ui .rv-hud-top button, #ui .rv-dock button, #ui .rv-jm-endpoint, #ui .rv-route-toggle, #ui .rv-bounties-toggle')) {
    if (!n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || n.closest('.rv-cars') || n.closest('.rv-relics')) continue;
    const r = box(n), at = [[.5, .5], [.2, .5], [.8, .5]].map(([x, y]) => document.elementFromPoint(r.left + r.width * x, r.top + r.height * y));
    if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || !at.every(h => h && n.contains(h))) lost.push(name(n));
  }
  for (const n of document.querySelectorAll('#ui .rv-dock .rv-btn')) if (n.checkVisibility() && !n.closest('.rv-cars') && n.scrollWidth > n.clientWidth + 1) lost.push(`all the words of ${name(n)}`);
  const dock = box(q('.rv-dock')), top = box(q('.rv-hud-top')), cars = q('.rv-cars'), car = cars.querySelector('.rv-car');
  const strip = box(cars), open = cars.checkVisibility();
  const hit = open && car ? document.elementFromPoint(box(car).left + 20, strip.top + Math.min(strip.height, box(car).height) / 2) : null;
  return { lost, gap: Math.round(dock.top - top.bottom), dock: Math.round(dock.height), open, cars: open ? Math.round(Math.min(strip.bottom, innerHeight) - strip.top) : 0, spill: Math.round(Math.max(0, ...[...q('.rv-dock').children].filter(n => n.checkVisibility()).map(n => box(n).bottom - innerHeight), strip.bottom - innerHeight)), carHit: !open || !!hit && cars.contains(hit),
    parts: Object.fromEntries([...q('.rv-dock').children].filter(n => n.checkVisibility()).map(n => [n.className.split(' ')[0] + (n.classList[1] ?? ''), Math.round(box(n).height)])), stops: [...document.querySelectorAll('.rv-jm-endpoint')].filter(n => n.checkVisibility({ checkVisibilityCSS: true })).length };
});
async function judge(page, at, train) {
  const m = await measure(page);
  results.push({ at, ...m });
  if (opt('verbose', '')) console.log(at, JSON.stringify(m));
  need(!m.lost.length, `${at}: cannot reach ${m.lost.join(', ')}`);
  need(m.gap >= 0, `${at}: the bottom controls run ${-m.gap}px under the top bar`);
  need(!m.spill, `${at}: ${m.spill}px of the bottom controls are off the screen`);
  if (train) { need(m.open, `${at}: the train did not open`); need(m.carHit && m.cars >= 56, `${at}: only ${m.cars}px of the train cars to tap`); }
  await page.screenshot({ path: path.join(out, `${at.replace(/\W+/g, '-')}.png`) });
  return m;
}

try {
  for (const s of SIZES) {
    const { context, page } = await open(s);
    for (const tier of TIERS) {
      const size = `${s.join('x')} ${tier.name}`;
      for (const why of Object.keys(STOPS)) {
        await stop(page, tier, why); await page.waitForTimeout(250);
        await judge(page, `${size} ${why}, train closed`, false);
        await toggle(page); await judge(page, `${size} ${why}, train open`, true);
      }
      for (const f of FORKS) {
        await fork(page, tier, f); await page.waitForTimeout(250);
        const before = await judge(page, `${size} ${f.name}, train closed`, false);
        need(before.stops === f.options, `${size} ${f.name}: ${before.stops} of ${f.options} stops shown`);
        await toggle(page);
        const m = await judge(page, `${size} ${f.name}, train open`, true);
        need(m.stops === 0 || m.stops === f.options, `${size} ${f.name}, train open: only ${m.stops} of ${f.options} stops shown`);
        await toggle(page);
        const back = await measure(page);
        need(back.stops === f.options, `${size} ${f.name}: ${back.stops} of ${f.options} stops back after closing the train`);
      }
    }
    await shut(context);
  }
} catch (error) { failures.push(String(error.stack ?? error)); }
if (!results.length) failures.push(`nothing to run for --size=${onlySize}`);
if (errors.length) failures.push(`browser errors: ${errors.join('; ')}`);
fs.writeFileSync(path.join(out, `results-${onlySize || 'all'}.json`), JSON.stringify({ results, failures }, null, 1));
for (const f of failures) console.log('FAIL', f);
console.log(failures.length ? `${failures.length} failures` : `PASS ${results.length} small-phone layouts: the train opens without hiding a control`);
await shut(browser);
process.exit(failures.length ? 1 : 0);
