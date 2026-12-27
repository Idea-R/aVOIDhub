/** Rules every run must keep, whatever the player does. Read-only: checking never changes a run. */
import type { SimApi } from '../../../src/sim/api';
import type { EventBus } from '../../../src/core/events';
import type { ResourceKey, SimState } from '../../../src/core/types';
import { hexDistance, hexToWorld } from '../../../src/core/hex';
import { HEX_R, MAX_CARS } from '../../../src/core/config';
import { carPassengerCap } from '../../../src/sim/helpers';
import { activeEventDef } from '../../../src/core/conversations';
import { unmetEventRequirement } from '../../../src/core/eventRequirements';

export interface Finding { rule: string; detail: string }
const KEYS: ResourceKey[] = ['rails', 'scrap', 'coal', 'ammo', 'food'];

/** First non-finite number anywhere in the state (tiles are static apart from void flags, so they are skipped). */
function badNumber(v: unknown, path: string): string | null {
  if (typeof v === 'number') return Number.isFinite(v) ? null : `${path} = ${v}`;
  if (!v || typeof v !== 'object') return null;
  for (const [k, x] of Object.entries(v)) {
    if (path === '' && k === 'tiles' || k === 'railLinks' || k === 'railLines') continue;
    const bad = badNumber(x, path ? `${path}.${k}` : k);
    if (bad) return bad;
  }
  return null;
}

/** Totals rebuilt from events, so a reward or a loss that happens twice (or silently) shows up. */
export class Ledger {
  passengers = 0; marks = 0; crew = 0;
  private once = new Set<string>();
  private repeats: string[] = [];
  constructor(s: SimState) { this.resync(s); }
  resync(s: SimState): void { this.passengers = s.train.passengers; this.marks = s.train.marks; this.crew = s.train.crew.length; }
  listen(bus: EventBus): void {
    const first = (key: string) => { if (this.once.has(key)) this.repeats.push(key); this.once.add(key); };
    bus.on('passengers:board', e => { this.passengers += e.count; });
    bus.on('passengers:lost', e => { this.passengers -= e.count; });
    bus.on('passengers:delivered', e => { this.passengers -= e.count; });
    bus.on('marks:change', e => { this.marks = Math.max(0, this.marks + e.delta); });
    bus.on('crew:joined', () => { this.crew++; });
    bus.on('settlement:reached', e => first(`settlement ${e.id} rewarded`));
    bus.on('bounty:done', e => first(`bounty ${e.id} paid`));
    bus.on('boss:died', e => first(`${e.type} beaten`));
    bus.on('relic:taken', e => first(`relic ${e.id} taken`));
    bus.on('run:victory', () => first('run won'));
    bus.on('run:defeat', () => first('run lost'));
  }
  check(s: SimState): Finding[] {
    const out: Finding[] = this.repeats.map(detail => ({ rule: 'paid-twice', detail }));
    this.repeats = [];
    if (this.passengers !== s.train.passengers) out.push({ rule: 'passenger-ledger', detail: `events say ${this.passengers}, train says ${s.train.passengers}` });
    if (this.marks !== s.train.marks) out.push({ rule: 'marks-ledger', detail: `events say ${this.marks}, train says ${s.train.marks}` });
    if (this.crew !== s.train.crew.length) out.push({ rule: 'crew-ledger', detail: `events say ${this.crew}, train says ${s.train.crew.length}` });
    this.resync(s);
    return out;
  }
}

