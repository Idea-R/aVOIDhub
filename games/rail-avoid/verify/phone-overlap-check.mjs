#!/usr/bin/env node
/**
 * On phones, notices and the tutorial card keep off open drawers, the open train and the Depart bar, and nothing is lost by it.
 *   node verify/phone-overlap-check.mjs [--url=http://localhost:5178/RAILaVOID] [--out=verify/screenshots/phone-overlap] [--size=390x844] [--only=toasts|flow|turned|coach]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const opt = (name, def) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const base = opt('url', 'http://localhost:5178/RAILaVOID').replace(/\/$/, '');
const out = path.resolve(opt('out', 'verify/screenshots/phone-overlap'));
const only = opt('only', ''), onlySize = opt('size', '');
fs.mkdirSync(out, { recursive: true });
const SIZES = [[320, 568], [360, 640], [390, 844], [667, 375], [844, 390], [768, 1024]].filter(s => !onlySize || s.join('x') === onlySize);
// the interface size slider barely moves a phone layout; large text does, so the last tier is the worst a player can set
const TIERS = [{ name: 'normal', uiScale: .75, largeText: false }, { name: '110', uiScale: 1.1, largeText: false }, { name: '110-large', uiScale: 1.1, largeText: true }];
const failures = [], errors = [], results = [];
const need = (ok, message) => { if (!ok) failures.push(message); };
const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--mute-audio'] });
// Chromium can hang while closing after many WebGL pages; the results are already in, so do not wait for it.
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
  // notices let taps through, so a tap test alone would miss one lying on a control: make them solid for the test
  await page.addStyleTag({ content: '#ui .rv-toast { pointer-events: auto !important; }' });
  return { context, page };
}
const BOUNTY = n => ({ id: `b${n}`, kind: 'kill', fromId: 'x', fromName: 'Meridian Junction', status: 'active', target: 'hound', targetName: 'Void Hound', count: 12, progress: 0, expiresAt: 1e9, reward: { marks: 5, rails: 8, scrap: 0 }, title: 'Cull 12 Void Hounds', desc: 'Meridian Junction will pay for 12 void hound kills within 5 minutes.' });
/** Paused at a settlement, so the Depart bar is up, with bounties posted. */
async function stage(page, tier, tutorial = false) {
  await page.evaluate(({ tier, tutorial, bounties }) => {
    const R = window.__RAIL;
    R.ctx.settings.set({ uiScale: tier.uiScale, largeText: tier.largeText, showTutorial: false });
    R.newRun(12345); R.invulnerable?.(true); R.pause();
    const s = R.state;
    for (const n of document.querySelectorAll('.rv-toast')) n.remove(); // left over from the case before
    document.querySelector('#ui').classList.remove('rv-has-toasts');
    s.eventCooldown = 999; s.weather.timer = 999; s.boss.defeated.push('boss_wagon');
    s.bounties.push(...bounties);
    s.route.path = Object.keys(s.route.railLines).map(e => e.split('|').map(p => p.split(',').map(Number)).sort((p, q) => p[0] - q[0])).find(([a, b]) => a[0] >= 48 && b[0] <= 66 && a[0] < b[0]);
    Object.assign(s.train, { routeIndex: 1, progress: 0, stopped: true, moving: false, stopReason: 'settlement', stopTimer: -9999 });
    R.ctx.settings.set({ showTutorial: tutorial });
  }, { tier, tutorial, bounties: [BOUNTY(1), BOUNTY(2)] });
  await page.waitForFunction(() => document.querySelector('.rv-stop')?.checkVisibility() && !document.querySelector('.rv-junction')?.checkVisibility() && document.querySelector('.rv-bounties-toggle')?.checkVisibility());
  await page.waitForTimeout(200);
}
const SURFACES = { route: '.rv-route-toggle', bounties: '.rv-bounties-toggle', train: '.rv-train-toggle' };
async function openAll(page, names) {
  for (const n of names) await page.evaluate(q => document.querySelector(q).click(), SURFACES[n]);
  await page.waitForTimeout(names.length ? 220 : 0);
}
// the longest texts the game sends
const NEWS = {
  plain: { emit: ['passengers:board', { count: 6 }], text: 'passengers boarded' },
  bad: { emit: ['settlement:consumed', { name: 'Old Meridian Junction', hadPassengers: 14 }], text: 'was taken by the void' },
  warning: { emit: ['ui:notify', { text: 'The Iron Wagon hunts this stretch of the line. Keep moving, or bring cannons to meet it.', kind: 'warn' }], text: 'Iron Wagon' },
};
const send = (page, names) => page.evaluate(list => { for (const [k, v] of list) window.__RAIL.ctx.bus.emit(k, v); }, names.map(n => NEWS[n].emit));

