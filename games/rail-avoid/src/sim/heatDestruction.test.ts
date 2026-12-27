import { describe, expect, it } from 'vitest';
import { EventBus } from '../core/events';
import { createSim } from './sim';
import { propagate } from './train';
import type { SimContext } from './api';

/** One heat tick on a train where the chosen cars are burning with almost no hull left. */
function burn(indices: number[], prepare?: (sim: ReturnType<typeof createSim>) => void) {
  const sim = createSim(12345, new EventBus());
  prepare?.(sim);
  const t = sim.state.train;
  for (const i of indices) Object.assign(t.cars[i], { hp: 0.01, heat: 110, onFire: true });
  const before = [...t.cars];
  const ctx = (sim as unknown as { ctx: SimContext }).ctx;
  ctx.dt = 0.05;
  propagate(ctx);
  return { sim, before };
}

describe('cars destroyed by fire during the heat pass', () => {
  it('does not crash when the last car burns out', () => {
    const last = createSim(12345, new EventBus()).state.train.cars.length - 1;
    const { sim, before } = burn([last]);
    expect(sim.state.train.cars).toEqual(before.slice(0, last));
    expect(sim.state.stats.carsLost).toBe(1);
  });

  it('gives each surviving car behind the gap its own heat, not its neighbour\'s', () => {
    const { sim, before } = burn([2], s => {
      s.state.train.cars.forEach(c => { c.heat = 0; });
      s.state.train.cars[4].heat = 50;
    });
    const { cars } = sim.state.train;
    expect(cars).not.toContain(before[2]);
    expect(cars).toContain(before[4]);
    // Car 4 cools and sheds heat; it must never receive car 3's incoming heat.
    expect(before[4].heat).toBeLessThan(50);
    expect(before[3].heat).toBeGreaterThan(0);
  });

  it('survives several cars burning out in one tick', () => {
    const { sim, before } = burn([1, 3, 5]);
    for (const i of [1, 3, 5]) expect(sim.state.train.cars).not.toContain(before[i]);
    expect(sim.state.stats.carsLost).toBe(3);
  });
});

describe('reactor explosions', () => {
  it('removes the reactor and the neighbour it kills, and no other car', () => {
    const { sim, before } = burn([3], s => {
      Object.assign(s.state.train.cars[3], { type: 'reactor' });
      s.state.train.cars[2].hp = 1;
      Object.assign(s.state.train.cars[4], { hp: 500, maxHp: 500 });
    });
    const { cars } = sim.state.train;
    expect(cars).toEqual(before.filter((_, i) => i !== 2 && i !== 3));
    expect(sim.state.stats.carsLost).toBe(2);
  });
});
