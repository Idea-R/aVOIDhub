/** A seeded player who makes random choices the UI would allow. It exists to reach odd states, not to play well. */
import type { SimApi } from '../../../src/sim/api';
import type { CarType, ExpeditionActionKind, LocoUpgradeKind } from '../../../src/core/types';
import type { Rng } from '../../../src/core/rng';
import { CAR_DEFS } from '../../../src/core/cars';
import { activeEventDef } from '../../../src/core/conversations';
import { unmetEventRequirement } from '../../../src/core/eventRequirements';
import { expeditionSwapOptions } from '../../../src/core/expeditionRules';
import { decide } from '../player';

const BUYABLE = (Object.keys(CAR_DEFS) as CarType[]).filter(t => t !== 'locomotive');
const LOCO: LocoUpgradeKind[] = ['speed', 'power', 'frame', 'crew'];

function crew(sim: SimApi, rng: Rng): void {
  const t = sim.state.train;
  sim.assignCrew(rng.pick(t.crew).id, rng.int(-1, t.cars.length - 1));
}
function reorder(sim: SimApi, rng: Rng): void {
  const n = sim.state.train.cars.length;
  if (n > 2 && sim.canReorder()) sim.moveCar(rng.int(1, n - 1), rng.int(1, n - 1));
}
function detach(sim: SimApi, rng: Rng): void {
  const n = sim.state.train.cars.length;
  if (n > 1) sim.detachFrom(rng.chance(0.7) ? n - 1 : rng.int(1, n - 1));
}

function shop(sim: SimApi, rng: Rng): void {
  const n = sim.state.train.cars.length;
  switch (rng.int(0, 9)) {
    case 0: case 1: sim.buyCar(rng.pick(BUYABLE), rng.chance(0.5) ? rng.int(1, n) : undefined); break;
    case 2: if (n > 3) sim.sellCar(rng.int(1, n - 1)); break;
    case 3: if (n > 1) sim.upgradeCar(rng.int(1, n - 1)); break;
    case 4: sim.upgradeLoco(rng.pick(LOCO)); break;
    case 5: sim.repairCar(rng.int(0, n - 1)); break;
    case 6: sim.repairAll(); break;
    case 7: reorder(sim, rng); break;
    case 8: if (rng.chance(0.2)) detach(sim, rng); else crew(sim, rng); break;
    default: sim.closeShop();
  }
}

function event(sim: SimApi, rng: Rng): void {
  const s = sim.state;
  if (s.activeEvent?.preparingExpedition) {
    const fit = s.train.crew.filter(c => c.hp > 20);
    if (rng.chance(0.25) || !fit.length) sim.cancelExpeditionPreparation();
    else sim.startExpedition(rng.shuffle(fit.slice()).slice(0, rng.int(1, 3)).map(c => c.id));
    return;
  }
  const open = activeEventDef(s)!.options.flatMap((o, i) => unmetEventRequirement(s, o) ? [] : [i]);
  if (open.length) sim.chooseEventOption(rng.pick(open));
}

function expedition(sim: SimApi, rng: Rng): void {
  const x = sim.state.expedition!;
  if (x.outcome) { sim.endExpedition(); return; }
  if (x.awaitingAdvance) { sim.advanceExpedition(rng.chance(0.8)); return; }
  if (x.pending) { sim.expeditionResolve(rng.pick(['perfect', 'good', 'good', 'miss'] as const)); return; }
  const swaps = expeditionSwapOptions(x);
  const kind = rng.pick(['strike', 'strike', 'strike', 'guard', 'special', 'special', ...(swaps.length ? ['swap'] : []), ...(rng.chance(0.1) ? ['flee'] : [])] as ExpeditionActionKind[]);
  const foes = x.foes.flatMap((f, i) => f.hp > 0 ? [i] : []);
  sim.expeditionAction(kind, rng.pick(foes), kind === 'swap' ? rng.pick(swaps).index : undefined);
}

function travel(sim: SimApi, rng: Rng): void {
  const s = sim.state, t = s.train;
  if (sim.isReversing()) { if (rng.chance(0.15)) sim.reverse(false); else if (rng.chance(0.1)) crew(sim, rng); return; }
  const roll = rng.next();
  if (roll < 0.62) { decide(sim, 'ordinary'); return; }
  if (roll < 0.70) { const o = sim.plannableTiles(); if (o.length) { const x = rng.pick(o); sim.planTile(x.col, x.row); } return; }
  if (roll < 0.74) { sim.unplanLast(); return; }
  if (roll < 0.755) { sim.clearPlan(); return; }
  if (roll < 0.76) { sim.reverse(true); return; }
  if (roll < 0.84) { crew(sim, rng); return; }
  if (roll < 0.845) { detach(sim, rng); return; }
  if (roll < 0.87) { if (s.phase === 'running') sim.pause(); return; }
  if (roll < 0.88) { sim.setSpeed(rng.pick([1, 2] as const)); return; }
  if (sim.canService()) {
    const k = rng.int(0, 4);
    if (k === 0) sim.setServiceHold(rng.chance(0.5));
    else if (k === 1) sim.setFieldRepair(rng.chance(0.7));
    else if (k === 2) reorder(sim, rng);
    else if (t.stopped) sim.depart();
  }
}

export function randomDecide(sim: SimApi, rng: Rng): void {
  switch (sim.state.phase) {
    case 'shop': shop(sim, rng); break;
    case 'relic': sim.chooseRelic(rng.int(0, sim.state.pendingRelicChoice!.options.length - 1)); break;
    case 'event': event(sim, rng); break;
    case 'expedition': expedition(sim, rng); break;
    // planning, postings and field service all work while paused
    case 'paused': if (rng.chance(0.4)) sim.resume(); else travel(sim, rng); break;
    case 'running': travel(sim, rng); break;
    default: break;
  }
}
