/** Bundled by run.mjs. Plays each run it is given and prints one JSON line per run. */
import { readFileSync } from 'node:fs';
import { EventBus } from '../../../src/core/events';
import { Rng } from '../../../src/core/rng';
import type { SimApi } from '../../../src/sim/api';
import type { SimState } from '../../../src/core/types';
import { activeEventDef } from '../../../src/core/conversations';
import { unmetEventRequirement } from '../../../src/core/eventRequirements';
import { createSim } from '../../../src/sim/sim';
import { decide, DECISION_STEPS, type Policy } from '../player';
import { randomDecide } from './random';
import { check, Ledger, type Finding } from './invariants';

/**
 * `player`: one of the balance policies, or 'random'.
 * `aid`: harness help, never available to a player. 'none' is an honest run. 'sturdy' mends the train and refills
 * stores every second, so a run crosses the whole map. 'maw' also swaps in the debug test train near the last gate
 * and keeps it alive until the Maw is beaten, so that the way out and the win are played too.
 */
interface Run { player: Policy | 'random'; aid: 'none' | 'sturdy' | 'maw'; seed: number; seconds: number }
type Action = [step: number, name: string, ...args: unknown[]];

/** Commands that can change a run. Everything else on SimApi is a query. */
const COMMANDS = new Set(['setSpeed', 'pause', 'resume', 'planTile', 'unplanLast', 'clearPlan', 'planPathTo', 'depart', 'reverse', 'detachFrom', 'moveCar', 'setServiceHold', 'setFieldRepair',
  'buyCar', 'sellCar', 'repairCar', 'repairAll', 'upgradeCar', 'upgradeLoco', 'assignCrew', 'closeShop', 'chooseEventOption', 'cancelExpeditionPreparation', 'inspectTrackEncounter', 'chooseRelic',
  'startExpedition', 'expeditionAction', 'advanceExpedition', 'expeditionResolve', 'endExpedition']);
const STALL_SECONDS = 600, STUCK_DECISIONS = 400, TWIN_STEPS = 200;

