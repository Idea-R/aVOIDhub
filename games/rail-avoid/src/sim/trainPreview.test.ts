import { describe, expect, it } from 'vitest';
import { EventBus } from '../core/events';
import type { CarType, SimState } from '../core/types';
import type { SimContext } from './api';
import { createSim } from './sim';
import { makeCar, recomputeCapacity } from './helpers';
import { addCrew, computeTrail, updateTrain } from './train';
import { previewTrain, readTrain, describeChange, powerShares, type TrainOp } from '../core/trainPreview';

type Sim = ReturnType<typeof createSim>;

/** A train parked at a yard with exactly these cars behind the locomotive. */
function yard(types: CarType[], res: Partial<SimState['train']['resources']> = {}) {
  const sim = createSim(12345, new EventBus());
  const ctx = (sim as unknown as { ctx: SimContext }).ctx;
  const s = sim.state, t = s.train;
  const stop = s.settlements.find(x => x.type !== 'start')!;
  Object.assign(stop, { type: 'yard', visited: true, consumed: false });
  s.route.path = [[stop.col, stop.row]];
  Object.assign(t, { routeIndex: 0, progress: 0, stopped: true, stopReason: 'settlement', stopTimer: 0 });
  Object.assign(s.weather, { kind: 'clear', intensity: 0 });
  s.phase = 'shop';
  t.cars = [t.cars[0], ...types.map(x => makeCar(s, x))];
  recomputeCapacity(s);
  Object.assign(t.resources, { scrap: 60, ammo: 50, ...res });
  computeTrail(s);
  return { sim, ctx, s, t };
}

function commit(sim: Sim, op: TrainOp): boolean {
  switch (op.kind) {
    case 'buy': return sim.buyCar(op.type, op.insertAt);
    case 'sell': return sim.sellCar(op.index);
    case 'upgrade': return sim.upgradeCar(op.index);
    case 'loco': return sim.upgradeLoco(op.track);
    case 'move': return sim.moveCar(op.from, op.to);
    case 'detach': return sim.detachFrom(op.index);
  }
}

function deepFreeze<T>(v: T, seen = new Set<unknown>()): T {
  if (v && typeof v === 'object' && !seen.has(v)) { seen.add(v); Object.freeze(v); for (const x of Object.values(v)) deepFreeze(x, seen); }
  return v;
}

const texts = (sim: Sim, op: TrainOp): string[] => previewTrain(sim.state, op)!.effects.map(e => e.text);

/** Preview, commit through the public API, then let the live simulation tick and compare what it produced. */
function expectTruth(f: ReturnType<typeof yard>, op: TrainOp) {
  const { sim, ctx, s, t } = f;
  const start = readTrain(s);
  const preview = previewTrain(s, op)!;
  expect(preview).not.toBeNull();
  expect(commit(sim, op)).toBe(true);
  expect(readTrain(s)).toEqual(preview.after);
  expect(describeChange(start, readTrain(s))).toEqual(preview.effects);
  expect(t.totalPowerGen).toBe(preview.after.powerMade);
  expect(t.totalPowerUse).toBe(preview.after.powerUsed);
  expect(t.resources.ammo).toBeCloseTo(preview.after.ammo, 2);
  // the live train, not another reading of a copy
  for (const c of t.cars) { c.heat = 60; c.workTimer = 0; c.derived.activity = 1; }
  s.phase = 'running'; ctx.dt = 0.05;
  updateTrain(ctx, () => undefined);
  expect(t.cars.map(c => c.id)).toEqual(preview.after.cars.map(c => c.id));
  t.cars.forEach((c, i) => {
    const p = preview.after.cars[i];
    if (p.power !== null) expect(c.derived.powerRatio).toBeCloseTo(p.power, 3);
    if (p.stocked !== null) expect(c.derived.hasAmmoSupply).toBe(p.stocked);
    expect((c.heat - 60) / 0.05).toBeCloseTo(p.heat, 1);
    if (p.stall !== undefined) expect(c.workTimer > 0).toBe(p.stall === null);
  });
  return preview;
}

