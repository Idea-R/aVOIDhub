#!/usr/bin/env node
/**
 * Accessible names follow the primary pointer, as visible wording does: with a coarse pointer no name, tooltip or live
 * region mentions a key; with a fine one the key hints stay. Also: names switch live, and aria-keyshortcuts never change.
 * Names are computed from the DOM (aria-label, else exposed text). This is not a screen reader test.
 *   node verify/touch-labels-check.mjs [--url=http://localhost:5178/RAILaVOID] [--out=verify/screenshots/touch-labels]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const opt = (name, def) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const base = opt('url', 'http://localhost:5178/RAILaVOID').replace(/\/$/, '');
const out = path.resolve(opt('out', 'verify/screenshots/touch-labels'));
fs.mkdirSync(out, { recursive: true });
const failures = [], errors = [], report = {};
const need = (ok, message) => { if (!ok) failures.push(message); };

// Case matters: "(1)" numbers a target, "II" a level, and "enter", "space" and "press" are ordinary words.
const KEYS = [
  /\((Space|Esc|Escape|Enter|Backspace|Tab|[A-Z]|[A-Z] mutes|\d, dev)\)/, /\b(Space|Backspace|Esc|Escape|Enter|Tab|Shift|Ctrl)\b/, /\bSPACE\b/,
  /\b[Pp]ress(ing)? ([A-Z0-9]\b|the action key)/, /\bwith [A-Z]\b(?!\w)/, /\b[A-Z] (continue|retreat|start|pause|resume|departs?)\b/, /[↑↓]/, /\b[Cc]lick\b/, /\b1–\d (reply|choose)/,
];
const SPEED = /^(Normal|Double|Quadruple) speed \(\d/; // only here is a bare number a key
const namesKey = text => SPEED.test(text) || KEYS.some(k => k.test(text));

const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--mute-audio'] });
const shut = thing => Promise.race([thing.close().catch(() => {}), new Promise(r => setTimeout(r, 5000))]);

/** Every visible control, live region, tooltip and key hint, as [kind, text, visible text, aria-keyshortcuts]. */
const collect = page => page.evaluate(() => {
  const seen = n => n.checkVisibility({ checkVisibilityCSS: true });
  const exposed = n => {
    if (n.nodeType === 3) return n.data;
    if (n.nodeType !== 1 || n.getAttribute('aria-hidden') === 'true' || !seen(n) || n.tagName === 'STYLE') return '';
    return [...n.childNodes].map(exposed).join(getComputedStyle(n).display === 'inline' ? '' : ' ');
  };
  const clean = s => s.replace(/\s+/g, ' ').trim();
  const rows = [], add = (kind, n, text) => { text = clean(text); if (text) rows.push([kind, text, clean(exposed(n)), n.getAttribute('aria-keyshortcuts')]); };
  const all = [...document.querySelectorAll('#ui *')].filter(n => seen(n) && !n.closest('[aria-hidden="true"]'));
  for (const n of all) {
    const control = n.matches('button, a[href], input, select, textarea, summary, [tabindex], [role="button"], [role="option"], [role="checkbox"]');
    const live = n.matches('[aria-live], [role="status"], [role="alert"], [role="log"]');
    if (control || n.hasAttribute('aria-label')) add('name', n, n.getAttribute('aria-label') ?? exposed(n));
    if (live) add('live', n, exposed(n));
    if (n.title) add('title', n, n.title);
    if (n.matches('.rv-hint, .rv-shortcut-hint, .rv-exp-swap-footer')) add('hint', n, exposed(n));
    if (n.matches('kbd')) add('kbd', n, exposed(n));
  }
  return rows;
});

