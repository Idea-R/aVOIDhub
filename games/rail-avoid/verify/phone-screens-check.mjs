#!/usr/bin/env node
/**
 * On phones, every screen except the plain running view and the route chooser: each enabled control can be tapped where a finger can
 * bring it, no words are cut off or covered, nothing lies off the screen out of reach, and a real tap on the way out leaves the screen.
 *   node verify/phone-screens-check.mjs [--url=http://localhost:5178/RAILaVOID] [--out=verify/screenshots/phone-screens] [--size=320x568,667x375] [--screen=title,shop] [--tier=normal|large]
 * --screen matches the start of a name, so --screen=event runs them all. One size takes three to four minutes; split it by --screen (title,settings,howto,pause,confirm,shop / inspector,relic,crewpick,log,exp / results,boss,wave,event) to stay near one.
 * Result files are named by size and screens, so give --tier runs their own --out.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const opt = (name, def) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const list = name => opt(name, '').split(',').filter(Boolean);
const base = opt('url', 'http://localhost:5178/RAILaVOID').replace(/\/$/, '');
const out = path.resolve(opt('out', 'verify/screenshots/phone-screens'));
fs.mkdirSync(out, { recursive: true });
const known = (name, all, same) => { for (const v of list(name)) if (!all.some(a => same(a, v))) { console.log(`FAIL no such --${name}: ${v}`); process.exit(1); } return all.filter(a => !list(name).length || list(name).some(v => same(a, v))); };
const SIZES = known('size', ['320x568', '360x640', '390x844', '568x320', '667x375', '844x390', '768x1024', ...list('size').filter(s => /^\d+x\d+$/.test(s))].filter((s, i, a) => a.indexOf(s) === i), (a, v) => a === v);
const TIERS = known('tier', ['normal', 'large'], (a, v) => a === v).map(name => ({ name, uiScale: name === 'large' ? 1.1 : .75, largeText: name === 'large' }));
const failures = [], errors = [], results = [];

// ---------- staging ----------
const evaluate = (page, fn, arg) => page.evaluate(fn, arg);
const shown = (page, sel) => page.waitForFunction(s => [...document.querySelectorAll(s)].some(n => n.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })), sel, { timeout: 12000 });
const press = (page, sel, text = '') => evaluate(page, ([s, t]) => {
  const b = [...document.querySelectorAll(s)].find(n => n.checkVisibility() && !n.disabled && n.textContent.includes(t));
  if (!b) throw Error(`no button ${s} "${t}"`);
  b.click();
}, [sel, text]);

/** A fresh run, held at a town, with a crew, a wounded car and something in every list. */
async function run(page, { phase = 'running', at = 'village' } = {}) {
  await evaluate(page, ({ phase, at }) => {
    const R = window.__RAIL;
    R.newRun(12345); R.invulnerable(true); R.pause();
    const s = R.state, t = s.train, stop = s.settlements.filter(x => x.type !== 'start' && x.col > 20).sort((a, b) => a.col - b.col)[0];
    s.eventCooldown = 999; s.weather.timer = 999; s.boss.defeated.push('boss_wagon');
    if (!stop) throw Error('no town to stop at');
    Object.assign(stop, { type: at, visited: true, consumed: false });
    s.route.path = [[stop.col, stop.row]];
    Object.assign(t, { routeIndex: 0, progress: 0, stopped: true, moving: false, stopReason: 'settlement', stopTimer: -9999, marks: 9 });
    R.addCar('cannon'); R.addCar('radiator');
    t.crew.push({ id: 'qa-gunner', name: 'Nils', specialty: 'gunner', hp: 100, carIndex: -1 }, { id: 'qa-quarter', name: 'Marguerite', specialty: 'quartermaster', hp: 45, carIndex: -1 }, { id: 'qa-mechanic', name: 'Vey', specialty: 'mechanic', hp: 100, carIndex: 2 });
    t.cars[2].crewId = 'qa-mechanic';
    t.cars[1].hp *= .5; t.resources.scrap = 90;
    if (phase === 'running') R.resume(); else if (phase !== 'paused') { s.phase = phase; R.ctx.bus.emit('phase:change', { phase }); }
  }, { phase, at });
}
const event = id => async page => {
  await run(page);
  await evaluate(page, id => { const R = window.__RAIL; R.triggerEvent(id); }, id);
  await shown(page, '.rv-event .rv-option');
};
async function keeper(page, step) {
  await run(page);
  await evaluate(page, () => {
    const R = window.__RAIL; R.triggerEvent('node_crossroads');
    const e = R.state.activeEvent; e.locationId = R.state.settlements.find(s => s.type === 'crossroads')?.id; e.arrival = { passengers: 3, crewName: 'Vey' };
    R.ctx.bus.emit('event:show', { defId: e.defId });
  });
  await shown(page, '.rv-conversation[data-dialogue-step="arrival"]');
  if (step === 'arrival') return;
  await press(page, '.rv-conversation .rv-option'); await shown(page, '.rv-conversation[data-dialogue-step="briefing"]');
}
/** The barricade: its expedition has the longest texts (the Spike Captain and his mark). */
async function barricade(page) {
  await run(page);
  await evaluate(page, () => {
    const R = window.__RAIL; R.newRun(12345); R.invulnerable(true); R.resume();
    const from = [...R.state.route.path.at(-1)], o = R.sim.junctionOptions()[0], to = [o.col, o.row];
    if (!R.sim.planTile(...to).ok || !R.sim.debug.placeTrackAmbush(from, to)) throw Error('could not block the track');
    R.state.train.crew[0].hp = 100;
    R.state.train.crew.push({ id: 'qa-quarter', name: 'Marguerite', specialty: 'quartermaster', hp: 100, carIndex: -1 }, { id: 'qa-survey', name: 'Ines', specialty: 'surveyor', hp: 100, carIndex: -1 }, { id: 'qa-gunner', name: 'Nils', specialty: 'gunner', hp: 60, carIndex: -1 });
    R.sim.update(.1);
  });
  await shown(page, '.rv-track-overlay .rv-option');
}
async function fight(page) {
  await barricade(page);
  await evaluate(page, () => { const R = window.__RAIL; R.sim.chooseEventOption(0); if (!R.sim.startExpedition(R.state.train.crew.slice(0, 3).map(c => c.id))) throw Error('no expedition'); });
  await shown(page, '.rv-exp-menu');
  await evaluate(page, () => Promise.all([...document.querySelectorAll('.rv-exp img')].map(i => i.decode().catch(() => {}))));
}
const play = (page, until) => evaluate(page, until => {
  const R = window.__RAIL, x = () => R.state.expedition;
  const done = () => until === 'gate' ? x().awaitingAdvance : until === 'captain' ? !!x().mark && x().turn === 'player' && !x().pending : !!x().outcome;
  for (let i = 0; i < 400 && !done(); i++) {
    if (x().awaitingAdvance) R.sim.advanceExpedition(true);
    else if (x().pending) R.sim.expeditionResolve('perfect');
    else R.sim.expeditionAction(until === 'captain' && x().foes.some(f => f.heavy) ? 'guard' : 'strike');
    for (const a of x().actors) { a.hp = Math.max(a.hp, 60); a.down = false; }
  }
  if (!done()) throw Error(`the fight never reached: ${until}`);
}, until);
async function openTrain(page) { await evaluate(page, () => { const r = document.querySelector('#ui'); if (!r.classList.contains('rv-train-open')) document.querySelector('.rv-train-toggle').click(); }); await shown(page, '.rv-cars .rv-car'); }
async function hudWith(page, boss, wave) {
  await run(page);
  await evaluate(page, ({ boss, wave }) => {
    const R = window.__RAIL, s = R.state;
    if (boss) { s.boss.defeated = []; R.spawnBoss('boss_wagon'); if (!s.enemies.some(e => e.type === 'boss_wagon')) throw Error('no boss came'); }
    R.pause(); s.route.path = []; Object.assign(s.train, { stopped: false, moving: true, stopReason: null });
    if (wave) { s.director.nextWaveIn = 9; s.director.warning = { type: 'hound', from: 'northwest', in: 9 }; }
    s.train.crew.at(-1).carIndex = 2;
  }, { boss, wave });
  await page.waitForTimeout(300);
}
const title = seed => async page => {
  await run(page);
  await evaluate(page, seed => { const R = window.__RAIL; R.ctx.settings.set({ showSeedField: seed }); R.ctx.settings.setMeta({ runs: 128, victories: 12, bestScore: 123456, bestRegion: 2, lastSeed: 4294967295 }); R.quitToTitle(); }, seed);
  await shown(page, '.rv-title .rv-title-menu .rv-btn');
  await page.waitForFunction(() => [...document.querySelectorAll('.rv-title-stack > *, .rv-title-menu > *, .rv-title .rv-footer')].every(n => n.hidden || getComputedStyle(n).opacity === '1'));
  if (await evaluate(page, () => document.querySelector('.rv-title-menu [aria-label="Continue saved run"]').hidden)) throw Error('the title has no saved run to continue');
};
const pause = async page => { await run(page, { phase: 'paused' }); await press(page, '.rv-command-actions .rv-btn', 'Menu'); await shown(page, '.rv-pause .rv-menu .rv-btn'); };
const inspector = (i, at, phase = 'running') => async page => { await run(page, { at, phase }); await openTrain(page); await evaluate(page, i => document.querySelectorAll('.rv-cars .rv-car')[i].click(), i); await shown(page, '.rv-inspector .rv-side-foot .rv-btn'); };
const shop = page => run(page, { at: 'yard', phase: 'shop' }).then(() => shown(page, '[data-panel="shop"] .rv-shop-item'));
const over = how => async page => {
  await run(page);
  await evaluate(page, how => { const R = window.__RAIL; Object.assign(R.state.stats, { settlementsRescued: 12, damageDealt: 123456, damageTaken: 45678, score: 123456 }); if (how === 'win') R.forceVictory(); else R.forceDefeat('The void overtook the locomotive while the crew was still repairing the track.'); }, how);
  for (let i = 0; i < 80 && !await evaluate(page, () => !!document.querySelector('.rv-results .rv-actions .rv-btn')?.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })); i++) {
    await evaluate(page, () => window.__RAIL.view?.skipCinematic?.()); await page.waitForTimeout(100); // the closing cinematic comes first
  }
  await shown(page, '.rv-results .rv-actions .rv-btn');
};
/** root: what to judge. exit: [button, words on it], and what must be gone after a real tap on it. min: fewer controls than this and the screen was not staged. */
const SCREENS = {
  title: { stage: title(false), root: '.rv-title', min: 5, exit: ['.rv-title .rv-btn', 'New Run'] },
  'title seed': { stage: title(true), root: '.rv-title', min: 6, exit: ['.rv-title .rv-btn', 'Continue'] },
  settings: { stage: async p => { await pause(p); await press(p, '.rv-pause .rv-btn', 'Settings'); await shown(p, '.rv-settings'); }, root: '.rv-overlay[aria-label="Settings"]', min: 18, exit: ['.rv-settings .rv-btn', 'Back'] },
  howto: { stage: async p => { await title(false)(p); await press(p, '.rv-title .rv-btn', 'How to Play'); await shown(p, '.rv-howto'); }, root: '.rv-overlay[aria-label="How to play"]', min: 1, exit: ['.rv-howto .rv-btn', 'Got it'] },
  pause: { stage: pause, root: '.rv-pause', min: 5, exit: ['.rv-pause .rv-btn', 'Resume'] },
  'confirm restart': { stage: async p => { await pause(p); await press(p, '.rv-pause .rv-btn', 'Restart'); await shown(p, '.rv-confirm .rv-btn'); }, root: '.rv-overlay[aria-label="Confirm"]', min: 2, exit: ['.rv-confirm .rv-btn', 'Cancel'] },
  'confirm sell': { stage: async p => { await shop(p); await press(p, '.rv-shop-car:nth-child(2) .rv-btn', 'Sell'); await shown(p, '.rv-confirm .rv-btn'); }, root: '.rv-overlay[aria-label="Confirm"]', min: 2, exit: ['.rv-confirm .rv-btn', 'Cancel'] },
  'confirm detach': { stage: async p => { await inspector(1, 'village')(p); await press(p, '.rv-inspector .rv-btn', 'Detach'); await shown(p, '.rv-confirm .rv-btn'); }, root: '.rv-overlay[aria-label="Confirm"]', min: 2, exit: ['.rv-confirm .rv-btn', 'Cancel'] },
  shop: { stage: shop, root: '[data-panel="shop"]', min: 25, exit: ['[data-panel="shop"] .rv-side-foot .rv-btn', 'Depart'] },
  'inspector weapon': { stage: page => run(page).then(async () => { await openTrain(page); await evaluate(page, () => { const R = window.__RAIL, i = R.state.train.cars.findIndex(c => c.type === 'cannon'); document.querySelectorAll('.rv-cars .rv-car')[i].click(); }); await shown(page, '.rv-inspector .rv-insp-weapon'); }), root: '.rv-inspector', min: 5, exit: ['.rv-inspector .rv-side-foot .rv-btn', 'Close'] },
  'inspector crew': { stage: inspector(1, 'village'), root: '.rv-inspector', min: 5, exit: ['.rv-inspector .rv-side-head .rv-btn', '✕'] },
  relic: { stage: async p => { await run(p); await evaluate(p, () => window.__RAIL.sim.debug.offerRelics()); await shown(p, '.rv-relic-card'); }, root: '.rv-relic-ov', min: 3, exit: ['.rv-relic-card', ''] },
  crewpick: { stage: async p => { await event('node_site')(p); await press(p, '.rv-event .rv-option'); await shown(p, '.rv-crewpick-row'); }, root: '.rv-preparation-overlay', min: 5, exit: ['.rv-crewpick .rv-btn', 'Cancel'] },
  'log feed': { stage: async p => {
    await run(p);
    await evaluate(p, () => { const R = window.__RAIL; R.ctx.settings.set({ showLog: true }); for (const text of ['Old Meridian Junction was taken by the void with 14 passengers still waiting.', 'Marguerite the quartermaster joined the crew.', 'The Iron Wagon hunts this stretch of the line.', 'Expedition: Ruin cleared through 3 stages. +5 marks, +22 scrap.', 'Bounty complete: Cull 12 Void Hounds.']) R.state.log.push({ t: R.state.time, text, kind: 'warn' }); });
    await press(p, '.rv-route-toggle'); await shown(p, '.rv-log-line'); }, root: '.rv-left', min: 7, exit: ['.rv-route-btns .rv-btn', 'Log'], gone: '.rv-log-line' },
  'exp fight': { stage: fight, root: '.rv-exp', min: 7, exit: ['.rv-exp-a-flee', ''], gone: '.rv-exp-menu' },
  'exp captain': { stage: async p => { await fight(p); await play(p, 'captain'); await shown(p, '.rv-exp-menu'); await shown(p, '.rv-exp-markbar'); }, root: '.rv-exp', min: 6, exit: ['.rv-exp-a-guard', ''], gone: '.rv-exp-menu' },
  'exp swap': { stage: async p => { await fight(p); await press(p, '.rv-exp-a-swap'); await shown(p, '.rv-exp-swap-choice'); }, root: '.rv-exp-swap-overlay', min: 3, exit: ['.rv-exp-swap-footer .rv-btn', 'Cancel'] },
  'exp log': { stage: async p => { await fight(p); await press(p, '.rv-exp-log-toggle'); await shown(p, '.rv-exp-log-line'); }, root: '.rv-exp-log, .rv-exp-log-toggle', min: 1, exit: ['.rv-exp-log-toggle', ''], gone: '.rv-exp-log' },
  'exp gate': { stage: async p => { await fight(p); await play(p, 'gate'); await shown(p, '.rv-exp-depth-card'); }, root: '.rv-exp-stage-gate', min: 2, exit: ['.rv-exp-depth-card .rv-btn', 'Retreat'] },
  'exp gate wounded': { stage: async p => { await fight(p); await play(p, 'gate'); await evaluate(p, () => { window.__RAIL.state.expedition.actors[0].hp = 9; }); await shown(p, '.rv-exp-depth-danger .rv-exp-depth-card'); }, root: '.rv-exp-stage-gate', min: 2, exit: ['.rv-exp-depth-card .rv-btn', 'Continue'] },
  'exp won': { stage: async p => { await fight(p); await play(p, 'won'); await shown(p, '.rv-res-won'); }, root: '.rv-exp-result-ov', min: 1, exit: ['.rv-exp-result .rv-btn', 'Continue'] },
  'exp fled': { stage: async p => { await fight(p); await press(p, '.rv-exp-a-flee'); await shown(p, '.rv-res-fled'); }, root: '.rv-exp-result-ov', min: 1, exit: ['.rv-exp-result .rv-btn', 'Continue'] },
  'results win': { stage: over('win'), root: '.rv-overlay[aria-label="Run results"]', min: 3, exit: ['.rv-results .rv-btn', 'Title'] },
  'results loss': { stage: over('loss'), root: '.rv-overlay[aria-label="Run results"]', min: 3, exit: ['.rv-results .rv-btn', 'New run'] },
  'boss train': { stage: async p => { await hudWith(p, true, false); await openTrain(p); }, root: '.rv-hud', min: 8, exit: ['.rv-train-toggle', ''], gone: '.rv-cars' },
  'wave train': { stage: async p => { await hudWith(p, false, true); await openTrain(p); await shown(p, '.rv-warning'); }, root: '.rv-hud', min: 8, needs: '.rv-warning', exit: ['.rv-train-toggle', ''], gone: '.rv-cars' },
  'boss wave train': { stage: async p => { await hudWith(p, true, true); await openTrain(p); await shown(p, '.rv-warning'); }, root: '.rv-hud', min: 8, needs: '.rv-warning', exit: ['.rv-train-toggle', ''], gone: '.rv-cars' },
  'event keeper': { stage: p => keeper(p, 'arrival'), root: '.rv-location-overlay', min: 2, exit: ['.rv-conversation .rv-option', ''], gone: '.rv-conversation[data-dialogue-step="arrival"]' },
  'event keeper briefing': { stage: p => keeper(p, 'briefing'), root: '.rv-location-overlay', min: 1, exit: ['.rv-conversation .rv-option', ''], gone: '.rv-conversation[data-dialogue-step="briefing"]' },
  'event barricade': { stage: barricade, root: '.rv-track-overlay', min: 2, exit: ['.rv-event .rv-option', ''] },
  ...Object.fromEntries(['sickness', 'mutiny', 'line_central', 'node_shrine', 'node_market', 'node_site', 'mystery_cache', 'mystery_weapon', 'mystery_dock'].map(id => [`event ${id}`, { stage: event(id), root: '.rv-overlay.rv-zone:has(.rv-event)', min: 1, exit: ['.rv-event .rv-option', ''] }])),
};

