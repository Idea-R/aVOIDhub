/**
 * Where each numbered stop sits on the route sketch. A stop belongs at the end of its own line, but lines that reach the
 * same town end at the same point, and a stop there can only be tapped for one of them. Colliding stops slide back along
 * their own rail to a stretch the others do not use; if the rails run too close together, a stop stands beside its rail
 * and a leader ties it back.
 */
export interface Pt { x: number; y: number }
export interface StopPlacement extends Pt {
  /** Point on the branch's own rail that this stop marks. Equals the stop unless it stands beside the rail. */
  anchor: Pt;
}

/** 44 px touch target plus a gap that keeps neighbouring rings apart. */
export const STOP_SPACING = 54;
/** Stops closer than this are tappable but leave little room for their labels, so spread them when the rail allows. */
const COMFORT = 120;
const HALF = 22;
const STEP = 6;
const RAIL_CLEARANCE = 14;
const BEAM = 80;

const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);

function distToPath(p: Pt, path: Pt[]): number {
  let best = path.length ? dist(p, path[0]) : Infinity;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
    best = Math.min(best, dist(p, { x: a.x + dx * t, y: a.y + dy * t }));
  }
  return best;
}

/** Points along the path from its end back to its start, with the distance travelled. */
export function walkBack(path: Pt[]): Array<Pt & { back: number }> {
  const out: Array<Pt & { back: number }> = [];
  let back = 0;
  for (let i = path.length - 1; i > 0; i--) {
    const a = path[i], b = path[i - 1], len = dist(a, b), n = Math.max(1, Math.round(len / STEP));
    for (let k = 0; k < n; k++) out.push({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n, back: back + len * k / n });
    back += len;
  }
  return out;
}

export function placeStops(paths: Pt[][], width: number, height: number): StopPlacement[] {
  const ends = paths.map(p => p[p.length - 1]);
  const origin = paths[0]?.[0];
  if (!origin) return [];
  const clash = (a: Pt, b: Pt): boolean => dist(a, b) < STOP_SPACING;
  // the usual case: nothing collides, so every stop stays at the end of its line
  if (!ends.some((a, i) => clash(a, origin) || ends.some((b, j) => j > i && clash(a, b)))) return ends.map(p => ({ ...p, anchor: p }));

  const inside = (p: Pt): boolean => p.x >= HALF && p.x <= width - HALF && p.y >= HALF && p.y <= height - HALF;
  const candidates = paths.map((path, i) => {
    const others = paths.filter((_, j) => j !== i);
    const list: Array<StopPlacement & { cost: number }> = [];
    for (const at of walkBack(path)) {
      const anchor = { x: at.x, y: at.y };
      // marking a stretch two lines share would not say which line it is
      const shared = at.back > 0 && others.some(o => distToPath(anchor, o) < RAIL_CLEARANCE) ? 160 : 0;
      list.push({ ...anchor, anchor, cost: at.back + shared });
      for (const r of [44, 66, 92, 120]) for (let k = 0; k < 12; k++) {
        const angle = k * Math.PI / 6;
        const p = { x: anchor.x + Math.cos(angle) * r, y: anchor.y + Math.sin(angle) * r };
        // standing on someone else's rail would point at the wrong line
        const onOther = others.some(o => distToPath(p, o) < HALF) ? 200 : 0;
        list.push({ ...p, anchor, cost: at.back + shared + 60 + r * 1.5 + onOther });
      }
    }
    return list.filter(c => inside(c) && !clash(c, origin)).sort((a, b) => a.cost - b.cost);
  });

  let beam: Array<{ cost: number; stops: StopPlacement[] }> = [{ cost: 0, stops: [] }];
  candidates.forEach((list, i) => {
    const next: typeof beam = [];
    for (const b of beam) {
      let kept = 0;
      for (const c of list) {
        if (b.stops.some(s => clash(c, s))) continue;
        const crowd = b.stops.reduce((sum, s) => sum + 2 * Math.max(0, COMFORT - dist(c, s)), 0);
        next.push({ cost: b.cost + c.cost + crowd, stops: [...b.stops, { x: c.x, y: c.y, anchor: c.anchor }] });
        if (++kept >= 40) break;
      }
      // no room at all (a sketch smaller than its buttons): keep the end rather than lose the choice
      if (!kept) next.push({ cost: b.cost + 1e4, stops: [...b.stops, { ...ends[i], anchor: ends[i] }] });
    }
    beam = next.sort((a, b) => a.cost - b.cost).slice(0, BEAM);
  });
  return beam[0].stops;
}
