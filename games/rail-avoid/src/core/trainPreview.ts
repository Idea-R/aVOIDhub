/**
 * What a purchase, upgrade, move, sale or detach will change, before it is committed.
 *
 * There are no game rules here. The change is made by the simulation's own functions on a private copy of the train,
 * and the copy is then read by running the simulation's own train and combat steps on it for one very short tick.
 * The live state is only read. The copy has its own random generators and an event bus nobody listens to.
 */
import type { Car, CarType, LocoUpgradeKind, SimState } from './types';
import type { SimContext } from '../sim/api';
import { CAR_DEFS } from './cars';
import { TRAIN } from './config';
import { EventBus } from './events';
import { Rng } from './rng';
import { buyCar, sellCar, upgradeCar, upgradeLoco } from '../sim/settlements';
import { detachFrom, moveCar, updateTrain } from '../sim/train';
import { canReorder } from '../sim/service';
import { updateCombat } from '../sim/combat';
import { carPos, destroyCar, spawnEnemy } from '../sim/helpers';

export type TrainOp =
  | { kind: 'buy'; type: CarType; insertAt?: number }
  | { kind: 'sell'; index: number }
  | { kind: 'upgrade'; index: number }
  | { kind: 'loco'; track: LocoUpgradeKind }
  | { kind: 'move'; from: number; to: number }
  | { kind: 'detach'; index: number };

export type Stall = 'no power' | 'too little power' | 'no scrap' | 'offline';

export interface CarReading {
  id: string;
  type: CarType;
  /** Share of its power need that is met, 0..1; null when it needs none. */
  power: number | null;
  /** Whether the main weapon engages a target beside it at this power level; null without a weapon. */
  engages: boolean | null;
  /** Shared stock covers the next shot; null when the car uses no ammo. */
  stocked: boolean | null;
  /** Net heat per second while the car works, before heat from its own shots and flow between cars. */
  heat: number;
  /** Damage per second that marines and flamethrowers here or next door do to a raider aboard this car. */
  boarderDefence: number;
  /** Neighbours hurt if this car is destroyed. */
  blast: string[];
  /** Workshops only: null while producing, otherwise why not. */
  stall?: Stall | null;
}

export interface TrainReading {
  cars: CarReading[];
  powerMade: number;
  powerUsed: number;
  ammo: number;
  /** Cars that are making ammo. */
  suppliers: string[];
}

export type EffectKind = 'power' | 'heat' | 'ammo' | 'link';
export type EffectTone = 'bad' | 'warn' | 'good' | 'info';
export interface TrainEffect { kind: EffectKind; tone: EffectTone; text: string }
export interface TrainPreview { before: TrainReading; after: TrainReading; effects: TrainEffect[] }

const PROBE_DT = 1e-3;
/** Well inside 0..120 and below the damage threshold, so a heat rate is never clipped and nothing ignites. */
const PROBE_HEAT = 60;
const round = (v: number, places: number): number => { const k = 10 ** places; return Math.round(v * k) / k + 0; };

/** Copy everything the train and combat steps write to; share the map, which they only read. */
function scratch(s: SimState): SimState {
  const t = s.train;
  return {
    ...s,
    route: { ...s.route, path: s.route.path.slice(), builtLinks: s.route.builtLinks.slice(), sapperCharges: [] },
    train: {
      ...t,
      cars: t.cars.map(c => ({ ...c, boarders: c.boarders.slice(), derived: { ...c.derived } })),
      crew: t.crew.map(c => ({ ...c })),
      resources: { ...t.resources }, capacity: { ...t.capacity }, locoUpgrades: { ...t.locoUpgrades },
      service: t.service ? { ...t.service } : undefined,
      trailX: t.trailX.slice(), trailY: t.trailY.slice(), trailAngle: t.trailAngle.slice(),
    },
    enemies: s.enemies.map(e => ({ ...e, extra: { ...e.extra } })),
    projectiles: [],
    stats: { ...s.stats, kills: { ...s.stats.kills } },
    director: { ...s.director, killsByClass: { ...s.director.killsByClass } },
    log: s.log.slice(),
  };
}