// ---------- judging, in the page ----------
const install = () => {
  const box = n => n.getBoundingClientRect(), shown = n => n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const scrolls = (n, axis) => { const c = getComputedStyle(n); return /auto|scroll/.test(c[`overflow${axis}`]) && c.touchAction !== 'none' && (axis === 'Y' ? n.scrollHeight > n.clientHeight + 1 : n.scrollWidth > n.clientWidth + 1); };
  const parents = n => { const l = []; for (let p = n.parentElement; p && p !== document.documentElement; p = p.parentElement) l.push(p); return l; };
  const inner = n => { const r = box(n); return { left: r.left + n.clientLeft, top: r.top + n.clientTop, right: r.left + n.clientLeft + n.clientWidth, bottom: r.top + n.clientTop + n.clientHeight }; };
  /** Bring something into view as a finger could: real scroll containers only, never a clipped box that a script could scroll. */
  const bring = (n, at) => {
    for (const p of parents(n)) {
      const y = scrolls(p, 'Y'), x = scrolls(p, 'X'); if (!x && !y) continue;
      const r = at(), c = inner(p);
      for (const k of p.children) if (y && getComputedStyle(k).position === 'sticky' && !k.contains(n) && box(k).top < c.top + 2) c.top = box(k).bottom; // a finger scrolls past a pinned heading
      if (y && (r.top < c.top || r.bottom > c.bottom)) p.scrollTop += (r.top + r.bottom - c.top - c.bottom) / 2;
      if (x && (r.left < c.left || r.right > c.right)) p.scrollLeft += (r.left + r.right - c.left - c.right) / 2;
    }
    return at();
  };
  /** The part of the screen in which `n` can be seen at all. */
  const window_ = n => {
    const w = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    let out = ''; // an absolute box is not clipped by the unpositioned boxes it is written in
    for (const p of [n, ...parents(n)]) {
      const c = getComputedStyle(p);
      if (out && (c.transform !== 'none' || out === 'absolute' && c.position !== 'static')) out = '';
      if (out) continue;
      if (/absolute|fixed/.test(c.position)) out = c.position;
      if (c.display === 'inline' || c.display === 'contents') continue;
      const i = inner(p);
      if (c.overflowX !== 'visible') { w.left = Math.max(w.left, i.left); w.right = Math.min(w.right, i.right); }
      if (c.overflowY !== 'visible') { w.top = Math.max(w.top, i.top); w.bottom = Math.min(w.bottom, i.bottom); }
    }
    return w;
  };
  const name = n => (n.getAttribute('aria-label') || n.textContent || n.placeholder || n.className || n.tagName).trim().replace(/\s+/g, ' ').slice(0, 46);
  const who = n => n ? n.className?.baseVal ?? (String(n.className).split(' ').slice(0, 2).join('.') || n.tagName) : 'nothing';
  const CONTROLS = 'button, input, select, summary, a[href], [role="button"]';
  const all = (roots, q) => [...document.querySelectorAll(roots)].flatMap(r => [...(r.matches(q) ? [r] : []), ...r.querySelectorAll(q)]);
  window.__audit = roots => {
    const lost = [], cut = [], small = [];
    const controls = all(roots, CONTROLS).filter(n => !n.disabled && shown(n));
    for (const b of controls) {
      const r = bring(b, () => box(b)), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || !b.contains(hit)) lost.push(`${name(b)} (${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}, under ${who(hit)})`);
      else if (Math.min(r.width, r.height) < 24 && b.tagName !== 'INPUT') small.push(`${name(b)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    let words = 0;
    for (const root of document.querySelectorAll(roots)) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const t = walk.currentNode, n = t.parentElement;
        if (!t.data.trim() || !n || n.closest('option, svg, style, .rv-svg-defs') || !shown(n)) continue;
        const range = document.createRange(); range.selectNodeContents(t);
        const count = range.getClientRects().length; if (!count) continue;
        words++;
        const seen = new Set();
        // a line that ends in "…" measures as if it fitted
        for (const p of [n, n.parentElement]) if (getComputedStyle(p).textOverflow === 'ellipsis' && getComputedStyle(p).overflowX === 'hidden' && (p.scrollWidth > p.clientWidth || p === n && !n.children.length && count === 1 && range.getBoundingClientRect().width > box(n).width + .05)) seen.add('ends in …');
        for (let i = 0; i < count; i++) {
          const at = () => range.getClientRects()[i] ?? range.getBoundingClientRect(), r = bring(n, at), w = window_(n);
          if (r.width < 2) continue;
          // the box of a line is taller than its letters
          const slack = r.height * .22, by = Math.max(w.left - r.left, r.right - w.right, w.top - r.top - slack, r.bottom - w.bottom - slack);
          if (by > 1.5) { seen.add(`cut by ${Math.round(by)}px`); continue; }
          if (n.closest('[disabled]')) continue;
          for (const x of [r.left + 2, r.right - 2]) {
            const h = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, x)), (r.top + r.bottom) / 2);
            if (h && !h.contains(n) && !n.contains(h) && !(n.closest(CONTROLS) && n.closest(CONTROLS).contains(h)) && getComputedStyle(n).pointerEvents !== 'none') seen.add(`under ${who(h)}`);
          }
        }
        if (seen.size) cut.push(`"${t.data.trim().slice(0, 40)}" [${who(n)}] ${[...seen].join(', ')}`);
      }
    }
    // containers a finger must be able to move
    const movers = [...new Set(all(roots, '*').filter(shown).filter(n => scrolls(n, 'Y') && n.scrollHeight > n.clientHeight + 4))].slice(0, 4).map(n => { n.scrollTop = 0; return n; });
    window.__movers = movers;
    return { controls: controls.length, words, lost, cut, small, movers: movers.length };
  };
  window.__mover = i => {
    const n = window.__movers[i]; bring(n, () => box(n)); n.scrollTop = 0;
    const c = window_(n), x = (c.left + c.right) / 2, hit = document.elementFromPoint(x, (c.top + c.bottom) / 2);
    return { who: who(n), x, y: (c.top + c.bottom) / 2, far: Math.min(120, (c.bottom - c.top) * .4), ok: !!hit && n.contains(hit), dy: n.scrollHeight - n.clientHeight };
  };
  window.__exit = ([sel, words]) => {
    const b = [...document.querySelectorAll(sel)].find(n => shown(n) && !n.disabled && n.textContent.includes(words));
    if (!b) return null;
    b.dataset.exit = '1';
    const r = bring(b, () => box(b)); return { x: r.left + r.width / 2, y: r.top + r.height / 2, name: name(b), on: b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) };
  };
};

// ---------- running ----------
const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--mute-audio'] });
const shut = thing => Promise.race([thing.close().catch(() => {}), new Promise(r => setTimeout(r, 5000))]);
async function open(size) {
  const [width, height] = size.split('x').map(Number);
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', e => errors.push(`${size}: ${e.message}`));
  await page.routeWebSocket(/.*/, () => {});
  await page.addInitScript(() => { window.__RAIL_SKIP_OPENING = true; });
  await page.addInitScript(install);
  await page.goto(`${base}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__RAIL?.ready && window.__RAIL.view);
  await page.evaluate(() => document.fonts.ready);
  return { context, page, cdp: await context.newCDPSession(page) };
}
async function judge({ page, cdp }, at, screen) {
  const found = [], fail = (kind, m) => found.push([kind, m]);
  await page.waitForTimeout(300);
  const file = path.join(out, `${at.replace(/\W+/g, '-')}.png`);
  await page.screenshot({ path: file });
  const low = await evaluate(page, r => [...document.querySelectorAll(r)].filter(n => n.closest('.rv-overlay')).flatMap(n => [n, ...n.querySelectorAll('*')]).filter(n => n.scrollTop > 4).map(n => `${n.className} by ${Math.round(n.scrollTop)}px`), screen.root);
  for (const l of low) fail('opens', `already scrolled down: ${l}`);
  const m = await evaluate(page, r => window.__audit(r), screen.root);
  if (m.controls < screen.min || !m.words) fail('staging', `only ${m.controls} of at least ${screen.min} controls and ${m.words} texts: the screen was not staged, so this proves nothing`);
  if (screen.needs && !await evaluate(page, s => !!document.querySelector(s)?.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }), screen.needs)) fail('missing', `${screen.needs} is not on the screen`);
  for (const l of m.lost) fail('control', `cannot tap ${l}`);
  for (const c of m.cut) fail('text', c);
  for (let i = 0; i < m.movers; i++) {
    const g = await evaluate(page, i => window.__mover(i), i);
    if (!g.ok) { fail('scroll', `${g.who} is covered and cannot be dragged`); continue; }
    const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: g.x, y }] });
    let moved = false;
    for (let tries = 0; tries < 2 && !moved; tries++) { // a busy machine can drop the first gesture
      await touch('touchStart', g.y + g.far / 2);
      for (let d = 0; d <= 10; d++) await touch('touchMove', g.y + g.far / 2 - g.far * d / 10);
      await page.waitForTimeout(120); // rest before letting go, or the list flies on and eats the next tap
      await touch('touchMove', g.y - g.far / 2);
      await touch('touchEnd');
      moved = await page.waitForFunction(i => window.__movers[i].scrollTop > 0 || !window.__movers[i].isConnected, i, { timeout: 1000 }).then(() => true, () => false);
    }
    if (!moved) fail('scroll', `${g.who} does not move under a finger (${g.dy}px out of view)`);
  }
  const x = await evaluate(page, e => window.__exit(e), screen.exit);
  if (!x?.on) fail('exit', `the way out (${screen.exit.join(' ').trim()}) ${x ? 'is covered or off the screen' : 'is not there'}`);
  else {
    await page.touchscreen.tap(x.x, x.y);
    const left = await page.waitForFunction(s => ![...document.querySelectorAll(s)].some(n => n.checkVisibility({ checkVisibilityCSS: true }) && !n.classList.contains('rv-closing')), screen.gone ?? screen.root, { timeout: 8000 }).then(() => true, () => false);
    if (!left) fail('exit', `tapping ${x.name} did not leave the screen`);
  }
  results.push({ at, ...m, found });
  for (const [kind, text] of found) failures.push(`${at}: [${kind}] ${text}`);
}

