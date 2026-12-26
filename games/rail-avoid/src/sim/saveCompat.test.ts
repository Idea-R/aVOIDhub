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
import { REGION_W } from '../core/config';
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
    if (sim.state.phase !== 'defeat') expect(sim.state.time - from).toBeGreaterThanOrEqual(60 - 1e-6);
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
