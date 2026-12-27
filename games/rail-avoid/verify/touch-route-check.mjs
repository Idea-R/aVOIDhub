#!/usr/bin/env node
/**
 * Touch acceptance for the route chooser: every branch is a separate 44 px target that a real tap selects, still tied to
 * its own rail, even when lines reach the same town. Also: touch players see touch wording, and keys work on hybrids.
 *   node verify/touch-route-check.mjs [--url=http://localhost:5178/RAILaVOID] [--out=verify/screenshots/touch-route] [--size=390x844]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const opt = (name, def) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const base = opt('url', 'http://localhost:5178/RAILaVOID').replace(/\/$/, '');
const out = path.resolve(opt('out', 'verify/screenshots/touch-route'));
const only = opt('size', '');
fs.mkdirSync(out, { recursive: true });

// Seed 1 opens on this fork without any staging. The others put the train at a real junction further along the world.
const FORKS = [
  { name: 'opening-two-of-three-meet', seed: 1, options: 3 },
  { name: 'two-lines-one-town', seed: 12345, from: [124, 19], at: [123, 20], options: 2 },
  { name: 'three-options-shared-town', seed: 12345, from: [117, 21], at: [118, 21], options: 3 },
  { name: 'three-options-all-one-town', seed: 12345, from: [157, 18], at: [158, 18], options: 3 },
  { name: 'opening-apart', seed: 12345, options: 3 },
];
const SIZES = [[390, 844], [800, 600], [1024, 768], [1440, 900]];
const failures = [], errors = [];
const need = (ok, message) => { if (!ok) failures.push(message); };

const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--mute-audio'] });
// Chromium can hang while closing after many WebGL pages; the results are already in, so do not wait for it.
const shut = thing => Promise.race([thing.close().catch(() => {}), new Promise(r => setTimeout(r, 5000))]);
async function open(options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket(/.*/, () => {});
  await page.addInitScript(() => { window.__RAIL_SKIP_OPENING = true; });
  await page.goto(`${base}/?dev`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__RAIL?.ready && window.__RAIL.view);
  await page.evaluate(() => { const R = window.__RAIL; R.ctx.settings.setMeta({ introSeen: true }); R.ctx.settings.set({ showTutorial: false, reducedMotion: true }); });
  return page;
}
async function stage(page, fork) {
  await page.evaluate(f => {
    const R = window.__RAIL;
    R.newRun(f.seed); R.pause();
    if (!f.at) return;
    const s = R.state;
    s.route.path = [f.from, f.at];
    Object.assign(s.train, { routeIndex: 1, progress: 0, stopped: true, moving: false, stopReason: 'junction' });
  }, fork);
  await page.waitForFunction(f => {
    const buttons = [...document.querySelectorAll('.rv-jm-endpoint')], map = document.querySelector('.rv-junction-map'), svg = map?.querySelector('svg');
    if (document.querySelector('.rv-junction').hidden || buttons.length !== f.options || !svg || Math.abs(svg.viewBox.baseVal.width - map.clientWidth) > 1 || Math.abs(svg.viewBox.baseVal.height - map.clientHeight) > 1) return false;
    const opts = window.__RAIL.sim.junctionOptions();
    return buttons.every(b => opts.some(o => o.col === +b.dataset.col && o.row === +b.dataset.row));
  }, fork);
  // the dock settles a moment after a new run and moves the sketch, so wait until the stops hold still
  const spots = () => page.evaluate(() => [...document.querySelectorAll('.rv-jm-endpoint')].map(b => { const r = b.getBoundingClientRect(); return `${r.x},${r.y}`; }).join());
  for (let last = '', same = 0, tries = 0; same < 3 && tries < 60; tries++) {
    await page.waitForTimeout(100);
    const now = await spots();
    same = now && now === last ? same + 1 : 0; last = now;
  }
}
const measure = page => page.evaluate(() => {
  const svg = document.querySelector('.rv-junction-rails'), box = svg.getBoundingClientRect();
  return [...document.querySelectorAll('.rv-jm-endpoint')].map((b, i, all) => {
    const r = b.getBoundingClientRect(), l = b.querySelector('.rv-jm-label').getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    // every part of the 44 px target must belong to this button, not a neighbour or the HUD
    const spots = [[0, 0], [-15, -13], [15, -13], [-15, 13], [15, 13], [0, -20], [0, 20], [-20, 0], [20, 0]];
    const lost = spots.filter(([dx, dy]) => !b.contains(document.elementFromPoint(x + dx, y + dy))).length;
    const group = svg.querySelector(`g[data-branch="${i}"]`), leader = group.querySelector('.rv-rail-leader');
    const gap = (path, px, py) => { let best = 1e9; const n = path.getTotalLength(); for (let d = 0; d <= n; d += 2) { const p = path.getPointAtLength(d); best = Math.min(best, Math.hypot(p.x - px, p.y - py)); } return best; };
    const px = x - box.x, py = y - box.y;
    return {
      x, y, w: r.width, h: r.height, lost, labelText: b.querySelector('.rv-jm-label').innerText,
      label: { x: l.x, y: l.y, right: l.right, bottom: l.bottom },
      inView: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      labelInView: l.x >= 0 && l.y >= 0 && l.right <= innerWidth && l.bottom <= innerHeight,
      ownRail: Math.min(gap(group.querySelector('.rv-rail-ink'), px, py), leader ? gap(leader, px, py) : 1e9),
      sameColour: getComputedStyle(b).borderTopColor === getComputedStyle(group.querySelector('.rv-rail-ink')).stroke,
      col: +b.dataset.col, row: +b.dataset.row, count: all.length,
    };
  });
});
const crosses = (a, b) => Math.min(a.right, b.right) - Math.max(a.x, b.x) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 1;

