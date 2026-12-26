#!/usr/bin/env node
/**
 * Unaffordable event choices say why. Relic cards and the Menu button are never clipped; warnings wait until they can be seen.
 *   node verify/polish-check.mjs [--url=http://localhost:5178/RAILaVOID] [--out=verify/screenshots/polish] [--only=events|detach|relics|menu|notices|banner] [--size=390x844]
 * --size runs only that viewport of each section, so the slow sections can be run in parts.
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const opt = (name, def) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const base = opt('url', 'http://localhost:5178/RAILaVOID').replace(/\/$/, '');
const out = path.resolve(opt('out', 'verify/screenshots/polish'));
const only = opt('only', ''), onlySize = opt('size', '');
let ran = 0;
const sizes = list => { const l = list.filter(s => !onlySize || s.join('x') === onlySize); ran += l.length; return l; };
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

const SIX = [[390, 844], [320, 568], [844, 390], [768, 1024], [1024, 768], [1440, 900]];

// ---------- relic cards ----------
const RELICS = ['coal_heart', 'grease_tin', 'void_compass', 'lucky_spike', 'salvage_hooks', 'cargo_nets', 'ledger', 'old_timetable', 'signal_lantern', 'hound_whistle', 'sappers_manual', 'ember_gloves', 'militia_banner', 'tinkers_kit', 'bounty_board', 'conductors_watch', 'iron_couplings', 'ashfall_cloak'];
async function relics() {
  for (const size of sizes(SIX)) {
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
  for (const size of sizes([[1024, 768], [1180, 820], [910, 700], [800, 600], [390, 844], [360, 740]])) for (const dev of [false, true]) {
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
  for (const size of sizes([[390, 844], [1280, 720]])) {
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
  if (!sizes([[1280, 720]]).length) return;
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
  for (const size of sizes([[390, 844], [1024, 768], [1440, 900]])) {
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

// ---------- event results and other banners ----------
/** Follow the banner frame by frame: how long its whole text can be read, and what lies under it. */
const track = page => page.evaluate(() => {
  const T = window.__banner = { ms: 0, last: 0, wasWhole: false, over: {}, clipped: 0, text: '', box: null };
  const inter = (a, b) => [Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)];
  const shown = n => n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const tick = now => {
    if (window.__banner !== T) return;
    const dt = now - (T.last || now); T.last = now;
    let whole = false;
    const card = document.querySelector('#ui .rv-announce');
    if (card && shown(card)) {
      const c = card.getBoundingClientRect(), range = document.createRange();
      const lines = ['.rv-ann-title', '.rv-ann-body'].flatMap(q => { range.selectNodeContents(card.querySelector(q)); return [...range.getClientRects()]; });
      // drawn inside the card and the screen, with nothing on top
      whole = lines.every(r => r.left >= Math.max(c.left, 0) && r.right <= Math.min(c.right, innerWidth) && r.top >= Math.max(c.top, 0) && r.bottom <= Math.min(c.bottom, innerHeight)
        && [r.left + 2, r.right - 2].every(x => card.contains(document.elementFromPoint(x, (r.top + r.bottom) / 2))));
      if (!whole) T.clipped++; else if (T.wasWhole) T.ms += dt;
      T.text = card.querySelector('.rv-ann-body').textContent;
      T.box = [c.left, c.top, c.right, c.bottom].map(Math.round);
      // the banner, and the toasts it pushes down the lane
      const toasts = [...document.querySelectorAll('#ui .rv-toast')].filter(shown);
      for (const top of [card, ...toasts]) for (const n of [...document.querySelectorAll('#ui button, #ui input, #ui [role="button"], #ui .rv-stop, #ui .rv-hud-top, #ui .rv-coach'), ...(top === card ? toasts : [])]) {
        if (top.contains(n) || n === card || !shown(n)) continue;
        const [w, h] = inter(top.getBoundingClientRect(), n.getBoundingClientRect());
        if (w <= 1 || h <= 1) continue;
        const name = `${top === card ? '' : 'toast over '}${n.getAttribute('aria-label') || n.textContent.trim().slice(0, 30)}`, o = T.over[name] ??= { w: 0, h: 0, ms: 0 };
        o.w = Math.max(o.w, Math.round(w)); o.h = Math.max(o.h, Math.round(h)); o.ms = Math.round(o.ms + dt);
      }
    }
    T.wasWhole = whole;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
/** A banner may give way to a toast and come back; wait for its whole reading time. A shortfall is reported by the caller. */
const finished = page => page.waitForFunction(() => !document.querySelector('.rv-announce') && window.__banner.ms > 4400, null, { timeout: 15000 }).catch(() => {});
// the longest texts the game can send
const CREW = { specialty: 'quartermaster', name: 'Bartholomew' };
const RUIN = 'Ruin cleared through 3 stages. +14 marks, +36 scrap. Bartholomew the quartermaster was found alive and joins.';
const POSTED = { id: 'b_long', kind: 'kill', fromId: 'x', fromName: 'Meridian Junction', status: 'active', target: 'hound', targetName: 'Void Hound', count: 12, progress: 0, expiresAt: 1e9, reward: { marks: 5, rails: 8, scrap: 0 }, title: 'Cull 12 Void Hounds', desc: 'Meridian Junction will pay for 12 void hound kills within 5 minutes.' };
async function banner() {
  for (const size of sizes(SIX)) {
    const { context, page } = await open(size, { touch: size[0] < 1200 });
    for (const large of [false, true]) for (const kind of ['event', 'crew', 'expedition', 'bounty']) {
      const at = `banner ${kind} ${size.join('x')}${large ? ' large' : ''}`, shot = n => page.screenshot({ path: path.join(out, `banner-${kind}-${size.join('x')}${large ? '-large' : ''}-${n}.png`) });
      await page.evaluate(large => window.__RAIL.ctx.settings.set({ largeText: large }), large);
      await stage(page, false); // stopped at a settlement, so the Depart bar is up
      await go(page); await given(page); // the wagon warning shares the lane
      if (kind === 'event') {
        await page.evaluate(() => window.__RAIL.triggerEvent('birthday'));
        await page.waitForFunction(COVERS.modal.shown);
        await page.waitForTimeout(300);
        await track(page);
        await page.locator('.rv-event .rv-option').nth(1).click();
      } else if (kind === 'crew') {
        await track(page);
        // together with a full stack of toasts
        await page.evaluate(crew => {
          const { bus } = window.__RAIL.ctx;
          bus.emit('crew:joined', crew);
          bus.emit('passengers:board', { count: 6 });
          bus.emit('settlement:consumed', { name: 'Old Meridian Junction', hadPassengers: 14 });
        }, CREW);
      } else if (kind === 'expedition') {
        await page.evaluate(() => { const R = window.__RAIL; R.sim.startExpedition(R.state.train.crew.map(c => c.id)); });
        await page.waitForFunction(() => window.__RAIL.state.phase === 'expedition' && !document.querySelector('.rv-exp').closest('[hidden]'));
        await track(page);
        await page.evaluate(summary => { const R = window.__RAIL; R.ctx.bus.emit('expedition:end', { outcome: 'won', summary, rounds: 3 }); R.state.expedition = null; R.state.phase = 'running'; }, RUIN);
      } else {
        await track(page);
        await page.evaluate(b => { const R = window.__RAIL; R.state.bounties.push(b); R.ctx.bus.emit('bounty:new', { id: b.id, title: b.title }); }, POSTED);
      }
      await page.locator('.rv-announce').waitFor();
      await page.waitForTimeout(500);
      const context = await page.evaluate(() => Object.fromEntries(Object.entries({ route: '.rv-route-toggle', depart: '.rv-stop' }).map(([k, q]) => [k, document.querySelector(q)?.checkVisibility({ checkVisibilityCSS: true }) ?? false])));
      await shot('shown');
      await finished(page);
      const m = await page.evaluate(() => window.__banner);
      const want = Math.max(4500, m.text.length / 24 * 1000);
      results.push({ at, chars: m.text.length, readable: Math.round(m.ms), box: m.box, over: m.over, context });
      need(context.route && context.depart, `${at}: Route or the Depart bar is not on screen, so nothing was proved`);
      need(m.ms >= want - 100, `${at}: readable for ${Math.round(m.ms)} ms of ${Math.round(want)}`);
      need(!m.clipped, `${at}: text clipped or covered in ${m.clipped} frames`);
      need(!Object.keys(m.over).length, `${at}: covers ${JSON.stringify(m.over)}`);
    }
    // a tutorial card, the Route drawer and the open train, each arriving while a banner is up
    const at = `banner meets drawer ${size.join('x')}`;
    await page.evaluate(() => { const R = window.__RAIL; R.ctx.settings.set({ largeText: false, showTutorial: true }); });
    await stage(page, false); await go(page); await given(page);
    await track(page);
    await page.evaluate(() => { const { bus } = window.__RAIL.ctx; bus.emit('tutorial:step', { step: 0, text: 'Click a glowing hex to lay track.' }); bus.emit('gate:open', {}); });
    await page.locator('.rv-announce').waitFor();
    await page.waitForTimeout(600);
    const drawer = page.locator('.rv-route-toggle');
    await drawer.click();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(out, `banner-drawer-${size.join('x')}.png`) });
    await drawer.click();
    await page.evaluate(() => { window.__banner.ms = 0; });
    await page.locator('.rv-announce').waitFor();
    if (size[0] < 700) await finished(page); else await page.waitForFunction(() => !document.querySelector('.rv-announce'));
    const afterDrawer = await page.evaluate(() => window.__banner.ms);
    // the tutorial card would sit on the train strip of a short screen
    await page.evaluate(() => { window.__RAIL.ctx.settings.set({ showTutorial: false }); document.querySelector('.rv-coach .rv-primary').click(); });
    await page.evaluate(summary => window.__RAIL.ctx.bus.emit('event:resolved', { defId: 'birthday', option: 0, summary }), RUIN);
    await page.locator('.rv-announce').waitFor();
    const train = page.locator('.rv-train-toggle');
    await train.click();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(out, `banner-train-${size.join('x')}.png`) });
    await train.click();
    const m = await page.evaluate(() => window.__banner);
    // the watcher can run before the game in the frame of the click itself, which is never drawn
    for (const [k, o] of Object.entries(m.over)) if (o.ms < 34) delete m.over[k];
    results.push({ at, readable: Math.round(afterDrawer), over: m.over });
    need(!Object.keys(m.over).length, `${at}: covers ${JSON.stringify(m.over)}`);
    if (size[0] < 700) need(afterDrawer >= 4400, `${at}: readable for only ${Math.round(afterDrawer)} ms after the drawer closed`);
    await shut(context);
  }
}

try {
  for (const [name, run] of Object.entries({ events, detach, relics, menu, notices, banner })) if (!only || only === name) { await run(); console.log(`${name}: ${failures.length} failures so far`); }
} catch (error) { failures.push(String(error.stack ?? error)); }
if (!ran) failures.push(`nothing to run for --only=${only} --size=${onlySize}`);
if (errors.length) failures.push(`browser errors: ${errors.join('; ')}`);
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ results, failures }, null, 1));
for (const r of results) console.log(JSON.stringify(r));
for (const f of failures) console.log('FAIL', f);
console.log(failures.length ? `${failures.length} failures` : 'PASS event prices, relic cards, Menu button, waiting warnings and banners');
await shut(browser);
process.exit(failures.length ? 1 : 0);
