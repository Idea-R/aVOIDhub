#!/usr/bin/env node
/**
 * First-minutes check: opening -> first route choice -> first tip -> first event -> defeat, on desktop, tablet and a
 * touch phone (one browser each, in parallel). Every control is judged by what a player can see and hit.
 *   node verify/early-game-check.mjs [--url=http://localhost:5178/RAILaVOID] [--out=verify/screenshots/early-game]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const opt = (name, def) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const base = opt('url', 'http://localhost:5178/RAILaVOID').replace(/\/$/, '');
const out = path.resolve(opt('out', 'verify/screenshots/early-game'));
fs.mkdirSync(out, { recursive: true });
const args = ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--mute-audio'];
const launch = async () => {
  try { return await chromium.launch({ args }); }
  catch (e) { if (!/Executable doesn't exist/.test(e.message)) throw e; return chromium.launch({ args, channel: 'chrome' }); }
};

// Cold browsers opening the page at the same moment can stall on a busy machine, so they take turns to load it.
let turn = Promise.resolve();
const inTurn = (job) => { const run = turn.then(job, job); turn = run.catch(() => {}); return run; };

/** Runs in the page: problems that stop a player reading or hitting `selector` (all matches). */
const obstructed = (selector) => {
  const nodes = [...document.querySelectorAll(selector)].filter(n => !n.closest('[hidden]'));
  if (!nodes.length) return [`${selector}: not on screen`];
  const bad = [];
  for (const n of nodes) {
    const r = n.getBoundingClientRect(), name = `"${n.textContent.trim().slice(0, 32)}"`;
    if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) { bad.push(`${name} runs off screen (${Math.round(r.left)}-${Math.round(r.right)} of ${innerWidth})`); continue; }
    for (const f of [0.04, 0.5, 0.96]) {
      const hit = document.elementFromPoint(r.left + r.width * f, r.top + r.height / 2);
      if (!hit || !(n.contains(hit) || hit.contains(n))) { bad.push(`${name} is covered or clipped at ${f * 100}% by ${hit?.className || 'nothing'}`); break; }
    }
  }
  return bad;
};

