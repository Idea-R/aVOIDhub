/**
 * Runs saved by an older published build must load here unchanged and play on.
 * The saves in fixtures/old-saves.json.br were written by that build itself: see verify/save-fixtures/generate.mjs.
 * Set OLD_SAVES to a folder made with `generate.mjs --all --out=<folder>` to check a wider set.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decide } from '../../verify/balance/player';
import { EventBus } from '../core/events';
import { LOOT, REGION_W, SCORE } from '../core/config';
import type { SimApi } from './api';
import { createSim } from './sim';

const folder = process.env.OLD_SAVES ?? resolve(__dirname, 'fixtures');
const SAVES: Record<string, string> = JSON.parse(brotliDecompressSync(readFileSync(resolve(folder, 'old-saves.json.br'))).toString());
const names = (pattern: RegExp) => Object.keys(SAVES).filter(n => pattern.test(n));
const WAGON_COL = 2 * REGION_W - 3;

const plain = (x: unknown) => JSON.parse(JSON.stringify(x));
const col = (sim: SimApi) => sim.state.route.path[sim.state.train.routeIndex][0];
function load(json: string): { sim: SimApi; bus: EventBus } {
  const bus = new EventBus(), sim = createSim(1, bus);
  expect(sim.restore(json)).toBe(true);
  return { sim, bus };
}

/** Paths whose values differ, stopping after a few. */
function differences(a: any, b: any, path = '', out: string[] = []): string[] {
  if (out.length > 8 || Object.is(a, b)) return out;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) differences(a[k], b[k], path ? `${path}.${k}` : k, out);
  } else out.push(`${path}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
  return out;
}

/** Everything that could be paid out again, and every number that must stay a number. */
function watch(sim: SimApi, bus: EventBus) {
  const s = sim.state;
  const visited = new Set(s.settlements.filter(x => x.visited).map(x => x.id));
  const beaten = [...s.boss.defeated], bountiesPaid = new Set(s.bounties.filter(b => b.status === 'done').map(b => b.id));
  const start = { marks: s.train.marks, relics: s.train.relics.length, won: s.stats.expeditionsWon ?? 0 };
  const seen = { notices: 0, expeditionWins: 0, relics: 0, marks: 0, repeats: [] as string[], bossesKilled: [] as string[] };
  bus.on('settlement:reached', e => { if (visited.has(e.id)) seen.repeats.push(`settlement ${e.id}`); visited.add(e.id); });
  bus.on('boss:spawn', e => { if (beaten.includes(e.type)) seen.repeats.push(`boss ${e.type}`); });
  bus.on('boss:died', e => { if (beaten.includes(e.type)) seen.repeats.push(`boss reward ${e.type}`); beaten.push(e.type); seen.bossesKilled.push(e.type); });
  bus.on('bounty:done', e => { if (bountiesPaid.has(e.id)) seen.repeats.push(`bounty ${e.id}`); bountiesPaid.add(e.id); });
  bus.on('marks:change', e => { seen.marks += e.delta; });
  bus.on('relic:taken', () => { seen.relics++; });
  bus.on('expedition:end', e => { if (e.outcome === 'won') seen.expeditionWins++; });
  bus.on('ui:notify', e => { if (e.text.startsWith('The Iron Wagon hunts')) seen.notices++; });
  const check = () => {
    const now = sim.state;
    expect(seen.repeats).toEqual([]);
    expect(now.train.marks).toBe(start.marks + seen.marks);
    expect(now.train.relics).toHaveLength(start.relics + seen.relics);
    expect(new Set(now.train.relics).size).toBe(now.train.relics.length);
    expect((now.stats.expeditionsWon ?? 0) - start.won).toBe(seen.expeditionWins);
    const bad: string[] = [];
    (function walk(v: unknown, path: string) {
      if (typeof v === 'number' ? !Number.isFinite(v) : v === undefined && /\.(hp|maxHp|heat)$/.test(path)) bad.push(path);
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
    })({ ...now, tiles: [] }, '');
    expect(bad).toEqual([]);
  };
  return { seen, check };
}

/** Scripted player with real UI commands, until the clock has moved `seconds` or `until` holds. */
function playOn(sim: SimApi, seconds: number, until: () => boolean = () => false): void {
  const end = sim.state.time + seconds;
  if (sim.state.phase === 'paused') sim.resume();
  for (let i = 0; sim.state.time < end && !until(); i++) {
    if (['defeat', 'victory'].includes(sim.state.phase)) return;
    if (i > seconds * 40 + 2000) throw new Error(`stuck in ${sim.state.phase} at ${sim.state.time}`);
    if (i % 10 === 0 || sim.state.phase !== 'running') decide(sim, 'ordinary');
    sim.update(.05);
  }
}
/** Strike until the battle has a result. */
function fightOn(sim: SimApi, timing: 'perfect' | 'good' = 'perfect'): void {
  const x = sim.state.expedition!;
  for (let i = 0; i < 300 && !x.outcome; i++) {
    if (x.awaitingAdvance) sim.advanceExpedition(true);
    else if (x.pending) sim.expeditionResolve(timing);
    else expect(sim.expeditionAction('strike')).toBe(true);
  }
  expect(x.outcome).toBeTruthy();
}

// The bus catches listener errors and restore() catches its own, both through console.error.
let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => { errors = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

const ENDED = /^(defeated|victory)$/;
describe.each(Object.keys(SAVES).filter(n => !ENDED.test(n)))('old save: %s', name => {
  it('loads unchanged, plays on for a minute and pays nothing twice', () => {
    const before = JSON.parse(SAVES[name]).state;
    const { sim, bus } = load(SAVES[name]);
    // Documented load rules: an unsent away team goes back to its question, and the story list starts empty.
    if (before.activeEvent) before.activeEvent.preparingExpedition = false;
    before.storyFlags ??= [];
    expect(differences(before, plain(sim.state))).toEqual([]);

    const { seen, check } = watch(sim, bus), from = sim.state.time;
    playOn(sim, 60);
    check();
    expect(seen.notices).toBeLessThanOrEqual(1);
    if (!['defeat', 'victory'].includes(sim.state.phase)) expect(sim.state.time - from).toBeGreaterThanOrEqual(60 - 1e-6);
    // and the run it became is itself a good save
    expect(sim.restore(sim.serialize())).toBe(true);
    expect(errors).not.toHaveBeenCalled();
  });
});

describe('old expeditions', () => {
  it.each(names(/(turn|pending|stage|stage\d)$/))('%s finishes and pays exactly once', name => {
    const { sim, bus } = load(SAVES[name]);
    const { seen, check } = watch(sim, bus);
    fightOn(sim);
    check();
    const won = sim.state.expedition!.outcome === 'won';
    expect(seen.expeditionWins).toBe(won ? 1 : 0);
    const marks = sim.state.train.marks, scrap = sim.state.train.resources.scrap;
    // Reload the unclaimed result, as a player closing the tab here would.
    const again = load(sim.serialize()).sim;
    expect(again.expeditionResolve('perfect')).toBe(false);
    expect(again.endExpedition()).toBe(true);
    expect(again.endExpedition()).toBe(false);
    expect([again.state.train.marks, again.state.train.resources.scrap]).toEqual([marks, scrap]);
    expect(again.state.phase === 'relic').toBe(won);
  });

  it.each(names(/won-result$/))('%s gives one relic and no second payment', name => {
    const { sim } = load(SAVES[name]);
    const { marks, relics, resources } = plain(sim.state.train), wins = sim.state.stats.expeditionsWon;
    expect(sim.endExpedition()).toBe(true);
    expect(sim.endExpedition()).toBe(false);
    const again = load(sim.serialize()).sim; // reload while the relics are on offer
    expect(again.state.pendingRelicChoice!.options).toEqual(sim.state.pendingRelicChoice!.options);
    expect(again.chooseRelic(0)).toBe(true);
    expect(again.chooseRelic(0)).toBe(false);
    expect(again.endExpedition()).toBe(false);
    expect(again.state.train.relics).toHaveLength(relics.length + 1);
    expect([again.state.train.marks, again.state.train.resources, again.state.stats.expeditionsWon]).toEqual([marks, resources, wins]);
  });
});

describe('old blocked-track fights', () => {
  it.each(names(/^track-stage2/))('%s keeps the raiders it was saved with', name => {
    const { sim } = load(SAVES[name]), x = sim.state.expedition!;
    const foes = x.foes.map(f => f.kind);
    expect(foes).not.toContain('captain');
    fightOn(sim);
    expect(x.foes.map(f => f.kind)).toEqual(foes);
    expect(x.mark).toBeUndefined();
    if (x.outcome === 'won') expect(sim.state.route.encounters![0]).toMatchObject({ status: 'cleared', attempts: 1, settledAttempt: 1, lastOutcome: 'won' });
  });
  it('meets the Spike Captain when saved between the stages, and can finish', () => {
    const { sim } = load(SAVES['track-awaiting-stage']);
    expect(sim.advanceExpedition(true)).toBe(true);
    expect(sim.state.expedition!.foes.map(f => f.kind)).toContain('captain');
    fightOn(sim);
    expect(sim.state.route.encounters![0].settledAttempt).toBe(1);
    expect(sim.endExpedition()).toBe(true);
  });
});

describe('the Iron Wagon in old saves', () => {
  const toFight = (name: string) => {
    const { sim, bus } = load(SAVES[name]), w = watch(sim, bus);
    let spawns = 0;
    bus.on('boss:spawn', e => { if (e.type === 'boss_wagon') spawns++; });
    playOn(sim, 200, () => spawns > 0);
    return { sim, spawns, ...w };
  };
  it('gives its new notice once when the notice column was already behind the train', () => {
    const { sim } = load(SAVES['wagon-notice-passed']);
    expect(col(sim)).toBeGreaterThan(WAGON_COL - 33);
    expect(sim.state.boss.timer).toBe(0);
    const r = toFight('wagon-notice-passed');
    expect([r.seen.notices, r.spawns]).toEqual([1, 1]);
    r.check();
  });
  it.each(names(/^wagon-fight/))('%s ends once, with no late notice', name => {
    const { sim, bus } = load(SAVES[name]), { seen, check } = watch(sim, bus);
    const foe = sim.state.enemies.find(e => e.id === sim.state.boss.enemyId)!;
    expect(foe.type).toBe('boss_wagon');
    playOn(sim, 200, () => !sim.state.boss.active);
    expect(sim.state.phase).not.toBe('defeat');
    expect(sim.state.boss).toMatchObject({ active: false, defeated: ['boss_wagon'] });
    playOn(sim, 20);
    check();
    expect(seen.notices).toBe(0);
  });
  it('pays for the kill once', () => {
    const { sim, bus } = load(SAVES['wagon-fight']), { seen, check } = watch(sim, bus), t = sim.state.train;
    t.resources.scrap = 0;
    sim.state.enemies.find(e => e.id === sim.state.boss.enemyId)!.hp = 0;
    sim.update(.05);
    expect(seen.bossesKilled).toEqual(['boss_wagon']);
    expect(t.resources.scrap).toBe(30);
    if (sim.state.phase === 'relic') sim.chooseRelic(0);
    expect(sim.restore(sim.serialize())).toBe(true);
    playOn(sim, 20);
    check();
    expect(seen.bossesKilled).toEqual(['boss_wagon']);
  });
});

describe('the Brood Mother and the Void Maw in old saves', () => {
  const FIGHTS = names(/^(brood|maw)-fight/);
  const typeOf = (name: string) => (name.startsWith('brood') ? 'boss_brood' : 'boss_maw');
  const bossOf = (sim: SimApi) => sim.state.enemies.find(e => e.id === sim.state.boss.enemyId)!;
  const record = (sim: SimApi, type: string) => ({
    listed: sim.state.boss.defeated.filter(b => b === type).length, killed: sim.state.stats.kills[type] ?? 0, beaten: sim.state.stats.bossesDefeated, open: sim.state.boss.gateOpen,
  });

  /** One run across any number of page reloads: each reload is a new sim and bus, and the counts carry on. */
  function session(name: string) {
    const count = { spawned: 0, died: 0, bossMarks: 0, relicOffers: 0, gates: 0, victories: 0 };
    const open = (json: string) => {
      const { sim, bus } = load(json), w = watch(sim, bus);
      bus.on('boss:spawn', () => { count.spawned++; });
      bus.on('boss:died', () => { count.died++; });
      bus.on('marks:change', e => { if (e.why === 'boss') count.bossMarks += e.delta; });
      bus.on('relic:offer', e => { if (e.source === 'elite') count.relicOffers++; });
      bus.on('gate:open', () => { count.gates++; });
      bus.on('run:victory', () => { count.victories++; });
      return { sim, check: w.check };
    };
    const run = { count, ...open(SAVES[name]), reload(times = 1) {
      for (let i = 0; i < times; i++) {
        run.check();
        const json = run.sim.serialize();
        Object.assign(run, open(json));
        const again = run.sim.serialize(), from = json.indexOf('"state"');
        if (again.slice(again.indexOf('"state"')) !== json.slice(from)) expect(differences(JSON.parse(json).state, plain(run.sim.state))).toEqual([]);
      }
    } };
    return run;
  }
  /** Finish the boss through the game's own damage code, so the kill pays exactly as it does in play. */
  const burnDown = (sim: SimApi) => { Object.assign(bossOf(sim), { hp: .01, burning: 5 }); sim.update(.05); };

  it('covers both fights from start to finish', () => {
    expect(FIGHTS).toEqual(['brood-fight', 'brood-fight-plates', 'brood-fight-late', 'maw-fight', 'maw-fight-pull', 'maw-fight-late']);
    expect(FIGHTS.map(n => JSON.parse(SAVES[n]).state.boss.phase)).toEqual([0, 1, 2, 0, 1, 2]);
  });

  it.each(FIGHTS)('%s goes on with the same boss across repeated reloads', name => {
    const run = session(name), { id, hp, phase, extra } = plain(bossOf(run.sim));
    expect(bossOf(run.sim).type).toBe(typeOf(name));
    for (let i = 0; i < 2 && run.sim.state.boss.active && run.sim.state.phase !== 'defeat'; i++) {
      run.reload(2);
      const boss = bossOf(run.sim);
      expect(boss.id).toBe(id);
      expect(boss.hp).toBeLessThanOrEqual(hp);
      expect(boss.phase).toBeGreaterThanOrEqual(phase);
      expect(boss.extra).toMatchObject({ ...(extra.bulletMul && { bulletMul: extra.bulletMul }), ...(extra.dmgMul && { dmgMul: extra.dmgMul }) });
      expect(run.sim.state.enemies.filter(e => e.type === typeOf(name))).toHaveLength(1);
      playOn(run.sim, 3, () => !run.sim.state.boss.active);
    }
    run.check();
    expect(run.count.spawned).toBe(0);
  });

  it.each(FIGHTS)('%s pays and records the kill once, however often it is reloaded', name => {
    const run = session(name), type = typeOf(name), before = record(run.sim, type);
    expect(before).toMatchObject({ listed: 0, killed: 0, open: false });
    run.reload();
    playOn(run.sim, 1);
    run.reload();
    const { score } = run.sim.state.stats;
    burnDown(run.sim);
    const after = { listed: 1, killed: 1, beaten: before.beaten + 1, open: type === 'boss_maw' };
    const paid = { spawned: 0, died: 1, bossMarks: LOOT.bossMarks, relicOffers: 1, gates: type === 'boss_maw' ? 1 : 0, victories: 0 };
    expect(record(run.sim, type)).toEqual(after);
    expect(run.count).toEqual(paid);
    expect(run.sim.state.stats.score).toBeGreaterThanOrEqual(score + SCORE.boss + SCORE.kill);
    // the tab is closed with the relics still on offer, then again right after choosing
    run.reload();
    expect(run.sim.state.phase).toBe('relic');
    expect(run.sim.chooseRelic(0)).toBe(true);
    expect(run.sim.chooseRelic(0)).toBe(false);
    run.reload();
    // Early in both fights the train is still where that boss appears: only the record of the kill keeps it away.
    playOn(run.sim, 2);
    run.check();
    expect(record(run.sim, type)).toEqual(after);
    expect({ ...run.count, victories: 0 }).toEqual(paid);
  });

  it.each(names(/^(brood|maw)-relic-choice$/))('%s gives one relic and does not pay for the dead boss again', name => {
    const run = session(name), type = typeOf(name), before = record(run.sim, type), { marks, relics } = plain(run.sim.state.train);
    expect(before).toMatchObject({ listed: 1, killed: 1, open: type === 'boss_maw' });
    expect(run.sim.state.enemies.filter(e => e.type === type).map(e => e.state)).toEqual(['dead']);
    const { options } = plain(run.sim.state.pendingRelicChoice);
    run.reload(2);
    expect(run.sim.state.pendingRelicChoice!.options).toEqual(options);
    expect(run.sim.chooseRelic(0)).toBe(true);
    expect(run.sim.chooseRelic(0)).toBe(false);
    run.reload();
    expect(run.sim.state.train.relics).toEqual([...relics, options[0]]);
    expect(run.sim.state.train.marks).toBe(marks);
    playOn(run.sim, 1);
    run.reload();
    expect(run.sim.state.enemies.some(e => e.type === type)).toBe(false);
    expect(record(run.sim, type)).toEqual(before);
    expect(run.count).toEqual({ spawned: 0, died: 0, bossMarks: 0, relicOffers: 0, gates: 0, victories: 0 });
  });

  // The played train in maw-fight has no weapon that hurts the Maw, so only its kill is checked above.
  it.each(FIGHTS.filter(n => n !== 'maw-fight'))('%s can be won with the weapons it was saved with', name => {
    const run = session(name), type = typeOf(name);
    for (let i = 0; i < 15 && run.sim.state.boss.active && run.sim.state.phase !== 'defeat'; i++) { playOn(run.sim, 10, () => !run.sim.state.boss.active); run.reload(); }
    expect(run.sim.state.phase).not.toBe('defeat');
    expect(record(run.sim, type)).toMatchObject({ listed: 1, killed: 1, open: type === 'boss_maw' });
    expect(run.count).toMatchObject({ spawned: 0, died: 1, bossMarks: LOOT.bossMarks });
  });

  it('maw-gate-open still leads out through the gate, once', () => {
    const run = session('maw-gate-open');
    run.reload(2);
    playOn(run.sim, 60, () => run.sim.state.phase === 'victory');
    expect(run.sim.state.phase).toBe('victory');
    playOn(run.sim, 5);
    run.check();
    expect(run.count).toMatchObject({ spawned: 0, died: 0, bossMarks: 0, gates: 0, victories: 1 });
  });
});

describe('damaged saves', () => {
  const good = SAVES['early-run'];
  const without = (path: string) => { // one field missing
    const d = JSON.parse(good), keys = path.split('.'), last = keys.pop()!;
    delete keys.reduce((o, k) => o[k], d.state)[last];
    return JSON.stringify(d);
  };
  /** What a player would see: a clean refusal, or a run that plays. */
  const outcome = (json: string) => {
    const sim = createSim(1, new EventBus());
    if (!sim.restore(json)) return 'refused';
    try { playOn(sim, 5); return 'plays'; } catch (e) { return `loaded, then ${e}`; }
  };
  it('refuses anything cut short', () => {
    const sim = createSim(1, new EventBus()), run = sim.state;
    for (let i = 0; i < 20; i++) expect(sim.restore(good.slice(0, Math.floor(good.length * i / 20)))).toBe(false);
    expect(sim.restore(good.slice(0, -1))).toBe(false);
    expect(sim.state === run).toBe(true);
  });
  it('refuses other JSON and other format versions', () => {
    const sim = createSim(1, new EventBus());
    for (const json of ['null', '[]', '{}', '0', '"x"', '{"version":1}', '{"version":1,"state":null}', good.replace('"version":1', '"version":2')]) expect(sim.restore(json)).toBe(false);
  });
  it('refuses a save with a missing section instead of loading it and crashing', () => {
    const broken = ['settlements', 'train', 'route', 'enemies', 'projectiles', 'weather', 'void', 'boss', 'director', 'stats', 'log', 'rngState', 'train.cars', 'train.crew',
      'route.builtLinks', 'route.railLinks', 'route.sapperCharges', 'boss.defeated', 'void.front', 'void.rifts', 'stats.kills'].map(p => [p, outcome(without(p))]);
    expect(broken.filter(([, r]) => r.startsWith('loaded'))).toEqual([]);
  });
  it('leaves the current run alone when it refuses a save', () => {
    const sim = createSim(1, new EventBus()), run = sim.state;
    expect(sim.restore(without('train.cars'))).toBe(false);
    expect(sim.state === run).toBe(true);
  });
});
