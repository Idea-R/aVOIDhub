#!/usr/bin/env node
/**
 * Unaffordable event choices say why. Relic cards and the Menu button are never clipped; warnings wait until they can be seen.
 *   node verify/polish-check.mjs [--url=http://localhost:5178/RAILaVOID] [--out=verify/screenshots/polish] [--only=events|detach|relics|menu|notices]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const opt = (name, def) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const base = opt('url', 'http://localhost:5178/RAILaVOID').replace(/\/$/, '');
const out = path.resolve(opt('out', 'verify/screenshots/polish'));
const only = opt('only', '');
fs.mkdirSync(out, { recursive: true });
const failures = [], errors = [], results = [];
const need = (ok, message) => { if (!ok) failures.push(message); };
const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--mute-audio'] });
// Chromium can hang while closing after many WebGL pages; the results are already in, so do not wait for it.
const shut = thing => Promise.race([thing.close().catch(() => {}), new Promise(r => setTimeout(r, 5000))]);

async function open([width, height], { touch = true, dev = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket(/.*/, () => {});
  await page.addInitScript(() => { window.__RAIL_SKIP_OPENING = true; });
  await page.goto(`${base}/${dev ? '?dev' : ''}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__RAIL?.ready && window.__RAIL.view);
  await page.evaluate(() => { const R = window.__RAIL; R.ctx.settings.setMeta({ introSeen: true }); R.ctx.settings.set({ showTutorial: false, reducedMotion: true }); });
  return { context, page };
}

// ---------- relic cards ----------
const RELICS = ['coal_heart', 'grease_tin', 'void_compass', 'lucky_spike', 'salvage_hooks', 'cargo_nets', 'ledger', 'old_timetable', 'signal_lantern', 'hound_whistle', 'sappers_manual', 'ember_gloves', 'militia_banner', 'tinkers_kit', 'bounty_board', 'conductors_watch', 'iron_couplings', 'ashfall_cloak'];
async function relics() {
  for (const size of [[390, 844], [320, 568], [844, 390], [768, 1024], [1024, 768], [1440, 900]]) {
    const { context, page } = await open(size);
    for (const large of [false, true]) {
      let clipped = 0;
      for (let n = 0; n < RELICS.length; n += 3) {
        const options = RELICS.slice(n, n + 3), at = `relics ${size.join('x')}${large ? ' large text' : ''} ${options[0]}…`;
        await page.evaluate(({ options, large }) => {
          const R = window.__RAIL;
          R.ctx.settings.set({ largeText: large });
          R.newRun(12345);
          R.state.pendingRelicChoice = { options, source: 'elite' }; R.state.phase = 'relic';
        }, { options, large });
        await page.waitForFunction(id => document.querySelectorAll('.rv-relic-card').length === 3 && !document.querySelector('.rv-relic-ov').hidden && window.__RAIL.state.pendingRelicChoice?.options[0] === id, options[0]);
        await page.waitForTimeout(150);
        const cards = await page.evaluate(() => {
          const box = document.querySelector('.rv-relic-modal');
          return [...document.querySelectorAll('.rv-relic-card')].map(card => {
            card.scrollIntoView({ block: 'nearest' });
            const c = card.getBoundingClientRect(), b = box.getBoundingClientRect();
            const range = document.createRange();
            // the drawn text, not its box: a box can fit while its words spill out
            const over = ['name', 'rarity', 'desc'].map(k => {
              range.selectNodeContents(card.querySelector(`.rv-relic-${k}`));
              return Math.max(...[...range.getClientRects()].map(r => Math.max(c.left - r.left, r.right - c.right, c.top - r.top, r.bottom - c.bottom)));
            });
            return { over: Math.round(Math.max(...over)), size: [c.width, c.height].map(Math.round), inBox: c.left >= b.left - 1 && c.right <= b.right + 1, onScreen: c.left >= -1 && c.right <= innerWidth + 1 && b.top >= -1 && b.bottom <= innerHeight + 1 };
          });
        });
        // the command deck and the Route button draw above the card; neither may hide its heading
        const heading = await page.evaluate(() => {
          const box = document.querySelector('.rv-relic-modal'), h = box.querySelector('h2');
          box.scrollTop = 0;
          const b = h.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(h);
          return [...range.getClientRects()].every(r => [r.left + 2, (r.left + r.right) / 2, r.right - 2].every(x => box.contains(document.elementFromPoint(x, (r.top + r.bottom) / 2)))) && b.height > 0;
        });
        need(heading, `${at} heading is covered`);
        for (const [i, c] of cards.entries()) {
          const ok = c.over <= 0 && c.inBox && c.onScreen;
          if (!ok) { clipped++; failures.push(`${at} ${options[i]} clipped ${JSON.stringify(c)}`); }
        }
        if (n === 15 || n === 9) await page.screenshot({ path: path.join(out, `relics-${size.join('x')}${large ? '-large' : ''}-${n / 3 + 1}.png`) });
      }
      results.push({ at: `relics ${size.join('x')}${large ? ' large' : ''}`, clipped });
    }
    await shut(context);
  }
}

// ---------- the command buttons ----------
async function menu() {
  for (const size of [[1024, 768], [1180, 820], [910, 700], [800, 600], [390, 844], [360, 740]]) for (const dev of [false, true]) {
    const { context, page } = await open(size, { dev });
    for (const large of [false, true]) for (const uiScale of [.75, 1.25]) {
      if (dev && size[0] < 600) continue; // the extra developer speed is not a phone feature
      await page.evaluate(({ large, uiScale }) => { const R = window.__RAIL; R.ctx.settings.set({ largeText: large, uiScale }); R.newRun(12345); R.pause(); }, { large, uiScale });
      await page.waitForTimeout(500);
      const m = await page.evaluate(() => {
        const range = document.createRange(), chips = [...document.querySelectorAll('.rv-chips .rv-chip')];
        return {
          buttons: [...document.querySelectorAll('.rv-command-actions .rv-btn')].map(b => {
            const r = b.getBoundingClientRect(); range.selectNodeContents(b); const t = range.getBoundingClientRect();
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            return { name: b.getAttribute('aria-label'), box: [r.left, r.right].map(Math.round), cut: Math.round(Math.max(r.left - t.left, t.right - r.right, r.left < 0 ? -r.left : 0, r.right - innerWidth)), hit: b.contains(document.elementFromPoint(x, y)) };
          }),
          // the room the buttons need must not come out of a supply figure
          supplies: Math.round(Math.max(...chips.flatMap(c => [...c.querySelectorAll('.rv-chip-k, .rv-chip-v')].map(n => { range.selectNodeContents(n); return range.getBoundingClientRect().right - c.getBoundingClientRect().right; })))),
        };
      });
      const at = `menu ${size.join('x')}${dev ? ' dev' : ''}${large ? ' large' : ''} scale ${uiScale}`;
      results.push({ at, worst: Math.max(...m.buttons.map(b => b.cut)), supplies: m.supplies });
      for (const b of m.buttons) need(b.cut <= 0 && b.hit, `${at}: clipped or covered ${JSON.stringify(b)}`);
      need(m.supplies <= 0, `${at}: supply figure cut by ${m.supplies}px`);
      if (size[0] === 1024 || size[0] === 390) await page.screenshot({ path: path.join(out, `menu-${size.join('x')}${dev ? '-dev' : ''}${large ? '-large' : ''}-${uiScale}.png`), clip: { x: 0, y: 0, width: size[0], height: 150 } });
    }
    await shut(context);
  }
}

// ---------- event choices ----------
const PRICED = { stowaway: [0, '4 food'], sickness: [1, '6 food'], hungry: [0, '8 food'], childs_map: [1, '2 food'], mutiny: [1, '12 scrap'], engineer: [0, '3 scrap'], birthday: [0, '3 food'], medic_offer: [1, '4 food'], ammo_cache: [1, '6 scrap'] };
async function events() {
  for (const size of [[390, 844], [1280, 720]]) {
    const { context, page } = await open(size, { touch: size[0] < 600 });
    for (const [id, [index, price]] of [...Object.entries(PRICED), ['mystery_survivor', [0, '4 food']]]) {
      const at = `${id} ${size.join('x')}`;
      await page.evaluate(id => {
        const R = window.__RAIL;
        R.newRun(12345); R.setWeather('clear');
        for (const k of ['scrap', 'rails', 'coal', 'ammo', 'food']) R.state.train.resources[k] = 0;
        R.triggerEvent(id);
      }, id);
      await page.waitForFunction(id => window.__RAIL.state.activeEvent?.defId === id && document.querySelector('#ui .rv-event .rv-option'), id);
      await page.waitForTimeout(500);
      const m = await page.evaluate(() => ({ title: document.querySelector('.rv-event h2').textContent, text: document.querySelector('.rv-event-text').textContent, options: [...document.querySelectorAll('.rv-event .rv-option')].map(b => ({ off: b.disabled, why: b.querySelector('.rv-opt-why').textContent })) }));
      need(m.options[index].off && m.options[index].why.startsWith(`Requires ${price}`), `${at}: unaffordable choice ${JSON.stringify(m.options[index])}`);
      need(m.options.some(o => !o.off), `${at}: nothing can be chosen`);
      if (id === 'mystery_survivor') need(!/\brain|\bdry\b/i.test(m.title + m.text), `${at}: rain in clear weather`);
      results.push({ at, ...m.options[index] });
      if (['stowaway', 'mystery_survivor'].includes(id)) await page.screenshot({ path: path.join(out, `event-${id}-${size.join('x')}.png`) });
    }
    await shut(context);
  }
}

// ---------- detaching with D ----------
async function detach() {
  const { context, page } = await open([1280, 720], { touch: false });
  await stage(page, false);
  // a boiler at the back, so losing the last car matters
  await page.evaluate(() => window.__RAIL.sim.debug.addCar('boiler'));
  await go(page);
  const cars = () => page.evaluate(() => window.__RAIL.state.train.cars.map(c => c.id));
  const dialog = page.locator('.rv-confirm');
  const before = await cars();
  const listed = async () => { await dialog.waitFor(); await page.waitForTimeout(400); return dialog.locator('.rv-tp-slot li').allInnerTexts(); };
  // the inspector's own button is the reference
  await page.evaluate(i => window.__RAIL.ctx.bus.emit('ui:selectCar', { index: i }), before.length - 1);
  await page.getByRole('button', { name: 'Detach this car and everything behind it' }).click();
  const reference = await listed();
  await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.__RAIL.ctx.bus.emit('ui:selectCar', { index: -1 }));
  await page.waitForTimeout(400);
  for (const how of ['Cancel', 'Escape', 'Detach']) {
    await page.keyboard.press('d');
    const effects = await listed();
    results.push({ at: `detach ${how}`, effects });
    need(effects.length > 0 && effects.join() === reference.join(), `detach ${how}: preview differs from the inspector: ${JSON.stringify({ effects, reference })}`);
    if (how === 'Detach') await page.screenshot({ path: path.join(out, 'detach-dialog.png') });
    if (how === 'Escape') await page.keyboard.press('Escape'); else await dialog.getByRole('button', { name: how, exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    const now = await cars(), want = how === 'Detach' ? before.slice(0, -1) : before;
    need(now.join() === want.join(), `detach ${how}: ${before.length} cars became ${now.length}`);
  }
  await shut(context);
}

// ---------- warnings ----------
const WAGON = 'The Iron Wagon hunts';
/** A paused train on real track where the wagon notice is due. `fork` stands it at a junction so the route chooser is up. */
async function stage(page, fork) {
  await page.evaluate(fork => {
    const R = window.__RAIL;
    R.newRun(fork ? 2 : 12345); R.invulnerable?.(true); R.pause();
    const s = R.state;
    s.eventCooldown = 999; s.weather.timer = 999;
    // seed 2 has a real fork inside the notice zone; elsewhere wait on plain track as if at a stop
    const plain = Object.keys(s.route.railLines).map(e => e.split('|').map(p => p.split(',').map(Number)).sort((p, q) => p[0] - q[0])).find(([a, b]) => a[0] >= 48 && b[0] <= 66 && a[0] < b[0]);
    s.route.path = fork ? [[74, 18], [75, 19]] : plain;
    Object.assign(s.train, { routeIndex: 1, progress: 0, stopped: true, moving: false, stopReason: fork ? 'junction' : 'settlement', stopTimer: fork ? 0 : -9999 });
    // how long each notice has really been readable
    window.__seen = {};
    let last = performance.now();
    if (!window.__watching) {
      window.__watching = true;
      const watch = now => {
        const dt = now - last; last = now;
        for (const n of document.querySelectorAll('.rv-toast')) {
          const r = n.getBoundingClientRect();
          if (getComputedStyle(n).visibility === 'visible' && r.width && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight) window.__seen[n.innerText.replace(/\s+/g, ' ')] = (window.__seen[n.innerText.replace(/\s+/g, ' ')] ?? 0) + Math.min(dt, 200);
        }
        requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    }
  }, fork);
  await page.waitForTimeout(400);
}
const go = page => page.evaluate(() => window.__RAIL.resume());
const given = page => page.waitForFunction(text => window.__RAIL.state.log.some(l => l.text.startsWith(text)), WAGON);
const seen = (page, text = WAGON) => page.evaluate(t => Math.round(Object.entries(window.__seen).filter(([k]) => k.includes(t)).reduce((n, [, v]) => n + v, 0)), text);
/** Buttons lying under a visible notice. */
const covered = page => page.evaluate(() => {
  const hit = [];
  for (const n of document.querySelectorAll('.rv-toast')) {
    const a = n.getBoundingClientRect();
    if (getComputedStyle(n).visibility !== 'visible') continue;
    for (const b of document.querySelectorAll('#ui button, #ui input')) {
      const r = b.getBoundingClientRect();
      if (!r.width || getComputedStyle(b).visibility !== 'visible' || n.contains(b)) continue;
      if (r.left < a.right - 1 && r.right > a.left + 1 && r.top < a.bottom - 1 && r.bottom > a.top + 1) hit.push(b.getAttribute('aria-label') ?? b.textContent);
    }
  }
  return hit;
});
const COVERS = {
  chooser: { shown: () => document.querySelector('#ui').classList.contains('rv-junction-active'), close: page => page.evaluate(() => { const R = window.__RAIL, o = R.sim.junctionOptions()[0]; R.sim.planTile(o.col, o.row); }) },
  inspector: { open: page => page.evaluate(() => window.__RAIL.ctx.bus.emit('ui:selectCar', { index: 1 })), shown: () => document.querySelector('#ui').classList.contains('rv-inspector-open'), close: page => page.keyboard.press('Escape') },
  shop: { open: page => page.evaluate(() => { window.__RAIL.state.phase = 'shop'; }), shown: () => document.querySelector('#ui').classList.contains('rv-shop-open'), close: page => page.evaluate(() => { window.__RAIL.state.phase = 'running'; }) },
  modal: { open: page => page.evaluate(() => window.__RAIL.triggerEvent('birthday')), shown: () => !document.querySelector('.rv-event').closest('[hidden]'), close: page => page.evaluate(() => window.__RAIL.sim.chooseEventOption(1)) },
};
async function notices() {
  for (const size of [[390, 844], [1024, 768], [1440, 900]]) {
    const { context, page } = await open(size, { touch: size[0] < 1200 });
    for (const [name, cover] of Object.entries(COVERS)) {
      const at = `notice behind ${name} ${size.join('x')}`;
      await stage(page, name === 'chooser');
      if (name === 'chooser') { await page.waitForFunction(cover.shown); await go(page); await given(page); }
      else { await go(page); await given(page); await cover.open(page); await page.waitForFunction(cover.shown); }
      await page.waitForTimeout(5000); // longer than the notice lasts
      const hidden = await seen(page);
      await page.screenshot({ path: path.join(out, `notice-${name}-${size.join('x')}-1-panel-open.png`) });
      await cover.close(page);
      await page.waitForTimeout(900);
      const blocked = await covered(page);
      await page.screenshot({ path: path.join(out, `notice-${name}-${size.join('x')}-2-panel-closed.png`) });
      await page.waitForTimeout(2600);
      const total = await seen(page);
      results.push({ at, readableWhileOpen: hidden, readableAfter: total - hidden, blocked });
      need(total - hidden >= 2500, `${at}: readable for only ${total - hidden} ms after the panel closed`);
      need(!blocked.length, `${at}: covers ${blocked.join(', ')}`);
    }
    // stale, repeated and trivial messages while a panel is open
    const at = `crowded ${size.join('x')}`;
    await stage(page, false); await go(page); await given(page);
    await COVERS.inspector.open(page); await page.waitForFunction(COVERS.inspector.shown);
    await page.evaluate(() => {
      const { bus } = window.__RAIL.ctx, s = window.__RAIL.state;
      s.train.resources.ammo = 0; s.train.resources.food = 40;
      for (let i = 0; i < 4; i++) for (const key of ['food', 'ammo', 'rails', 'scrap']) bus.emit('resource:empty', { key });
      for (let i = 0; i < 4; i++) bus.emit('ui:notify', { text: 'Need 10 scrap', kind: 'warn' });
    });
    await page.waitForTimeout(4800);
    await page.evaluate(() => { window.__seen = {}; });
    await COVERS.inspector.close(page);
    await page.waitForTimeout(700);
    const cards = await page.locator('.rv-toast').allInnerTexts();
    results.push({ at, cards });
    need(cards.length <= 3, `${at}: ${cards.length} notices at once`);
    need(cards.filter(c => c.includes(WAGON)).length === 1, `${at}: wagon notice missing or repeated`);
    need(cards.filter(c => c.includes('Out of ammo')).length === 1, `${at}: true shortage missing or repeated`);
    need(!cards.some(c => /Out of food|Need 10/.test(c)), `${at}: stale message shown ${JSON.stringify(cards)}`);
    await page.screenshot({ path: path.join(out, `notice-crowded-${size.join('x')}.png`) });
    // the fight started while the panel was open, so the warning is over
    await stage(page, false); await go(page); await given(page);
    await COVERS.inspector.open(page); await page.waitForFunction(COVERS.inspector.shown);
    await page.waitForTimeout(300);
    await page.evaluate(() => { window.__RAIL.state.boss.defeated.push('boss_wagon'); window.__seen = {}; });
    await COVERS.inspector.close(page);
    await page.waitForTimeout(1200);
    need(await seen(page) === 0, `stale ${size.join('x')}: wagon notice shown after the wagon was beaten`);
    // nor may it follow the player into another run
    await stage(page, false); await go(page); await given(page);
    await COVERS.inspector.open(page); await page.waitForFunction(COVERS.inspector.shown);
    await page.waitForTimeout(200);
    await page.evaluate(() => { window.__RAIL.newRun(1); window.__seen = {}; });
    await page.waitForTimeout(1500);
    need(await seen(page) === 0, `new run ${size.join('x')}: wagon notice carried over`);
    await shut(context);
  }
}

try {
  for (const [name, run] of Object.entries({ events, detach, relics, menu, notices })) if (!only || only === name) { await run(); console.log(`${name}: ${failures.length} failures so far`); }
} catch (error) { failures.push(String(error.stack ?? error)); }
if (errors.length) failures.push(`browser errors: ${errors.join('; ')}`);
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ results, failures }, null, 1));
for (const r of results) console.log(JSON.stringify(r));
for (const f of failures) console.log('FAIL', f);
console.log(failures.length ? `${failures.length} failures` : 'PASS event prices, relic cards, Menu button and waiting warnings');
await shut(browser);
process.exit(failures.length ? 1 : 0);
