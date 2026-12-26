import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EventBus } from '../core/events';
import { edgeKey } from '../core/hex';
import { Rng } from '../core/rng';
import { expeditionEnemyIntent, expeditionMarkView, expeditionMove, expeditionRoundLimit, expeditionSwapRisks, expeditionTargets, expeditionTurnOrder } from '../core/expeditionRules';
import type { CrewSpecialty, ExpeditionActor, ExpeditionTiming } from '../core/types';
import type { SimContext } from './api';
import { EXPEDITION_FOES, SPIKE_CAPTAIN, expeditionStageRoster } from './expedition';
import { createSim } from './sim';
import { computeTrail } from './train';

type Sim = ReturnType<typeof createSim>;
type Point = [number, number];
const approach: Point[] = Array.from({ length: 8 }, (_, i) => [10, 20 - i]);
const from = approach.at(-1)!, to: Point = [10, 12];
const GUNLINE: CrewSpecialty[] = ['conductor', 'gunner', 'medic'];
const WORKSHOP: CrewSpecialty[] = ['conductor', 'mechanic', 'surveyor'];

const ctxOf = (sim: Sim) => (sim as unknown as { ctx: SimContext }).ctx;
const saved = (sim: Sim) => JSON.parse(sim.serialize()).state;
const fight = (sim: Sim) => sim.state.expedition!;
const captain = (sim: Sim) => fight(sim).foes.find(f => f.kind === 'captain')!;
function restore(sim: Sim): Sim {
  const copy = createSim(1, new EventBus());
  expect(copy.restore(sim.serialize())).toBe(true);
  return copy;
}
/** An armed barricade with the away team one step from leaving. */
function barricade(party: CrewSpecialty[] = GUNLINE, hp = 100): Sim {
  const sim = createSim(12345, new EventBus()), s = sim.state;
  s.route.path = structuredClone(approach); s.train.routeIndex = approach.length - 1; s.train.progress = 0;
  s.route.railLinks = [...approach, to].slice(1).map((p, i) => edgeKey(...[...approach, to][i], ...p));
  s.route.builtLinks = [];
  for (const t of s.tiles) { t.terrain = 'plains'; t.void = false; t.settlementId = null; }
  s.train.crew = party.map((specialty, i) => ({ id: `crew-${i}`, name: ['Ada', 'Nils', 'Ines'][i], specialty, hp, carIndex: -1 }));
  computeTrail(s);
  expect(sim.debug.placeTrackAmbush(from, to)).toBeTruthy();
  depart(sim);
  return sim;
}
function depart(sim: Sim): void {
  if (sim.state.phase === 'running') expect(sim.inspectTrackEncounter()).toBe(true);
  expect(sim.chooseEventOption(0)).toBe(true);
  expect(sim.startExpedition(sim.state.train.crew.map(c => c.id))).toBe(true);
}
function toCaptain(sim: Sim): void {
  for (const f of fight(sim).foes) f.hp = 1;
  sim.expeditionAction('strike'); sim.expeditionResolve('good');
  expect(fight(sim).awaitingAdvance).toBe(true);
  expect(sim.advanceExpedition(true)).toBe(true);
}
/** Captain alone unless asked, so each outcome below has one cause. */
function duel(party = GUNLINE, hp = 100, escort = false): Sim {
  const sim = barricade(party, hp);
  toCaptain(sim);
  if (!escort) fight(sim).foes = fight(sim).foes.filter(f => f.kind === 'captain');
  captain(sim).hp = captain(sim).maxHp = 500;
  return sim;
}
/** Spend crew turns on harmless strikes; `answers` replaces the turn of a given crew member. */
function crewRound(sim: Sim, answers: Record<number, () => void> = {}): void {
  while (fight(sim).turn === 'player' && !fight(sim).outcome) {
    const answer = answers[fight(sim).activeActor];
    if (answer) answer(); else sim.expeditionAction('strike');
    expect(sim.expeditionResolve('miss')).toBe(true);
  }
}
/** Play the first round: the Captain spends it marking. Returns who was marked. */
function letHimMark(sim: Sim): ExpeditionActor {
  crewRound(sim);
  expect(expeditionMove(fight(sim), captain(sim)).move).toBe('mark');
  expect(sim.expeditionResolve('good')).toBe(true);
  return fight(sim).actors.find(a => a.id === fight(sim).mark!.actorId)!;
}
const markedIndex = (sim: Sim) => fight(sim).actors.findIndex(a => a.id === fight(sim).mark!.actorId);
const hps = (sim: Sim) => fight(sim).actors.map(a => a.hp);
const HEAVY = Math.round(SPIKE_CAPTAIN.heavy * 1.07), GLANCE = Math.round(SPIKE_CAPTAIN.atk * 1.07);