/** `ticked`: a simulation step ran since the last command. Capacity and boarder lists settle on a step. */
export function check(sim: SimApi, ticked: boolean): Finding[] {
  const s = sim.state, t = s.train, out: Finding[] = [];
  const fail = (rule: string, detail: string) => { out.push({ rule, detail }); };
  // Every number in the state is a lot to walk, and a bad one spreads rather than heals: look once a second.
  const nan = !ticked || s.tick % 20 < 3 ? badNumber(s, '') : null;
  if (nan) fail('non-finite', nan);
  const over = s.phase === 'defeat' || s.phase === 'victory';

  for (const k of KEYS) {
    if (t.resources[k] < 0) fail('negative-resource', `${k} ${t.resources[k]}`);
    if (ticked && t.resources[k] > t.capacity[k] + 1e-6) fail('over-capacity', `${k} ${t.resources[k]} of ${t.capacity[k]}`);
  }
  if (t.marks < 0) fail('negative-resource', `marks ${t.marks}`);
  if (t.morale < 0 || t.morale > 100) fail('range', `morale ${t.morale}`);

  if (t.cars[0]?.type !== 'locomotive') fail('train', 'car 0 is not the locomotive');
  if (t.cars.length > MAX_CARS) fail('train', `${t.cars.length} cars`);
  if (new Set(t.cars.map(c => c.id)).size !== t.cars.length) fail('train', 'duplicate car id');
  let riders = 0;
  t.cars.forEach((c, i) => {
    riders += c.passengers;
    if (!over && c.hp <= 0) fail('dead-car', `${c.type} at ${i} still coupled with ${c.hp} hp`);
    if (c.hp > c.maxHp + 1e-6) fail('range', `${c.type} hp ${c.hp}/${c.maxHp}`);
    if (c.heat < 0 || c.heat > 120) fail('range', `${c.type} heat ${c.heat}`);
    if (c.passengers < 0 || !Number.isInteger(c.passengers) || c.passengers > carPassengerCap(c)) fail('seats', `${c.type} at ${i} carries ${c.passengers} of ${carPassengerCap(c)}`);
    if (c.crewId && t.crew.find(x => x.id === c.crewId)?.carIndex !== i) fail('crew-index', `car ${i} names ${c.crewId}, who is posted elsewhere`);
    if (ticked && !over) for (const id of c.boarders) {
      const e = s.enemies.find(x => x.id === id);
      if (!e || e.hp <= 0) fail('ghost-boarder', `${id} is listed in car ${i} but is ${e ? 'dead' : 'gone'}`);
    }
  });
  if (riders !== t.passengers) fail('passengers', `cars carry ${riders}, train says ${t.passengers}`);
  if (new Set(t.crew.map(c => c.id)).size !== t.crew.length) fail('crew', 'duplicate crew id');
  for (const c of t.crew) {
    if (c.hp < 0 || c.hp > 100) fail('range', `crew ${c.name} hp ${c.hp}`);
    if (c.carIndex >= 0 && t.cars[c.carIndex]?.crewId !== c.id) fail('crew-index', `${c.name} says car ${c.carIndex}, which names ${t.cars[c.carIndex]?.crewId ?? 'nobody'}`);
  }
  if (new Set(t.relics).size !== t.relics.length) fail('relics', 'duplicate relic');
  if (ticked && t.trailX.length < t.cars.length) fail('train', 'a car has no position');

  const p = s.route.path;
  if (!p[t.routeIndex]) fail('route', `routeIndex ${t.routeIndex} of ${p.length}`);
  if (t.progress < 0 || t.progress > 1) fail('range', `progress ${t.progress}`);
  for (let i = Math.max(1, t.routeIndex - 6); i < p.length; i++) if (hexDistance(...p[i - 1], ...p[i]) !== 1) fail('route', `gap between ${p[i - 1]} and ${p[i]}`);

  // Every screen must leave the player something to press.
  if (s.phase === 'event') {
    const def = s.activeEvent && activeEventDef(s);
    if (!def) fail('no-way-out', `event ${s.activeEvent?.defId ?? 'missing'} has no definition`);
    else if (!s.activeEvent!.preparingExpedition && !def.options.some(o => !unmetEventRequirement(s, o))) fail('no-way-out', `event ${def.id}: every option is refused`);
  }
  if (s.phase === 'relic' && !s.pendingRelicChoice?.options.length) fail('no-way-out', 'relic screen without a choice');
  if (s.phase === 'expedition') {
    const x = s.expedition;
    if (!x) fail('no-way-out', 'expedition screen without an expedition');
    else if (!x.outcome && !x.awaitingAdvance && !x.pending && (x.turn !== 'player' || !x.actors[x.activeActor] || x.actors[x.activeActor].down)) fail('no-way-out', `expedition waits on nobody (${x.turn} turn)`);
  }
  if (s.phase === 'shop' && !(t.stopped && t.stopReason === 'settlement')) fail('no-way-out', `yard screen while ${t.stopped ? `stopped for ${t.stopReason}` : 'moving'}: closing it does nothing`);
  if (s.boss.gateOpen && !over && ticked) {
    // Losing the race to the front is a fair defeat; a gate swallowed ahead of the front is not.
    const end = s.settlements.find(x => x.type === 'terminus')!;
    if (s.tiles[end.row * s.mapW + end.col].void && hexToWorld(end.col, end.row).x > s.void.front[end.row] + HEX_R) fail('unwinnable', 'the gate is open but was swallowed ahead of the void front');
    const at = p[t.routeIndex];
    if (t.stopped && at?.[0] === end.col && at[1] === end.row) fail('unwinnable', 'the train stands at the open gate and the run goes on');
  }
  return out;
}
