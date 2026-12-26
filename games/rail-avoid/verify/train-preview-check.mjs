#!/usr/bin/env node
/**
 * Train change previews in the real UI: shown before buying, upgrading, moving, selling and detaching, by tap and by hover,
 * never over the button that commits, and never changing the train by being shown.
 *   node verify/train-preview-check.mjs [--url=http://localhost:5178/RAILaVOID] [--out=verify/screenshots/train-preview] [--size=390x844]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const opt = (name, def) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const base = opt('url', 'http://localhost:5178/RAILaVOID').replace(/\/$/, '');
const out = path.resolve(opt('out', 'verify/screenshots/train-preview'));
const only = opt('size', '');
fs.mkdirSync(out, { recursive: true });
const SIZES = [{ width: 390, height: 844, touch: true }, { width: 1024, height: 768, touch: true }, { width: 1024, height: 768, touch: false }, { width: 1440, height: 900, touch: false }];
const failures = [];
const need = (ok, message) => { if (!ok) failures.push(message); };
const CARD = '#rv-train-preview';

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio'] });
try {
  for (const { width, height, touch } of SIZES) {
    if (only && only !== `${width}x${height}`) continue;
    const size = `${width}x${height}-${touch ? 'touch' : 'mouse'}`;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
    const page = await context.newPage();
    page.on('pageerror', e => failures.push(`${size}: page error ${e.message}`));
    await page.goto(`${base}/?dev`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__RAIL?.ready && window.__RAIL.view, null, { timeout: 45000 });
    await page.evaluate(() => { const R = window.__RAIL; R.ctx.settings.setMeta({ introSeen: true }); R.ctx.settings.set({ showTutorial: false, reducedMotion: true }); });

    const stage = async (cars, phase, res) => {
      await page.evaluate(({ cars, phase, res }) => {
        const R = window.__RAIL;
        R.newRun(12345); R.pause();
        const s = R.state, t = s.train;
        const stop = s.settlements.find(x => x.type !== 'start');
        Object.assign(stop, { type: phase === 'shop' ? 'yard' : 'village', visited: true, consumed: false });
        s.route.path = [[stop.col, stop.row]];
        Object.assign(t, { routeIndex: 0, progress: 0, stopped: true, moving: false, stopReason: 'settlement' });
        Object.assign(s.weather, { kind: 'clear', intensity: 0 });
        t.cars.length = 1; t.passengers = 0;
        for (const c of cars) R.sim.debug.addCar(c);
        Object.assign(t.resources, { scrap: 60, ammo: 50, ...res });
        s.phase = phase;
        R.ctx.bus.emit('phase:change', { phase });
      }, { cars, phase, res });
      await page.waitForTimeout(500);
      if (phase !== 'shop') return;
      await page.locator('#ui [data-panel="shop"]').waitFor({ state: 'visible' });
    };
    const train = () => page.evaluate(() => { const t = window.__RAIL.state.train; return JSON.stringify([t.cars.map(c => [c.id, c.type, c.level]), t.resources, window.__RAIL.state.nextId]); });
    const order = () => page.evaluate(() => window.__RAIL.state.train.cars.map(c => c.type).join());
    const press = l => (touch ? l.tap() : l.click());
    const shot = name => page.screenshot({ path: path.join(out, `${name}-${size}.png`) });

    /** Reveal the preview, check where it sits, then commit. */
    const act = async (name, button, expected, commit = true) => {
      const where = `${size} ${name}`;
      await button.scrollIntoViewIfNeeded();
      const before = await train();
      if (touch) await button.tap(); else await button.hover();
      const shown = await page.locator(CARD).waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false);
      need(shown, `${where}: no preview`);
      if (!shown) return;
      await page.waitForTimeout(100);
      need(await train() === before, `${where}: showing the preview changed the train`);
      const text = (await page.locator(CARD).innerText()).replace(/\s+/g, ' ');
      for (const want of expected) need(text.includes(want), `${where}: expected "${want}" in "${text}"`);
      need(touch ? /Tap again to confirm/.test(text) && !/Click/.test(text) : /Click to confirm/.test(text) && !/Tap/.test(text), `${where}: wrong input wording in "${text}"`);
      const g = await button.evaluate((b, sel) => {
        const n = document.querySelector(sel), c = n.getBoundingClientRect(), r = b.getBoundingClientRect(), list = n.querySelector('ul');
        return {
          apart: c.bottom <= r.top || c.top >= r.bottom,
          inView: c.left >= 0 && c.top >= 0 && c.right <= innerWidth && c.bottom <= innerHeight,
          clipped: n.scrollHeight - n.clientHeight > 1 || list.scrollHeight - list.clientHeight > 1,
          free: b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
          small: Math.min(...[...n.querySelectorAll('li')].map(x => parseFloat(getComputedStyle(x).fontSize))),
        };
      }, CARD);
      need(g.apart, `${where}: preview overlaps its button`);
      need(g.inView, `${where}: preview leaves the screen`);
      need(!g.clipped, `${where}: preview text is cut off`);
      need(g.free, `${where}: the confirm button is covered`);
      need(g.small >= 11.5, `${where}: text is ${g.small}px`);
      await shot(name);
      if (!commit) return;
      await press(button);
      await page.waitForTimeout(350);
      need(await train() !== before, `${where}: confirming did nothing`);
      need(!(await page.locator(CARD).isVisible()) || !touch, `${where}: preview stayed after confirming`);
    };
    const dialog = async (name, open, expected) => {
      const where = `${size} ${name}`, before = await train();
      await open.scrollIntoViewIfNeeded();
      await press(open);
      await page.locator('.rv-confirm').waitFor({ state: 'visible' });
      await page.waitForTimeout(300);
      const text = (await page.locator('.rv-confirm').innerText()).replace(/\s+/g, ' ');
      for (const want of expected) need(text.includes(want), `${where}: expected "${want}" in "${text}"`);
      const yes = page.locator('.rv-confirm .rv-actions button').first();
      const seen = await yes.evaluate(b => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
      need(seen, `${where}: the confirm button is hidden`);
      need(await train() === before, `${where}: opening the dialog changed the train`);
      await shot(name);
      await press(yes);
      await page.waitForTimeout(350);
      need(await train() !== before, `${where}: confirming did nothing`);
    };
    const shopCar = n => page.locator('#ui .rv-shop-car').nth(n);
    const item = name => page.locator('#ui .rv-shop-item').filter({ has: page.locator('.rv-si-name', { hasText: name }) }).getByRole('button');

    try {
      // Buying into a power shortage, then the parked train must agree with what was promised.
      await stage(['cannon', 'gatling'], 'shop', { scrap: 100 });
      await act('buy-short-of-power', item('Tesla Coil'), ['Low power: Cannon Car, Gatling Turret 100% → 80%', 'Will not fire without full power: Tesla Coil', 'Train power: 5 → 10 used, 8 made']);
      const cannon = await page.evaluate(() => document.querySelector('#ui .rv-car-type-cannon .rv-power')?.textContent);
      need(cannon === 'PWR 80%', `${size}: after buying, the Cannon badge reads "${cannon}", promised 80%`);

      await stage(['boiler', 'cannon', 'tesla', 'cargo', 'cargo'], 'shop', { scrap: 200 });
      await act('upgrade', shopCar(1).locator('.rv-upgrade'), ['12 → 13 made']);
      await stage(['radiator', 'coach', 'flamethrower', 'cargo', 'cargo'], 'shop', {});
      await act('yard-move', shopCar(3).getByRole('button', { name: /forward/ }), ['Heat: Flamethrower +3 → 0/s when working, beside Radiator Car']);
      need((await order()).startsWith('locomotive,radiator,flamethrower,coach'), `${size}: yard move gave ${await order()}`);
      // Nothing changes: no card, and one press is enough.
      const was = await train();
      await shopCar(4).getByRole('button', { name: /backward/ }).scrollIntoViewIfNeeded();
      await press(shopCar(4).getByRole('button', { name: /backward/ }));
      await page.waitForTimeout(200);
      need(await train() !== was, `${size}: a move with no effect needed a second press`);
      need(!(await page.locator(CARD).isVisible()), `${size}: a move with no effect was announced`);

      await stage(['gatling', 'cargo', 'foundry'], 'shop', {});
      await dialog('sell-supplier', shopCar(3).getByRole('button', { name: /^Sell/ }), ['No supplier: nothing aboard makes ammo now. 1 gun on 50 shared ammo.']);

      // Field stop, from the inspector.
      await stage(['gatling', 'coach', 'foundry', 'coach'], 'paused', {});
      await page.evaluate(() => window.__RAIL.ctx.bus.emit('ui:openPanel', { panel: 'train' }));
      await page.locator('#ui .rv-inspector').waitFor({ state: 'visible' });
      const pick = async i => { await page.evaluate(n => { document.querySelectorAll('#ui .rv-strip .rv-car')[n].click(); }, i); await page.waitForTimeout(300); };
      const foot = name => page.locator('#ui .rv-inspector .rv-side-foot').getByRole('button', { name });
      await pick(3);
      await act('inspector-move', foot('Move this car backward'), ['No power: Foundry. No working generator within 3 cars.', 'Foundry stops: no power', 'No supplier: nothing aboard makes ammo now.']);
      const state = await page.locator('#ui .rv-inspector .rv-insp-status-grid').innerText();
      need(/no power/i.test(await page.locator('#ui .rv-inspector .rv-inspector-status').innerText()), `${size}: the inspector headline ignores the lost power`);
      need(/No power \(needs 3\)/.test(state), `${size}: the inspector does not say the moved Foundry has no power: ${state.replace(/\s+/g, ' ')}`);
      await foot('Move this car forward').scrollIntoViewIfNeeded();
      await act('inspector-move-back', foot('Move this car forward'), ['More power: Foundry 0% → 100%', 'Ammo supplier for 1 gun: Foundry']);
      if (touch) { // a tap elsewhere withdraws the first tap
        const b = foot('Move this car backward'), held = await order();
        await b.tap(); await page.locator('#ui .rv-inspector .rv-insp-telemetry').tap();
        need(!(await page.locator(CARD).isVisible()), `${size}: preview stayed after tapping elsewhere`);
        await b.tap(); await page.waitForTimeout(150);
        need(await order() === held, `${size}: a withdrawn tap still counted`);
        await page.locator('#ui .rv-inspector .rv-insp-telemetry').tap();
      } else { // the keyboard sees the same card and Enter commits
        const b = foot('Move this car backward'), held = await order();
        await page.mouse.move(2, 2); await page.keyboard.press('Shift'); await b.focus();
        need(await page.locator(CARD).isVisible(), `${size}: keyboard focus shows no preview`);
        await page.keyboard.press('Enter'); await page.waitForTimeout(200);
        need(await order() !== held, `${size}: Enter did not commit`);
      }
      await stage(['gatling', 'cannon', 'foundry', 'coach'], 'paused', { ammo: 2 });
      await pick(2);
      const dry = await page.locator('#ui .rv-inspector .rv-insp-status-grid').innerText();
      need(/No stock/.test(dry), `${size}: a dry Cannon does not say "No stock"`);
      await pick(3);
      await dialog('detach-supplier', foot('Detach this car and everything behind it'), ['No supplier: nothing aboard makes ammo now. 2 guns on 2 shared ammo.', 'Train power: 8 → 5 used, 8 made']);
    } catch (e) { failures.push(`${size}: stopped early: ${e.message.split('\n').slice(0, 3).join(' ')}`); await shot('stopped'); }
    console.log(`checked ${size}, ${failures.length} failures so far`);
    await context.close();
  }
} finally { await browser.close(); }
console.log(JSON.stringify({ pass: !failures.length, failures }, null, 2));
process.exit(failures.length ? 1 : 0);