// [scene, name on desktop, name on touch]: the known labels, so a broken selector cannot pass by finding nothing
const KNOWN = [
  ['running', 'Pause journey (Space)', 'Pause journey'], ['running', 'Reverse down the track (R)', 'Reverse down the track'], ['running', 'Open menu (Esc)', 'Open menu'],
  ['running', 'Volume (M mutes)', 'Volume'], ['running', 'Normal speed (1)', 'Normal speed, 1×'], ['running', 'Double speed (2)', 'Double speed, 2×'],
  ['running', 'Undo last planned hex (Backspace)', 'Undo last planned hex'], ['running', 'Center camera on train (F)', 'Center camera on train'],
  ['paused', 'Resume journey (Space)', 'Resume journey'], ['paused', 'Resume the journey (Space)', 'Resume journey'], ['reversing', 'Stop reversing (R)', 'Stop reversing'],
  ['stop', 'Depart the settlement now (X)', 'Depart now'], ['service', 'Toggle field repairs (P)', 'Repair to 80%'], ['inspector', 'Toggle field repairs for the train (P)', 'Stop field repairs'],
  ['inspector', 'Close inspector (T)', 'Close inspector'], ['repairing', 'Toggle field repairs (P)', 'Stop repairs'],
  ['crew picker', 'Start the expedition (Enter)', 'Start expedition'], ['crew picker', 'Cancel (Esc)', 'Cancel'],
  ['expedition', 'Strike (S)', 'Strike'], ['expedition', 'Guard (G)', 'Guard'], ['expedition', 'Swap (W)', 'Swap'], ['expedition', 'Flee (F)', 'Flee'],
  ['swap', 'Cancel formation swap (Escape)', 'Cancel — keep formation'], ['result', 'Continue (Enter)', 'Continue'], ['opening', 'Skip cinematic (Esc)', 'Skip cinematic'],
];
// withHotkey tooltips on desktop
const TITLES = [['pause menu', 'Resume the run (C)'], ['stage gate', 'Continue to Buried Concourse (C)'], ['stage gate', 'Withdraw safely without the final reward (F)']];