function privateContext(state: SimState, dt: number): SimContext {
  const rng = (): Rng => new Rng(1);
  return { state, bus: new EventBus(), rng: { world: rng(), waves: rng(), events: rng(), combat: rng() }, dt, invulnerable: true };
}

/** One short tick of the real train step on a parked copy, with every car working. */
function tickTrain(live: SimState, scrap?: number): SimState {
  const s = scratch(live);
  s.phase = 'running';
  s.enemies = [];
  const t = s.train;
  Object.assign(t, { stopped: true, stopReason: 'settlement', reversing: false });
  if (scrap !== undefined) t.resources.scrap = scrap;
  for (const c of t.cars) { c.heat = PROBE_HEAT; c.derived.activity = 1; c.workTimer = 0; c.boarders = []; }
  updateTrain(privateContext(s, PROBE_DT), () => undefined);
  return s;
}

/** Power share per car id as the next tick will set it. `derived.powerRatio` only refreshes while the run is moving. */
export function powerShares(live: SimState): Map<string, number> {
  const cars = live.phase === 'running' ? live.train.cars : tickTrain(live).train.cars;
  return new Map(cars.map(c => [c.id, c.derived.powerRatio]));
}

const isWorkshop = (type: CarType): boolean => type === 'foundry' || type === 'fabricator';

export function readTrain(live: SimState): TrainReading {
  const s = tickTrain(live);
  const cars = s.train.cars.slice();
  const base = cars.map((c, i): CarReading => {
    const def = CAR_DEFS[c.type];
    return {
      id: c.id, type: c.type,
      power: def.powerUse > 0 ? round(c.derived.powerRatio, 4) : null,
      engages: null,
      stocked: def.weapon && def.weapon.ammoPerShot > 0 ? c.derived.hasAmmoSupply : null,
      heat: round((c.heat - PROBE_HEAT) / PROBE_DT, 2),
      boarderDefence: 0,
      blast: c.type === 'reactor' && i > 0 ? blastOf(live, i) : [],
    };
  });

  // Workshops: did the real production step advance them? If not, does scrap alone fix it?
  const shops = cars.filter(c => isWorkshop(c.type));
  const rich = shops.some(c => c.workTimer <= 0) ? tickTrain(live, 1000).train.cars : [];
  for (const c of shops) {
    const r = base[cars.indexOf(c)];
    r.stall = c.workTimer > 0 ? null
      : (rich.find(x => x.id === c.id)?.workTimer ?? 0) > 0 ? 'no scrap'
      : c.hp <= 0 || c.disabled ? 'offline'
      : c.derived.powerRatio > 0 ? 'too little power' : 'no power';
  }

  probeCombat(s, base);
  return {
    cars: base,
    powerMade: round(s.train.totalPowerGen, 2), powerUsed: round(s.train.totalPowerUse, 2),
    ammo: round(s.train.resources.ammo, 2),
    suppliers: base.filter(r => r.type === 'foundry' && r.stall === null).map(r => r.id),
  };
}

/** Put one raider aboard every car, and one ground and one air target beside every gun, then run the real combat step. */
function probeCombat(s: SimState, out: CarReading[]): void {
  const ctx = privateContext(s, PROBE_DT);
  const TOUGH = 1e6;
  const cars = s.train.cars;
  const aboard = cars.map((car, i) => {
    const p = carPos(s, i);
    const e = spawnEnemy(ctx, 'raider', p.x, p.y);
    Object.assign(e, { hp: TOUGH, maxHp: TOUGH, state: 'boarded', boardedCar: i, targetCar: i, stunned: 9 });
    car.boarders = [e.id];
    // Shots are separate from the continuous sweep of boarders being measured.
    car.cooldown = TOUGH; car.guardCooldown = TOUGH;
    if (CAR_DEFS[car.type].weapon) for (const type of ['raider', 'harpy'] as const) {
      Object.assign(spawnEnemy(ctx, type, p.x, p.y + 30), { hp: TOUGH, maxHp: TOUGH, state: 'approach', targetCar: i, stunned: 9 });
    }
    return e;
  });
  updateCombat(ctx);
  out.forEach((r, i) => {
    r.boarderDefence = round((TOUGH - aboard[i].hp) / PROBE_DT, 1);
    if (CAR_DEFS[r.type].weapon) r.engages = cars[i].derived.targetEnemyId !== null;
  });
}

