/** Pure combat contracts: previewing never draws RNG or changes the encounter. */
import type { ExpeditionActor, ExpeditionFoe, ExpeditionPosition, ExpeditionState, ExpeditionTiming } from './types';
import { EXPEDITION } from './config';

export const timingMul = (t: ExpeditionTiming): number => t === 'perfect' ? 1.5 : t === 'good' ? 1 : .5;
export const guardMul = (t: ExpeditionTiming): number => t === 'perfect' ? .25 : t === 'good' ? .5 : 1;
export const strikePositionMul = (p: ExpeditionPosition): number => p === 'front' ? 1.2 : p === 'rear' ? .85 : 1;
export const rangedPositionMul = (p: ExpeditionPosition): number => p === 'rear' ? 1.2 : p === 'front' ? .85 : 1;
export const standing = (a: ExpeditionActor): boolean => !a.down && a.hp > 0;

export function expeditionTargetWeight(position: ExpeditionPosition, range: 'melee' | 'ranged'): number {
  return (range === 'melee' ? position === 'front' : position === 'rear') ? 5 : position === 'middle' ? 2 : 1;
}

/** Marking fights need room for two full mark-and-blow cycles. */
export const expeditionRoundLimit = (x: ExpeditionState): number => x.foes.some(f => f.heavy) ? MARK_ROUND_LIMIT : EXPEDITION.maxRounds;
export const MARK_ROUND_LIMIT = 7;

/**
 * What a foe does on its next turn.
 * - blow: an ordinary attack, target drawn by position.
 * - mark: no damage; picks who the heavy blow will hit, drawn by position.
 * - heavy: the marked person is still standing on the marked spot.
 * - deflected: they swapped away, so whoever took the spot takes an ordinary blow.
 */
export type ExpeditionMove = 'blow' | 'mark' | 'heavy' | 'deflected';
export function expeditionMove(x: ExpeditionState, foe: ExpeditionFoe): { move: ExpeditionMove; targetIndex: number | null; damage: number } {
  if (!foe.heavy) return { move: 'blow', targetIndex: null, damage: foe.atk };
  const mark = x.mark?.foeId === foe.id ? x.mark : undefined;
  const marked = mark && x.actors.find(a => a.id === mark.actorId);
  if (!mark || !marked || !standing(marked)) return { move: 'mark', targetIndex: null, damage: 0 };
  if (marked.position === mark.position) return { move: 'heavy', targetIndex: x.actors.indexOf(marked), damage: foe.heavy };
  const targetIndex = x.actors.findIndex(a => standing(a) && a.position === mark.position);
  return targetIndex < 0 ? { move: 'mark', targetIndex: null, damage: 0 } : { move: 'deflected', targetIndex, damage: foe.atk };
}

/** The live mark as the player should read it, or null. Pure: safe to call every frame. */
export function expeditionMarkView(x: ExpeditionState) {
  const foe = x.mark && x.foes.find(f => f.id === x.mark!.foeId);
  if (!x.mark || !foe || foe.hp <= 0 || x.outcome || x.awaitingAdvance) return null;
  const { move, targetIndex, damage } = expeditionMove(x, foe);
  if (move !== 'heavy' && move !== 'deflected') return null;
  const target = x.actors[targetIndex!];
  const markedIndex = x.actors.findIndex(a => a.id === x.mark!.actorId);
  return {
    foe, move, targetIndex: targetIndex!, target, marked: x.actors[markedIndex], markedIndex, position: x.mark.position, round: x.mark.round,
    damage: { miss: expeditionIncomingDamage(foe, target, 'miss', damage), good: expeditionIncomingDamage(foe, target, 'good', damage), perfect: expeditionIncomingDamage(foe, target, 'perfect', damage) },
  };
}

export function expeditionTargets(x: ExpeditionState, foe: ExpeditionFoe) {
  const fixed = expeditionMove(x, foe).targetIndex;
  if (fixed !== null) return [{ actor: x.actors[fixed], index: fixed, weight: 1, chance: 1 }];
  const alive = x.actors.map((actor, index) => ({ actor, index })).filter(t => standing(t.actor));
  const total = alive.reduce((sum, t) => sum + expeditionTargetWeight(t.actor.position, foe.range), 0);
  return alive.map(t => ({ ...t, weight: expeditionTargetWeight(t.actor.position, foe.range), chance: expeditionTargetWeight(t.actor.position, foe.range) / total }));
}

export function expeditionIncomingDamage(foe: ExpeditionFoe, actor: ExpeditionActor, timing: ExpeditionTiming, base = foe.atk): number {
  return Math.round(base * guardMul(timing) * (actor.guard > 0 ? .5 : 1));
}