try {
  for (const touch of [true, false]) {
    const kind = touch ? 'touch' : 'mouse', found = report[kind] = {};
    const context = await browser.newContext({ viewport: { width: touch ? 390 : 1440, height: touch ? 844 : 900 }, hasTouch: touch, isMobile: touch });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    await page.routeWebSocket(/.*/, () => {});
    await page.addInitScript(() => { window.__RAIL_SKIP_OPENING = true; });
    await page.goto(`${base}/?dev`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => window.__RAIL?.ready && window.__RAIL.view);
    await page.evaluate(() => { const R = window.__RAIL; R.ctx.settings.setMeta({ introSeen: true }); R.ctx.settings.set({ showTutorial: false, reducedMotion: true }); });
    need(await page.evaluate(() => matchMedia('(pointer: coarse)').matches) === touch, `${kind}: the browser reports the wrong pointer`);

    const visible = s => page.locator(s).first().waitFor({ state: 'visible' });
    const click = s => page.locator(s).first().evaluate(n => n.click());
    const scan = async name => {
      await page.waitForTimeout(300);
      const rows = found[name] = await collect(page);
      if (touch) for (const text of new Set(rows.filter(r => r[0] === 'kbd' || namesKey(r[1])).map(r => `${r[0]} "${r[1].slice(0, 170)}"`))) failures.push(`touch ${name}: ${text}`);
      for (const [scene, keys, plain] of KNOWN) if (scene === name) {
        const want = touch ? plain : keys, row = rows.find(r => r[0] === 'name' && r[1] === want);
        need(row, `${kind} ${name}: no control is named "${want}"`);
      }
      if (!touch) for (const [scene, title] of TITLES) if (scene === name) need(rows.some(r => r[0] === 'title' && r[1] === title), `${kind} ${name}: no tooltip "${title}"`);
    };
    const step = async (name, run) => {
      try { await run(); await scan(name); } catch (e) { failures.push(`${kind} ${name}: stopped early: ${e.message.split('\n')[0]}`); await page.screenshot({ path: path.join(out, `stopped-${kind}-${name.replace(/ /g, '-')}.png`) }).catch(() => {}); }
    };
    const fresh = () => page.evaluate(() => {
      const R = window.__RAIL; R.newRun(12345); R.resume();
      R.state.train.crew.push({ id: 'qa-medic', name: 'Ines', specialty: 'medic', hp: 100, carIndex: -1 }, { id: 'qa-gunner', name: 'Nils', specialty: 'gunner', hp: 100, carIndex: -1 });
    });
    const park = (phase, type) => page.evaluate(([phase, type]) => {
      const R = window.__RAIL; R.newRun(12345); R.pause();
      const s = R.state, t = s.train, stop = s.settlements.find(x => x.type !== 'start');
      Object.assign(stop, { type, visited: true, consumed: false });
      s.route.path = [[stop.col, stop.row]];
      Object.assign(t, { routeIndex: 0, progress: 0, stopped: true, moving: false, stopReason: 'settlement', stopTimer: 0 });
      for (const c of ['gatling', 'coach', 'cargo']) R.sim.debug.addCar(c);
      t.cars[2].hp = t.cars[2].maxHp * .4; t.resources.scrap = 100;
      s.phase = phase; R.ctx.bus.emit('phase:change', { phase });
    }, [phase, type]);
    const fight = stop => page.evaluate(stop => {
      const R = window.__RAIL;
      for (let i = 0; i < 250 && !R.state.expedition.outcome; i++) {
        const x = R.state.expedition;
        if (x.awaitingAdvance) { if (stop) break; R.sim.advanceExpedition(true); } else if (x.pending) R.sim.expeditionResolve('good'); else R.sim.expeditionAction('strike');
      }
      R.sim.restore(R.sim.serialize());
    }, stop);

    await step('title', () => visible('.rv-title-stack'));
    await step('how to play', async () => { await page.getByRole('button', { name: 'How to play' }).click(); await visible('.rv-howto'); });
    await page.keyboard.press('Escape');
    await step('settings', async () => { await page.getByRole('button', { name: 'Open settings' }).click(); await visible('.rv-settings'); });
    await page.keyboard.press('Escape');

    await step('junction', async () => { await page.evaluate(() => { const R = window.__RAIL; R.newRun(1); R.pause(); }); await visible('.rv-jm-endpoint'); });
    await step('running', async () => {
      await fresh();
      await page.evaluate(() => { const R = window.__RAIL, o = R.sim.junctionOptions()[0]; if (o) R.sim.planTile(o.col, o.row); document.querySelector('.rv-route-details').closest('#ui').classList.add('rv-route-open'); });
      await visible('.rv-speed'); await visible('.rv-route-btns');
    });
    await step('volume', async () => { await click('.rv-speaker'); await visible('.rv-volpop'); });
    await click('.rv-speaker');
    await step('reversing', async () => { await page.evaluate(() => window.__RAIL.stepSim(3)); await click('.rv-reverse'); await page.waitForFunction(() => window.__RAIL.state.train.reversing); });
    await step('paused', async () => { await fresh(); await page.evaluate(() => { const R = window.__RAIL, o = R.sim.junctionOptions()[0]; if (o) R.sim.planTile(o.col, o.row); R.stepSim(.5); R.pause(); }); await visible('.rv-paused-callout'); });
    await step('pause menu', async () => { await page.keyboard.press('Escape'); await visible('.rv-pause'); });
    await page.keyboard.press('Escape');

    await step('no route', async () => {
      await park('paused', 'village');
      await page.evaluate(() => { const t = window.__RAIL.state.train; t.stopReason = 'no_route'; window.__RAIL.sim.junctionOptions = () => []; });
      await page.waitForTimeout(300);
    });
    await page.evaluate(() => { delete window.__RAIL.sim.junctionOptions; });
    await step('stop', async () => { await park('paused', 'depot'); await visible('.rv-stop'); });
    await step('service', async () => { await page.evaluate(() => window.__RAIL.sim.setServiceHold(true)); await visible('.rv-service-row'); });
    await step('repairing', async () => { await page.evaluate(() => window.__RAIL.sim.setFieldRepair(true)); await page.locator('.rv-service-actions button').filter({ hasText: 'Stop repairs' }).waitFor(); });
    await step('inspector', async () => { await page.evaluate(() => window.__RAIL.ctx.bus.emit('ui:openPanel', { panel: 'train' })); await visible('.rv-inspector'); });
    await step('shop', async () => { await park('shop', 'yard'); await visible('[data-panel="shop"]'); });

    await step('event', async () => { await fresh(); await page.evaluate(() => window.__RAIL.triggerEvent('mystery_survivor')); await visible('.rv-event'); });
    await step('conversation', async () => { await fresh(); await page.evaluate(() => window.__RAIL.triggerEvent('node_crossroads')); await visible('.rv-conversation'); });
    await step('conversation end', async () => { await page.keyboard.press('1'); await visible('.rv-conversation[data-dialogue-step="briefing"]'); await page.keyboard.press('3'); await visible('.rv-conversation[data-dialogue-step="receipt"]'); });
    await step('crew picker', async () => { await fresh(); await page.evaluate(() => window.__RAIL.triggerEvent('node_site')); await visible('.rv-event'); await page.keyboard.press('1'); await visible('.rv-crewpick'); });
    await step('expedition', async () => { await page.keyboard.press('2'); await page.keyboard.press('3'); await page.keyboard.press('c'); await visible('.rv-exp-menu'); });
    await step('swap', async () => { await page.keyboard.press('w'); await visible('.rv-exp-swap-card'); });
    await page.keyboard.press('Escape');
    // the timing window lasts about a second, so read it from inside the page as it opens
    await step('timing', async () => {
      await visible('.rv-exp-menu');
      const text = await page.evaluate(async () => {
        document.querySelector('.rv-exp-a-strike').click();
        for (let i = 0; i < 200; i++) { const p = document.querySelector('.rv-exp-prompt'); if (!p.hidden && p.textContent) return p.textContent; await new Promise(r => setTimeout(r, 10)); }
        return '';
      });
      need(touch ? /Tap/.test(text) && !namesKey(text) : /S or Space/.test(text), `${kind} timing: the prompt reads "${text}"`);
    });
    await step('stage gate', async () => { await fight(true); await visible('.rv-exp-depth-card'); });
    await step('result', async () => { await page.keyboard.press('f'); await visible('.rv-exp-result'); });
    await step('relic', async () => {
      await page.evaluate(() => { const R = window.__RAIL; R.newRun(12345); R.state.pendingRelicChoice = { options: ['old_timetable', 'grease_tin', 'void_compass'], source: 'elite' }; R.state.phase = 'relic'; });
      await visible('.rv-relic-cards');
    });
    await step('end of run', async () => { await fresh(); await page.evaluate(() => window.__RAIL.forceDefeat('qa')); await visible('table[aria-label="Run statistics"]'); });
    await step('opening', async () => { await page.evaluate(() => window.__RAIL.ctx.settings.set({ reducedMotion: false })); await fresh(); await page.waitForTimeout(300); await page.evaluate(() => { window.__RAIL.view.skipCinematic(); window.__RAIL.ctx.settings.set({ reducedMotion: false }); }); await page.waitForTimeout(200); await page.evaluate(() => window.__RAIL_PLAY_OPENING()); await visible('.rv-cine-skip'); });
    await page.keyboard.press('Escape');

    // A tablet gains a trackpad, then loses it, with a panel open: names, tooltips and shortcuts must follow without a rebuild.
    if (touch) {
      try {
        await page.evaluate(() => { const R = window.__RAIL; R.ctx.settings.set({ reducedMotion: true }); R.view.skipCinematic(); });
        await fresh(); await page.evaluate(() => window.__RAIL.pause());
        await page.keyboard.press('Escape'); await visible('.rv-pause');
        await page.waitForTimeout(400);
        const read = () => page.evaluate(() => [...document.querySelectorAll('.rv-pause [aria-keyshortcuts="C"], .rv-speed button:first-child, .rv-command-actions > button:last-child')].map(b => `${b.getAttribute('aria-label')}|${b.title}|${b.getAttribute('aria-keyshortcuts')}`).sort());
        await page.evaluate(() => {
          window.__writes = 0;
          new MutationObserver(l => { window.__writes += l.length; }).observe(document.querySelector('.rv-pause'), { subtree: true, attributes: true, attributeFilter: ['aria-label', 'title'] });
        });
        const cdp = await context.newCDPSession(page);
        const pointer = async coarse => {
          await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: coarse, maxTouchPoints: coarse ? 1 : undefined });
          await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: coarse });
          await page.waitForFunction(c => matchMedia('(pointer: coarse)').matches === c, coarse, { timeout: 3000 });
          await page.waitForTimeout(300);
        };
        const before = await read();
        await pointer(false);
        const fine = await read(), writes = await page.evaluate(() => window.__writes);
        await pointer(true);
        const after = await read();
        report.live = { before, fine, after, writes };
        need(fine.includes('Resume journey (Space)|Resume journey (Space)|null') && fine.includes('Open menu (Esc)||null') && fine.includes('Resume the run|Resume the run (C)|C'), `live switch to a trackpad: ${fine.join('; ')}`);
        need(before.join() === after.join() && !before.some(namesKey), `live switch back to touch: ${before.join('; ')} became ${after.join('; ')}`);
        need(writes === 1, `live switch wrote ${writes} names in the pause menu, expected only the one that changed`);
      } catch (e) { failures.push(`live switch: ${e.message.split('\n')[0]}`); }
    }
    console.log(`checked ${kind}, ${failures.length} failures so far`);
    await shut(context);
  }
  // aria-keyshortcuts is the semantic home of shortcuts and must be the same whatever the pointer
  for (const scene of Object.keys(report.mouse)) {
    const keys = kind => [...new Set((report[kind][scene] ?? []).map(r => r[3]).filter(Boolean))].sort().join();
    need(keys('mouse') === keys('touch'), `${scene}: aria-keyshortcuts differ: ${keys('mouse')} with a mouse, ${keys('touch')} with touch`);
  }
} finally { await shut(browser); }

for (const e of new Set(errors)) failures.push(`page error: ${e}`);
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ failures, report }, null, 1));
if (failures.length) { console.error(`FAIL (${failures.length})`); for (const f of failures) console.error(`- ${f}`); process.exit(1); }
console.log('PASS no accessible name, tooltip or live region names a key on touch; desktop keeps its key hints; names switch live');
process.exit(0);
