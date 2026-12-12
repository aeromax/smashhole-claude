import { GROUND_CHUNK_BYTES, GROUND_CHUNK_HEADER, GROUND_MAX_CHUNKS, groundConfig } from '@smashhole/shared';
import { decodeGround, encodeGround, type Grid } from '../sim/ground.ts';

const PAYLOAD = GROUND_CHUNK_BYTES - GROUND_CHUNK_HEADER;
const streamOf = (bytes: Uint8Array) => new Blob([bytes as Uint8Array<ArrayBuffer>]).stream();

/** The grid as a deflated snapshot, for a late joiner. */
export async function packGround(g: Grid): Promise<Uint8Array> {
  return new Uint8Array(await new Response(streamOf(encodeGround(g)).pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
}

/**
 * Writes a packed snapshot into `g`; false (grid untouched) on bad data or a different grid size. Inflates a piece at a
 * time and stops past the grid's exact size, so a small deflate bomb can't balloon in memory.
 */
export async function unpackGround(g: Grid, bytes: Uint8Array): Promise<boolean> {
  if (bytes.byteLength > groundConfig.snapshotMaxBytes) return false;
  const want = g.height.length * 2, out = new Uint8Array(want);
  try {
    const reader = streamOf(bytes).pipeThrough(new DecompressionStream('deflate')).getReader();
    for (let n = 0; ;) {
      const { done, value } = await reader.read();
      if (done) return n === want && decodeGround(g, out);
      if (n + value.byteLength > want) { reader.cancel().catch(() => {}); return false; }
      out.set(value, n);
      n += value.byteLength;
    }
  } catch { return false; }
}

/** A packed snapshot split into messages under the transport's size cap; none if it's over snapshotMaxBytes. */
export function chunkGround(packed: Uint8Array): Uint8Array[] {
  if (packed.byteLength > groundConfig.snapshotMaxBytes) return [];
  const count = Math.max(1, Math.ceil(packed.byteLength / PAYLOAD));
  return Array.from({ length: count }, (_, i) => {
    const part = packed.subarray(i * PAYLOAD, (i + 1) * PAYLOAD), c = new Uint8Array(GROUND_CHUNK_HEADER + part.byteLength);
    const v = new DataView(c.buffer);
    v.setUint16(0, i, true);
    v.setUint16(2, count, true);
    c.set(part, GROUND_CHUNK_HEADER);
    return c;
  });
}

/**
 * Ground from the room counts for snapshotWaitSeconds after joining (open()). Chunks must arrive complete and in order;
 * a gap, a late chunk or a bad snapshot and the fresh ground stays until the next open().
 */
export function groundInbox(grid: () => Grid | null, applied: () => void) {
  let until = -Infinity, parts: Uint8Array[] = [], count = 0, done = false;
  return {
    open() { until = Date.now() + groundConfig.snapshotWaitSeconds * 1000; parts = []; count = 0; done = false; },
    /** True once a whole snapshot has been applied. */
    async receive(chunk: Uint8Array): Promise<boolean> {
      if (done || Date.now() > until) return false;
      const v = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      const i = chunk.byteLength > GROUND_CHUNK_HEADER ? v.getUint16(0, true) : -1, n = i < 0 ? 0 : v.getUint16(2, true);
      if (i !== parts.length || i >= n || n > GROUND_MAX_CHUNKS || (i > 0 && n !== count)) { done = true; return false; }
      count = n;
      parts.push(chunk.slice(GROUND_CHUNK_HEADER));
      if (i < n - 1) return false;
      done = true;
      const packed = new Uint8Array(await new Blob(parts as Uint8Array<ArrayBuffer>[]).arrayBuffer());
      const g = grid();
      if (!g || !(await unpackGround(g, packed)) || g !== grid()) return false;
      applied();
      return true;
    },
  };
}
