/** Pure availability contract shared by UI and simulation. No RNG or side effects. */
import type { PassengerEventOption, SimState } from './types';
import { CAR_DEFS } from './cars';
import { RELICS } from './relics';
import { edgeKey } from './hex';
import type { EventContext } from './passengerEvents';

export function unmetEventRequirement(s: SimState, option: PassengerEventOption): string | null {
  const r = option.requires;
  if (!r) return null;
  if (r.car && !s.train.cars.some(c => c.type === r.car && c.hp > 0)) return `Requires a ${CAR_DEFS[r.car]?.name ?? r.car}`;
  if (r.crew && !s.train.crew.some(c => c.specialty === r.crew && c.hp > 20)) return `Requires a ${r.crew} above 20 HP`;
  if (r.relic && !s.train.relics?.includes(r.relic)) return `Requires ${RELICS.find(x => x.id === r.relic)?.name ?? r.relic}`;
  if (r.fitCrew && !s.train.crew.some(c => c.hp > 20)) return 'No crew above 20 HP. Choose another option; wounded crew stay aboard.';
  if (r.resource && s.train.resources[r.resource] < (r.amount ?? 1)) return `Requires ${r.amount ?? 1} ${r.resource} (have ${Math.floor(s.train.resources[r.resource])})`;
  if (r.marks && (s.train.marks ?? 0) < r.marks) return `Requires ${r.marks} Void Marks (have ${Math.floor(s.train.marks ?? 0)})`;
  return null;
}

/** Main line under the locomotive (0 Central, 1 Northern, 2 Southern); null on crossovers and self-laid track. */
export function currentMainLine(s: SimState): number | null {
  const a = s.route.path[s.train.routeIndex], b = s.route.path[s.train.routeIndex + 1];
  if (!a || !b) return null;
  const line = s.route.railLines?.[edgeKey(...a, ...b)];
  return line === 0 || line === 1 || line === 2 ? line : null;
}

/** Weather counts once it has visibly set in, so the copy is never ahead of the sky. */
export function eventContextHolds(s: SimState, c: EventContext): boolean {
  if (c.weather && !(c.weather.includes(s.weather.kind) && s.weather.intensity >= 0.5)) return false;
  if (c.night !== undefined && s.isNight !== c.night) return false;
  if (c.line !== undefined && currentMainLine(s) !== c.line) return false;
  return true;
}