try {
  for (const [width, height] of SIZES) {
    const size = `${width}x${height}`;
    if (only && only !== size) continue;
    const page = await open({ viewport: { width, height }, hasTouch: true, isMobile: true });
    for (const fork of FORKS) {
      const where = `${size} ${fork.name}`;
      try {
        await stage(page, fork);
        const stops = await measure(page);
        await page.screenshot({ path: path.join(out, `${fork.name}-${size}.png`) });
        stops.forEach((a, i) => {
          const name = `${where}: option ${i + 1}`;
          need(a.w >= 44 && a.h >= 44, `${name} is ${a.w}x${a.h}, under 44 px`);
          need(a.inView, `${name} is off screen`);
          need(a.labelInView, `${name} label is off screen`);
          need(!a.lost, `${name} is covered at ${a.lost} of 9 points`);
          need(a.ownRail <= 3, `${name} is ${Math.round(a.ownRail)} px from its own rail`);
          need(a.sameColour, `${name} does not match its line colour`);
          stops.forEach((b, j) => {
            if (j > i) need(Math.hypot(a.x - b.x, a.y - b.y) >= 44, `${name} overlaps option ${j + 1} (${Math.round(Math.hypot(a.x - b.x, a.y - b.y))} px apart)`);
            if (j > i) need(!crosses(a.label, b.label), `${name} label overlaps the label of option ${j + 1}`);
            if (j !== i) need(!crosses(a.label, { x: b.x - 22, y: b.y - 22, right: b.x + 22, bottom: b.y + 22 }), `${name} label runs under button ${j + 1}`);
          });
        });
        for (let i = 0; i < stops.length; i++) {
          if (i) await stage(page, fork);
          const target = (await measure(page))[i], from = await page.evaluate(() => window.__RAIL.state.route.path.length);
          await page.touchscreen.tap(target.x, target.y);
          const chosen = await page.waitForFunction(n => { const R = window.__RAIL; return R.state.route.path.length > n && R.state.phase === 'running' && R.state.route.path[n]; }, from, { timeout: 3000 }).then(h => h.jsonValue(), () => null);
          need(chosen?.[0] === target.col && chosen?.[1] === target.row, `${where}: tapping option ${i + 1} chose ${chosen ?? 'nothing'}, expected ${target.col},${target.row}`);
        }
      } catch (e) { failures.push(`${where}: stopped early: ${e.message.split('\n')[0]}`); }
    }
    console.log(`checked ${size}, ${failures.length} failures so far`);
    await shut(page.context());
  }

  // Wording. The expedition fight itself is not covered here.
  const keysText = /\b(press(?! play)|click|enter|esc|tab)\b|\bC \//i;
  for (const touch of only ? [] : [true, false]) {
    const page = await open({ viewport: { width: touch ? 390 : 1440, height: touch ? 844 : 900 }, hasTouch: touch, isMobile: touch });
    const kind = touch ? 'touch' : 'mouse';
    const read = async (what, selector) => {
      await page.locator(selector).first().waitFor({ state: 'visible' });
      const text = (await page.locator(selector).first().innerText()).replace(/\s+/g, ' ');
      need(touch ? !keysText.test(text) && /\btap\b/i.test(text) : keysText.test(text) && !/\btap\b/i.test(text), `${kind} ${what} reads "${text.slice(0, 160)}"`);
    };
    const step = async (what, run) => { try { await run(); } catch (e) { failures.push(`${kind} ${what}: ${e.message.split('\n')[0]}`); } };
    await step('title', () => read('title', '.rv-title-stack .rv-hint'));
    await step('how to play', async () => {
      await page.getByRole('button', { name: 'How to play' }).click();
      await read('how to play', '.rv-howto');
      await page.screenshot({ path: path.join(out, `wording-howto-${kind}.png`) });
      await page.keyboard.press('Escape');
    });
    await step('route chooser', async () => {
      await stage(page, FORKS[0]); await read('route chooser', '.rv-junction-keys');
      // a tablet with a keyboard attached: the number still chooses, whatever the wording
      const goal = (await measure(page))[1], n = await page.evaluate(() => window.__RAIL.state.route.path.length);
      await page.keyboard.press('2');
      const got = await page.waitForFunction(k => window.__RAIL.state.route.path[k], n, { timeout: 3000 }).then(h => h.jsonValue());
      need(got[0] === goal.col && got[1] === goal.row, `${kind}: key 2 chose ${got}`);
    });
    await step('event', async () => {
      await page.evaluate(() => window.__RAIL.triggerEvent('mystery_survivor'));
      await read('event', '.rv-event .rv-hint');
      await page.screenshot({ path: path.join(out, `wording-event-${kind}.png`) });
      await page.keyboard.press('1');
      await page.waitForFunction(() => window.__RAIL.state.phase !== 'event', null, { timeout: 3000 });
    });
    await step('relic', async () => {
      await page.evaluate(() => { const R = window.__RAIL; R.newRun(12345); R.state.pendingRelicChoice = { options: ['old_timetable', 'grease_tin', 'void_compass'], source: 'elite' }; R.state.phase = 'relic'; });
      await read('relic', '.rv-relic-cards ~ .rv-hint');
      await page.screenshot({ path: path.join(out, `wording-relic-${kind}.png`) });
    });
    await shut(page.context());
  }
} finally { await shut(browser); }

for (const e of new Set(errors)) failures.push(`page error: ${e}`);
if (failures.length) { console.error(`FAIL (${failures.length})`); for (const f of failures) console.error(`- ${f}`); process.exit(1); }
console.log(only ? `PASS every branch is separately tappable at ${only}` : 'PASS every branch is separately tappable at four sizes, and instructions match the pointer');
process.exit(0);
