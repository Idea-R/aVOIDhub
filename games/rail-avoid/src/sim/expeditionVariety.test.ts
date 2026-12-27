import { describe, expect, it } from 'vitest';
import { EventBus } from '../core/events';
import { Rng } from '../core/rng';
import { createSim } from './sim';
import { EXPEDITION_FOES, expeditionStageRoster, startExpedition } from './expedition';
import { expeditionEnemyIntent, expeditionTargets } from '../core/expeditionRules';
import type { SimContext } from './api';

type Sim = ReturnType<typeof createSim>;
const SITE = 'debug site';
const stagesIn = (region: number) => region >= 2 ? 3 : 2;
const saved = (sim: Sim) => JSON.parse(sim.serialize()).state;
const kinds = (sim: Sim) => sim.state.expedition!.foes.map(f => f.kind);

/** Every roster a region/stage can produce across many runs. */
function seen(region: number, stage: number): Set<string> {
  return new Set(Array.from({ length: 200 }, (_, seed) => expeditionStageRoster(region, stage, { seed, siteId: SITE }).join('+')));
}
/** First run seed whose given region/stage contains the wanted foe. */
function seedWith(kind: string, region: number, stage: number): number {
  for (let seed = 1; seed < 200; seed++) if (expeditionStageRoster(region, stage, { seed, siteId: SITE }).includes(kind)) return seed;
  throw new Error(`${kind} never appears in region ${region} stage ${stage}`);
}
function begin(seed: number, region: number): Sim {
  const sim = createSim(seed, new EventBus());
  sim.state.region = region;
  sim.state.train.crew.push({ id: 'nils', name: 'Nils', specialty: 'gunner', hp: 100, carIndex: -1 }, { id: 'ines', name: 'Ines', specialty: 'medic', hp: 100, carIndex: -1 });
  sim.debug.startExpedition();
  return sim;
}
function clearStage(sim: Sim): void {
  sim.state.expedition!.foes.forEach(f => { f.hp = 1; });
  for (let i = 0; i < 40 && !sim.state.expedition!.awaitingAdvance && !sim.state.expedition!.outcome; i++) {
    if (sim.state.expedition!.pending) sim.expeditionResolve('perfect'); else sim.expeditionAction('strike');
  }
}