for (const size of SIZES) {
  const names = known('screen', Object.keys(SCREENS), (a, v) => a.startsWith(v));
  let stand = await open(size).catch(() => open(size)); // a busy machine can miss the first load
  for (const tier of TIERS) for (const name of names) {
    const at = `${size} ${tier.name} ${name}`, before = failures.length;
    try {
      await evaluate(stand.page, t => { const R = window.__RAIL; R.ctx.settings.setMeta({ introSeen: true }); R.ctx.settings.set({ showTutorial: false, reducedMotion: true, showLog: false, showSeedField: false, uiScale: t.uiScale, largeText: t.largeText }); }, tier);
      await SCREENS[name].stage(stand.page);
      await judge(stand, at, SCREENS[name]);
    } catch (error) {
      failures.push(`${at}: [staging] ${String(error.message).split('\n')[0]}`); results.push({ at, found: [['staging', error.message]] });
      await stand.page.screenshot({ path: path.join(out, `${at.replace(/\W+/g, '-')}.png`) }).catch(() => {});
      await shut(stand.context); stand = await open(size); // whatever is left over must not spoil the next screen
    }
    if (opt('verbose', '')) console.log(at, failures.length - before);
  }
  await shut(stand.context);
}
if (!results.length) failures.push('nothing was measured');
if (errors.length) failures.push(`browser errors: ${[...new Set(errors)].join('; ')}`);
fs.writeFileSync(path.join(out, `results-${opt('size', 'all').replace(/\W+/g, '-')}-${opt('screen', 'all').replace(/\W+/g, '-')}.json`), JSON.stringify({ results, failures }, null, 1));
// a screen that is all wrong says so in a few lines; the rest is in the results file
const said = {};
for (const f of failures) { const at = f.split(': [')[0]; said[at] = (said[at] ?? 0) + 1; if (said[at] <= 8) console.log('FAIL', f); }
for (const [at, n] of Object.entries(said)) if (n > 8) console.log(`FAIL ${at}: and ${n - 8} more`);
const bad = results.filter(r => r.found.length).length;
console.log(failures.length ? `${failures.length} failures on ${bad} of ${results.length} screens` : `PASS ${results.length} phone screens: every control and every word can be reached`);
await shut(browser);
process.exit(failures.length ? 1 : 0);