const text = (s: SimState) => JSON.stringify(s);
/** Loading works out car positions again, which can differ in the last digits; anything larger is a real difference. */
function firstDifference(a: unknown, b: unknown, path = ''): string | null {
  if (Object.is(a, b) || (a === 0 && b === 0)) return null;
  if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(a))) return null;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return `${path}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const d = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], path ? `${path}.${k}` : k);
    if (d) return d;
  }
  return null;
}

function play(run: Run, script?: Action[]) {
  const actions: Action[] = [], findings: Array<Finding & { step: number; t: number; col: number; phase: string; times: number }> = [];
  const used: Record<string, number> = {}, seen: Record<string, number> = {};
  const chooser = new Rng(run.seed ^ 0x3c6ef372);
  let step = 0;
  let bus = new EventBus(), raw = createSim(run.seed, bus);
  let swapped = false;
  const ledger = new Ledger(raw.state);
  const crashes: string[] = [];
  const report = (list: Finding[]) => {
    for (const f of list) {
      const old = findings.find(x => x.rule === f.rule);
      if (old) { old.times++; continue; }
      const s = raw.state;
      findings.push({ ...f, step, t: Math.round(s.time * 100) / 100, col: s.route.path[s.train.routeIndex]?.[0] ?? -1, phase: s.phase, times: 1 });
    }
  };
  const count = (b: EventBus) => {
    for (const k of ['settlement:reached', 'expedition:start', 'expedition:end', 'relic:taken', 'boss:spawn', 'boss:died', 'gate:open', 'train:split', 'car:destroyed', 'enemy:boarded', 'event:show', 'bounty:done', 'rift:open'] as const)
      b.on(k, () => { seen[k] = (seen[k] ?? 0) + 1; });
    // At a staffed stop the train waits; arriving on the last planned tile must not cancel that.
    b.on('expedition:end', e => { beatenBack = e.outcome !== 'won'; });
    b.on('settlement:reached', e => { arrived = e.type; });
  };
  let arrived: string | null = null, beatenBack = false;
  ledger.listen(bus); count(bus);

  // The bus swallows listener errors and the sim logs hook errors; neither may pass unnoticed.
  console.error = (...a: unknown[]) => { crashes.push(a.map(x => x instanceof Error ? x.stack ?? x.message : String(x)).join(' ')); };

  /** Save, load into a new game, and play both on untouched: they must stay identical. */
  const saveLoad = () => {
    const json = raw.serialize(), bus2 = new EventBus(), copy = createSim(raw.state.seed ^ 1, bus2);
    if (!copy.restore(json)) { report([{ rule: 'save-refused', detail: `phase ${raw.state.phase}` }]); return; }
    const now = firstDifference(JSON.parse(json).state, JSON.parse(text(copy.state)));
    // A half-chosen party is documented as uncommitted, and optional lists are filled in on load. Car positions and
    // weight are worked out afresh on load and on every step; the comparison further down covers what they lead to.
    if (now && !/^(activeEvent\.preparingExpedition|storyFlags|train\.(trail|totalWeight))/.test(now)) report([{ rule: 'load-differs', detail: now }]);
    const live = createSim(raw.state.seed ^ 1, new EventBus());
    live.restore(json); live.restore(live.serialize());
    if (raw.state.phase === 'running') {
      const bare = createSim(raw.state.seed, new EventBus()) as unknown as { state: SimState; ctx: { state: SimState }; rng: Record<string, Rng>; update(dt: number): void };
      // the unsaved game: same live values (undefined keys, -0, sharing), no trip through restore()
      bare.state = structuredClone(raw.state); bare.ctx.state = bare.state;
      for (const k of ['world', 'waves', 'events', 'combat'] as const) bare.rng[k].state = raw.state.rngState[k];
      for (let i = 0; i < TWIN_STEPS; i++) { bare.update(0.05); live.update(0.05); }
      const later = firstDifference(JSON.parse(text(bare.state)), JSON.parse(text(live.state)));
      if (later && !/^storyFlags/.test(later)) report([{ rule: 'load-diverges', detail: `${later} after ${TWIN_STEPS} steps` }]);
    }
    raw = copy; bus = bus2;
    ledger.resync(raw.state); ledger.listen(bus); count(bus);
  };
  const aid = () => {
    const t = raw.state.train;
    raw.debug.invulnerable(swapped && !raw.state.boss.gateOpen);
    for (const c of t.cars) { c.hp = c.maxHp; c.heat = Math.min(c.heat, 40); c.onFire = false; }
    for (const c of t.crew) c.hp = Math.max(c.hp, 60);
    raw.debug.grant({ rails: 20, scrap: 30, coal: 40, ammo: 40, food: 20 });
  };
  const testTrain = () => {
    swapped = true;
    raw.debug.godTrain(); for (const c of raw.state.train.crew) if (c.specialty === 'conductor') raw.assignCrew(c.id, 0); ledger.resync(raw.state); raw.state.train.passengers = 0; ledger.passengers = 0; };
  const extra: Record<string, () => void> = { saveLoad, aid, testTrain };
  const act = (name: string, args: unknown[] = []): unknown => {
    actions.push([step, name, ...args]);
    used[name] = (used[name] ?? 0) + 1;
    try {
      const result = name in extra ? extra[name]() : (raw as unknown as Record<string, (...a: unknown[]) => unknown>)[name](...args);
      report(check(raw, false)); report(ledger.check(raw.state));
      return result;
    } catch (e) { crashes.push(`${name}: ${(e as Error).stack}`); return false; }
  };
  const sim = new Proxy({} as SimApi, { get: (_, key: string) => COMMANDS.has(key) ? (...a: unknown[]) => act(key, a)
    : typeof (raw as never)[key] === 'function' ? (raw[key as keyof SimApi] as (...a: unknown[]) => unknown).bind(raw) : raw[key as keyof SimApi] });

  // The balance player retries a lost expedition for ever, and each try brings the void closer. Here it gives up after one.
  const scripted = (policy: Policy) => {
    if (raw.state.phase === 'running') beatenBack = false;
    const def = beatenBack && raw.state.phase === 'event' && !raw.state.activeEvent?.preparingExpedition ? activeEventDef(raw.state) : undefined;
    const open = def?.options.flatMap((o, i) => unmetEventRequirement(raw.state, o) ? [] : [i]) ?? [];
    if (open.length) sim.chooseEventOption(open.at(-1)!); else decide(sim, policy);
  };

  // Neither player knows what an open gate is for: head straight out, so a run that cannot leave stands out.
  const leave = () => { if (raw.state.train.reversing) sim.reverse(false); const end = raw.state.settlements.find(x => x.type === 'terminus')!; sim.planPathTo(end.col, end.row); };

  let nextDecision = 0, lastPlace = '', movedAt = 0, stuckPhase = '', stuckFor = 0, lastAid = 0, cursor = 0, end = 'time limit', nextSave = chooser.int(300, 3000);
  const limit = run.seconds * 40;
  for (; step < limit && raw.state.time < run.seconds; step++) {
    const s = raw.state;
    if (s.phase === 'defeat' || s.phase === 'victory') { end = s.phase === 'victory' ? 'victory' : s.defeatReason ?? 'defeat'; break; }
    if (script) while (cursor < script.length && script[cursor][0] === step) { const [, name, ...args] = script[cursor++]; act(name, args.map(a => a ?? undefined)); /* JSON stores an omitted argument as null */ }
    else {
      const col = s.route.path[s.train.routeIndex][0];
      if (run.aid !== 'none' && s.phase === 'running' && s.time - lastAid >= 1) { lastAid = s.time; act('aid'); }
      if (run.aid === 'maw' && !swapped && s.phase === 'running' && col >= 156) act('testTrain');
      if (step >= nextSave) { nextSave = step + chooser.int(1500, 6000); act('saveLoad'); }
      if (step >= nextDecision) {
        try { if (raw.state.boss.gateOpen && raw.state.phase === 'running') leave(); else if (run.player === 'random') randomDecide(sim, chooser); else scripted(run.player); } catch (e) { crashes.push(`player: ${(e as Error).stack}`); }
        nextDecision = step + (run.player === 'random' ? chooser.int(2, 24) : DECISION_STEPS[run.player]);
        stuckFor = raw.state.phase === stuckPhase && !['running', 'paused'].includes(stuckPhase) ? stuckFor + 1 : 0;
        stuckPhase = raw.state.phase;
        if (stuckFor > STUCK_DECISIONS) { report([{ rule: 'stuck-screen', detail: `${stuckPhase} for ${stuckFor} decisions` }]); end = 'stuck'; break; }
      }
    }
    const before = raw.state.tick;
    try { raw.update(0.05); } catch (e) { crashes.push(`update: ${(e as Error).stack}`); }
    const t = raw.state.train;
    if (raw.state.tick !== before) {
      if (raw.state.tick % 3 === 0 || crashes.length) report(check(raw, true));
      report(ledger.check(raw.state));
      if (arrived && raw.state.phase === 'running' && !(t.stopped && t.stopReason === 'settlement')) report([{ rule: 'stop-skipped', detail: `reached a ${arrived} and is ${t.stopped ? `stopped for ${t.stopReason}` : 'already moving on'}` }]);
      arrived = null;
    }
    const place = `${t.routeIndex}:${t.progress.toFixed(3)}:${raw.state.route.path.length}`;
    if (place !== lastPlace) { lastPlace = place; movedAt = raw.state.time; }
    else if (raw.state.time - movedAt > STALL_SECONDS) { report([{ rule: 'stalled', detail: `no movement for ${STALL_SECONDS}s: ${t.stopReason}` }]); end = 'stalled'; break; }
    if (crashes.length) { report([{ rule: 'exception', detail: crashes[0].split('\n').slice(0, 4).join(' | ') }]); end = 'exception'; break; }
  }
  const s = raw.state;
  return { ...run, end, seconds: Math.round(s.time), steps: step, col: s.route.path[s.train.routeIndex]?.[0], findings, used, seen, actions: findings.length ? actions : [] };
}

const [mode, file] = process.argv.slice(2);
if (mode === 'replay') {
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  const r = play({ player: saved.player, aid: saved.aid, seed: saved.seed, seconds: saved.limit }, saved.actions);
  process.stdout.write(JSON.stringify({ ...r, limit: saved.limit }) + '\n');
} else for (const run of JSON.parse(mode) as Run[]) process.stdout.write(JSON.stringify({ ...play(run), limit: run.seconds }) + '\n');