describe('Spike Captain placement', () => {
  it('holds only the final stage of a blocked-track attempt', () => {
    const sim = barricade();
    expect(fight(sim).foes.some(f => f.heavy)).toBe(false);
    expect(expeditionRoundLimit(fight(sim))).toBe(4);
    toCaptain(sim);
    expect(fight(sim).stage).toBe(fight(sim).stageCount);
    expect(fight(sim).foes.map(f => f.kind)).toEqual(['captain', 'hound']);
    expect(expeditionRoundLimit(fight(sim))).toBe(7);
  });
  it('can never be drawn by an ordinary ruin', () => {
    expect(EXPEDITION_FOES.captain).toBeUndefined();
    for (let region = 0; region < 4; region++) for (let stage = 1; stage <= 3; stage++) for (let seed = 0; seed < 100; seed++) {
      expect(expeditionStageRoster(region, stage, { seed, siteId: 'ruin' })).not.toContain('captain');
    }
    const sim = createSim(12345, new EventBus());
    sim.debug.startExpedition();
    for (const f of fight(sim).foes) f.hp = 1;
    for (let i = 0; i < 20 && !fight(sim).awaitingAdvance; i++) if (fight(sim).pending) sim.expeditionResolve('good'); else sim.expeditionAction('strike');
    expect(sim.advanceExpedition(true)).toBe(true);
    expect(fight(sim).foes.some(f => f.heavy)).toBe(false);
  });
});

describe('Spike Captain mark', () => {
  it('spends one turn marking for no damage, then names who, when and how much', () => {
    const sim = duel(), before = hps(sim);
    const marked = letHimMark(sim);
    expect(hps(sim)).toEqual(before);
    const view = expeditionMarkView(fight(sim))!;
    expect(view).toMatchObject({ move: 'heavy', marked, target: marked, round: 2, position: marked.position });
    expect(fight(sim).round).toBe(2);
    expect(view.damage).toEqual({ miss: HEAVY, good: Math.round(HEAVY / 2), perfect: Math.round(HEAVY / 4) });
  });
  it('previews draw no RNG and change nothing in any phase of the pattern', () => {
    const sim = duel();
    const look = () => {
      const before = saved(sim), x = fight(sim);
      for (let i = 0; i < 20; i++) { expeditionMarkView(x); expeditionEnemyIntent(x, 0); expeditionSwapRisks(x, 2); expeditionTargets(x, x.foes[0]); expeditionTurnOrder(x); }
      expect(saved(sim)).toEqual(before);
    };
    look(); crewRound(sim); look(); sim.expeditionResolve('good'); look(); crewRound(sim); look();
  });
  it('previews the marking draw, and the promised blow draws nothing', () => {
    const sim = duel();
    crewRound(sim, { 2: () => {
      const x = fight(sim), targets = expeditionTargets(x, captain(sim));
      expect(expeditionEnemyIntent(x, 0)).toMatchObject({ move: 'mark', hits: 0, damage: 0 });
      sim.expeditionAction('guard');
      (sim as unknown as { expected: number }).expected = new Rng(saved(sim).rngState.events).weighted(targets, targets.map(t => t.weight)).index;
    } });
    expect(fight(sim).pending!.actorIndex).toBe((sim as unknown as { expected: number }).expected);
    sim.expeditionResolve('good');
    const rng = saved(sim).rngState;
    crewRound(sim);
    expect(expeditionMove(fight(sim), captain(sim)).move).toBe('heavy');
    sim.expeditionResolve('good');
    expect(saved(sim).rngState).toEqual(rng);
  });
  it.each(['miss', 'good', 'perfect'] as ExpeditionTiming[])('an ignored mark lands for exactly the previewed amount on %s', timing => {
    const sim = duel(), marked = letHimMark(sim);
    const promised = expeditionMarkView(fight(sim))!.damage[timing];
    crewRound(sim);
    expect(expeditionEnemyIntent(fight(sim), 0).nextDamage![timing]).toBe(promised);
    sim.expeditionResolve(timing);
    expect(marked.hp).toBe(100 - promised);
    expect(fight(sim).mark).toBeUndefined();
    expect(expeditionEnemyIntent(fight(sim), 0).move).toBe('mark');
  });
});

