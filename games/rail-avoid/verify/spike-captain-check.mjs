/** Spike Captain: the tell, each counter and the result, played through the real UI. Opt-in fixture; separate browser/save. */
import { chromium } from 'playwright';
import fs from 'node:fs';
const base = process.argv.find(a => a.startsWith('--url='))?.slice(6) ?? 'http://localhost:5178/RAILaVOID/';
const out = 'verify/screenshots/spike-captain'; fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio'] });
const page = await browser.newPage();
const errors = [], failures = [], samples = [];
let where = 'boot';
const check = (ok, label) => { if (!ok) failures.push(`${where}: ${label}`); };
page.on('pageerror', e => errors.push(e.message));
await page.addInitScript(() => window.__RAIL_SKIP_OPENING = true);
const fight = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__RAIL.state.expedition)));
const menu = async actor => {
  await page.waitForFunction(i => { const x = window.__RAIL.state.expedition; return x.turn === 'player' && !x.pending && (i === undefined || x.activeActor === i); }, actor);
  await page.locator('.rv-exp-menu').waitFor({ state: 'visible' });
};
async function capture(name) {
  const r = await page.evaluate(() => {
    const box = n => { const b = n.getBoundingClientRect(); return { c: n.className, x: b.x, y: b.y, r: b.right, b: b.bottom }; };
    const seen = s => [...document.querySelectorAll(s)].filter(n => n.getClientRects().length && getComputedStyle(n).visibility !== 'hidden');
    return { w: innerWidth, h: innerHeight,
      all: seen('.rv-exp-markbar,.rv-exp-mark,.rv-exp-card,.rv-exp-action,.rv-exp-swap-card,.rv-exp-depth-card,.rv-exp-result').map(box),
      bar: seen('.rv-exp-markbar').map(box), marks: seen('.rv-exp-mark').map(box), plates: seen('.rv-exp-card,.rv-exp-turn-order,.rv-exp-top').map(box),
      font: Math.min(99, ...seen('.rv-exp-markbar b,.rv-exp-markbar span,.rv-exp-mark span,.rv-exp-mark b').map(n => parseFloat(getComputedStyle(n).fontSize))) };
  });
  for (const b of r.all) check(b.x >= -1 && b.y >= -1 && b.r <= r.w + 1 && b.b <= r.h + 1, `${name}: ${b.c} outside viewport`);
  const hit = (a, b) => a.x < b.r - 1 && b.x < a.r - 1 && a.y < b.b - 1 && b.y < a.b - 1;
  for (const a of [...r.bar, ...r.marks]) for (const b of r.plates) check(!hit(a, b), `${name}: ${a.c} covers ${b.c}`);
  for (const a of r.bar) for (const b of r.marks) check(!hit(a, b), `${name}: banner covers the mark`);
  samples.push({ name, smallestMarkText: r.font });
  await page.screenshot({ path: `${out}/${name}.png` });
}
/** Real barricade, real first stage; the away team arrives at the Captain unhurt. */
async function reach(width, height, party, gate = '') {
  await page.setViewportSize({ width, height });
  await page.evaluate(party => {
    const R = window.__RAIL; R.ctx.settings.setMeta({ introSeen: true });
    R.ctx.settings.set({ showTutorial: false, reducedMotion: true, uiScale: .75 });
    R.newRun(12345); R.resume();
    const from = [...R.state.route.path.at(-1)], o = R.sim.junctionOptions()[0], to = [o.col, o.row];
    if (!R.sim.planTile(...to).ok || !R.sim.debug.placeTrackAmbush(from, to)) throw Error('Could not arm fixture');
    R.state.train.crew = party.map((specialty, i) => ({ id: `qa-${i}`, name: ['Ada', 'Nils', 'Ines'][i], specialty, hp: 100, carIndex: -1 }));
    R.sim.update(.1);
    R.sim.chooseEventOption(0); R.sim.startExpedition(R.state.train.crew.map(c => c.id));
    for (let i = 0; i < 100 && !R.state.expedition.awaitingAdvance; i++) if (R.state.expedition.pending) R.sim.expeditionResolve('perfect'); else R.sim.expeditionAction('strike');
    R.state.expedition.actors.forEach(a => { a.hp = 100; });
  }, party);
  await page.locator('.rv-exp-depth-card').waitFor({ state: 'visible' });
  if (gate) await capture(gate);
  check(/Spike Captain/.test(await page.locator('.rv-exp-depth-card').textContent()), 'gate does not warn about the Captain');
  await page.keyboard.press('c'); await menu(0);
  await page.evaluate(async () => { await Promise.all([...document.querySelectorAll('.rv-exp-stage img')].map(i => i.decode())); });
}
/** Crew spend the round striking; nobody touches the timing prompt, so every blow lands in full. */
async function crewRound(answers = {}) {
  const round = (await fight()).round;
  for (;;) {
    const x = await fight();
    if (x.turn !== 'player' || x.outcome || x.round !== round) return;
    const i = x.activeActor; await menu(i);
    await (answers[i] ?? (() => page.keyboard.press('s')))();
    await page.waitForFunction(([i, r]) => { const x = window.__RAIL.state.expedition; return x.outcome || x.turn === 'enemy' || x.round !== r || (x.activeActor !== i && !x.pending); }, [i, x.round]);
  }
}
async function marked() { const x = await fight(); return x.actors.findIndex(a => a.id === x.mark?.actorId); }
/** First round: he marks. Leaves the player at the start of round two. */
async function letHimMark() { await crewRound(); await page.waitForFunction(() => window.__RAIL.state.expedition.round === 2); await menu(); return marked(); }
/** Finish the round, returning what the Captain's own turn cost each person. */
async function land(answers) {
  await page.evaluate(() => {
    window.__blows = []; window.__off?.();
    const R = window.__RAIL;
    window.__off = R.ctx.bus.on('expedition:hit', p => { if (p.target === 'actor') window.__blows.push({ name: p.name, amount: p.amount }); });
  });
  await crewRound(answers);
  await page.waitForFunction(() => window.__RAIL.state.expedition.round === 3 || window.__RAIL.state.expedition.outcome);
  await menu();
  return page.evaluate(() => window.__blows);
}
const badge = () => page.locator('.rv-exp-mark:visible').evaluateAll(ns => ns.map(n => ({ who: n.closest('.rv-exp-actor').querySelector('.rv-exp-name b').textContent, text: n.textContent, amount: Number(n.textContent.match(/(\d+) HP/)[1]) })));
const GUNLINE = ['conductor', 'gunner', 'medic'], WORKSHOP = ['conductor', 'mechanic', 'surveyor'];
const names = ['Ada', 'Nils', 'Ines'];
try {
  await page.goto(base); await page.waitForFunction(() => window.__RAIL?.ready && window.__RAIL.view);
  for (const [w, h] of [[1280, 720], [390, 844]]) {
    const size = `${w}x${h}`;
    where = `${size} ignore`;
    await reach(w, h, GUNLINE, `1-gate-${size}`);
    check(await page.locator('.rv-exp-mark:visible').count() === 0, 'mark shown before he marks');
    check(/Marks a target/.test(await page.locator('.rv-exp-foe').first().textContent()), 'marking turn not announced on his plate');
    await capture(`2-before-mark-${size}`);
    let who = await letHimMark();
    let b = await badge();
    check(b.length === 1 && b[0].who === names[who], 'badge is not on the marked person');
    const bar = await page.locator('.rv-exp-markbar').textContent();
    check(bar.includes(`${names[who]} is marked`) && bar.includes(`${b[0].amount} damage`) && /this round/.test(bar), `banner lacks who, how much or when: ${bar}`);
    await capture(`3-marked-${size}`);
    const full = b[0].amount;
    let blows = await land();
    check(blows[0].name === names[who] && blows[0].amount === full, `ignored: promised ${full} to ${names[who]}, got ${JSON.stringify(blows[0])}`);
    check(await page.locator('.rv-exp-markbar').isHidden(), 'banner stayed after the blow');
    await capture(`4-ignored-${size}`);

    where = `${size} brace`;
    await reach(w, h, GUNLINE); who = await letHimMark();

    blows = await land({ [who]: async () => {
      check(/Brace the mark/.test(await page.locator('.rv-exp-a-guard').textContent()), 'Guard does not mention the mark');
      await capture(`5-brace-choice-${size}`);
      await page.keyboard.press('g');
      await page.waitForFunction(i => window.__RAIL.state.expedition.actors[i].guard === 1, who);
    } });
    check(blows[0].name === names[who] && blows[0].amount === Math.round(full / 2), `braced blow was ${JSON.stringify(blows[0])}`);
    check(/Stunned/.test(await page.locator('.rv-exp-foe').first().textContent()), 'stuck spike not shown');
    await capture(`6-braced-${size}`);

    where = `${size} swap`;
    await reach(w, h, GUNLINE); who = await letHimMark();
    let promise;
    blows = await land({ [who]: async () => {
      await page.keyboard.press('w'); await page.locator('.rv-exp-swap-overlay').waitFor({ state: 'visible' });
      check(await page.locator('.rv-exp-swap-mark').count() === 2, 'swap choices do not explain the mark');
      await capture(`7-swap-choice-${size}`);
      await page.keyboard.press('1');
      await page.waitForFunction(() => document.querySelector('.rv-exp-mark[data-move="deflected"]:not([hidden])'));
      promise = (await badge())[0];
      check(promise.who !== names[who], 'badge did not move to the partner');
    } });
    check(promise && blows[0].name === promise.who && blows[0].amount === promise.amount, `swap promised ${JSON.stringify(promise)}, got ${JSON.stringify(blows[0])}`);

    where = `${size} stun`;
    await reach(w, h, WORKSHOP); who = await letHimMark();
    const hpBefore = (await fight()).actors.map(a => a.hp);
    blows = await land({ 2: async () => {
      check(/cancelled/.test(await page.locator('.rv-exp-a-special').textContent()), 'Flare does not say it cancels the blow');
      await capture(`8-flare-choice-${size}`);
      await page.keyboard.press('e');
      await page.waitForFunction(() => !window.__RAIL.state.expedition.mark);
    } });
    check(blows.every(b => b.amount < 10), `stunned, yet took ${JSON.stringify(blows)}`);
    check((await fight()).actors.every((a, i) => hpBefore[i] - a.hp < 20), 'stun did not save the marked person');
    await capture(`9-stunned-${size}`);

    where = `${size} result`;
    await page.evaluate(() => { window.__RAIL.state.expedition.foes.forEach(f => { f.hp = Math.min(f.hp, 1); }); });
    for (let i = 0; i < 4 && !(await fight()).outcome; i++) { await menu(); const at = (await fight()).activeActor; await page.keyboard.press('s'); await page.waitForFunction(i => { const x = window.__RAIL.state.expedition; return x.outcome || (!x.pending && x.activeActor !== i); }, at); }
    await page.locator('.rv-exp-result').waitFor({ state: 'visible' });
    check(await page.evaluate(() => window.__RAIL.state.route.encounters[0].status === 'cleared'), 'track not cleared');
    await capture(`10-victory-${size}`);
  }
  for (const [w, h] of [[800, 600], [844, 450]]) {
    where = `${w}x${h}`; await reach(w, h, WORKSHOP); await letHimMark(); await capture(`3-marked-${w}x${h}`);
  }
  // Full motion once, with a reload while the mark is live.
  where = 'motion + reload';
  await reach(1280, 720, GUNLINE);
  await page.evaluate(() => window.__RAIL.ctx.settings.set({ reducedMotion: false }));
  const who = await letHimMark();
  await page.waitForTimeout(400); await capture('11-marked-full-motion');
  const before = await badge();
  await page.evaluate(() => { const R = window.__RAIL; R.ctx.settings.writeSave(R.sim.serialize()); });
  await page.reload({ waitUntil: 'commit' }); await page.waitForFunction(() => window.__RAIL?.ready && window.__RAIL.view, null, { timeout: 90000 });
  await page.evaluate(() => { if (!window.__RAIL.ctx.continueRun()) throw Error('Continue failed'); });
  await menu();
  check(await marked() === who && JSON.stringify(await badge()) === JSON.stringify(before), 'mark changed across reload');
} catch (e) { failures.push(`${where}: ${e.stack ?? e}`); await page.screenshot({ path: `${out}/failure.png` }).catch(() => {}); }
finally {
  await browser.close();
  fs.writeFileSync(`${out}/results.json`, JSON.stringify({ errors, failures, samples }, null, 2));
  console.log(JSON.stringify({ errors, failures, samples: samples.length }, null, 2));
  if (errors.length || failures.length) process.exitCode = 1;
}
