/** Bundled by run.mjs and executed in a child process: plays each seed, prints one JSON line per run. */
import { EventBus } from '../../src/core/events';
import { createSim } from '../../src/sim/sim';
import type { ResourceKey } from '../../src/core/types';
import { decide, DECISION_STEPS, type Policy } from './player';

const [policy, endCol, maxSeconds, heedArg, ...seeds] = process.argv.slice(2);
const END = Number(endCol), LIMIT = Number(maxSeconds);
const KEYS: ResourceKey[] = ['coal', 'scrap', 'ammo', 'rails', 'food'];
const pct = (n: number) => Math.round(n * 100);

for (const seed of seeds.map(Number)) {
  const bus = new EventBus();
  const sim = createSim(seed, bus);
  const col = () => sim.state.route.path[sim.state.train.routeIndex][0];
  const starved: Partial<Record<ResourceKey, { t: number; col: number; seconds: number }>> = {};
  const losses: Array<{ type: string; t: number; col: number; source: string }> = [];
  const damage: Array<Record<string, number>> = [{}, {}, {}, {}];
  let lastSource = '', minVoid = Infinity, minVoidCol = 0, minVoidZone2 = Infinity, noRoute = 0, fieldRepair = 0, lostBeforeZone2 = 0, lostAtZone2End = -1;
  let zone2: null | { t: number; cars: number; hull: number; coal: number; scrap: number; ammo: number } = null;
  bus.on('train:damage', e => { lastSource = e.source; const d = damage[sim.state.region]; d[e.source] = (d[e.source] ?? 0) + e.amount; });
  bus.on('car:destroyed', e => losses.push({ type: e.type, t: Math.round(sim.state.time), col: col(), source: lastSource }));

  // Boss encounter record: what hurt the train, when, and in what state it arrived.
  type Tally = Record<string, number>;
  interface Fight { type: string; t: number; col: number; endCol: number; outcome: string; seconds: number; stopped: number; ammoOut: number; cannonSeconds: number; cannonOnBoss: number;
    phases: number[]; rams: number; ramsOnLoco: number; shells: number; bossHp: number; carsLost: number; start: Tally; end: Tally; damage: Tally; loco: Tally; dealt: Tally }
  const fights: Fight[] = [];
  let fight: Fight | null = null, bossId: string | null = null, lastHit = { carIndex: -1, amount: 0 }, defeatSource: string | null = null;
  let notice: null | { t: number; col: number } = null;
  bus.on('ui:notify', e => { if (!notice && !sim.state.boss.active && e.text.startsWith('The Iron Wagon hunts')) notice = { t: Math.round(sim.state.time), col: col() }; });
  const add = (m: Tally, k: string, n: number) => { m[k] = (m[k] ?? 0) + n; };
  const vitals = (): Tally => {
    const t = sim.state.train, has = (k: string) => t.cars.filter(c => c.type === k).length;
    return { cars: t.cars.length, loco: Math.round(t.cars[0].hp), locoMax: t.cars[0].maxHp, hull: pct(t.cars.reduce((a, c) => a + c.hp / c.maxHp, 0) / t.cars.length),
      cannon: has('cannon'), gatling: has('gatling'), barracks: has('barracks'), ammo: Math.round(t.resources.ammo), scrap: Math.round(t.resources.scrap), night: Number(sim.state.isNight) };
  };
  bus.on('train:damage', e => {
    lastHit = e;
    if (e.carIndex === 0) defeatSource = e.source;
    if (fight) for (const m of e.carIndex === 0 ? [fight.damage, fight.loco] : [fight.damage]) add(m, e.source, e.amount);
  });
  bus.on('enemy:ram', e => { // emitted straight after its own train:damage
    if (!fight || e.id !== bossId) return;
    fight.rams++;
    if (e.carIndex === 0) fight.ramsOnLoco++;
    for (const m of e.carIndex === 0 ? [fight.damage, fight.loco] : [fight.damage]) { add(m, 'ram', -lastHit.amount); add(m, 'bossRam', lastHit.amount); }
  });
  bus.on('projectile:explode', e => { if (fight && e.kind === 'enemy_shell') fight.shells++; });
  bus.on('enemy:hit', e => { if (fight && e.id === bossId) add(fight.dealt, e.damageClass, e.amount); });
  const trackBoss = (dt: number) => {
    const s = sim.state, t = s.train;
    if (!fight && s.boss.active) {
      bossId = s.boss.enemyId;
      fight = { type: s.boss.type!, t: Math.round(s.time), col: col(), endCol: col(), outcome: 'unfinished', seconds: 0, stopped: 0, ammoOut: 0, cannonSeconds: 0, cannonOnBoss: 0,
        phases: [], rams: 0, ramsOnLoco: 0, shells: 0, bossHp: 0, carsLost: -s.stats.carsLost, start: vitals(), end: vitals(), damage: {}, loco: {}, dealt: {} };
      fights.push(fight);
    }
    if (!fight) return;
    fight.endCol = col(); fight.end = vitals();
    if (s.boss.active && s.phase !== 'defeat') {
      fight.seconds += dt;
      if (t.stopped) fight.stopped += dt;
      if (t.resources.ammo < 4) fight.ammoOut += dt;
      for (const c of t.cars) if (c.type === 'cannon') { fight.cannonSeconds += dt; if (c.derived.targetEnemyId === bossId) fight.cannonOnBoss += dt; }
      while (fight.phases.length < s.boss.phase) fight.phases.push(Math.round(fight.seconds));
      fight.bossHp = Math.round(s.enemies.find(e => e.id === bossId)?.hp ?? 0);
      return;
    }
    fight.outcome = s.phase === 'defeat' ? 'defeat' : (s.stats.kills[fight.type] ?? 0) > 0 ? 'killed' : 'outran';
    fight.carsLost += s.stats.carsLost;
    fight = null; bossId = null;
  };

  let timedOut = true, crash: string | null = null;
  for (let i = 0; sim.state.time < LIMIT && i < LIMIT * 100; i++) {
    const s = sim.state, t = s.train;
    if (s.phase === 'defeat' || s.phase === 'victory' || col() >= END) { timedOut = false; break; }
    if (i % DECISION_STEPS[policy as Policy] === 0) decide(sim, policy as Policy, heedArg === 'heed' && !!notice && !s.boss.defeated.length && !s.boss.active);
    const before = s.time;
    try { sim.update(0.05); } catch (e) { crash = String(e); break; }
    const dt = s.time - before;
    trackBoss(dt);
    if (dt <= 0) continue;
    // Counted from the sim's own total, so cars shed by a coupling split are included.
    if (col() < 40) lostBeforeZone2 = s.stats.carsLost;
    if (col() < 80) lostAtZone2End = s.stats.carsLost;
    if (!zone2 && col() >= 40) zone2 = {
      t: Math.round(s.time), cars: t.cars.length, hull: pct(t.cars.reduce((a, c) => a + c.hp / c.maxHp, 0) / t.cars.length),
      coal: Math.round(t.resources.coal), scrap: Math.round(t.resources.scrap), ammo: Math.round(t.resources.ammo),
    };
    for (const k of KEYS) {
      if (t.resources[k] >= (k === 'food' && t.passengers <= 0 ? -1 : k === 'coal' ? 0.5 : 1)) continue;
      const x = (starved[k] ??= { t: Math.round(s.time), col: col(), seconds: 0 });
      x.seconds += dt;
    }
    if (t.stopped && (t.stopReason === 'no_route' || t.stopReason === 'junction')) noRoute += dt;
    if (t.service?.repairing) fieldRepair += dt;
    const v = sim.voidDistance();
    if (v < minVoid) { minVoid = v; minVoidCol = col(); }
    if (col() >= 40 && v < minVoidZone2) minVoidZone2 = v;
  }
  const s = sim.state;
  for (const x of Object.values(starved)) x.seconds = Math.round(x.seconds);
  for (const f of fights) {
    for (const k of ['seconds', 'stopped', 'ammoOut', 'cannonSeconds', 'cannonOnBoss'] as const) f[k] = Math.round(f[k]);
    for (const m of [f.damage, f.loco, f.dealt]) for (const k of Object.keys(m)) m[k] = Math.round(m[k]);
  }
  process.stdout.write(JSON.stringify({
    seed, policy, crash, reached: !crash && col() >= END && s.phase !== 'defeat', col: col(), seconds: Math.round(s.time),
    defeat: crash ? `GAME CRASH ${crash}` : s.phase === 'defeat' ? s.defeatReason : timedOut ? 'time limit' : null,
    firstLoss: losses[0] ?? null, losses, carsLost: s.stats.carsLost, carsLostZone1: lostBeforeZone2, carsLostZone2: lostAtZone2End - lostBeforeZone2,
    carsLeft: s.train.cars.length, hulls: s.train.cars.map(c => `${c.type}:${pct(c.hp / c.maxHp)}%`),
    zone2, starved, noRouteSeconds: Math.round(noRoute), fieldRepairSeconds: Math.round(fieldRepair),
    minVoid: Math.round(minVoid), minVoidCol, minVoidZone2: Number.isFinite(minVoidZone2) ? Math.round(minVoidZone2) : null,
    damage: damage.map(d => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Math.round(v)]))),
    notice, fights, defeatSource: s.phase === 'defeat' ? defeatSource : null, kills: s.stats.kills, waves: s.director.waveCount, resources: Object.fromEntries(KEYS.map(k => [k, Math.round(s.train.resources[k])])),
  }) + '\n');
}
