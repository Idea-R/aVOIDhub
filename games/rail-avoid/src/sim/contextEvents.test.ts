import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../core/events';
import { CONTEXT_EVENTS, PASSENGER_EVENTS, eventById } from '../core/passengerEvents';
import { currentMainLine, eventContextHolds, unmetEventRequirement } from '../core/eventRequirements';
import { edgeKey } from '../core/hex';
import type { ResourceKey, SimState, WeatherKind } from '../core/types';
import { createSim } from './sim';

// Building a world dominates these tests; a busy machine can take seconds per world.
vi.setConfig({ testTimeout: 60_000 });

type Sim = ReturnType<typeof createSim>;
const RES: ResourceKey[] = ['scrap', 'rails', 'coal', 'ammo', 'food'];

/** A quiet running train: clear noon on self-laid track, stores half full, so every gain and cost is visible. */
function fixture(seed = 12345) {
  const bus = new EventBus();
  const shown: string[] = [], resolved: Array<{ defId: string; option: number; summary: string }> = [];
  bus.on('event:show', e => shown.push(e.defId));
  bus.on('event:resolved', e => resolved.push(e));
  const sim = createSim(seed, bus);
  const s = sim.state;
  s.train.stopped = false; s.train.stopReason = 'none';
  s.train.routeIndex = s.route.path.length - 2; s.train.progress = 0.5;
  s.train.passengers = 4; s.train.morale = 50;
  for (const c of s.train.cars) { c.hp = Math.round(c.maxHp / 2); c.heat = 50; }
  for (const k of RES) s.train.resources[k] = Math.floor(s.train.capacity[k] / 2);
  setLine(s, null);
  s.weather = { ...s.weather, kind: 'clear', next: 'clear', timer: 60, intensity: 1 };
  s.isNight = false;
  return { sim, s, shown, resolved };
}
function edge(s: SimState) {
  const i = s.train.routeIndex;
  return edgeKey(...s.route.path[i], ...s.route.path[i + 1]);
}
function setLine(s: SimState, line: number | null) {
  if (line === null) delete s.route.railLines[edge(s)]; else s.route.railLines[edge(s)] = line;
}
/** Put the world in the state an event describes. */
function enter(s: SimState, id: string) {
  const c = CONTEXT_EVENTS.find(e => e.id === id)!.context;
  if (c.weather) s.weather.kind = c.weather[0];
  if (c.night) s.isNight = true;
  if (c.line !== undefined) setLine(s, c.line);
}
const local = (s: SimState) => CONTEXT_EVENTS.filter(e => eventContextHolds(s, e.context)).map(e => e.id);
const schedule = (sim: Sim) => { sim.debug.triggerEvent(); return sim.state.activeEvent?.defId; };
const snap = (s: SimState) => ({
  ...s.train.resources, morale: s.train.morale, passengers: s.train.passengers, marks: s.train.marks, crew: s.train.crew.length,
  hp: s.train.cars.reduce((n, c) => n + c.hp, 0), heat: s.train.cars.reduce((n, c) => n + c.heat, 0), power: s.train.locoUpgrades.power,
});
const ids = CONTEXT_EVENTS.map(e => e.id);
const choices = CONTEXT_EVENTS.flatMap(e => e.options.map((_, i) => [e.id, i] as [string, number]));

