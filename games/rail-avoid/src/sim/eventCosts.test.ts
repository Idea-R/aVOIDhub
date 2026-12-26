import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../core/events';
import { CONTEXT_EVENTS, NODE_EVENTS, PASSENGER_EVENTS, eventById } from '../core/passengerEvents';
import { unmetEventRequirement } from '../core/eventRequirements';
import type { PassengerEventOption, ResourceKey, SimState, WeatherKind } from '../core/types';
import { createSim } from './sim';

// Building a world dominates these tests; a busy machine can take seconds per world.
vi.setConfig({ testTimeout: 120_000 });

const RES: ResourceKey[] = ['scrap', 'rails', 'coal', 'ammo', 'food'];
// the crossroads conversation builds its own options and is covered by conversations.test.ts
const EVENTS = [...PASSENGER_EVENTS, ...CONTEXT_EVENTS, ...NODE_EVENTS.filter(e => e.id !== 'node_crossroads')];
const CHOICES = EVENTS.flatMap(e => e.options.map((_, i) => [e.id, i] as [string, number]));
/** Every price printed on an option, as resource -> amount. */
const printed = (o: PassengerEventOption): Array<[ResourceKey | 'marks', number]> =>
  [...o.desc.matchAll(/-(\d+) (scrap|rails|coal|ammo|food|Void Marks)/g)].map(m => [m[2] === 'Void Marks' ? 'marks' : m[2] as ResourceKey, Number(m[1])]);

const bus = new EventBus();
const lines: string[] = [];
bus.on('event:resolved', e => lines.push(e.summary));
const sim = createSim(12345, bus), s = sim.state;
for (const type of ['medical', 'sleeper', 'radiator'] as const) sim.debug.addCar(type);
const start = JSON.stringify(s);
/** The same train every time: roomy half-full stores, 6 passengers, damaged warm cars, room in the consist. */
function open(id: string, passengers = 6): void {
  const fresh = JSON.parse(start) as SimState;
  for (const k of Object.keys(s) as Array<keyof SimState>) if (!['tiles'].includes(k)) (s as unknown as Record<string, unknown>)[k] = fresh[k];
  const t = s.train;
  s.phase = 'running'; s.activeEvent = null; s.enemies = [];
  t.stopped = false; t.stopReason = 'none'; t.morale = 50; t.marks = 20; t.locoUpgrades.power = 0;
  for (const c of t.cars) { c.hp = Math.round(c.maxHp / 2); c.heat = 50; c.passengers = 0; }
  t.cars.find(c => c.type === 'coach')!.passengers = passengers; t.passengers = passengers;
  for (const k of RES) { t.capacity[k] = 200; t.resources[k] = 100; }
  sim.debug.triggerEvent(id);
}
const snap = () => ({ ...s.train.resources, marks: s.train.marks ?? 0, morale: s.train.morale, passengers: s.train.passengers, crew: s.train.crew.length });
type Snap = ReturnType<typeof snap>;

