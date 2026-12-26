/**
 * Plays an OLD build of the sim and prints the saves it writes. generate.mjs copies this file next to that
 * build's src/, so every import below resolves to old code. Saves come from Sim.serialize() during scripted
 * play with real UI commands. Debug commands are used only where noted, for states ordinary play cannot reach.
 */
import { EventBus } from '../../src/core/events';
import { createSim } from '../../src/sim/sim';
import type { SimApi } from '../../src/sim/api';
import type { CarType } from '../../src/core/types';
import { CAR_DEFS } from '../../src/core/cars';
import { decide, type Policy } from '../balance/player';

/**
 * Every map costs about 90 KB packed, so one seed is played by each scripted player instead of using many seeds.
 * The last two bosses need one more map: BOSS_SEED. */
const seeds = process.argv.slice(2).map(Number);
const PLAYERS: Array<{ policy: Policy; heed: boolean }> = [{ policy: 'ordinary', heed: false }, { policy: 'ordinary', heed: true }, { policy: 'slow', heed: false }, { policy: 'careless', heed: false }];
const runs = seeds.flatMap(seed => PLAYERS.map(p => ({ seed, ...p })));
type Run = typeof runs[number];

Date.now = () => 0; // savedAt must not make two runs differ
const saves: Record<string, string> = {};
const how: Record<string, string> = {};
const col = (sim: SimApi) => sim.state.route.path[sim.state.train.routeIndex][0];
function keep(name: string, sim: SimApi, note = ''): void {
  if (saves[name]) return;
  saves[name] = sim.serialize();
  const s = sim.state;
  how[name] = `seed ${s.seed}, ${Math.round(s.time)}s, column ${col(sim)}, ${s.phase}${note ? `; ${note}` : ''}`;
}

const MOMENTS: Record<string, (sim: SimApi) => boolean> = {
  'early-run': ({ state: s }) => s.phase === 'running' && s.time > 20 && !s.train.stopped,
  'mid-run': sim => { const s = sim.state; return s.phase === 'running' && col(sim) >= 60 && s.train.crew.length >= 3 && s.train.cars.length >= 6 && s.boss.defeated.length === 0; },
  'before-wagon-notice': sim => sim.state.phase === 'running' && col(sim) === 42,
  'wagon-notice-passed': sim => sim.state.phase === 'running' && col(sim) === 74,
  'wagon-fight': ({ state: s }) => s.phase === 'running' && s.boss.type === 'boss_wagon' && s.boss.timer > 6 && s.projectiles.length > 0,
  'wagon-fight-late': ({ state: s }) => s.phase === 'running' && s.boss.type === 'boss_wagon' && s.boss.phase >= 1,
  'wagon-killed': ({ state: s }) => s.phase === 'running' && !s.boss.active && s.boss.defeated.includes('boss_wagon') && (s.stats.kills.boss_wagon ?? 0) > 0,
  'night-bad-weather': ({ state: s }) => s.phase === 'running' && s.isNight && ['storm', 'ashfall', 'rain'].includes(s.weather.kind) && s.weather.intensity > .9,
  'event-passenger': ({ state: s }) => s.phase === 'event' && !!s.activeEvent && !/^(node|mystery)_/.test(s.activeEvent.defId),
  'event-market': ({ state: s }) => s.phase === 'event' && s.activeEvent?.defId === 'node_market',
  'event-keeper': ({ state: s }) => s.phase === 'event' && s.activeEvent?.defId === 'node_crossroads',
  'yard-shop': ({ state: s }) => s.phase === 'shop' && s.train.resources.scrap >= 20,
  'field-repair': ({ state: s }) => !!s.train.service?.repairing && s.train.service.repairTimer > 0,
  'defeated': ({ state: s }) => s.phase === 'defeat',
};

/** Ordinary play, saving the first time each moment comes up. */
function play({ seed, policy, heed }: Run, endCol: number): void {
  const sim = createSim(seed, new EventBus());
  for (let i = 0; i < 200000 && !['defeat', 'victory'].includes(sim.state.phase) && col(sim) < endCol; i++) {
    if (i % 10 === 0) {
      for (const [name, when] of Object.entries(MOMENTS)) if (!saves[name] && when(sim)) keep(name, sim);
      if (saves['early-run'] && !saves.paused && sim.state.phase === 'running' && sim.state.enemies.length > 2) { sim.pause(); keep('paused', sim); sim.resume(); }
      decide(sim, policy, heed && col(sim) >= 44 && !sim.state.boss.active);
    }
    sim.update(.05);
  }
  if (MOMENTS.defeated(sim)) keep('defeated', sim, 'the game itself never stores this');
}