describe('contextual event eligibility', () => {
  it('offers nothing extra on a clear day off the main lines', () => {
    expect(local(fixture().s)).toEqual([]);
  });
  it('holds only in its own context', () => {
    const { s } = fixture();
    for (const id of ids) {
      s.weather.kind = 'clear'; s.isNight = false; setLine(s, null);
      enter(s, id);
      expect(local(s)).toEqual([id]);
    }
  });
  it('matches weather by kind and waits until it has set in', () => {
    const { s } = fixture();
    const expected: Record<WeatherKind, string[]> = { clear: [], fog: [], rain: ['weather_rain'], storm: ['weather_rain'], ashfall: ['weather_ashfall'] };
    for (const kind of Object.keys(expected) as WeatherKind[]) { s.weather.kind = kind; expect(local(s), kind).toEqual(expected[kind]); }
    s.weather.intensity = 0.2;
    expect(local(s)).toEqual([]);
  });
  it('ignores crossovers, the plan end and older saves without line data', () => {
    const { s } = fixture();
    setLine(s, 3);
    expect(currentMainLine(s)).toBeNull();
    setLine(s, 1);
    expect(currentMainLine(s)).toBe(1);
    s.train.routeIndex = s.route.path.length - 1;
    expect(currentMainLine(s)).toBeNull();
    s.train.routeIndex = 0;
    (s.route as { railLines?: unknown }).railLines = undefined;
    expect(currentMainLine(s)).toBeNull();
  });
  it('schedules each event in context and never out of it', () => {
    const { sim, s, shown } = fixture();
    const next = () => { const id = schedule(sim); s.activeEvent = null; s.phase = 'running'; return id; };
    for (const id of ids) {
      s.weather.kind = 'clear'; s.isNight = false; setLine(s, null);
      s.usedEvents = PASSENGER_EVENTS.map(e => e.id);
      expect(ids).not.toContain(next());
      s.usedEvents = PASSENGER_EVENTS.map(e => e.id);
      enter(s, id);
      expect(next()).toBe(id);
      expect(shown.at(-1)).toBe(id);
    }
  });
  it('does not repeat an event before the draw is exhausted', () => {
    const { sim, s } = fixture();
    enter(s, 'night_lamps');
    const seen: string[] = [];
    for (let i = 0; i < PASSENGER_EVENTS.length + 1; i++) { seen.push(schedule(sim)!); s.activeEvent = null; s.phase = 'running'; }
    expect(new Set(seen).size).toBe(PASSENGER_EVENTS.length + 1);
    expect(seen).toContain('night_lamps');
  });
  it('keeps the scheduling interval: one draw and one cooldown roll whatever the context', () => {
    const plain = fixture(), wet = fixture();
    enter(wet.s, 'weather_rain'); enter(wet.s, 'night_lamps'); enter(wet.s, 'line_central');
    schedule(plain.sim); schedule(wet.sim);
    expect(wet.s.eventCooldown).toBe(plain.s.eventCooldown);
  });
});

describe('contextual event choices', () => {
  const effects: Record<string, Array<Partial<ReturnType<typeof snap>>>> = {
    weather_rain: [{ food: 7, morale: -5 }, { scrap: -5, morale: 9 }, { heat: -30, morale: -4 }],
    weather_ashfall: [{ scrap: -5, morale: 8 }, { coal: 8, morale: -5 }, { heat: 12 }],
    night_lamps: [{ ammo: -12, morale: 8 }, { scrap: -5, hp: 12 }, { coal: 7, morale: -4 }],
    line_central: [{ scrap: -5, coal: 11 }, { rails: -6, scrap: 12 }, { morale: 2 }],
    line_northern: [{ food: -6, scrap: 12 }, { scrap: -8, ammo: 24 }, { morale: 2 }],
    line_southern: [{ scrap: -5, food: 10 }, { food: 8, morale: -7 }, { morale: 2 }],
  };
  it.each(choices)('%s option %i does exactly what it says, once', (id, option) => {
    const { sim, s, resolved } = fixture();
    enter(s, id);
    sim.debug.triggerEvent(id);
    const before = snap(s);
    expect(sim.chooseEventOption(option)).toBe(true);
    const want = { ...before };
    const cars = s.train.cars.length;
    for (const [k, v] of Object.entries(effects[id][option])) want[k as keyof typeof want] += k === 'heat' || k === 'hp' ? v! * cars : v!;
    expect(snap(s)).toEqual(want);
    // the printed copy carries the same numbers the simulation applied
    const desc = eventById(id)!.options[option].desc;
    for (const v of Object.values(effects[id][option])) expect(desc).toContain(String(Math.abs(v!)));
    expect(s.phase).toBe('running');
    expect(sim.chooseEventOption(option)).toBe(false);
    expect(snap(s)).toEqual(want);
    sim.update(0.05);
    expect(resolved).toHaveLength(1);
    expect(resolved[0].summary).not.toBe('Resolved.');
  });
  it('reports what actually fitted when the stores are full', () => {
    const { sim, s } = fixture();
    s.train.resources.food = s.train.capacity.food - 3;
    sim.debug.triggerEvent('line_southern');
    sim.chooseEventOption(0);
    expect(s.train.resources.food).toBe(s.train.capacity.food);
    expect(s.log.at(-1)!.text).toContain('+3 food');
  });
  const poor = fixture();
  it.each(choices)('%s option %i is refused when unaffordable and always leaves a free way out', (id, option) => {
    const { sim, s } = poor;
    s.activeEvent = null; s.phase = 'running';
    for (const k of RES) s.train.resources[k] = 0;
    sim.debug.triggerEvent(id);
    const opts = eventById(id)!.options, opt = opts[option], before = snap(s);
    const spends = opt.desc.match(/-(\d+) (scrap|rails|coal|ammo|food)/);
    expect(!!opt.requires, 'every printed resource cost is a requirement').toBe(!!spends);
    if (spends) {
      expect(opt.requires).toEqual({ resource: spends[2], amount: Number(spends[1]) });
      expect(unmetEventRequirement(s, opt)).toContain(`Requires ${spends[1]} ${spends[2]}`);
      expect(sim.chooseEventOption(option)).toBe(false);
      s.train.resources[spends[2] as ResourceKey] = Number(spends[1]) - 0.5;
      expect(sim.chooseEventOption(option)).toBe(false);
      s.train.resources[spends[2] as ResourceKey] = 0;
      expect(snap(s)).toEqual(before);
      expect(s.phase).toBe('event');
    }
    expect(opts.some(o => !unmetEventRequirement(s, o))).toBe(true);
  });
});

