import { afterEach, describe, expect, it, vi } from 'vitest';
import { maps } from '@smashhole/shared';
import { applyCrater, createGrid } from '../sim/ground.ts';
import { groundInbox, packGround, unpackGround } from './groundSync.ts';

const pit = () => createGrid(maps['the-pit']!)!;
const carved = () => { const g = pit(); applyCrater(g, 3, -2, 2, 0.2, new Set()); g.disturbed[100] = 200; return g; };

describe('ground sync', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('round-trips a carved grid', async () => {
    const a = carved(), b = pit();
    expect(await unpackGround(b, await packGround(a))).toBe(true);
    expect(b.disturbed).toEqual(a.disturbed);
    for (let i = 0; i < a.height.length; i++) expect(b.height[i]).toBeCloseTo(a.height[i]!, 2);
  });

  it('rejects garbage and leaves the grid alone', async () => {
    const g = carved(), before = g.height.slice();
    expect(await unpackGround(g, new Uint8Array([1, 2, 3, 4, 5]))).toBe(false);
    expect(g.height).toEqual(before);
  });

  it('a fresh Pit packs to under 10 KB', async () => {
    expect((await packGround(pit())).byteLength).toBeLessThan(10_000);
  });

  it('applies ground that arrives in time, ignores it 3.1 s after joining', async () => {
    vi.useFakeTimers();
    const g = pit(), bytes = await packGround(carved());
    let applied = 0;
    const inbox = groundInbox(() => g, () => { applied++; });
    inbox.open();
    vi.advanceTimersByTime(3100);
    expect(await inbox.receive(bytes)).toBe(false);
    expect(applied).toBe(0);
    expect(g.height.every((h) => h === 0)).toBe(true);
    inbox.open(); // reconnect: a new window
    expect(await inbox.receive(bytes)).toBe(true);
    expect(applied).toBe(1);
  });
});
