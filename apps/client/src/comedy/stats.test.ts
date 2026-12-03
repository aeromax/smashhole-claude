import { describe, expect, it } from 'vitest';
import { DriverStats } from './stats.ts';
import { Announcer, pickClip, shouldPlay } from './announcer.ts';
import { ReplayBuffer, clipFrom, sampleClip } from './replay.ts';

const drive = (s: DriverStats, seconds: number, over: Partial<Parameters<DriverStats['update']>[0]>, dt = 1 / 60) => {
  for (let t = 0; t < seconds; t += dt) s.update({ dt, grounded: 4, upY: 1, speed: 10, burning: false, ...over });
};

describe('DriverStats', () => {
  it('counts the longest landed airtime, flips once per roll-over, time on fire and reverse distance', () => {
    const s = new DriverStats();
    drive(s, 1, {});
    drive(s, 2, { grounded: 0 });
    drive(s, 0.5, {});
    drive(s, 0.8, { grounded: 0 }); drive(s, 0.1, {}); // a shorter jump
    drive(s, 1, { upY: -1 }); // upside down for a second: one flip
    drive(s, 0.5, {});
    drive(s, 3, { speed: -4 }); // 12 m backwards
    drive(s, 2, { burning: true });
    s.partLost(); s.partLost();
    const m = s.take()!;
    expect(m.air).toBeCloseTo(2, 0);
    expect(m.flips).toBe(1);
    expect(m.parts).toBe(2);
    expect(m.fire).toBeCloseTo(2, 0);
    expect(m.reverse).toBeCloseTo(12, 0);
    expect(s.take()).toBeNull(); // reported once
  });

  it('a car still in the air hasn\'t set a record yet, and a wobble is not a flip', () => {
    const s = new DriverStats();
    drive(s, 5, { grounded: 0 });
    expect(s.take()).toBeNull();
    drive(s, 0.1, { upY: -0.5 }); // lands: the airtime counts now, the brief tilt is not a flip
    drive(s, 1, {});
    expect(s.take()).toEqual({ air: expect.closeTo(5, 0) });
  });
});

describe('announcer rules', () => {
  it('allows one cue per gap, but priority cues cut in', () => {
    expect(shouldPlay('wreck', 0, 3999)).toBe(false);
    expect(shouldPlay('wreck', 0, 4000)).toBe(true);
    expect(shouldPlay('round_end', 0, 10)).toBe(true);
    expect(shouldPlay('winner', 0, 10)).toBe(true);
  });
  it('never repeats a clip back to back', () => {
    for (let i = 0; i < 200; i++) expect(pickClip(['a', 'b', 'c'], 'b')).not.toBe('b');
    expect(pickClip(['only'], 'only')).toBe('only');
    expect(pickClip([], undefined)).toBeUndefined();
  });
  it('Announcer plays a clip when one exists, falls back to the caption otherwise, and throttles', () => {
    const calls: string[] = [];
    const audio = { stopAnnouncer: () => calls.push('stop'), stinger: () => calls.push('stinger'), speak: (t: string) => calls.push(`say:${t}`), playClip: async (u: string) => { calls.push(`clip:${u}`); return true; } };
    const caps: string[] = [];
    const a = new Announcer(audio as never, (t) => caps.push(t));
    a.clips = { wreck: ['/c/1.ogg'] };
    expect(a.cue('wreck', 'Boom', '', 10_000)).toBe(true);
    expect(a.cue('big_air', 'Up', '', 11_000)).toBe(false); // inside the gap
    expect(a.cue('rollover', 'Over', '', 14_001)).toBe(true);
    expect(a.cue('winner', 'Win', '', 14_100)).toBe(true); // priority
    expect(calls).toEqual(['clip:/c/1.ogg', 'stinger', 'say:Over', 'stop', 'stinger', 'say:Win']);
    expect(caps).toEqual(['Boom', 'Over', 'Win']);
    expect(a.played.map((p) => p.cue)).toEqual(['wreck', 'rollover', 'winner']);
  });
});

describe('replay buffer', () => {
  const car = (x: number) => new Map([['a', { p: [x, 0, 0] as [number, number, number], q: [0, 0, 0, 1] as [number, number, number, number] }]]);
  it('keeps only the last 15 seconds', () => {
    const b = new ReplayBuffer(15, 30);
    for (let i = 0; i < 30 * 40; i++) b.push(i / 30, car(i));
    const all = b.window(-1e9, 1e9);
    expect(all[0]!.t).toBeGreaterThanOrEqual(40 - 15 - 0.05);
    expect(all.length).toBeLessThanOrEqual(15 * 30 + 2);
  });
  it('cuts a clip around an impact and interpolates poses inside it', () => {
    const b = new ReplayBuffer(15, 30);
    for (let i = 0; i < 300; i++) b.push(i / 30, car(i / 30 * 10));
    const clip = clipFrom(b, { seq: 3, victim: 'a', attacker: null, impulse: 9000 }, 7, 5, 2.5);
    expect(clip.impactAt).toBe(7);
    expect(clip.frames[0]!.t).toBeGreaterThanOrEqual(2 - 0.04);
    expect(clip.frames.at(-1)!.t).toBeLessThanOrEqual(9.5 + 0.04);
    const s = sampleClip(clip, 7.016)!;
    expect(s.get('a')!.p[0]).toBeCloseTo(70.16, 1);
    expect(sampleClip(clip, 100)!.get('a')!.p[0]).toBeCloseTo(clip.frames.at(-1)!.cars.get('a')!.p[0], 5);
  });
});
