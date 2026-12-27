import { beforeEach, describe, expect, it } from 'vitest';
import { EventBus, type GameEvents } from '../core/events';
import { REGION_W } from '../core/config';
import type { SimContext } from './api';
import { createSim } from './sim';
import { initBoss, updateBosses } from './bosses';
import { updateMovement } from './train';

const TRIGGER = 2 * REGION_W - 3;
const ROW = 12;

// One generated world for the whole file; only the module under test runs, with the locomotive placed by column.
const bus = new EventBus();
const sim = createSim(7, bus);
const ctx = (sim as unknown as { ctx: SimContext }).ctx;
let notices: Array<GameEvents['ui:notify']> = [];
let spawned = 0;
// the UI knows this notice by its id alone, so the tests do too
bus.on('ui:notify', e => { if (e.id === 'iron_wagon') notices.push(e); });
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
    expect(notices[0].text).toMatch(/Iron Wagon/);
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
    expect(save).not.toContain('iron_wagon'); // the notice itself is never part of a save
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

describe('burning scrap notice', () => {
  it('carries its id, once per shortage', () => {
    const sent: Array<GameEvents['ui:notify']> = [];
    const off = bus.on('ui:notify', e => { sent.push(e); });
    const t = sim.state.train;
    sim.state.route.path = [[10, ROW], [11, ROW], [12, ROW]];
    Object.assign(t, { routeIndex: 0, progress: 0, stopped: false, stopReason: 'none', speed: 0.5, burningScrap: false });
    t.resources.coal = 0; t.resources.scrap = 50;
    for (let i = 0; i < 3; i++) { updateMovement(ctx, () => {}); bus.flush(); }
    off();
    expect(t.burningScrap).toBe(true);
    expect(sent).toEqual([{ text: 'Out of coal — burning scrap', kind: 'warn', id: 'burning_scrap' }]);
  });
});
