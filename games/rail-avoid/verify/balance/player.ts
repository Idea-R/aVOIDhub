/**
 * Scripted players for headless balance measurement. They only use commands the UI exposes:
 * no debug grants, warps, invulnerability or perfect timing. Decisions happen twice a second
 * unless noted.
 *
 * 'ordinary' - looks after coal/scrap/ammo, repairs at yards and staffed stops, buys guns and power.
 * 'slow'     - the same choices, but decides every 3 s, plans only when 2 tiles remain and never leaves a stop early.
 * 'careless' - the older recovery-probe policy: nearest stop, one cannon, never manages supplies.
 * With `heed`, any of them also acts on the Iron Wagon notice until the fight starts: it favours yards while
 * it lacks a cannon or a sound locomotive, saves for the cannon, and holds a staffed stop for field repairs.
 * Neither is a model of human skill; their survival rates are not human win rates.
 */
import type { SimApi } from '../../src/sim/api';
import type { CarType, Settlement } from '../../src/core/types';
import { CAR_DEFS } from '../../src/core/cars';
import { TRAIN } from '../../src/core/config';
import { hexDistance } from '../../src/core/hex';

export type Policy = 'ordinary' | 'slow' | 'careless';
/** Fixed 0.05 s steps between decisions. */
export const DECISION_STEPS: Record<Policy, number> = { ordinary: 10, slow: 60, careless: 10 };

function assignCrew(sim: SimApi, policy: Policy): void {
  const t = sim.state.train;
  const free = (pred: (type: CarType, i: number) => boolean) => t.cars.findIndex((c, i) => c.hp > 0 && !c.crewId && pred(c.type, i));
  for (const cr of t.crew) {
    if (cr.carIndex >= 0) continue;
    let idx = -1;
    if (policy !== 'careless') {
      if (cr.specialty === 'gunner') idx = free(type => (CAR_DEFS[type].weapon?.ammoPerShot ?? 0) > 0);
      if (cr.specialty === 'mechanic') {
        const worst = t.cars.map((c, i) => ({ c, i })).filter(x => x.c.hp > 0 && !x.c.crewId).sort((a, b) => a.c.hp / a.c.maxHp - b.c.hp / b.c.maxHp)[0];
        idx = worst ? worst.i : -1;
      }
      if (cr.specialty === 'engineer') idx = free((type, i) => i > 0 && CAR_DEFS[type].powerGen > 0);
      if (idx < 0) idx = free((_type, i) => i === t.cars.length - 1); // guard the rear, where most waves arrive
    }
    if (idx < 0) idx = free(() => true);
    if (idx >= 0) sim.assignCrew(cr.id, idx);
  }
}

function shop(sim: SimApi, policy: Policy): void {
  const t = sim.state.train;
  sim.repairAll();
  if (policy === 'careless') {
    if (!t.cars.some(c => c.type === 'cannon') && t.resources.scrap >= 48) sim.buyCar('cannon');
  } else {
    const reserve = 10;
    const count = (type: CarType) => t.cars.filter(c => c.type === type).length;
    for (let n = 0; n < 4; n++) {
      const pull = t.totalPowerGen / (t.totalWeight / TRAIN.weightPerPower);
      const want: CarType = !count('cannon') ? 'cannon' : pull < 0.8 && count('boiler') < 2 ? 'boiler'
        : count('gatling') < 2 ? 'gatling' : count('cannon') < 2 ? 'cannon' : 'barracks';
      if (t.cars.length >= 9 || t.resources.scrap < CAR_DEFS[want].cost + reserve || !sim.buyCar(want)) break;
    }
  }
  sim.closeShop();
}

/** First listed acceptable option for each event; unlisted events take the first one accepted. */
const EVENT_PREFERENCE: Record<string, number[]> = {
  node_market: [3], node_shrine: [1], node_site: [1], node_wreck: [1],
  mystery_cache: [0], mystery_away: [1], mystery_ambush: [1, 0], mystery_survivor: [0, 2], mystery_weapon: [1],
  mystery_dock: [2], salvage: [1], hungry: [2], sickness: [0, 1], mutiny: [0, 1, 2],
};

function event(sim: SimApi, policy: Policy): void {
  const s = sim.state;
  const id = s.activeEvent?.defId ?? '';
  let order = policy === 'careless' ? [2, 1, 0] : [...(EVENT_PREFERENCE[id] ?? []), 0, 1, 2, 3];
  if (policy !== 'careless' && id === 'node_market') {
    if (s.train.resources.ammo < 40) order = [1, ...order];
    else if (s.train.resources.rails < 8) order = [0, ...order];
  }
  if (s.activeEvent?.preparingExpedition) {
    if (sim.startExpedition(s.train.crew.filter(c => c.hp > 20).slice(0, 3).map(c => c.id))) return;
    sim.cancelExpeditionPreparation();
  }
  for (const i of order) if (sim.chooseEventOption(i)) return;
}

