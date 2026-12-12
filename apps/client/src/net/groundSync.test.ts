import { afterEach, describe, expect, it, vi } from 'vitest';
import { GROUND_CHUNK_BYTES, maps } from '@smashhole/shared';
import { applyCrater, createGrid, type Grid } from '../sim/ground.ts';
import { chunkGround, groundInbox, packGround, unpackGround } from './groundSync.ts';

const pit = () => createGrid(maps['the-pit']!)!;
const carved = () => { const g = pit(); applyCrater(g, 3, -2, 2, 0.2, new Set()); g.disturbed[100] = 200; return g; };
/** Random ruts everywhere: packs well past one chunk. */
const noisy = () => {
  const g = pit();
  let s = 1;
  const rand = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  for (let i = 0; i < g.height.length; i += 16) { g.height[i] = -Math.floor(rand() * 60) * 0.005; g.disturbed[i] = Math.floor(rand() * 256); }
  return g;
};
const deflate = async (bytes: Uint8Array) => new Uint8Array(await new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
const flat = (g: Grid) => g.height.every((h) => h === 0);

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

  it('rejects a deflate bomb without inflating it all, and oversized input before inflating', async () => {
    const g = pit(), bomb = await deflate(new Uint8Array(10_000_000));
    expect(bomb.byteLength).toBeLessThan(20_000);
    expect(await unpackGround(g, bomb)).toBe(false);
    expect(flat(g)).toBe(true);
    expect(await unpackGround(g, new Uint8Array(262_145))).toBe(false);
  });

  it('a fresh Pit packs to under 10 KB', async () => {
    expect((await packGround(pit())).byteLength).toBeLessThan(10_000);
  });

  it('chunks a big snapshot under the cap and reassembles it in order', async () => {
    const src = noisy(), chunks = chunkGround(await packGround(src)), g = pit();
    expect(chunks.length).toBeGreaterThan(1);
    expect(Math.max(...chunks.map((c) => c.byteLength))).toBeLessThanOrEqual(GROUND_CHUNK_BYTES);
    let applied = 0;
    const inbox = groundInbox(() => g, () => { applied++; });
    inbox.open();
    for (const c of chunks) await inbox.receive(c);
    expect(applied).toBe(1);
    expect(g.disturbed).toEqual(src.disturbed);
  });

  it('a missing chunk leaves fresh ground', async () => {
    const chunks = chunkGround(await packGround(noisy())), g = pit();
    let applied = 0;
    const inbox = groundInbox(() => g, () => { applied++; });
    inbox.open();
    for (const c of chunks.filter((_, i) => i !== 1)) await inbox.receive(c);
    expect(applied).toBe(0);
    expect(flat(g)).toBe(true);
  });

  it('applies ground that arrives in time, ignores it 3.1 s after joining', async () => {
    vi.useFakeTimers();
    const g = pit(), chunks = chunkGround(await packGround(carved()));
    let applied = 0;
    const inbox = groundInbox(() => g, () => { applied++; });
    inbox.open();
    vi.advanceTimersByTime(3100);
    for (const c of chunks) expect(await inbox.receive(c)).toBe(false);
    expect(applied).toBe(0);
    expect(flat(g)).toBe(true);
    inbox.open(); // reconnect: a new window
    for (const c of chunks) await inbox.receive(c);
    expect(applied).toBe(1);
  });
});
