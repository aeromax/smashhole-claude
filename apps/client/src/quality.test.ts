import { describe, expect, it } from 'vitest';
import { AutoQuality } from './quality.ts';

const order = ['low', 'medium', 'high', 'ultra'] as const;
/** Run frames at `fps` for `secs`, returning every step-down. */
function run(a: AutoQuality, fps: number, secs: number, hidden = false) {
  const steps: string[] = [];
  for (let t = 0; t < secs; t += 1 / fps) { const q = a.frame(1 / fps, hidden); if (q) steps.push(q); }
  return steps;
}

describe('AutoQuality', () => {
  it('settles on the top preset when it holds the target', () => {
    const a = new AutoQuality('ultra', order, 3, 55, 1);
    expect(run(a, 90, 10)).toEqual([]);
    expect(a.settled).toBe(true);
    expect(a.quality).toBe('ultra');
  });
  it('steps down one preset per measured window until it holds, then stops at the floor', () => {
    const a = new AutoQuality('ultra', order, 3, 55, 1);
    expect(run(a, 30, 40)).toEqual(['high', 'medium', 'low']);
    expect(a.settled).toBe(true);
    expect(a.quality).toBe('low');
  });
  it('stops stepping once a preset is fast enough', () => {
    const a = new AutoQuality('ultra', order, 3, 55, 1);
    run(a, 30, 4.5); // one step: ultra -> high
    expect(a.quality).toBe('high');
    run(a, 70, 10);
    expect(a.quality).toBe('high');
    expect(a.settled).toBe(true);
  });
  it('ignores a slow warm-up and hidden tabs', () => {
    const a = new AutoQuality('ultra', order, 3, 55, 1);
    for (let i = 0; i < 5; i++) a.frame(0.2); // a 1 s hitch while shaders compile: warm-up, not counted
    expect(run(a, 90, 10)).toEqual([]);
    const b = new AutoQuality('ultra', order, 3, 55, 1);
    expect(run(b, 5, 30, true)).toEqual([]);
    expect(b.settled).toBe(false);
  });
});