/** About 45 hexes of travel for the starting train: a player watching the gauge detours before it is empty. */
const COAL_LOW = 45;

const locoHurt = (sim: SimApi) => sim.state.train.cars[0].hp < sim.state.train.cars[0].maxHp * 0.7;
const unready = (sim: SimApi) => locoHurt(sim) || !sim.state.train.cars.some(c => c.type === 'cannon');

function settlementScore(sim: SimApi, st: Settlement, distance: number): number {
  const t = sim.state.train, r = t.resources;
  let score = -distance;
  const hurt = t.cars.some(c => c.hp < c.maxHp * 0.6);
  if (st.type === 'yard') score += hurt || r.scrap >= 58 ? 8 : 3;
  if ((st.offers.coal ?? 0) > 0 && r.coal < COAL_LOW) score += 14;
  if ((st.offers.rails ?? 0) > 0 && r.rails < 10) score += 5;
  if ((st.offers.ammo ?? 0) > 0 && r.ammo < 40) score += 6;
  if ((st.offers.scrap ?? 0) > 0 && r.scrap < 20) score += 3;
  if (hurt && (st.offers.scrap ?? 0) > 0) score += 1;
  return score;
}

function plan(sim: SimApi, policy: Policy, heed: boolean): void {
  const s = sim.state, t = s.train;
  if (s.route.path.length - 1 - t.routeIndex >= (policy === 'slow' ? 3 : sim.currentPlanRange() - 1)) return;
  if (s.route.blocked) sim.clearPlan();
  const end = s.route.path.at(-1)!;
  const reach = (st: Settlement) => policy !== 'careless' && t.resources.coal < COAL_LOW && (st.offers.coal ?? 0) > 0 ? 16 : 9;
  const targets = s.settlements
    .filter(st => !st.visited && !st.consumed && st.col > end[0] && hexDistance(st.col, st.row, ...end) <= reach(st))
    .map(st => { const d = hexDistance(st.col, st.row, ...end); return { st, score: (policy === 'careless' ? -d : settlementScore(sim, st, d)) + (heed && st.type === 'yard' && unready(sim) ? 12 : 0) }; })
    .sort((a, b) => b.score - a.score);
  if (targets.slice(0, 3).some(({ st }) => sim.planPathTo(st.col, st.row).ok)) return;
  if (sim.junctionOptions().sort((a, b) => b.col - a.col).some(b => sim.planTile(b.col, b.row).ok)) return;
  const tile = sim.plannableTiles().sort((a, b) => Number(b.free) - Number(a.free) || b.col - a.col)[0];
  if (tile) sim.planTile(tile.col, tile.row);
}

function service(sim: SimApi, policy: Policy, heed: boolean): void {
  const s = sim.state, t = s.train;
  if (!t.stopped || t.stopReason !== 'settlement') return;
  const margin = sim.voidDistance();
  if (heed && !s.boss.active && margin > 400 && t.resources.scrap > 5 && locoHurt(sim) && (t.service?.repairing || (sim.canService() && sim.setFieldRepair(true)))) return;
  if (policy !== 'careless') {
    const repairing = !!t.service?.repairing;
    // Sitting still under a boss's guns costs more hull than the workshop restores.
    if (repairing) { if (margin < 300 || s.boss.active) sim.depart(); return; }
    if (!s.boss.active && margin > 400 && t.resources.scrap > 5 && t.cars.some(c => c.hp / c.maxHp < 0.65) && sim.canService() && sim.setFieldRepair(true)) return;
  }
  // Finished field work holds the stop until the player departs; otherwise the 12 s timetable applies.
  if (t.service || (policy !== 'slow' && t.stopTimer > 5)) sim.depart();
}

/** One decision. Call every DECISION_STEPS sim steps; dialogs do not advance sim time. */
export function decide(sim: SimApi, policy: Policy, heed = false): void {
  const s = sim.state;
  switch (s.phase) {
    case 'shop': shop(sim, policy); break;
    case 'relic': sim.chooseRelic(0); break;
    case 'event': event(sim, policy); break;
    case 'expedition': {
      const x = s.expedition!;
      if (x.outcome) sim.endExpedition();
      else if (x.awaitingAdvance) sim.advanceExpedition(true);
      else if (x.pending) sim.expeditionResolve('good');
      else sim.expeditionAction('strike');
      break;
    }
    case 'running': assignCrew(sim, policy); service(sim, policy, heed); plan(sim, policy, heed); break;
    default: break;
  }
}
