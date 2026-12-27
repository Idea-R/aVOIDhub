/** Defects found by verify/balance/soak, each reduced to the smallest run that shows it. */
import { describe, expect, it } from 'vitest';
import { EventBus } from '../core/events';
import { HEX_R } from '../core/config';
import { edgeKey, hexToWorld, neighbors } from '../core/hex';
import type { SimContext } from './api';
import { damageCar, killEnemy, spawnEnemy } from './helpers';
import { createSim } from './sim';

type Point = [number, number];
type Sim = ReturnType<typeof createSim>;
const ctxOf = (sim: Sim) => (sim as unknown as { ctx: SimContext }).ctx;

/** Open plains with only the given pre-laid track and one stop on it; the train starts at the first tile. */
function line(rails: Point[], stop: Point, branch?: Point) {
  const bus = new EventBus(), sim = createSim(12345, bus), s = sim.state;
  for (const t of s.tiles) { t.terrain = 'plains'; t.void = false; t.settlementId = null; }
  s.route.railLinks = rails.slice(1).map((p, i) => edgeKey(...rails[i], ...p));
  if (branch) s.route.railLinks.push(edgeKey(...stop, ...branch));
  s.route.builtLinks = []; s.route.path = [rails[0]]; s.train.routeIndex = 0; s.train.progress = 0;
  const town = s.settlements.find(x => x.type === 'village')!;
  Object.assign(town, { col: stop[0], row: stop[1], visited: false, consumed: false });
  s.tiles[stop[1] * s.mapW + stop[0]].settlementId = town.id;
  s.director.nextWaveIn = 1e6;
  return { sim, bus, s, town };
}

describe('a stop at the end of the plan', () => {
  const rails: Point[] = [[10, 10], [11, 10], [12, 10], [13, 10], [14, 10]], stop: Point = [12, 10];
  const forks = neighbors(...stop).filter(([c, r]) => !rails.some(p => p[0] === c && p[1] === r));
  it.each([['one track leads on', undefined], ['the track forks', forks[0]]] as Array<[string, Point | undefined]>)('holds the train as any other stop does when %s', (_, branch) => {
    const { sim, bus, s, town } = line(rails, stop, branch);
    const stops: string[] = []; bus.on('train:stop', e => { stops.push(e.reason); });
    expect(sim.planPathTo(...stop).ok).toBe(true);
    for (let i = 0; i < 1200 && !town.visited; i++) sim.update(0.05);
    expect(town.visited).toBe(true);
    expect(s.train).toMatchObject({ stopped: true, stopReason: 'settlement' });
    expect(sim.canService()).toBe(true);
    expect(stops).toEqual(['settlement']);
    for (let i = 0; i < 100; i++) sim.update(0.05);
    expect(s.train.stopReason).toBe('settlement');
    expect(s.train.stopPressure).toBe(0);
    // and it still leaves by itself
    for (let i = 0; i < 400; i++) sim.update(0.05);
    if (branch) expect(s.train.stopReason).toBe('junction');
    else expect(s.route.path[s.train.routeIndex][0]).toBeGreaterThan(stop[0]);
  });
});