describe('Spike Captain counters', () => {
  /** Marks, lets `answer` run on its turn, then lands whatever is left on a Good guard. */
  function outcome(party: CrewSpecialty[], answer?: (sim: Sim) => Record<number, () => void>) {
    const sim = duel(party); const marked = letHimMark(sim), before = hps(sim);
    crewRound(sim, answer?.(sim));
    const view = expeditionMarkView(fight(sim));
    sim.expeditionResolve('good');
    const lost = hps(sim).map((hp, i) => before[i] - hp);
    return { sim, view, marked: lost[fight(sim).actors.indexOf(marked)], others: lost.reduce((a, b) => a + b, 0) - lost[fight(sim).actors.indexOf(marked)] };
  }
  const brace = (sim: Sim) => ({ [markedIndex(sim)]: () => { sim.expeditionAction('guard'); } });
  const swap = (sim: Sim) => ({ [markedIndex(sim)]: () => { sim.expeditionAction('swap', undefined, (markedIndex(sim) + 1) % 3); } });
  const flare = (sim: Sim) => ({ 2: () => { sim.expeditionAction('special', 0); } });

  it('ignoring, bracing, swapping and stunning give four different results', () => {
    const ignored = outcome(WORKSHOP), braced = outcome(WORKSHOP, brace), swapped = outcome(WORKSHOP, swap), stunned = outcome(WORKSHOP, flare);
    expect([ignored.marked, ignored.others]).toEqual([Math.round(HEAVY / 2), 0]);
    expect([braced.marked, braced.others]).toEqual([Math.round(HEAVY / 4), 0]);
    expect([swapped.marked, swapped.others]).toEqual([0, Math.round(GLANCE / 2)]);
    expect([stunned.marked, stunned.others]).toEqual([0, 0]);
    expect(swapped.view).toMatchObject({ move: 'deflected' });
    expect(swapped.view!.damage.good).toBe(swapped.others);
    expect(stunned.view).toBeNull();
    // Only a brace catches the spike and costs him his next turn as well.
    expect([ignored, braced, swapped, stunned].map(o => expeditionEnemyIntent(fight(o.sim), 0).status)).toEqual(['waiting', 'stunned', 'waiting', 'waiting']);
  });
  it('a braced spike costs him exactly one turn, then he marks again', () => {
    const { sim } = outcome(GUNLINE, brace), before = hps(sim);
    crewRound(sim); expect(fight(sim).pending!.actorIndex).toBe(-1); sim.expeditionResolve('miss');
    expect(hps(sim)).toEqual(before); expect(fight(sim).mark).toBeUndefined();
    crewRound(sim); expect(expeditionMove(fight(sim), captain(sim)).move).toBe('mark'); sim.expeditionResolve('good');
    expect(fight(sim).mark).toBeDefined();
  });
  it('an ally can pull the marked person out, and swapping them back restores the mark', () => {
    const sim = duel(); letHimMark(sim);
    const marked = markedIndex(sim), ally = fight(sim).activeActor === marked ? 1 : 0;
    while (fight(sim).activeActor !== ally) { sim.expeditionAction('strike'); sim.expeditionResolve('miss'); }
    sim.expeditionAction('swap', undefined, marked); sim.expeditionResolve('good');
    expect(expeditionMarkView(fight(sim))).toMatchObject({ move: 'deflected', targetIndex: ally });
    const other = fight(sim).activeActor;
    const back = other === marked ? ally : marked;
    sim.expeditionAction('swap', undefined, back); sim.expeditionResolve('good');
    if (other === marked) expect(expeditionMarkView(fight(sim))).toMatchObject({ move: 'heavy', targetIndex: marked });
  });
  it('a swap between two unmarked people does not move the blow', () => {
    const sim = duel(); letHimMark(sim);
    const marked = markedIndex(sim), [a, b] = [0, 1, 2].filter(i => i !== marked);
    while (fight(sim).activeActor !== a) { sim.expeditionAction('strike'); sim.expeditionResolve('miss'); }
    sim.expeditionAction('swap', undefined, b); sim.expeditionResolve('good');
    expect(expeditionMarkView(fight(sim))).toMatchObject({ move: 'heavy', targetIndex: marked });
  });
  it('the swap preview shows the promised blow moving off the marked person', () => {
    const sim = duel(); letHimMark(sim);
    const marked = markedIndex(sim);
    while (fight(sim).activeActor !== marked) { sim.expeditionAction('strike'); sim.expeditionResolve('miss'); }
    expect(expeditionSwapRisks(fight(sim), (marked + 1) % 3)[0]).toMatchObject({ move: 'heavy', before: 1, after: 0 });
  });
  it('a stunned Captain must mark again before he can strike', () => {
    const { sim } = outcome(WORKSHOP, flare);
    expect(captain(sim).stunned).toBe(0);
    expect(expeditionEnemyIntent(fight(sim), 0).move).toBe('mark');
    crewRound(sim); sim.expeditionResolve('good');
    expect(fight(sim).mark!.round).toBe(fight(sim).round);
  });
  it('a mechanic\'s wrench braces them too', () => {
    const sim = duel(WORKSHOP); letHimMark(sim);
    fight(sim).mark = { ...fight(sim).mark!, actorId: 'crew-1', position: 'middle' };
    crewRound(sim, { 1: () => { sim.expeditionAction('special', 0); } });
    sim.expeditionResolve('good');
    expect(fight(sim).actors[1].hp).toBe(100 - Math.round(HEAVY / 4));
  });
  it('he cannot be bribed off the field, and the attempt costs no scrap', () => {
    const sim = duel(['quartermaster', 'gunner', 'medic']);
    sim.state.train.resources.scrap = 50;
    const rng = saved(sim).rngState;
    sim.expeditionAction('special', 0); sim.expeditionResolve('perfect');
    expect(captain(sim).hp).toBeGreaterThan(0); expect(captain(sim).hp).toBeLessThan(500);
    expect(sim.state.train.resources.scrap).toBe(50);
    expect(saved(sim).rngState).toEqual(rng);
  });
});

