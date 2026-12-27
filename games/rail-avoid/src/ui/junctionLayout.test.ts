import { describe, expect, it } from 'vitest';
import { placeStops, STOP_SPACING, type Pt } from './junctionLayout';
import { touchWording } from './shortcuts';

const W = 374, H = 420;
const origin: Pt = { x: 80, y: 210 };
const town: Pt = { x: 290, y: 210 };
const upper: Pt[] = [origin, { x: 150, y: 120 }, { x: 230, y: 120 }, town];
const lower: Pt[] = [origin, { x: 150, y: 300 }, { x: 230, y: 300 }, town];
const straight: Pt[] = [origin, town];

function expectTappable(paths: Pt[][], w = W, h = H): void {
  const stops = placeStops(paths, w, h);
  expect(stops).toHaveLength(paths.length);
  stops.forEach((a, i) => {
    expect(a.x).toBeGreaterThanOrEqual(22); expect(a.x).toBeLessThanOrEqual(w - 22);
    expect(a.y).toBeGreaterThanOrEqual(22); expect(a.y).toBeLessThanOrEqual(h - 22);
    expect(Math.hypot(a.x - origin.x, a.y - origin.y)).toBeGreaterThanOrEqual(STOP_SPACING);
    stops.slice(i + 1).forEach(b => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(STOP_SPACING));
  });
}

describe('route chooser stop placement', () => {
  it('leaves stops at the end of their lines when they are already apart', () => {
    const north: Pt[] = [origin, { x: 200, y: 60 }];
    expect(placeStops([north, straight], W, H).map(({ x, y }) => ({ x, y }))).toEqual([north[1], town]);
  });
  it('separates two and three lines that reach the same town', () => {
    expectTappable([upper, lower]);
    expectTappable([upper, straight, lower]);
  });
  it('keeps each stop on its own rail when there is room', () => {
    const [a, b] = placeStops([upper, lower], W, H);
    expect(a.anchor).toEqual({ x: a.x, y: a.y });
    expect(b.anchor).toEqual({ x: b.x, y: b.y });
  });
  it('separates lines that share every tile, and a town at the edge', () => {
    expectTappable([straight, [...straight], [...straight]]);
    const corner: Pt = { x: W - 22, y: 22 };
    expectTappable([[origin, corner], [origin, { x: 200, y: 100 }, corner], [origin, { x: 300, y: 120 }, corner]]);
  });
});

describe('touch wording', () => {
  it('rewrites mouse and keyboard instructions', () => {
    expect(touchWording('Click a glowing hex')).toBe('Tap a glowing hex');
    expect(touchWording('Cars. Press D to detach the rear car in an emergency.')).not.toMatch(/press|\bD\b/i);
  });
});
