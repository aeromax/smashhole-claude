/**
 * Gran Turismo 5/6 engine banks (.esgx): a table of layers, each a full SGXD holding one PS-ADPCM mono loop recorded
 * at one rpm. Decoded here so the server needs no ffmpeg.
 */
export interface EngineLayer { rpm: number; rate: number; loop: [number, number]; pcm: Int16Array }

const F0 = [0, 60, 115, 98, 122], F1 = [0, 0, -52, -55, -60];

/** PS-ADPCM (VAG): 16-byte frames of 28 4-bit samples, each frame with its own shift and predictor. */
export function decodePsAdpcm(data: Uint8Array, samples: number): Int16Array {
  const out = new Int16Array(samples);
  let h1 = 0, h2 = 0;
  for (let n = 0; n < samples; n++) {
    const f = (n / 28) | 0, i = n % 28, o = f * 16;
    if (o + 16 > data.length) break;
    const shift = data[o]! & 0xf, filter = Math.min(4, data[o]! >> 4);
    const byte = data[o + 2 + (i >> 1)]!;
    const nib = ((i & 1 ? byte >> 4 : byte & 0xf) << 28) >> 28;
    const s = Math.max(-32768, Math.min(32767, ((nib << 12) >> shift) + ((h1 * F0[filter]! + h2 * F1[filter]! + 32) >> 6)));
    out[n] = s; h2 = h1; h1 = s;
  }
  return out;
}

export function parseEsgx(buf: Uint8Array): EngineLayer[] {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (o: number) => String.fromCharCode(...buf.subarray(o, o + 4));
  if (buf.length < 0x24 || tag(0) !== 'ESGX') throw new Error('Not an .esgx engine sound');
  const n = v.getUint32(0xc, true);
  if (n < 1 || n > 16 || 0x24 + n * 16 > buf.length) throw new Error('Bad .esgx layer table');
  const layers: EngineLayer[] = [];
  for (let i = 0; i < n; i++) {
    const e = 0x24 + i * 16, rpm = v.getUint16(e, true), p = v.getUint32(e + 12, true);
    if (p + 0x60 > buf.length || tag(p) !== 'SGXD' || tag(p + 0x10) !== 'WAVE') throw new Error(`Layer ${i}: bad SGXD`);
    const w = p + 0x20;
    if (v.getUint32(p + 0x1c, true) !== 1 || buf[w + 8] !== 3 || buf[w + 9] !== 1) throw new Error(`Layer ${i}: not mono PS-ADPCM`);
    const rate = v.getUint32(w + 0xc, true);
    const [samples, loopStart, loopEnd, size, off] = [0x20, 0x24, 0x28, 0x2c, 0x30].map((k) => v.getUint32(w + k, true)) as [number, number, number, number, number];
    const start = p + v.getUint32(p + 8, true) + off;
    if (start + size > buf.length) throw new Error(`Layer ${i}: data runs past the end`);
    layers.push({ rpm, rate, loop: [loopStart / rate, loopEnd / rate], pcm: decodePsAdpcm(buf.subarray(start, start + size), samples) });
  }
  return layers.sort((a, b) => a.rpm - b.rpm);
}

/** 16-bit mono PCM WAV. */
export function wav(pcm: Int16Array, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.byteLength, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]);
}
