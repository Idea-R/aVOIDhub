import { beforeEach, describe, expect, it } from 'vitest';
import { EventBus } from '../core/events';
import { REGION_W } from '../core/config';
import type { SimContext } from './api';
import { createSim } from './sim';
import { initBoss, updateBosses } from './bosses';

const TRIGGER = 2 * REGION_W - 3;
const ROW = 12;

// One generated world for the whole file; only the boss module runs, with the locomotive placed by column.
const bus = new EventBus();
const sim = createSim(7, bus);
const ctx = (sim as unknown as { ctx: SimContext }).ctx;
let notices: Array<{ text: string; kind: string }> = [];
let spawned = 0;
bus.on('ui:notify', e => { if (e.text.includes('Iron Wagon')) notices.push(e); });
bus.on('boss:spawn', () => { spawned++; });

function at(col: number): void {
  sim.state.route.path = [[col, ROW], [col + 1, ROW]];
  sim.state.train.routeIndex = 0;
  updateBosses(ctx);
  bus.flush();
}

beforeEach(() => {
  sim.state.boss = { ...initBoss(), loopTiles: sim.state.boss.loopTiles };
  sim.state.enemies = [];
  sim.state.log = [];
  notices = [];
  spawned = 0;
});

describe('Iron Wagon advance notice', () => {
  it('names the threat and the preparation once, well before the fight', () => {
    let noticeCol = -1;
    for (let col = REGION_W; col < TRIGGER; col++) {
      at(col); at(col);
      if (noticeCol < 0 && notices.length) noticeCol = col;
    }
    expect(notices).toHaveLength(1);
    expect(notices[0].kind).toBe('warn');
    expect(notices[0].text).toMatch(/repair/i);
    expect(notices[0].text).toMatch(/cannon/i);
    expect(TRIGGER - noticeCol).toBeGreaterThanOrEqual(30);
    expect(sim.state.log.map(l => l.text)).toContain(notices[0].text);
    expect(spawned).toBe(0);
    at(TRIGGER);
    expect(spawned).toBe(1);
    expect(sim.state.boss).toMatchObject({ active: true, type: 'boss_wagon', timer: 0 });
  });

  it('is not repeated after reversing or loading a save', () => {
    at(TRIGGER - 5); at(REGION_W); at(TRIGGER - 5);
    expect(notices).toHaveLength(1);
    const save = sim.serialize();
    sim.state.boss = initBoss();
    expect(sim.restore(save)).toBe(true);
    at(TRIGGER - 4);
    expect(notices).toHaveLength(1);
  });

  it('stays silent once the wagon is beaten and before later bosses', () => {
    sim.state.boss.defeated.push('boss_wagon');
    for (let col = REGION_W; col < 3 * REGION_W - 3; col++) at(col);
    expect(notices).toHaveLength(0);
    expect(spawned).toBe(0);
  });

  it('draws no combat randomness, so it cannot shift a seeded run', () => {
    const before = JSON.stringify(ctx.rng.combat);
    at(TRIGGER - 5);
    expect(notices).toHaveLength(1);
    expect(JSON.stringify(ctx.rng.combat)).toBe(before);
    ctx.rng.combat.next();
    expect(JSON.stringify(ctx.rng.combat)).not.toBe(before);
  });
});
