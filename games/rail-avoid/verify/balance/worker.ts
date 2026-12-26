/** Bundled by run.mjs and executed in a child process: plays each seed, prints one JSON line per run. */
import { EventBus } from '../../src/core/events';
import { createSim } from '../../src/sim/sim';
import type { ResourceKey } from '../../src/core/types';
import { decide, DECISION_STEPS, type Policy } from './player';

const [policy, endCol, maxSeconds, ...seeds] = process.argv.slice(2);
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

  let timedOut = true, crash: string | null = null;
  for (let i = 0; sim.state.time < LIMIT && i < LIMIT * 100; i++) {
    const s = sim.state, t = s.train;
    if (s.phase === 'defeat' || s.phase === 'victory' || col() >= END) { timedOut = false; break; }
    if (i % DECISION_STEPS[policy as Policy] === 0) decide(sim, policy as Policy);
    const before = s.time;
    try { sim.update(0.05); } catch (e) { crash = String(e); break; }
    const dt = s.time - before;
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
  process.stdout.write(JSON.stringify({
    seed, policy, crash, reached: !crash && col() >= END && s.phase !== 'defeat', col: col(), seconds: Math.round(s.time),
    defeat: crash ? `GAME CRASH ${crash}` : s.phase === 'defeat' ? s.defeatReason : timedOut ? 'time limit' : null,
    firstLoss: losses[0] ?? null, losses, carsLost: s.stats.carsLost, carsLostZone1: lostBeforeZone2, carsLostZone2: lostAtZone2End - lostBeforeZone2,
    carsLeft: s.train.cars.length, hulls: s.train.cars.map(c => `${c.type}:${pct(c.hp / c.maxHp)}%`),
    zone2, starved, noRouteSeconds: Math.round(noRoute), fieldRepairSeconds: Math.round(fieldRepair),
    minVoid: Math.round(minVoid), minVoidCol, minVoidZone2: Number.isFinite(minVoidZone2) ? Math.round(minVoidZone2) : null,
    damage: damage.map(d => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Math.round(v)]))),
    kills: s.stats.kills, waves: s.director.waveCount, resources: Object.fromEntries(KEYS.map(k => [k, Math.round(s.train.resources[k])])),
  }) + '\n');
}