/** Fight on with strikes, saving each phase of the battle. */
function battle(sim: SimApi, tag: string, note = ''): void {
  const x = () => sim.state.expedition!;
  keep(`${tag}-player-turn`, sim, note);
  for (let i = 0; i < 400 && !x().outcome; i++) {
    if (x().awaitingAdvance) {
      keep(`${tag}-awaiting-stage`, sim, note);
      sim.advanceExpedition(true);
    } else if (x().pending) {
      if (x().turn === 'enemy') keep(x().stage > 1 ? `${tag}-stage${x().stage}-enemy-turn` : `${tag}-enemy-turn`, sim, note);
      sim.expeditionResolve('perfect');
    } else {
      if (x().stage > 1 && x().round > 1) keep(`${tag}-stage${x().stage}`, sim, note);
      sim.expeditionAction('strike');
      if (x().actors.length > 1 && x().activeActor === 1) keep(`${tag}-player-pending`, sim, note);
    }
  }
}

/** Play until a ruin or a stranded away team can be explored in the wanted region, then explore it. */
function explore({ seed, policy, heed }: Run, region: number, tag: string): boolean {
  const sim = createSim(seed, new EventBus());
  for (let i = 0; i < 200000 && !['defeat', 'victory'].includes(sim.state.phase) && col(sim) < 118; i++) {
    const s = sim.state;
    if (i % 10 === 0) {
      if (s.phase === 'event' && ['node_site', 'mystery_away'].includes(s.activeEvent!.defId) && s.region >= region && s.train.crew.filter(c => c.hp > 60).length >= 2) {
        sim.chooseEventOption(0);
        const before = structuredClone(saves);
        keep(`${tag}-preparing`, sim);
        sim.startExpedition(s.train.crew.filter(c => c.hp > 20).slice(0, 3).map(c => c.id));
        battle(sim, tag);
        if (s.expedition?.outcome !== 'won') { for (const k of Object.keys(saves)) if (!before[k]) { delete saves[k]; delete how[k]; } return false; }
        keep(`${tag}-won-result`, sim);
        sim.endExpedition();
        keep(`${tag}-relic-choice`, sim);
        return true;
      }
      decide(sim, policy, heed && col(sim) >= 44 && !sim.state.boss.active);
    }
    sim.update(.05);
  }
  return false;
}

/** Barricades are placed only by a debug command in both builds; the approach and the fight are played. */
function barricade({ seed, policy, heed }: Run): boolean {
  const sim = createSim(seed, new EventBus()), s = sim.state, note = 'barricade placed by debug command';
  let id: string | null = null;
  for (let i = 0; i < 30000 && s.phase !== 'defeat'; i++) {
    if (i % 10 === 0) {
      const at = s.train.routeIndex, p = s.route.path;
      if (!id && s.phase === 'running' && s.train.crew.length >= 3 && !s.train.stopped && p.length > at + 4) id = sim.debug.placeTrackAmbush(p[at + 3], p[at + 4]);
      if (id && s.phase === 'running' && sim.inspectTrackEncounter()) {
        keep('track-event', sim, note);
        sim.chooseEventOption(0);
        sim.startExpedition(s.train.crew.filter(c => c.hp > 20).slice(0, 3).map(c => c.id));
        battle(sim, 'track', note);
        if (s.expedition!.outcome !== 'won') return false;
        keep('track-won-result', sim, note);
        return true;
      }
      decide(sim, policy, heed && col(sim) >= 44 && !sim.state.boss.active);
    }
    sim.update(.05);
  }
  return false;
}

/** The players above never beat the Brood Mother. This one can: it buys cannons, power, coils and loco upgrades. Real UI commands only. */
function armed(sim: SimApi): void {
  const s = sim.state, t = s.train;
  if (s.phase === 'relic') {
    const offer = s.pendingRelicChoice!.options, best = ['iron_couplings', 'tinkers_kit', 'grease_tin', 'ember_gloves', 'ledger', 'coal_heart', 'salvage_hooks'].find(r => offer.includes(r));
    sim.chooseRelic(best ? offer.indexOf(best) : 0);
    return;
  }
  if (s.phase === 'expedition' && s.expedition!.pending && !s.expedition!.outcome) { sim.expeditionResolve('perfect'); return; }
  if (s.phase === 'shop') {
    sim.repairAll();
    const count = (type: CarType) => t.cars.filter(c => c.type === type).length;
    const buy = (type: CarType) => t.cars.length < 10 && t.resources.scrap >= CAR_DEFS[type].cost + 5 && sim.buyCar(type);
    for (let n = 0; n < 10; n++) {
      const spare = t.totalPowerGen - t.cars.reduce((sum, c) => sum + CAR_DEFS[c.type].powerUse, 0), up = t.locoUpgrades;
      const done = !count('cannon') ? buy('cannon')
        : spare < 2 && count('boiler') + count('reactor') < 4 ? (s.region >= 2 && buy('reactor')) || buy('boiler')
        : count('cannon') < 4 ? buy('cannon')
        : s.region >= 2 && count('tesla') < 2 ? buy('tesla')
        : !count('radiator') ? buy('radiator')
        : up.frame < 3 ? sim.upgradeLoco('frame') : up.speed < 3 ? sim.upgradeLoco('speed') : up.power < 3 && sim.upgradeLoco('power');
      if (!done) break;
    }
  }
  decide(sim, 'ordinary', !s.boss.active);
}