export function expeditionStrikeDamage(x: ExpeditionState, actor: ExpeditionActor, timing: ExpeditionTiming): number {
  return Math.round(EXPEDITION.strike * (x.rally > 0 ? 1.5 : 1) * strikePositionMul(actor.position) * timingMul(timing));
}

export function expeditionEnemyIntent(x: ExpeditionState, index: number) {
  const foe = x.foes[index];
  const status = foe.hp <= 0 ? 'defeated' : x.outcome || x.awaitingAdvance ? 'finished'
    : x.turn === 'enemy' && index < x.activeFoe ? 'acted' : foe.stunned > 0 ? 'stunned'
    : x.turn === 'enemy' && x.pending?.foeIndex === index ? 'attacking' : 'waiting';
  const targetIndex = status === 'attacking' && x.pending && x.pending.actorIndex >= 0 ? x.pending.actorIndex : null;
  const { move, damage } = expeditionMove(x, foe);
  const actor = targetIndex !== null && move !== 'mark' ? x.actors[targetIndex] : null;
  const hits = ['defeated', 'finished', 'acted', 'stunned'].includes(status) || move === 'mark' ? 0
    : status === 'attacking' ? 1 + (x.foeSwingsLeft ?? 0) : Math.max(1, foe.speed);
  return {
    status, move, hits, damage, range: foe.range, targetIndex,
    favoured: foe.range === 'melee' ? 'front' : 'rear',
    targets: expeditionTargets(x, foe),
    // These are the next blow's exact reductions. Later blows may pick another target.
    nextDamage: actor ? { miss: expeditionIncomingDamage(foe, actor, 'miss', damage), good: expeditionIncomingDamage(foe, actor, 'good', damage), perfect: expeditionIncomingDamage(foe, actor, 'perfect', damage) } : null,
  };
}

export function expeditionPositionSummary(p: ExpeditionPosition): string {
  return p === 'front' ? 'Strike +20% · ranged skills −15% · melee favoured'
    : p === 'rear' ? 'Strike −15% · ranged skills +20% · ranged favoured'
    : 'No damage modifier · lower targeting weight';
}

export function expeditionSwapOptions(x: ExpeditionState) {
  const active = x.actors[x.activeActor];
  if (!active || !standing(active) || x.turn !== 'player' || x.pending || x.outcome || x.awaitingAdvance) return [];
  return x.actors.flatMap((ally, index) => index !== x.activeActor && standing(ally) ? [{ index, ally, from: active.position, to: ally.position }] : []);
}

/** The same encounter with that trade made, for previews only. */
export function expeditionAfterSwap(x: ExpeditionState, option: { index: number; from: ExpeditionPosition; to: ExpeditionPosition }): ExpeditionState {
  return { ...x, actors: x.actors.map((a, i) => ({ ...a, position: i === x.activeActor ? option.to : i === option.index ? option.from : a.position })) };
}

/** Exact per-blow targeting probabilities before/after the selected position trade. */
export function expeditionSwapRisks(x: ExpeditionState, allyIndex: number) {
  const option = expeditionSwapOptions(x).find(o => o.index === allyIndex);
  if (!option) return [];
  const after = expeditionAfterSwap(x, option);
  return x.foes.flatMap((foe, i) => {
    const intent = expeditionEnemyIntent(x, i);
    if (!intent.hits && !(intent.move === 'mark' && intent.status === 'waiting')) return [];
    const chance = (state: ExpeditionState) => expeditionTargets(state, foe).find(t => t.index === x.activeActor)?.chance ?? 0;
    return [{ name: foe.name, range: foe.range, move: intent.move, before: chance(x), after: chance(after),
    }];
  });
}

export function expeditionTurnOrder(x: ExpeditionState) {
  const ended = !!x.outcome || x.awaitingAdvance;
  return [
    ...x.actors.map((a, i) => ({ key: a.id, name: a.name, side: 'crew', state: !standing(a) ? 'down' : ended || x.turn === 'enemy' || i < x.activeActor ? 'done' : x.turn === 'player' && i === x.activeActor ? 'active' : 'next' })),
    ...x.foes.map((f, i) => ({ key: f.id, name: f.name, side: 'foe', state: f.hp <= 0 ? 'down' : ended || x.turn === 'enemy' && i < x.activeFoe ? 'done' : f.stunned ? 'stunned' : x.turn === 'enemy' && i === x.activeFoe ? 'active' : 'next' })),
  ];
}