describe('contextual event persistence', () => {
  it.each(ids)('%s survives save and restore while open, then pays once', id => {
    const a = fixture();
    a.s.usedEvents = PASSENGER_EVENTS.map(e => e.id);
    enter(a.s, id);
    schedule(a.sim);
    const copy = createSim(1, new EventBus());
    expect(copy.restore(a.sim.serialize())).toBe(true);
    expect(copy.state.phase).toBe('event');
    expect(copy.state.activeEvent?.defId).toBe(id);
    expect(copy.state.usedEvents).toContain(id);
    expect(eventContextHolds(copy.state, CONTEXT_EVENTS.find(e => e.id === id)!.context)).toBe(true);
    a.sim.chooseEventOption(1); copy.chooseEventOption(1);
    expect(snap(copy.state)).toEqual(snap(a.s));
    expect(copy.chooseEventOption(1)).toBe(false);
    a.sim.debug.triggerEvent(); copy.debug.triggerEvent();
    expect(copy.state.activeEvent?.defId).toBe(a.s.activeEvent?.defId);
  });
  it('draws the same sequence for the same seed and context', () => {
    const run = () => {
      const { sim, s } = fixture(777);
      enter(s, 'weather_rain'); enter(s, 'line_southern');
      const out: string[] = [];
      for (let i = 0; i < 25; i++) { out.push(schedule(sim)!); s.activeEvent = null; s.phase = 'running'; }
      return out;
    };
    expect(run()).toEqual(run());
  });
});

describe('contextual event value', () => {
  // Scrap-equivalents, from market prices and field-repair cost. Crew, relics and permanent power are excluded.
  const worth: Record<string, number> = { scrap: 1, rails: 1.2, ammo: 0.5, food: 1, coal: 0.8, morale: 0.5, passengers: 2, marks: 3, crew: 0, hp: 0.125, heat: -0.03, power: 0 };
  const { sim, s } = fixture();
  for (const type of ['medical', 'sleeper', 'radiator'] as const) sim.debug.addCar(type);
  const start = JSON.stringify(s.train);
  /** Mean over repeated draws, because some older options roll dice. */
  function value(id: string, option: number): number {
    let sum = 0;
    for (let n = 0; n < 40; n++) {
      Object.assign(s.train, JSON.parse(start));
      const before = snap(s);
      sim.debug.triggerEvent(id);
      if (!sim.chooseEventOption(option)) throw new Error(`${id}:${option} refused`);
      const after = snap(s);
      for (const k of Object.keys(worth) as Array<keyof typeof after>) sum += (after[k] - before[k]) * worth[k];
    }
    return sum / 40;
  }
  const table = (defs: typeof PASSENGER_EVENTS) => defs.map(e => ({ id: e.id, values: e.options.map((_, i) => value(e.id, i)) }));
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  it('keeps new options close to the ones already in the draw', () => {
    const old = table(PASSENGER_EVENTS), fresh = table(CONTEXT_EVENTS);
    const oldMean = mean(old.flatMap(e => e.values)), newMean = mean(fresh.flatMap(e => e.values));
    const oldBest = mean(old.map(e => Math.max(...e.values))), newBest = mean(fresh.map(e => Math.max(...e.values)));
    if (process.env.EVENT_VALUES) console.log(JSON.stringify({ old, fresh, oldMean, newMean, oldBest, newBest }, (_, v) => typeof v === 'number' ? Math.round(v * 10) / 10 : v));
    expect(Math.abs(newBest - oldBest)).toBeLessThan(2);
    expect(Math.max(...fresh.flatMap(e => e.values))).toBeLessThanOrEqual(Math.max(...old.flatMap(e => e.values)));
  });
});