/** A seed on which that player beats the Brood Mother and reaches the Void Maw; few do. */
const BOSS_SEED = 51;
type State = SimApi['state'];
const fighting = (s: State, type: string, phase: number) => s.phase === 'running' && s.boss.type === type && s.enemies.find(e => e.id === s.boss.enemyId)?.phase === phase;
const BOSS_MOMENTS: Record<string, (s: State) => boolean> = {
  'brood-fight': s => fighting(s, 'boss_brood', 0) && s.boss.timer > 9 && s.enemies.some(e => e.type === 'hound'),
  'brood-fight-plates': s => fighting(s, 'boss_brood', 1),
  'brood-fight-late': s => fighting(s, 'boss_brood', 2),
  'brood-relic-choice': s => s.phase === 'relic' && s.pendingRelicChoice?.source === 'elite' && (s.stats.kills.boss_brood ?? 0) > 0,
  'brood-beaten': s => s.phase === 'running' && s.boss.defeated.includes('boss_brood'),
  'maw-fight': s => fighting(s, 'boss_maw', 0) && s.projectiles.some(p => p.kind === 'bolt'),
};
const MAW_MOMENTS: Record<string, (s: State) => boolean> = {
  'maw-fight-pull': s => fighting(s, 'boss_maw', 1),
  'maw-fight-late': s => fighting(s, 'boss_maw', 2),
  'maw-relic-choice': s => s.phase === 'relic' && s.boss.gateOpen,
  'maw-gate-open': s => s.phase === 'running' && s.boss.gateOpen,
};

function playBosses(sim: SimApi, moments: typeof BOSS_MOMENTS, note: string, tick: () => void = () => {}): void {
  for (let i = 0; i < 40000 && !['defeat', 'victory'].includes(sim.state.phase) && Object.keys(moments).some(k => !saves[k]); i++) {
    for (const [name, when] of Object.entries(moments)) if (!saves[name] && when(sim.state)) keep(name, sim, note);
    if (i % 10 === 0) { tick(); armed(sim); }
    sim.update(.05);
  }
}

/** The played train reaches the Maw but cannot hurt it, so the later saves swap in the debug test train just before it. */
function bosses(): void {
  const sim = createSim(BOSS_SEED, new EventBus());
  let nearGate = '';
  playBosses(sim, BOSS_MOMENTS, 'played', () => { if (!nearGate && sim.state.phase === 'running' && col(sim) >= 156) nearGate = sim.serialize(); });
  if (!nearGate) return;
  const refit = createSim(BOSS_SEED, new EventBus());
  refit.restore(nearGate);
  refit.debug.godTrain();
  playBosses(refit, MAW_MOMENTS, 'the played run with its train replaced by the debug test train at column 156, just before the Maw; the fight is played');
}

/** b10ce4d itself can crash when a car burns up (fixed since); that run ends there and the next one goes on. */
const survives = (f: () => boolean) => { try { return f(); } catch (e) { crashes.push(String(e)); return false; } };
const crashes: string[] = [];
for (const run of runs) if (Object.keys(MOMENTS).some(k => !saves[k])) survives(() => { play(run, 100); return true; });
runs.some(run => survives(() => explore(run, 0, 'ruin')));
runs.some(run => survives(() => explore(run, 2, 'deep-ruin')));
runs.some(run => survives(() => barricade(run)));
survives(() => { bosses(); return true; });
{ const sim = createSim(seeds[0], new EventBus()); for (let i = 0; i < 200; i++) sim.update(.05); sim.debug.forceVictory(); keep('victory', sim, 'debug victory; the game itself never stores this'); }
process.stdout.write(JSON.stringify({ saves, how, crashes, missing: Object.keys({ ...MOMENTS, ...BOSS_MOMENTS, ...MAW_MOMENTS }).concat('ruin-won-result', 'deep-ruin-won-result', 'track-won-result').filter(k => !saves[k]) }));