/** What `front` lies on (the supply figures are allowed: there is nothing to press), whether every control can still be seen and tapped, and whether `front` itself is whole. */
const measure = (page, front) => page.evaluate(front => {
  const shown = n => n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const box = n => n.getBoundingClientRect();
  const name = n => n.getAttribute('aria-label') || n.textContent.trim().slice(0, 26) || n.className;
  const cards = [...document.querySelectorAll(front)].filter(shown);
  const over = new Set(), lost = new Set(), broken = [];
  let scrolls = false;
  const parts = '#ui .rv-mission, #ui .rv-command-actions, #ui .rv-route, #ui .rv-bounties, #ui .rv-stop, #ui .rv-strip, #ui .rv-toast, #ui .rv-coach, #ui .rv-announce';
  const deckEnd = box(document.querySelector('.rv-hud-top')).bottom; // a tall dock runs on under the top bar, where nobody sees it
  for (const c of cards) {
    const a = box(c);
    for (const n of document.querySelectorAll(parts)) {
      if (n === c || c.contains(n) || n.contains(c) || !shown(n)) continue;
      const b = box(n), w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, n.closest('.rv-dock') ? Math.max(b.top, deckEnd) : b.top);
      if (w > 1 && h > 1) over.add(`${n.classList[0]} ${Math.round(w)}x${Math.round(h)}`);
    }
    const range = document.createRange(), words = c.querySelector('.rv-coach-text');
    range.selectNodeContents(c);
    if (words && words.scrollHeight > words.clientHeight + 1) { scrolls = true; if (words.clientHeight < 34) broken.push('fewer than two lines of the tip in view'); range.selectNodeContents(c.querySelector('.rv-actions')); }
    const cut = Math.max(...[...range.getClientRects()].map(r => Math.max(a.left - r.left, r.right - a.right, a.top - r.top, r.bottom - a.bottom)));
    // every line of it that is in view must be drawn on top
    const text = c.querySelector('.rv-coach-text, .rv-toast-text'), t = box(text);
    range.selectNodeContents(text);
    const hidden = [...range.getClientRects()].filter(r => r.width > 8 && r.top >= t.top - 1 && r.bottom <= t.bottom + 1 && ![r.left + 3, r.right - 3].every(x => c.contains(document.elementFromPoint(x, (r.top + r.bottom) / 2)))).length;
    if (hidden) broken.push(`${hidden} lines of ${name(c)} are covered`);
    if (cut > 1) broken.push(`${name(c)} text cut by ${Math.round(cut)}`);
    if (a.left < 0 || a.top < 0 || a.right > innerWidth || a.bottom > innerHeight) broken.push(`${name(c)} off screen ${[a.left, a.top, a.right, a.bottom].map(Math.round)}`);
  }
  // each control, scrolled into its own drawer if need be, must be the thing drawn at its centre
  for (const b of document.querySelectorAll('#ui .rv-hud button, #ui .rv-coach button')) {
    if (b.disabled || !shown(b)) continue;
    let r = box(b);
    const at = () => document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!b.contains(at())) { b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); r = box(b); }
    if (!b.contains(at())) lost.add(`${name(b)} under ${at()?.closest('.rv-toast, .rv-coach, .rv-route, .rv-bounties, .rv-strip, .rv-stop, .rv-hud-top')?.classList[0] ?? at()?.className}`);
  }
  for (const n of document.querySelectorAll('#ui .rv-hud, #ui .rv-hud *')) if (n.scrollTop || n.scrollLeft) n.scrollTop = n.scrollLeft = 0;
  return { cards: cards.length, scrolls, boxes: cards.map(c => Object.values(box(c).toJSON()).slice(0, 4).map(Math.round).join()), over: [...over], lost: [...lost], broken };
}, front);
function judge(at, m, front) {
  results.push({ at, ...m });
  need(m.cards > 0, `${at}: no ${front} on screen`);
  need(!m.over.length, `${at}: ${front} lies on ${m.over.join(', ')}`);
  need(!m.lost.length, `${at}: cannot tap ${m.lost.join(', ')}`);
  need(!m.broken.length, `${at}: ${m.broken.join(', ')}`);
}