function blastOf(live: SimState, index: number): string[] {
  const s = scratch(live);
  const cars = s.train.cars.slice(), hp = cars.map(c => c.hp);
  destroyCar(privateContext(s, 0), index, 'preview');
  return cars.filter((c, i) => i !== index && c.hp < hp[i]).map(c => c.id);
}

function commit(ctx: SimContext, op: TrainOp): boolean {
  switch (op.kind) {
    case 'buy': return buyCar(ctx, op.type, op.insertAt);
    case 'sell': return sellCar(ctx, op.index);
    case 'upgrade': return upgradeCar(ctx, op.index);
    case 'loco': return upgradeLoco(ctx, op.track);
    case 'move': return canReorder(ctx) && moveCar(ctx, op.from, op.to);
    case 'detach': return detachFrom(ctx, op.index);
  }
}

/** Null when the simulation would refuse the change right now. */
export function previewTrain(live: SimState, op: TrainOp): TrainPreview | null {
  const next = scratch(live);
  if (!commit(privateContext(next, 0), op)) return null;
  const before = readTrain(live), after = readTrain(next);
  return { before, after, effects: describeChange(before, after) };
}

// ---------- wording ----------
const pct = (v: number): string => `${Math.round(v * 100)}%`;
const signed = (v: number): string => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(round(v, 1))}`;
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const TONE_ORDER: Record<EffectTone, number> = { bad: 0, warn: 1, good: 2, info: 3 };

function nameList(cars: CarReading[]): string {
  const counts = new Map<string, number>();
  for (const c of cars) { const n = CAR_DEFS[c.type].name; counts.set(n, (counts.get(n) ?? 0) + 1); }
  return [...counts].map(([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(', ');
}

/** Only differences are listed. Cars affected in the same way share one line. */
export function describeChange(before: TrainReading, after: TrainReading): TrainEffect[] {
  const groups = new Map<string, { kind: EffectKind; tone: EffectTone; text: (names: string) => string; cars: CarReading[] }>();
  const add = (kind: EffectKind, tone: EffectTone, key: string, text: (names: string) => string, car?: CarReading): void => {
    const g = groups.get(key) ?? { kind, tone, text, cars: [] };
    if (car) g.cars.push(car);
    groups.set(key, g);
  };
  const old = new Map(before.cars.map(c => [c.id, c]));
  const coolersBeside = (r: TrainReading, id: string): CarReading[] => {
    const i = r.cars.findIndex(c => c.id === id);
    return [r.cars[i - 1], r.cars[i + 1]].filter(c => c && CAR_DEFS[c.type].cooling > 0);
  };

  for (const c of after.cars) {
    const o = old.get(c.id);
    if (c.power !== null) {
      const was = o?.power ?? 1, from = pct(was), to = pct(c.power);
      if (from !== to) {
        if (c.power === 0) add('power', 'bad', 'p0', n => `No power: ${n}. No working generator within ${TRAIN.powerRange} cars.`, c);
        else if (c.power < was) add('power', 'bad', `p-${o ? from : ''}${to}`, n => (o ? `Low power: ${n} ${from} → ${to}` : `Low power: ${n} at ${to}`), c);
        else add('power', 'good', `p+${from}${to}`, n => `More power: ${n} ${from} → ${to}`, c);
      }
      if (c.engages === false && c.power < 1 && o?.engages !== false) add('power', 'bad', 'hold', n => `Will not fire without full power: ${n}`, c);
      if (c.engages && o?.engages === false) add('power', 'good', 'fire', n => `Can fire again: ${n}`, c);
    }
    if (c.stocked === false && o?.stocked !== false) add('ammo', 'bad', 'dry', n => `No stock: ${n}. ${Math.floor(after.ammo)} shared ammo is not enough for a shot.`, c);
    if (c.stocked && o?.stocked === false) add('ammo', 'good', 'wet', n => `In stock again: ${n}`, c);
    if (c.stall && o?.stall !== c.stall) add('ammo', 'bad', `stall${c.type}${c.stall}`, n => `${n} ${o ? 'stops' : 'idle'}: ${c.stall}`, c);
    if (c.stall === null && o?.stall) add('ammo', 'good', `run${c.type}`, n => `${n} starts working`, c);

    const heat = signed(c.heat);
    if (o ? signed(o.heat) !== heat : c.heat > 0) {
      const now = coolersBeside(after, c.id), then = o ? coolersBeside(before, c.id) : [];
      const cooler = o ? c.heat < o.heat : false;
      const why = cooler && now.length > then.length ? `, beside ${CAR_DEFS[now[0].type].name}`
        : !cooler && now.length < then.length ? `, no longer beside ${CAR_DEFS[then[0].type].name}` : '';
      const text = (n: string): string => (o ? `Heat: ${n} ${signed(o.heat)} → ${heat}/s when working${why}` : `Heat: ${n} ${heat}/s when working`);
      add('heat', cooler ? 'good' : c.heat > 0 ? 'warn' : 'info', `h${text('')}`, text, c);
    }

    const guard = c.boarderDefence, guardWas = o?.boarderDefence ?? 0;
    if (guard !== guardWas) {
      const text = (n: string): string => (o ? `Boarder defence: ${n} ${guardWas} → ${guard}/s` : `Boarder defence: ${n} ${guard}/s`);
      add('link', guard > guardWas ? 'good' : 'warn', `g${text('')}`, text, c);
    }
    const near = (ids: string[], r: TrainReading): string => nameList(r.cars.filter(x => ids.includes(x.id)));
    const exposed = c.blast.filter(id => !o?.blast.includes(id));
    if (exposed.length) add('link', 'warn', `b${c.id}`, n => `If destroyed, ${n} would blast ${near(exposed, after)}`, c);
    const spared = (o?.blast ?? []).filter(id => !c.blast.includes(id) && after.cars.some(x => x.id === id));
    if (spared.length) add('link', 'good', `s${c.id}`, n => `Out of ${n} blast: ${near(spared, after)}`, c);
  }

  const usesAmmo = (r: TrainReading): CarReading[] => r.cars.filter(c => c.stocked !== null);
  const guns = usesAmmo(after), stock = Math.floor(after.ammo);
  if (guns.length) {
    const had = before.suppliers.length > 0, has = after.suppliers.length > 0;
    if (had && !has) add('ammo', 'bad', 'sup-', () => `No supplier: nothing aboard makes ammo now. ${plural(guns.length, 'gun')} on ${stock} shared ammo.`);
    else if (!had && has) add('ammo', 'good', 'sup+', () => `Ammo supplier for ${plural(guns.length, 'gun')}: ${nameList(after.cars.filter(c => after.suppliers.includes(c.id)))}`);
    else if (!has && guns.some(c => !old.has(c.id))) add('ammo', 'info', 'sup0', () => 'No supplier aboard: fires from shared stock only');
  }
  if (Math.floor(before.ammo) !== stock) add('ammo', stock < before.ammo ? 'warn' : 'info', 'stock', () => `Shared ammo ${Math.floor(before.ammo)} → ${stock}`);
  if (before.powerUsed !== after.powerUsed || before.powerMade !== after.powerMade) {
    const part = (a: number, b: number): string => (a === b ? `${b}` : `${a} → ${b}`);
    add('power', 'info', 'total', () => `Train power: ${part(before.powerUsed, after.powerUsed)} used, ${part(before.powerMade, after.powerMade)} made`);
  }
  return [...groups.values()].map(g => ({ kind: g.kind, tone: g.tone, text: g.text(nameList(g.cars)) }))
    .sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]);
}

/** Car position for an id, for actions confirmed after the train may have changed. */
export function carIndexOf(s: SimState, car: Pick<Car, 'id'>): number { return s.train.cars.findIndex(c => c.id === car.id); }