describe('seeded regional expedition variety', () => {
  it('is a pure function of run seed, site, region and stage', () => {
    for (let region = 0; region < 4; region++) for (let stage = 1; stage <= stagesIn(region); stage++) for (let seed = 0; seed < 20; seed++) {
      const first = expeditionStageRoster(region, stage, { seed, siteId: SITE });
      const copy = [...first]; first.push('mutated');
      expect(expeditionStageRoster(region, stage, { seed, siteId: SITE })).toEqual(copy);
    }
    const sites = new Set(Array.from({ length: 30 }, (_, i) => expeditionStageRoster(1, 1, { seed: 7, siteId: `site ${i}` }).join('+')));
    expect(sites.size).toBe(2);
  });

  it('offers exactly the authored rosters and keeps region one gentle', () => {
    const table = [0, 1, 2, 3].map(r => Array.from({ length: stagesIn(r) }, (_, i) => [...seen(r, i + 1)].sort()));
    expect(table).toEqual([
      [['thug'], ['hound+crawler']],
      [['brute', 'thug+crawler'], ['fusilier+thug']],
      [['crawler+hound'], ['shade+fusilier', 'wraith+fusilier'], ['brute+fusilier', 'sentinel+thug']],
      [['fusilier+hound', 'shade+hound'], ['shade+crawler', 'wraith+crawler'], ['brute+wraith', 'sentinel+wraith']],
    ]);
  });

  it('does not lock the stages of one run to the same variant', () => {
    const pairs = new Set(Array.from({ length: 200 }, (_, seed) => [1, 2, 3].map(st => expeditionStageRoster(3, st, { seed, siteId: SITE }).join('+')).join('|')));
    expect(pairs.size).toBe(8);
  });

  it('keeps variants near the threat of the roster they replace', () => {
    const total = (roster: string[], f: (k: string) => number) => roster.reduce((n, k) => n + f(k), 0);
    for (let region = 0; region < 4; region++) for (let stage = 1; stage <= stagesIn(region); stage++) {
      const base = expeditionStageRoster(region, stage);
      for (const key of seen(region, stage)) for (const f of [(k: string) => EXPEDITION_FOES[k].hp, (k: string) => EXPEDITION_FOES[k].atk * EXPEDITION_FOES[k].speed]) {
        const ratio = total(key.split('+'), f) / total(base, f);
        expect(ratio).toBeGreaterThanOrEqual(.8); expect(ratio).toBeLessThanOrEqual(1.2);
      }
    }
  });

  it('gives the foes roles no other foe has', () => {
    const foes = Object.entries(EXPEDITION_FOES);
    expect(foes.filter(([, f]) => f.range === 'ranged' && f.speed > 1).map(([k]) => k)).toEqual(['shade']);
    expect(Math.max(...foes.filter(([k]) => k !== 'brute').map(([, f]) => f.atk))).toBeLessThan(EXPEDITION_FOES.brute.atk);
  });

  it('draws nothing from any run RNG stream when stages are built', () => {
    const sim = begin(seedWith('brute', 1, 1), 0);
    sim.state.expedition = null; sim.state.phase = 'running'; sim.state.region = 1;
    const before = saved(sim).rngState;
    startExpedition((sim as unknown as { ctx: SimContext }).ctx, ['nils'], SITE);
    expect(kinds(sim)).toEqual(['brute']);
    expect(saved(sim).rngState).toEqual(before);
    clearStage(sim);
    const between = saved(sim).rngState;
    expect(sim.advanceExpedition(true)).toBe(true);
    expect(saved(sim).rngState).toEqual(between);
  });

  it.each([['brute', 1], ['shade', 3]] as const)('%s: a rostered fight resolves exactly as previewed', (kind, region) => {
    const sim = begin(seedWith(kind, region, 1), region);
    const x = sim.state.expedition!;
    const index = kinds(sim).indexOf(kind);
    expect(index).toBe(0);
    while (x.turn === 'player') { sim.expeditionAction('guard'); if (x.activeActor === 2) break; sim.expeditionResolve('good'); }
    const targets = expeditionTargets(x, x.foes[index]);
    const preview = expeditionEnemyIntent(x, index);
    const chosen = new Rng(saved(sim).rngState.events).weighted(targets, targets.map(t => t.weight));
    sim.expeditionResolve('good');
    expect(x.pending!.actorIndex).toBe(chosen.index);
    let hits = 0;
    while (x.turn === 'enemy' && x.pending!.foeIndex === index) {
      const before = saved(sim);
      const intent = expeditionEnemyIntent(x, index);
      expect(saved(sim)).toEqual(before);
      expect(intent.hits).toBe(preview.hits - hits);
      const victim = x.actors[intent.targetIndex!], hp = victim.hp;
      sim.expeditionResolve('miss'); hits++;
      expect(hp - victim.hp).toBe(intent.nextDamage!.miss);
    }
    expect(hits).toBe(EXPEDITION_FOES[kind].speed);
  });

  it('continues identically after save and restore between a Shade\'s two blows, into the next stage', () => {
    const sim = begin(seedWith('shade', 3, 1), 3);
    while (sim.state.expedition!.turn === 'player') { sim.expeditionAction('guard'); sim.expeditionResolve('good'); }
    sim.expeditionResolve('good');
    expect(sim.state.expedition!.foeSwingsLeft).toBe(0);
    expect(sim.state.expedition!.pending!.foeIndex).toBe(0);
    const copy = createSim(1, new EventBus());
    expect(copy.restore(sim.serialize())).toBe(true);
    expect(copy.state.expedition).toEqual(sim.state.expedition);
    for (const s of [sim, copy]) { clearStage(s); expect(s.advanceExpedition(true)).toBe(true); }
    expect(copy.state.expedition).toEqual(sim.state.expedition);
    expect(saved(copy).rngState).toEqual(saved(sim).rngState);
    expect(kinds(copy)).toEqual(expeditionStageRoster(3, 2, { seed: sim.state.seed, siteId: SITE }));
  });

  it('keeps the foes and stats stored in an older mid-fight save', () => {
    const sim = begin(seedWith('brute', 1, 1), 1);
    const old = JSON.parse(sim.serialize());
    const foe = old.state.expedition.foes[0];
    old.state.expedition.foes = [{ ...foe, id: 'old', kind: 'thug', name: 'Rail Thug', hp: 9, maxHp: 30, atk: 7 }];
    const copy = createSim(1, new EventBus());
    expect(copy.restore(JSON.stringify(old))).toBe(true);
    expect(copy.state.expedition!.foes).toEqual(old.state.expedition.foes);
    clearStage(copy); expect(copy.advanceExpedition(true)).toBe(true);
    expect(kinds(copy)).toEqual(['fusilier', 'thug']);
  });

  it('pays a variant victory once, even after reloading the result', () => {
    const sim = begin(seedWith('brute', 1, 1), 1);
    const marks = sim.state.train.marks;
    clearStage(sim); expect(sim.state.train.marks).toBe(marks);
    sim.advanceExpedition(true); clearStage(sim);
    expect(sim.state.expedition!.outcome).toBe('won');
    const paid = sim.state.train.marks; expect(paid).toBeGreaterThan(marks);
    const copy = createSim(1, new EventBus()); expect(copy.restore(sim.serialize())).toBe(true);
    expect(copy.expeditionResolve('perfect')).toBe(false); expect(copy.advanceExpedition(true)).toBe(false);
    expect(copy.endExpedition()).toBe(true); expect(copy.endExpedition()).toBe(false);
    expect(copy.state.train.marks).toBe(paid); expect(copy.state.stats.expeditionsWon).toBe(1);
  });
});