describe('train change preview equals the committed result', () => {
  const MIX: CarType[] = ['gatling', 'radiator', 'cannon', 'foundry', 'boiler', 'barracks', 'coach', 'tesla', 'reactor']; // a full train with the locomotive
  const rich = { scrap: 5000, ammo: 80 };
  it.each(['cannon', 'tesla', 'boiler', 'reactor', 'radiator', 'foundry', 'cargo', 'barracks', 'flamethrower', 'coach', 'flak'] as CarType[])('buying a %s', type => {
    const f = yard(MIX.slice(0, 7), rich);
    f.t.resources.scrap = 5000;
    expectTruth(f, { kind: 'buy', type });
  });
  it('a purchase that slots in ahead of the caboose', () => {
    const p = expectTruth(yard(['gatling', 'boiler', 'caboose']), { kind: 'buy', type: 'radiator' });
    expect(p.after.cars.map(c => c.type)).toEqual(['locomotive', 'gatling', 'boiler', 'radiator', 'caboose']);
  });
  it.each(MIX.map((type, i) => [type, i + 1] as const))('upgrading and selling the %s', (_, index) => {
    for (const kind of ['upgrade', 'sell'] as const) { const f = yard(MIX, rich); f.t.resources.scrap = 5000; expectTruth(f, { kind, index }); }
  });
  it.each(['speed', 'power', 'frame', 'crew'] as const)('the locomotive %s track', track => {
    const f = yard(MIX, rich); f.t.resources.scrap = 5000; expectTruth(f, { kind: 'loco', track });
  });
  it('every possible move and detach, with crew aboard', () => {
    const n = MIX.length;
    const ops: TrainOp[] = [];
    for (let from = 1; from <= n; from++) { ops.push({ kind: 'detach', index: from }); for (let to = 1; to <= n; to++) if (to !== from) ops.push({ kind: 'move', from, to }); }
    for (const op of ops) {
      const f = yard(MIX);
      f.sim.assignCrew(addCrew(f.s, 'engineer').id, 5);
      f.sim.assignCrew(addCrew(f.s, 'quartermaster').id, 7);
      expectTruth(f, op);
    }
  });
});

describe('what the player is told', () => {
  it('a gun that loses its ammo supplier by detaching', () => {
    const f = yard(['gatling', 'boiler', 'foundry']);
    const p = expectTruth(f, { kind: 'detach', index: 3 });
    expect(p.before.suppliers).toHaveLength(1); expect(p.after.suppliers).toHaveLength(0);
    expect(p.effects).toContainEqual({ kind: 'ammo', tone: 'bad', text: 'No supplier: nothing aboard makes ammo now. 1 gun on 50 shared ammo.' });
  });
  it('a supplier that stops because it is moved out of reach of power', () => {
    const f = yard(['gatling', 'coach', 'foundry', 'coach']);
    const lines = expectTruth(f, { kind: 'move', from: 3, to: 4 }).effects.map(e => e.text);
    expect(lines).toContain('No power: Foundry. No working generator within 3 cars.');
    expect(lines).toContain('Foundry stops: no power');
    expect(lines.some(l => l.startsWith('No supplier:'))).toBe(true);
  });
  it('a supplier starved of scrap by the purchase itself', () => {
    const lines = expectTruth(yard(['gatling', 'foundry'], { scrap: 20 }), { kind: 'buy', type: 'cargo' }).effects.map(e => e.text);
    expect(lines).toContain('Foundry stops: no scrap');
    expect(lines.some(l => /power/i.test(l))).toBe(false);
  });
  it('a train that goes short of power', () => {
    const f = yard(['cannon', 'gatling'], { scrap: 100 }); // 5 of 8 used
    f.t.resources.scrap = 100;
    const p = expectTruth(f, { kind: 'buy', type: 'tesla' });
    expect(p.after.cars.find(c => c.type === 'cannon')!.power).toBeCloseTo(0.8);
    expect(p.effects.map(e => e.text)).toEqual(expect.arrayContaining([
      'Low power: Cannon Car, Gatling Turret 100% → 80%', 'Low power: Tesla Coil at 80%',
      'Will not fire without full power: Tesla Coil', 'Train power: 5 → 10 used, 8 made',
    ]));
  });
  it('separates an empty stock from a missing supplier and from missing power', () => {
    const f = yard(['gatling', 'cargo', 'coach', 'cannon'], { ammo: 2 });
    const now = readTrain(f.s);
    expect(now.cars[1]).toMatchObject({ stocked: true, power: 1 });
    expect(now.cars[4]).toMatchObject({ stocked: false, power: 0 });
    const lines = texts(f.sim, { kind: 'move', from: 4, to: 3 });
    expect(lines).toContain('More power: Cannon Car 0% → 100%');
    expect(lines.some(l => /stock|supplier/i.test(l))).toBe(false); // still dry, so not news
  });
  it('names the radiator link gained and lost', () => {
    const f = yard(['radiator', 'coach', 'flamethrower']);
    expect(texts(f.sim, { kind: 'move', from: 3, to: 2 }).some(l => /^Heat: Flamethrower \+3 → 0\/s when working, beside Radiator Car$/.test(l))).toBe(true);
    expectTruth(f, { kind: 'move', from: 3, to: 2 });
    f.s.phase = 'shop';
    expect(texts(f.sim, { kind: 'move', from: 2, to: 3 }).some(l => /^Heat: Flamethrower 0 → \+3\/s when working, no longer beside Radiator Car$/.test(l))).toBe(true);
  });
  it('names marine cover and reactor blast links', () => {
    const f = yard(['coach', 'cargo', 'barracks', 'reactor', 'scout']);
    expect(texts(f.sim, { kind: 'move', from: 3, to: 5 })).toEqual(expect.arrayContaining([expect.stringMatching(/^Boarder defence: Cargo Hold, Reactor Car 9 → 0\/s$/)]));
    expect(texts(f.sim, { kind: 'move', from: 4, to: 5 })).toEqual(expect.arrayContaining([expect.stringMatching(/^Out of Reactor Car blast: Barracks$/)]));
  });
  it('stays quiet when nothing changes, and returns null when the change is refused', () => {
    const f = yard(['coach', 'coach', 'cargo', 'cargo']);
    expect(previewTrain(f.s, { kind: 'move', from: 3, to: 4 })!.effects).toEqual([]);
    expect(previewTrain(f.s, { kind: 'loco', track: 'crew' })!.effects).toEqual([]);
    f.t.resources.scrap = 0;
    expect(previewTrain(f.s, { kind: 'buy', type: 'cannon' })).toBeNull();
    expect(previewTrain(f.s, { kind: 'move', from: 0, to: 1 })).toBeNull();
    expect(previewTrain(f.s, { kind: 'detach', index: 0 })).toBeNull();
    f.s.phase = 'running'; f.t.stopped = false;
    expect(previewTrain(f.s, { kind: 'move', from: 1, to: 2 })).toBeNull();
  });
});

