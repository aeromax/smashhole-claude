import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { decodePsAdpcm, parseEsgx, wav } from './esgx.ts';
import { enginePath, listEngines, saveEngine } from './cars.ts';

/** A one-layer .esgx: ESGX table, then an SGXD whose WAVE entry points at `adpcm`. */
function esgx(rpm: number, adpcm: number[], samples: number) {
  const b = Buffer.alloc(0x40 + 0xa0 + adpcm.length);
  b.write('ESGX', 0); b.writeUInt32LE(1, 0xc);
  b.writeUInt16LE(rpm, 0x24); b.writeUInt32LE(0x40, 0x24 + 12);
  const p = 0x40, w = p + 0x20;
  b.write('SGXD', p); b.writeUInt32LE(0xa0, p + 8); b.write('WAVE', p + 0x10); b.writeUInt32LE(1, p + 0x1c);
  b[w + 8] = 3; b[w + 9] = 1; b.writeUInt32LE(44100, w + 0xc);
  [samples, 2, samples, adpcm.length, 0].forEach((v, i) => b.writeUInt32LE(v, w + 0x20 + i * 4));
  Buffer.from(adpcm).copy(b, p + 0xa0);
  return new Uint8Array(b);
}

describe('esgx', () => {
  // shift 12, filter 0: each nibble is the sample itself. 0x21 -> 1, 2; 0xf0 -> 0, -1.
  const frame = [0x0c, 0, 0x21, 0xf0, ...Array(12).fill(0)];

  it('decodes PS-ADPCM nibbles, low nibble first, sign-extended', () => {
    expect([...decodePsAdpcm(new Uint8Array(frame), 4)]).toEqual([1, 2, 0, -1]);
  });

  it('applies the predictor: filter 1 adds 60/64 of the previous sample', () => {
    // shift 0: nibble 1 -> 4096; next sample 0 + 4096*60/64 = 3840.
    expect([...decodePsAdpcm(new Uint8Array([0x10, 0, 0x01, ...Array(13).fill(0)]), 2)]).toEqual([4096, 3840]);
  });

  it('reads each layer rpm, loop points in seconds and samples', () => {
    const [l] = parseEsgx(esgx(3000, frame, 28));
    expect(l!.rpm).toBe(3000);
    expect(l!.loop).toEqual([2 / 44100, 28 / 44100]);
    expect([...l!.pcm.slice(0, 4)]).toEqual([1, 2, 0, -1]);
    expect(wav(l!.pcm, l!.rate).length).toBe(44 + 28 * 2);
  });

  it('rejects files that are not engine banks', () => {
    expect(() => parseEsgx(new Uint8Array(64))).toThrow(/Not an \.esgx/);
  });
});

describe('saveEngine', () => {
  it('writes each bank into <CARS_DIR>/<id>/engine and merges both into engine.json', () => {
    process.env.CARS_DIR = mkdtempSync(`${tmpdir()}/cars-`);
    const frame = [0x0c, 0, 0x21, ...Array(13).fill(0)];
    saveEngine('test-v8', 'engine', esgx(1000, frame, 28));
    const man = saveEngine('test-v8', 'exhaust', esgx(2000, frame, 28)) as { engine: { file: string }[]; exhaust: { file: string }[] };
    expect([man.engine[0]!.file, man.exhaust[0]!.file]).toEqual(['engine_1000.wav', 'exhaust_2000.wav']);
    saveEngine('test-v8', 'engine', esgx(1500, frame, 28)); // replaces the old engine layers
    expect(existsSync(`${process.env.CARS_DIR}/test-v8/engine/engine_1000.wav`)).toBe(false);
    expect(JSON.parse(readFileSync(enginePath('test-v8', 'engine.json')!, 'utf8')).engine[0].rpm).toBe(1500);
    expect(listEngines()).toContain('test-v8');
    expect(enginePath('test-v8', '../car.json')).toBeNull();
    expect(() => saveEngine('Bad Name', 'engine', esgx(1000, frame, 28))).toThrow(/Sound name/);
    delete process.env.CARS_DIR;
  });
});