describe('Spike Captain edge cases', () => {
  it('drops the mark if the marked person goes down first, then marks someone standing', () => {
    const sim = duel(GUNLINE, 100, true);
    crewRound(sim); sim.expeditionResolve('good');
    // The hound acts after the Captain; aim it at the marked person and make it fatal.
    const marked = markedIndex(sim);
    fight(sim).pending!.actorIndex = marked; fight(sim).actors[marked].hp = 1;
    sim.expeditionResolve('miss');
    expect(fight(sim).actors[marked].down).toBe(true);
    expect(fight(sim).mark).toBeUndefined();
    expect(expeditionMarkView(fight(sim))).toBeNull();
    fight(sim).foes = [captain(sim)]; fight(sim).pending = null; fight(sim).turn = 'player';
    fight(sim).activeActor = fight(sim).actors.findIndex(a => !a.down);
    crewRound(sim);
    expect(expeditionMove(fight(sim), captain(sim)).move).toBe('mark');
    sim.expeditionResolve('good');
    expect(markedIndex(sim)).not.toBe(marked);
  });
  it('a stored mark on someone already down is treated as no mark', () => {
    const sim = duel(); const marked = letHimMark(sim);
    marked.hp = 0; marked.down = true;
    expect(expeditionMove(fight(sim), captain(sim)).move).toBe('mark');
    expect(expeditionMarkView(fight(sim))).toBeNull();
    expect(expeditionTargets(fight(sim), captain(sim)).every(t => !t.actor.down)).toBe(true);
  });
  it('a one-person party can still brace', () => {
    const sim = duel(['conductor']); const marked = letHimMark(sim);
    sim.expeditionAction('guard'); sim.expeditionResolve('good'); sim.expeditionResolve('good');
    expect(marked.hp).toBe(100 - Math.round(HEAVY / 4));
  });
  it('his death ends the mark while his hound fights on', () => {
    const sim = duel(GUNLINE, 100, true); captain(sim).hp = 500;
    crewRound(sim); while (fight(sim).turn === 'enemy') sim.expeditionResolve('good');
    expect(fight(sim).mark).toBeDefined();
    captain(sim).hp = 1;
    sim.expeditionAction('strike', 0); sim.expeditionResolve('good');
    expect(fight(sim).mark).toBeUndefined();
    expect(fight(sim).awaitingAdvance).toBe(false); expect(fight(sim).outcome).toBeNull();
  });
  it('replays identically from a save taken while marking and while the blow is pending', () => {
    const sim = duel(GUNLINE, 100, true);
    crewRound(sim);
    const marking = restore(sim);
    for (const s of [sim, marking]) { s.expeditionResolve('good'); while (fight(s).turn === 'enemy') s.expeditionResolve('good'); crewRound(s); }
    expect(saved(marking).expedition).toEqual(saved(sim).expedition);
    const pending = restore(sim);
    expect(expeditionMove(fight(pending), captain(pending)).move).toBe('heavy');
    for (const s of [sim, pending]) s.expeditionResolve('perfect');
    expect(saved(pending).expedition).toEqual(saved(sim).expedition);
    expect(saved(pending).rngState).toEqual(saved(sim).rngState);
  });
  it('an older second-stage save keeps its foes, with no Captain and no mark', () => {
    const sim = duel(), old = JSON.parse(sim.serialize());
    old.state.expedition.foes = [{ ...EXPEDITION_FOES.hound, id: 'old', kind: 'hound', hp: 9, maxHp: 19, stunned: 0 }];
    const copy = createSim(1, new EventBus());
    expect(copy.restore(JSON.stringify(old))).toBe(true);
    expect(expeditionRoundLimit(fight(copy))).toBe(4);
    crewRound(copy);
    expect(fight(copy).mark).toBeUndefined();
    expect(fight(copy).foes[0].hp).toBeLessThan(9);
  });
  it('retreat under a mark pays nothing; the retry restarts with wounds and no mark', () => {
    const sim = duel(); const marked = letHimMark(sim); marked.hp = 40;
    expect(sim.expeditionAction('flee')).toBe(true);
    expect(sim.state.train.marks).toBe(0);
    expect(sim.state.route.encounters![0].status).toBe('blocked');
    expect(sim.endExpedition()).toBe(true);
    depart(sim);
    expect(fight(sim)).toMatchObject({ stage: 1, trackAttempt: { attempt: 2 } });
    expect(fight(sim).mark).toBeUndefined();
    expect(hps(sim)).toContain(40);
    toCaptain(sim);
    expect(captain(sim).hp).toBe(captain(sim).maxHp);
  });
  it('withdraws the crew unpaid when the round limit runs out', () => {
    const sim = duel(GUNLINE, 100);
    for (let i = 0; i < 7; i++) { expect(fight(sim).outcome).toBeNull(); fight(sim).actors.forEach(a => { a.hp = 100; }); crewRound(sim); sim.expeditionResolve('perfect'); }
    expect(fight(sim).outcome).toBe('fled');
    expect(sim.state.route.encounters![0].status).toBe('blocked');
    expect(sim.state.train.marks).toBe(0);
  });
  it('pays once and opens the track, even after reloading the result', () => {
    const sim = duel(); captain(sim).hp = 1;
    sim.expeditionAction('strike'); sim.expeditionResolve('good');
    expect(fight(sim).outcome).toBe('won');
    expect(sim.state.route.encounters![0].status).toBe('cleared');
    const paid = sim.state.train.marks; expect(paid).toBeGreaterThan(0);
    const copy = restore(sim);
    expect(copy.expeditionResolve('perfect')).toBe(false);
    expect(copy.endExpedition()).toBe(true); expect(copy.endExpedition()).toBe(false);
    expect(copy.state.train.marks).toBe(paid); expect(copy.state.stats.expeditionsWon).toBe(1);
  });
});

