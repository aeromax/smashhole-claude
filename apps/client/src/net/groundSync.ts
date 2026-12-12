import { groundConfig } from '@smashhole/shared';
import { decodeGround, encodeGround, type Grid } from '../sim/ground.ts';

const pipe = async (bytes: Uint8Array, stream: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream)).arrayBuffer());

/** The grid as a deflated snapshot, for a late joiner. */
export async function packGround(g: Grid): Promise<Uint8Array> {
  return pipe(encodeGround(g), new CompressionStream('deflate'));
}

/** Writes a packed snapshot into `g`; false (grid untouched) on bad data or a different grid size. */
export async function unpackGround(g: Grid, bytes: Uint8Array): Promise<boolean> {
  try { return decodeGround(g, await pipe(bytes, new DecompressionStream('deflate'))); } catch { return false; }
}

/** Ground from the room counts for snapshotWaitSeconds after joining (open()); after that the fresh ground stays. */
export function groundInbox(grid: () => Grid | null, applied: () => void) {
  let until = -Infinity;
  return {
    open() { until = Date.now() + groundConfig.snapshotWaitSeconds * 1000; },
    async receive(bytes: Uint8Array): Promise<boolean> {
      const g = grid();
      if (!g || Date.now() > until || !(await unpackGround(g, bytes)) || g !== grid()) return false;
      applied();
      return true;
    },
  };
}