async function check({ name, width, height, touch }) {
  const failures = [], errors = [];
  const browser = await launch();
  try {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    page.on('pageerror', e => errors.push(e.message));
    await page.routeWebSocket(/.*/, () => {}); // a dev-server hot reload must not restart the run mid-check
    const need = (ok, message) => { if (!ok) failures.push(message); };
    const clear = async (selector, what) => { for (const b of await page.evaluate(obstructed, selector)) failures.push(`${what}: ${b}`); };
    const press = (selector) => { const l = page.locator(selector).first(); return touch ? l.tap() : l.click(); };
    const shot = (label) => page.screenshot({ path: path.join(out, `${name}-${label}.png`) });
    const seen = (selector) => page.evaluate(s => { const n = document.querySelector(s); return !!n && !n.closest('[hidden]') && n.getBoundingClientRect().width > 0 && getComputedStyle(n).visibility !== 'hidden'; }, selector);

    const open = () => page.goto(`${base}/`, { waitUntil: 'commit', timeout: 15000 });
    await inTurn(() => open().catch(open));
    await page.waitForFunction(() => window.__RAIL?.ready && window.__RAIL.view);
    // Same map every time: a random seed would make the route sketch, and so this check, vary.
    await page.evaluate(() => window.__RAIL.ctx.settings.set({ showSeedField: true }));
    await page.locator('.rv-seed-row input').fill('12345');
    await press('.rv-title-menu .rv-primary');

    // 1. The opening's title cards are not printed over by the route chooser.
    await page.waitForFunction(() => { const c = document.querySelector('.rv-cine'); return c && !c.hidden && document.querySelector('.rv-jm-endpoint') && !document.querySelector('.rv-junction').hidden; });
    await page.waitForTimeout(1200);
    need(!await seen('.rv-jm-endpoint'), 'opening: the route chooser is drawn over the title cards');
    await shot('1-opening');

    // 2. The first decision has one instruction; the track tip follows, whole and dismissible.
    await press('.rv-cine-skip');
    await page.waitForFunction(() => document.querySelector('.rv-cine').hidden);
    await page.waitForTimeout(500);
    need(!await seen('.rv-coach'), 'route choice: a tutorial card competes with "Choose your route"');
    await clear('.rv-junction-title, .rv-jm-endpoint', 'route choice');
    await shot('2-route-choice');
    await press('.rv-jm-endpoint');
    await page.waitForFunction(() => document.querySelector('.rv-junction').hidden);
    await page.waitForTimeout(900);
    need(await seen('.rv-coach') && /glowing hex/i.test(await page.locator('.rv-coach-text').innerText()), 'first tip: the lay-track tip did not follow the route choice');
    await clear('.rv-coach-text, .rv-coach .rv-btn', 'first tip');
    await shot('3-first-tip');
    await press('.rv-coach .rv-btn'); // Skip: later tips would only add noise below

    // 3. Every event choice is readable and tappable, and choosing one resumes the run.
    await page.evaluate(() => window.__RAIL.triggerEvent('mystery_survivor'));
    await page.locator('.rv-event .rv-option').first().waitFor({ state: 'visible' });
    await page.waitForTimeout(900);
    await clear('.rv-event h2, .rv-event-text, .rv-event .rv-option', 'event');
    await shot('4-event');
    const sizes = await page.locator('.rv-event .rv-option').evaluateAll(n => n.map(x => Math.round(Math.min(x.offsetHeight, x.offsetWidth))));
    if (touch) need(sizes.every(s => s >= 44), `event: touch choices are smaller than 44 px (${sizes})`);
    await press('.rv-event .rv-option');
    await page.waitForFunction(() => window.__RAIL.state.phase === 'running', null, { timeout: 5000 }).catch(() => failures.push('event: choosing an option did not resume the run'));

    // 4. Defeat says so, says why, and offers a way on, with nothing on top.
    const why = 'The void swallowed the locomotive.';
    await page.evaluate(r => window.__RAIL.forceDefeat(r), why);
    await page.waitForFunction(() => { const c = document.querySelector('.rv-cine'); return c && !c.hidden; }, null, { timeout: 5000 }).then(() => press('.rv-cine-skip')).catch(() => {});
    await page.waitForFunction(() => { const b = [...document.querySelectorAll('.rv-results .rv-actions .rv-btn')].pop(); return b && getComputedStyle(b).opacity === '1' && getComputedStyle(b).visibility !== 'hidden'; });
    need((await page.locator('.rv-results .rv-reason').innerText()) === why, 'defeat: the reason is missing');
    await clear('.rv-results .rv-label, .rv-results h1, .rv-results .rv-reason, .rv-results .rv-actions .rv-btn', 'defeat');
    await shot('5-defeat');
    await press('.rv-results .rv-actions .rv-primary');
    await page.waitForFunction(() => window.__RAIL.state.phase === 'running', null, { timeout: 5000 }).catch(() => failures.push('defeat: Run again did not start a run'));
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.rv-hud-top')).visibility === 'visible', null, { timeout: 5000 }).catch(() => failures.push('defeat: the HUD did not come back for the next run'));
  } catch (e) { failures.push(`stopped early: ${e.message.split('\n')[0]}`); }
  finally { await browser.close(); }
  for (const e of errors) failures.push(`page error: ${e}`);
  return { name, failures };
}

// One browser at a time: three at once starve each other of frames and fail on timing, not on the game.
const results = [];
for (const size of [
  { name: 'desktop-1440x900', width: 1440, height: 900, touch: false },
  { name: 'tablet-1024x768', width: 1024, height: 768, touch: false },
  { name: 'phone-390x844', width: 390, height: 844, touch: true },
]) results.push(await check(size));
for (const r of results) {
  console.log(`${r.failures.length ? 'FAIL' : 'PASS'} ${r.name}`);
  for (const f of r.failures) console.log(`  - ${f}`);
}
process.exit(results.some(r => r.failures.length) ? 1 : 0);