/**
 * Scripted players, so this is evidence about the rules and not a human win rate.
 * Every plan fights identically (hound first, medic patches below 30 HP) except for its answer to a live mark.
 */
describe('Spike Captain balance', () => {
  type Plan = 'ignore' | 'brace' | 'swap' | 'flare';
  const FIGHTS = Number(process.env.CAPTAIN_FIGHTS ?? 300);
  const rows: string[] = [];
  const parties = { gunline: GUNLINE, workshop: WORKSHOP };
  const starts = new Map<string, { sim: Sim; snapshot: string }>();
  beforeAll(() => {
    for (const [name, party] of Object.entries(parties)) {
      const sim = barricade(party); toCaptain(sim);
      const { tiles: _tiles, ...rest } = sim.state; void _tiles;
      starts.set(name, { sim, snapshot: JSON.stringify(rest) });
    }
  });
  afterAll(() => { if (process.env.CAPTAIN_REPORT) console.log(rows.join('\n')); });

  function run(party: keyof typeof parties, plan: Plan, hp: number, seed: number, mixed: boolean) {
    const { sim, snapshot } = starts.get(party)!;
    Object.assign(sim.state, JSON.parse(snapshot));
    const x = sim.state.expedition!;
    x.actors.forEach(a => { a.hp = hp; });
    ctxOf(sim).rng.events.state = seed * 7919;
    const hands = new Rng(seed);
    // Mixed hands: 15% Perfect, 50% Good, 35% missed.
    const timing = (): ExpeditionTiming => { if (!mixed) return 'good'; const r = hands.next(); return r < .15 ? 'perfect' : r < .65 ? 'good' : 'miss'; };
    for (let n = 0; n < 200 && !x.outcome; n++) {
      if (x.pending) { sim.expeditionResolve(timing()); continue; }
      const me = x.activeActor, actor = x.actors[me], view = expeditionMarkView(x), boss = x.foes.findIndex(f => f.kind === 'captain');
      const prey = x.foes[1].hp > 0 ? 1 : 0;
      if (view?.move === 'heavy' && plan === 'flare' && actor.specialty === 'surveyor') { sim.expeditionAction('special', boss); continue; }
      if (view?.move === 'heavy' && plan === 'brace' && me === view.markedIndex) { sim.expeditionAction(actor.specialty === 'mechanic' ? 'special' : 'guard', prey); continue; }
      if (view?.move === 'heavy' && plan === 'swap' && me === view.markedIndex) {
        const ally = x.actors.map((a, i) => ({ a, i })).filter(t => t.i !== me && !t.a.down).sort((p, q) => q.a.hp - p.a.hp)[0];
        if (ally) { sim.expeditionAction('swap', undefined, ally.i); continue; }
      }
      const hurt = x.actors.some(a => !a.down && a.hp < 30);
      sim.expeditionAction(actor.specialty === 'medic' && hurt ? 'special' : 'strike', prey);
    }
    return { won: x.outcome === 'won', lost: x.outcome === 'lost', hp: x.actors.reduce((n, a) => n + a.hp, 0), down: x.actors.filter(a => a.down).length, rounds: x.rounds };
  }
  function table(party: keyof typeof parties, plan: Plan, hp: number, mixed = true) {
    const all = Array.from({ length: FIGHTS }, (_, i) => run(party, plan, hp, i + 1, mixed));
    const mean = (f: (r: typeof all[number]) => number) => all.reduce((n, r) => n + f(r), 0) / all.length;
    const r = { win: mean(r => +r.won), lost: mean(r => +r.lost), hp: mean(r => r.hp), down: mean(r => r.down), rounds: mean(r => r.rounds) };
    rows.push(`${party.padEnd(9)} ${plan.padEnd(7)} start ${hp} ${mixed ? 'mixed' : 'good '} | win ${(r.win * 100).toFixed(1)}% beaten ${(r.lost * 100).toFixed(1)}% | crew HP left ${r.hp.toFixed(0)} | downed ${r.down.toFixed(2)} | rounds ${r.rounds.toFixed(1)}`);
    return r;
  }

  it.each([['gunline', ['brace', 'swap']], ['workshop', ['brace', 'swap', 'flare']]] as [keyof typeof parties, Plan[]][])('%s: answering the mark is clearly better than ignoring it', (party, plans) => {
    for (const [hp, mixed] of [[100, true], [70, true], [45, true], [45, false]] as [number, boolean][]) {
      const ignored = table(party, 'ignore', hp, mixed);
      const answered = plans.map(p => table(party, p, hp, mixed));
      for (const r of answered) {
        expect(r.win).toBeGreaterThanOrEqual(mixed && hp === 45 ? .9 : .98);
        expect(r.lost).toBeLessThan(.02);
        expect(r.hp).toBeGreaterThan(ignored.hp + 15);
        expect(r.down).toBeLessThanOrEqual(ignored.down);
      }
      if (mixed && hp < 100) expect(Math.min(...answered.map(r => r.win)) - ignored.win).toBeGreaterThan(.08);
      if (mixed && hp < 100) expect(ignored.down).toBeGreaterThan(.7);
    }
  }, 60000);
});
