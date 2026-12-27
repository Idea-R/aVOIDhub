import { expect, it } from 'vitest';
import { PerfMonitor } from './perf';

/** Seconds until the first step at a given frame rate over time. */
function firstStep(fpsAt: (s: number) => number, limit = 30): [number, number] | null {
  const p = new PerfMonitor();
  for (let ms = 0; ms <= limit * 1000; ms += 50) { const step = p.autoStep(fpsAt(ms / 1000), ms); if (step) return [step, ms / 1000]; }
  return null;
}

it('a slow load does not lower the quality', () => {
  expect(firstStep(s => (s < 5 ? 35 : 55))).toBeNull();
});
it('a slow device still gets lower quality within a few seconds, and a fast one higher', () => {
  const slow = firstStep(() => 30)!, fast = firstStep(() => 60)!;
  expect(slow[0]).toBe(-1); expect(slow[1]).toBeLessThan(7);
  expect(fast[0]).toBe(1);
});
it('loading another run starts the wait again', () => {
  const p = new PerfMonitor();
  for (let ms = 0; ms < 5500; ms += 50) expect(p.autoStep(30, ms)).toBe(0);
  p.reset();
  for (let ms = 5500; ms < 11000; ms += 50) expect(p.autoStep(30, ms)).toBe(0);
});
