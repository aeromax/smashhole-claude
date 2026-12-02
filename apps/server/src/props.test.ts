import { describe, expect, it } from 'vitest';
import { maps, propsConfig as C, type PropBrokenMsg, type PropOwnerMsg, type Vec3 } from '@smashhole/shared';
import { PropSim } from './props.ts';

function sim(mapId = 'suburbia') {
  let t = 0;
  const owners: PropOwnerMsg[] = [], broken: PropBrokenMsg[] = [], paid: [string, number][] = [], strikes: string[] = [];
  const carAt = new Map<string, Vec3>();
  const s = new PropSim(maps[mapId]!, { owner: (m) => owners.push(m), broken: (m) => broken.push(m), destroyed: (by, v) => paid.push([by, v]), strike: (by) => strikes.push(by), now: () => t, carPos: (id) => carAt.get(id) });
  const near = (id: string, idx: number) => carAt.set(id, s.list[idx]!.position);
  const run = (secs: number) => { for (let i = 0; i < secs * 10; i++) { t += 0.1; s.tick(); } };
  const pose = (idx: number, pos: Vec3, asleep = false, rot: [number, number, number, number] = [0, 0, 0, 1]) => ({ idx, pos, rot, vel: [0, 0, 0] as Vec3, angVel: [0, 0, 0] as Vec3, asleep });
  return { s, owners, broken, paid, strikes, run, pose, near, carAt, at: (n: number) => { t = n; } };
}
const idxOf = (s: PropSim, type: string, group?: string) => s.list.filter((p) => p.type === type && (!group || p.group === group)).map((p) => p.idx);

describe('PropSim', () => {
  it('refuses ownership to a far-away car, and drops teleporting or malformed poses', () => {
    const { s, pose, near, carAt, at } = sim();
    const crate = idxOf(s, 'crate')[0]!;
    const [x, y, z] = s.list[crate]!.position;
    carAt.set('far', [x + 500, 0, z]);
    s.request('far', [crate]);
    expect(s.owners.has(crate)).toBe(false);
    near('a', crate);
    s.request('a', [crate]);
    at(0.1);
    expect(s.state('a', [pose(crate, [x + 200, y, z])])).toEqual([]); // 200 m in 0.1 s
    expect(s.state('a', [pose(crate, [x, y, z], false, [0, 0, 0, 0.2])])).toEqual([]); // not a rotation
    expect(s.state('a', [pose(crate, [x + 1, y, z])]).length).toBe(1);
  });

  it('gives a prop to the first toucher and takes it back when the owner goes quiet or it sleeps', () => {
    const { s, owners, pose, at, near } = sim();
    const crate = idxOf(s, 'crate')[0]!;
    near('a', crate); near('b', crate);
    s.request('a', [crate]);
    s.request('b', [crate]);
    expect(s.owners.get(crate)?.id).toBe('a');
    expect(s.state('b', [pose(crate, [0, 1, 0])])).toEqual([]); // not b's to report
    at(C.ownerStaleSeconds + 0.1);
    s.request('b', [crate]);
    expect(s.owners.get(crate)?.id).toBe('b');
    const [x, , z] = s.list[crate]!.position;
    s.state('b', [pose(crate, [x + 2, 0.6, z], true)]);
    expect(s.owners.has(crate)).toBe(false);
    expect(owners.at(-1)).toEqual({ idx: crate, owner: '', pose: [x + 2, 0.6, z, 0, 0, 0, 1] });
    expect(s.snapshot().poses[crate]).toEqual([x + 2, 0.6, z, 0, 0, 0, 1]);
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

  it('a wrecked car exploding next to an explosive barrel sets it off, credited to the car\'s killer', () => {
    const { s, broken, run } = sim('stunt-quarry');
    const barrel = idxOf(s, 'explosiveBarrel')[0]!;
    const [x, y, z] = s.list[barrel]!.position;
    s.ignite([x + 50, y, z], 9, 'a');
    run(0.5);
    expect(s.broken.has(barrel)).toBe(false);
    s.ignite([x + 3, y, z], 9, 'a');
    run(0.5);
    expect(s.broken.has(barrel)).toBe(true);
    expect(broken.find((b) => b.idx === barrel)?.by).toBe('a');
  });

  it('pays a loose prop once when knocked over, and a full rack of pins is a strike', () => {
    const { s, paid, strikes, pose, near } = sim('stunt-quarry');
    const pins = idxOf(s, 'bowlingPin', 'pins-1');
    expect(pins.length).toBe(10);
    near('a', pins[0]!);
    s.request('a', pins);
    const tipped: [number, number, number, number] = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
    for (const i of pins.slice(0, 9)) s.state('a', [pose(i, s.list[i]!.position, false, tipped)]);
    s.state('a', [pose(pins[0]!, s.list[pins[0]!]!.position, false, tipped)]);
    expect(paid.length).toBe(9);
    expect(strikes).toEqual([]);
    s.state('a', [pose(pins[9]!, s.list[pins[9]!]!.position, false, tipped)]);
    expect(strikes).toEqual(['a']);
  });
});