describe('previewing is free of side effects', () => {
  it('writes nothing to a frozen live state, draws no random numbers and sends no events', () => {
    const f = yard(['gatling', 'foundry', 'reactor', 'coach', 'boiler', 'barracks'], { scrap: 60 });
    f.t.cars[1].onFire = true; f.t.cars[1].heat = 110;
    f.t.cars[4].passengers = f.t.passengers = 6; f.t.morale = 0; f.t.resources.food = 0;
    const heard: string[] = [];
    f.sim.bus.emit = (name => { heard.push(name); }) as typeof f.sim.bus.emit;
    const rng = f.ctx.rng, dice = () => [rng.world.state, rng.waves.state, rng.events.state, rng.combat.state];
    const json = JSON.stringify(f.s), rolled = dice();
    deepFreeze(f.s);
    const ops: TrainOp[] = [{ kind: 'buy', type: 'gatling' }, { kind: 'sell', index: 4 }, { kind: 'upgrade', index: 1 }, { kind: 'loco', track: 'power' }, { kind: 'move', from: 2, to: 5 }, { kind: 'detach', index: 3 }];
    for (const op of ops) expect(previewTrain(f.s, op), op.kind).not.toBeNull();
    powerShares(f.s);
    f.sim.bus.flush();
    expect(JSON.stringify(f.s)).toBe(json); expect(dice()).toEqual(rolled); expect(heard).toEqual([]);
  });
  it('gives the same continuation whether or not the player looked', () => {
    const run = (look: boolean): string => {
      const f = yard(['gatling', 'foundry', 'coach']);
      if (look) for (let i = 1; i < 4; i++) { previewTrain(f.s, { kind: 'detach', index: i }); previewTrain(f.s, { kind: 'buy', type: 'flak' }); }
      f.sim.closeShop();
      for (let i = 0; i < 400; i++) f.sim.update(0.05);
      return JSON.stringify(JSON.parse(f.sim.serialize()).state);
    };
    expect(run(true)).toBe(run(false));
  });
  it('reports power for a parked train that has not ticked since the change', () => {
    const f = yard(['cannon', 'gatling'], { scrap: 100 });
    f.t.resources.scrap = 100;
    f.sim.buyCar('tesla');
    expect(f.t.cars[3].derived.powerRatio).toBe(1); // stale until departure
    expect(powerShares(f.s).get(f.t.cars[3].id)).toBeCloseTo(0.8);
  });
});