describe('the way out after the Void Maw', () => {
  function beaten() {
    const bus = new EventBus(), sim = createSim(12345, bus), s = sim.state;
    sim.debug.godTrain(); sim.debug.invulnerable(true); sim.debug.spawnBoss('boss_maw');
    sim.update(0.05);
    const gate = s.settlements.find(x => x.type === 'terminus')!;
    const near = neighbors(gate.col, gate.row).find(([c]) => c < gate.col)!;
    s.void.rifts.push({ col: near[0], row: near[1], radius: HEX_R * 3.2, openAt: s.time, id: 'rift_test', opened: true });
    for (let i = 0; i < 10; i++) sim.update(0.05);
    return { sim, bus, s, gate, tile: s.tiles[gate.row * s.mapW + gate.col] };
  }
  it('is not left inside a rift the Maw tore', () => {
    const { sim, bus, s, gate, tile } = beaten();
    expect(tile.void).toBe(true); // the fight itself is unchanged: rifts still swallow track and the gate
    expect(gate.consumed).toBe(true);
    const lost = s.stats.settlementsLost;
    Object.assign(s.enemies.find(e => e.type === 'boss_maw')!, { hp: 0.01, burning: 5 });
    for (let i = 0; i < 20 && !s.boss.gateOpen; i++) sim.update(0.05);
    expect(s.boss.gateOpen).toBe(true);
    if (s.phase === 'relic') sim.chooseRelic(0);
    sim.update(0.05);
    expect(s.void.rifts).toEqual([]);
    expect(tile.void).toBe(false);
    expect(gate.consumed).toBe(false);
    expect(s.stats.settlementsLost).toBe(lost - 1);
    let won = 0; bus.on('run:victory', () => { won++; });
    for (let i = 0; i < 2400 && s.phase === 'running'; i++) { if (i % 10 === 0) sim.planPathTo(gate.col, gate.row); sim.update(0.05); }
    expect(s.phase).toBe('victory');
    expect(won).toBe(1);
  });
  it('is taken by a train that was already standing at the gate when it opened', () => {
    const bus = new EventBus(), sim = createSim(12345, bus), s = sim.state, gate = s.settlements.find(x => x.type === 'terminus')!;
    sim.debug.godTrain(); sim.debug.spawnBoss('boss_maw'); s.boss.active = false; s.boss.defeated.push('boss_maw'); s.enemies = [];
    let won = 0; bus.on('run:victory', () => { won++; });
    s.route.path = [neighbors(gate.col, gate.row).find(([c]) => c < gate.col)!, [gate.col, gate.row]];
    Object.assign(s.train, { routeIndex: 1, progress: 0, stopped: true, stopReason: 'junction' });
    sim.update(0.05);
    expect(s.phase).toBe('running');
    s.boss.gateOpen = true;
    for (let i = 0; i < 20; i++) sim.update(0.05);
    expect(s.phase).toBe('victory');
    expect(won).toBe(1);
  });
  it('is also reopened in a save made after the win, but not where the front has passed', () => {
    const { sim, s, tile } = beaten();
    s.boss.gateOpen = true; s.boss.active = false; s.boss.defeated.push('boss_maw'); s.enemies = [];
    const kept = createSim(1, new EventBus());
    expect(kept.restore(sim.serialize())).toBe(true);
    kept.update(0.05);
    expect(kept.state.tiles[tile.row * s.mapW + tile.col].void).toBe(false);
    s.void.front[tile.row] = hexToWorld(tile.col, tile.row).x + HEX_R;
    const late = createSim(1, new EventBus());
    late.restore(sim.serialize()); late.update(0.05);
    expect(late.state.tiles[tile.row * s.mapW + tile.col].void).toBe(true);
  });
});

it('undoing planned track gives back what it cost with Lucky Spike, not more', () => {
  const { sim, s } = line([[10, 10], [11, 10]], [30, 5]);
  s.route.railLinks = []; s.train.relics = ['lucky_spike'];
  for (const t of s.tiles) t.terrain = 'ash';
  s.train.resources.rails = 20;
  for (let i = 0; i < 5; i++) { expect(sim.planTile(11, 10)).toEqual({ ok: true, cost: 1 }); expect(sim.unplanLast().ok).toBe(true); }
  expect(s.train.resources.rails).toBe(20);
});

it('a boarder killed just after a car ahead is lost does not stay listed aboard', () => {
  const sim = createSim(12345, new EventBus()), s = sim.state, ctx = ctxOf(sim);
  sim.debug.godTrain(); s.region = 0;
  const e = spawnEnemy(ctx, 'raider', 0, 0), ridden = s.train.cars[4];
  Object.assign(e, { boardedCar: 4, state: 'boarded' });
  ridden.boarders.push(e.id);
  damageCar(ctx, 2, 1e6, 'shell');
  expect(s.train.cars.indexOf(ridden)).toBe(3);
  killEnemy(ctx, e, null);
  expect(ridden.boarders).toEqual([]);
});