describe('what an option says is what it does', () => {
  it.each(CHOICES)('%s option %i', (id, i) => {
    const opt = eventById(id)!.options[i];
    // some options roll dice, so look at several outcomes
    for (let n = 0; n < 6; n++) {
      open(id);
      const before = snap();
      expect(unmetEventRequirement(s, opt), 'a well stocked train may choose anything').toBeNull();
      expect(sim.chooseEventOption(i)).toBe(true);
      const after = snap(), moved = (k: keyof Snap) => after[k] - before[k];
      for (const k of [...RES, 'marks'] as const) {
        const said = printed(opt).find(p => p[0] === k)?.[1] ?? 0;
        if (said) expect(moved(k), `${k} is charged exactly as printed`).toBe(-said);
        else expect(moved(k), `${k} is spent but the option never says so`).toBeGreaterThanOrEqual(0);
      }
      for (const m of opt.desc.matchAll(/\+(\d+) (scrap|rails|coal|ammo|food)/g)) {
        const either = /otherwise \+/.test(opt.desc); // the wreck pays scrap only when no car is coupled
        if (!either) expect(moved(m[2] as ResourceKey), opt.desc).toBe(Number(m[1]));
      }
      const morale = opt.desc.match(/[Mm]orale ([+-]\d+)/) ?? opt.desc.match(/costs (\d+) morale/);
      expect(moved('morale'), opt.desc).toBe(morale ? Number(morale[1]) * (morale[0].startsWith('costs') ? -1 : 1) : 0);
      if (/Gain an? \w+ crew member|joins your crew/.test(opt.desc)) expect(moved('crew')).toBe(1);
      const gone = opt.desc.match(/Lose up to (\d+) passengers/);
      if (gone) expect(moved('passengers')).toBe(-Number(gone[1]));
      else if (!/may not make it|Riot risk/.test(opt.desc)) expect(moved('passengers')).toBeGreaterThanOrEqual(0);
    }
  });
  it('stops the train for the salvage party as long as it says', () => {
    open('salvage');
    sim.chooseEventOption(0);
    expect(s.train.stopped).toBe(true);
    const from = s.time;
    while (s.train.stopped && s.time - from < 30) { s.eventCooldown = 99; sim.update(0.05); }
    expect(s.time - from).toBeGreaterThan(11);
    expect(s.time - from).toBeLessThan(13);
  });
  it.each([['sickness', 2, 'one passenger.'], ['mutiny', 2, 'one passenger.'], ['void_sermon', 2, 'one passenger.']])('%s names the number who really left', (id, i, text) => {
    open(id, 1);
    sim.chooseEventOption(i);
    sim.update(0.01);
    expect(s.train.passengers).toBe(0);
    expect(lines.at(-1)).toContain(text);
  });
});

describe('what the player cannot pay for', () => {
  it.each(CHOICES)('%s option %i is refused with a reason and changes nothing', (id, i) => {
    const opt = eventById(id)!.options[i];
    for (const [k, amount] of printed(opt)) {
      open(id);
      // half a unit short is still short
      if (k === 'marks') s.train.marks = amount - 0.5; else s.train.resources[k] = amount - 0.5;
      const before = snap();
      expect(unmetEventRequirement(s, opt)).toBe(`Requires ${amount} ${k === 'marks' ? 'Void Marks' : k} (have ${amount - 1})`);
      expect(sim.chooseEventOption(i)).toBe(false);
      expect(snap()).toEqual(before);
      expect(s.phase).toBe('event');
      if (k === 'marks') s.train.marks = amount; else s.train.resources[k] = amount;
      expect(sim.chooseEventOption(i), 'exactly enough is enough').toBe(true);
    }
  });
  it.each(EVENTS.map(e => e.id))('%s always leaves a choice that works', id => {
    const def = eventById(id)!;
    def.options.forEach((opt, i) => {
      open(id);
      // the worst case: nothing in the stores, no cars but the locomotive, nobody fit
      for (const k of RES) s.train.resources[k] = 0;
      s.train.marks = 0; s.train.relics = []; s.train.cars.length = 1;
      for (const c of s.train.crew) c.hp = 1;
      const free = def.options.filter(o => !unmetEventRequirement(s, o));
      expect(free.length).toBeGreaterThan(0);
      expect(sim.chooseEventOption(i)).toBe(free.includes(opt));
    });
  });
});

describe('the lone gunner', () => {
  it('claims no weather, because the stop can be reached in any', () => {
    const e = eventById('mystery_survivor')!;
    for (const kind of ['clear', 'rain', 'storm', 'fog', 'ashfall'] as WeatherKind[]) {
      open('mystery_survivor');
      s.weather.kind = kind;
      expect(`${e.title} ${e.text} ${e.options.map(o => o.label + o.desc).join(' ')}`).not.toMatch(/\b(rain\w*|storm\w*|wet|dry|clear|sun\w*|fog\w*|ash\w*|night|dark)\b/i);
    }
  });
  it('still costs and pays the same', () => {
    expect(eventById('mystery_survivor')!.options.map(o => o.requires)).toEqual([{ resource: 'food', amount: 4 }, { resource: 'food', amount: 5 }, undefined]);
    open('mystery_survivor'); sim.chooseEventOption(1);
    expect([s.train.resources.food, s.train.resources.ammo]).toEqual([95, 124]);
  });
});