const without = (m, bare) => ({ ...m, lost: m.lost.filter(l => !bare.lost.some(b => b.split(' under ')[0] === l.split(' under ')[0])), before: bare.lost });
const PLACES = [['route'], ['bounties'], ['route', 'bounties'], ['train'], ['route', 'train'], []];
async function toasts(page, size) {
  for (const tier of TIERS) for (const place of PLACES) for (const news of [['bad'], ['plain', 'bad', 'warning']]) {
    if (tier.name === '110' && news.length < 2) continue;
    const at = `${size} ${tier.name} ${place.join('+') || 'closed'} ${news.length} toast${news.length > 1 ? 's' : ''}`;
    await stage(page, tier); await openAll(page, place);
    const bare = await measure(page, '.rv-none');
    await send(page, news);
    await page.waitForTimeout(350);
    const m = await measure(page, '.rv-toast');
    // a control the game itself hides without any notice is not this check's business
    judge(at, without(m, bare), 'a notice');
    await page.screenshot({ path: path.join(out, `toasts-${at.replace(/\W+/g, '-')}.png`) });
  }
}

/** Nothing is lost or left unread: three notices at once, with the drawer open all along, or closed half way. */
async function flow(page, size) {
  const tier = TIERS[2];
  for (const [how, place] of [['kept open', ['route']], ['kept open', ['train']], ['closed half way', ['route']]]) {
    const at = `${size} flow ${place} ${how}`;
    await stage(page, tier); await openAll(page, place);
    await page.evaluate(() => {
      const T = window.__flow = { seen: {}, first: {}, max: 0 }, from = performance.now(); let last = from;
      const tick = now => {
        if (window.__flow !== T) return;
        const dt = Math.min(200, now - last); last = now;
        for (const n of document.querySelectorAll('.rv-toast')) {
          if (!n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
          const r = n.getBoundingClientRect(), k = n.innerText.replace(/\s+/g, ' ');
          if (![[r.left + 3, r.top + 3], [r.right - 3, r.bottom - 3]].every(([x, y]) => n.contains(document.elementFromPoint(x, y)))) continue;
          T.first[k] ??= Math.round(now - from); T.seen[k] = (T.seen[k] ?? 0) + dt;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      const { bus } = window.__RAIL.ctx, s = window.__RAIL.state;
      s.train.resources.ammo = 0;
      bus.emit('passengers:board', { count: 6 });
      bus.emit('settlement:consumed', { name: 'Old Meridian Junction', hadPassengers: 14 });
      bus.emit('resource:empty', { key: 'ammo' }); // last in, but it cannot wait
    });
    if (how !== 'kept open') { await page.waitForTimeout(2000); await openAll(page, place); }
    await page.waitForFunction(() => !document.querySelector('.rv-toast'), null, { timeout: 25000 }).catch(() => failures.push(`${at}: a notice never left`));
    need(await page.evaluate(() => document.querySelector('.rv-notice-rail').getBoundingClientRect().top >= document.querySelector('.rv-hud-top').getBoundingClientRect().bottom), `${at}: the lane did not go back to its place for the next banner`);
    const f = await page.evaluate(() => window.__flow);
    const find = (o, t) => Object.entries(o).find(([k]) => k.includes(t))?.[1] ?? null;
    const m = Object.fromEntries([['passengers boarded', 6000], ['was taken by', 5000], ['Out of ammo', 6000]].map(([t, want]) => {
      const got = Math.round(find(f.seen, t) ?? 0), first = find(f.first, t);
      need(got >= want - 400, `${at}: "${t}" readable for ${got} ms of ${want}`);
      return [t, { first, got }];
    }));
    need((m['Out of ammo'].first ?? 1e9) <= 600, `${at}: the shortage warning took ${m['Out of ammo'].first} ms to appear`);
    results.push({ at, ...m });
  }
}

/** A tablet turned on its side leaves the phone layout: notices that were waiting for room must still get their turn. */
async function turned(page, size) {
  const at = `${size} turned`, old = page.viewportSize(), names = ['Ash', 'Brine', 'Cairn', 'Dusk', 'Ember'];
  await stage(page, TIERS[0]); await openAll(page, ['route']);
  await page.evaluate(names => { for (const name of names) window.__RAIL.ctx.bus.emit('settlement:consumed', { name, hadPassengers: 0 }); }, names);
  await page.waitForTimeout(300);
  const held = await page.evaluate(() => document.querySelectorAll('.rv-toast.rv-waiting').length);
  need(held > 0, `${at}: nothing was waiting, so this proves nothing`);
  await page.setViewportSize({ width: 1024, height: 768 });
  const seen = await page.evaluate(async names => {
    const seen = new Set(), end = performance.now() + 20000;
    while (performance.now() < end && document.querySelector('.rv-toast')) {
      for (const n of document.querySelectorAll('.rv-toast')) if (n.checkVisibility({ checkVisibilityCSS: true })) for (const k of names) if (n.innerText.includes(k)) seen.add(k);
      await new Promise(r => setTimeout(r, 100));
    }
    return { names: [...seen], stuck: document.querySelectorAll('.rv-toast').length };
  }, names);
  need(seen.names.length === names.length, `${at}: only ${seen.names.join(', ')} of ${names.length} notices were shown`);
  need(!seen.stuck, `${at}: ${seen.stuck} notices never left`);
  results.push({ at, held, ...seen });
  await page.setViewportSize(old);
}

// steps by the thing they point at: Route button, mission, the stop bar or strip (the last two hold the longest texts)
const STEPS = { 0: 'Click a glowing hex ahead of the locomotive to lay track. Old rail lines (grey) are free; new track costs rails.', 2: 'Your objective is always east: reach the Last Gate. The mission ticket shows progress; the VOID meter shows your safety margin.', 3: 'Enemies inbound! Turrets fire on their own. Watch AMMO supply and HEAT on the train strip below.', 4: 'CREW READY means a specialist is waiting. Click that ticket or any car, then use Crew Slot to post them. Their bonus starts immediately.', 6: 'Staffed stops let you reorder cars and repair slowly to 80%. Yards offer full repairs and upgrades. Power reaches 3 cars; ammo is shared everywhere.' };
async function coach(page, size) {
  const back = () => page.waitForFunction(() => document.querySelector('.rv-coach').checkVisibility({ checkVisibilityCSS: true }), null, { timeout: 3000 }).then(() => true, () => false);
  for (const tier of TIERS) for (const [step, text] of Object.entries(STEPS)) for (const place of [[], ['train'], ['route'], ['bounties']]) {
    if (tier.name === '110' && step !== '6') continue;
    const at = `${size} ${tier.name} tutorial ${step} ${place.join('+') || 'closed'}`;
    await stage(page, tier, true); await openAll(page, place);
    const bare = await measure(page, '.rv-none');
    await openAll(page, place);
    await page.evaluate(a => window.__RAIL.ctx.bus.emit('tutorial:step', a), { step: +step, text });
    await page.waitForTimeout(100);
    await openAll(page, place);
    const m = without(await measure(page, '.rv-coach'), bare);
    // it may step aside for something the player opened, never for the plain screen
    if (!place.length || m.cards) judge(at, m, 'the tutorial card');
    else { results.push({ at, aside: true }); need(!m.lost.length, `${at}: cannot tap ${m.lost.join(', ')}`); }
    if (m.scrolls) {
      const kept = await page.evaluate(async () => { const t = document.querySelector('.rv-coach-text'); t.scrollTop = 999; const to = t.scrollTop; await new Promise(r => setTimeout(r, 400)); const at = t.scrollTop; t.scrollTop = 0; return to > 0 && at === to; });
      need(kept, `${at}: the tip cannot be scrolled to its end`);
    }
    if (tier.name !== '110' && ['0', '6'].includes(step)) await page.screenshot({ path: path.join(out, `coach-${at.replace(/\W+/g, '-')}.png`) });
    if (place.length) {
      await openAll(page, place);
      need(await back(), `${at}: the card did not come back`);
      judge(`${at}, closed again`, await measure(page, '.rv-coach'), 'the tutorial card');
    }
    if (step === '6' && !place.length) {
      const tap = async name => { const b = await page.locator('.rv-coach').getByRole('button', { name }).boundingBox(); await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); await page.waitForTimeout(150); return page.evaluate(() => document.querySelector('.rv-coach').checkVisibility()); };
      need(!await tap('Got it'), `${at}: Got it does nothing`);
      await page.evaluate(a => window.__RAIL.ctx.bus.emit('tutorial:step', a), { step: +step, text });
      await page.waitForTimeout(150);
      need(!await tap('Skip the tutorial'), `${at}: Skip does nothing`);
    }
  }
}

try {
  for (const s of SIZES) {
    const { context, page } = await open(s);
    for (const [name, run] of Object.entries({ toasts, flow, turned, coach })) if (!only || only === name) { const n = failures.length; await run(page, s.join('x')); console.log(`${s.join('x')} ${name}: ${failures.length - n} failures`); }
    await shut(context);
  }
} catch (error) { failures.push(String(error.stack ?? error)); }
if (!results.length) failures.push(`nothing to run for --only=${only} --size=${onlySize}`);
if (errors.length) failures.push(`browser errors: ${errors.join('; ')}`);
fs.writeFileSync(path.join(out, `results-${onlySize || 'all'}-${only || 'all'}.json`), JSON.stringify({ results, failures }, null, 1));
for (const f of failures) console.log('FAIL', f);
console.log(failures.length ? `${failures.length} failures` : `PASS ${results.length} phone layouts: notices and the tutorial card stay off drawers, the train and the Depart bar`);
await shut(browser);
process.exit(failures.length ? 1 : 0);
