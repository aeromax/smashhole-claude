import { describe, expect, it } from 'vitest';
import { maps, propsConfig as C, type PropBrokenMsg, type PropOwnerMsg, type Vec3 } from '@smashhole/shared';
import { PropSim } from './props.ts';

function sim(mapId = 'suburbia') {
  let t = 0;
  const owners: PropOwnerMsg[] = [], broken: PropBrokenMsg[] = [], paid: [string, number][] = [], strikes: string[] = [];
  const s = new PropSim(maps[mapId]!, { owner: (m) => owners.push(m), broken: (m) => broken.push(m), destroyed: (by, v) => paid.push([by, v]), strike: (by) => strikes.push(by), now: () => t });
  const run = (secs: number) => { for (let i = 0; i < secs * 10; i++) { t += 0.1; s.tick(); } };
  const pose = (idx: number, pos: Vec3, asleep = false, rot: [number, number, number, number] = [0, 0, 0, 1]) => ({ idx, pos, rot, vel: [0, 0, 0] as Vec3, angVel: [0, 0, 0] as Vec3, asleep });
  return { s, owners, broken, paid, strikes, run, pose, at: (n: number) => { t = n; } };
}
const idxOf = (s: PropSim, type: string, group?: string) => s.list.filter((p) => p.type === type && (!group || p.group === group)).map((p) => p.idx);

describe('PropSim', () => {
  it('gives a prop to the first toucher and takes it back when the owner goes quiet or it sleeps', () => {
    const { s, owners, pose, at } = sim();
    const crate = idxOf(s, 'crate')[0]!;
    s.request('a', [crate]);
    s.request('b', [crate]);
    expect(s.owners.get(crate)?.id).toBe('a');
    expect(s.state('b', [pose(crate, [0, 1, 0])])).toEqual([]); // not b's to report
    at(C.ownerStaleSeconds + 0.1);
    s.request('b', [crate]);
    expect(s.owners.get(crate)?.id).toBe('b');
    s.state('b', [pose(crate, [5, 0.6, 5], true)]);
    expect(s.owners.has(crate)).toBe(false);
    expect(owners.at(-1)).toEqual({ idx: crate, owner: '', pose: [5, 0.6, 5, 0, 0, 0, 1] });
    expect(s.snapshot().poses[crate]).toEqual([5, 0.6, 5, 0, 0, 0, 1]);
  });

  it('rejects a break from a car that is nowhere near, and breaks only once', () => {
    const { s, broken } = sim();
    const wall = idxOf(s, 'wall')[0]!;
    const at = s.list[wall]!.position;
    expect(s.breakBy('a', wall, [1, 0, 0], [at[0] + 100, 0, at[2]])).toBe(false);
    expect(s.breakBy('a', wall, [1, 0, 0], at)).toBe(true);
    expect(s.breakBy('b', wall, [1, 0, 0], at)).toBe(false);
    expect(broken).toEqual([{ idx: wall, by: 'a', dir: [1, 0, 0] }]);
    expect(s.snapshot().broken).toEqual([wall]);
  });

  it('blowing one gas pump sets off the whole station: pumps, canopy, then the buried tank, all credited to the starter', () => {
    const { s, broken, paid, run } = sim();
    const pumps = idxOf(s, 'gasPump', 'gas'), canopy = idxOf(s, 'canopy', 'gas')[0]!, tank = idxOf(s, 'fuelTank', 'gas')[0]!;
    s.breakBy('a', pumps[0]!, [0, 0, 1], s.list[pumps[0]!]!.position);
    run(0.3);
    expect(pumps.every((i) => s.broken.has(i))).toBe(true);
    run(1);
    expect(s.broken.has(canopy)).toBe(true);
    run(1);
    expect(s.broken.has(tank)).toBe(true);
    const order = broken.map((b) => b.idx);
    expect(order.indexOf(canopy)).toBeGreaterThan(Math.max(...pumps.map((i) => order.indexOf(i))));
    expect(order.indexOf(tank)).toBeGreaterThan(order.indexOf(canopy));
    expect(broken.every((b) => b.by === 'a')).toBe(true);
    expect(paid.every(([by]) => by === 'a')).toBe(true);
    // The tank's blast takes the shop's walls with it.
    expect(s.list.filter((p) => p.type === 'wall' && Math.hypot(p.position[0] - 60, p.position[2] - 75.6) < 1).every((p) => s.broken.has(p.idx))).toBe(true);
  });

  it('pays a loose prop once when knocked over, and a full rack of pins is a strike', () => {
    const { s, paid, strikes, pose } = sim('stunt-quarry');
    const pins = idxOf(s, 'bowlingPin', 'pins-1');
    expect(pins.length).toBe(10);
    s.request('a', pins);
    const tipped: [number, number, number, number] = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
    for (const i of pins.slice(0, 9)) s.state('a', [pose(i, s.list[i]!.position, false, tipped)]);
    s.state('a', [pose(pins[0]!, [0, 0, 0], false, tipped)]);
    expect(paid.length).toBe(9);
    expect(strikes).toEqual([]);
    s.state('a', [pose(pins[9]!, s.list[pins[9]!]!.position, false, tipped)]);
    expect(strikes).toEqual(['a']);
  });
});
