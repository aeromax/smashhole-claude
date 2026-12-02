import {
  expandProps, propsConfig as C, upDot, type MapDef, type PropBrokenMsg, type PropInfo, type PropOwnerMsg, type PropPose, type PropsSnapshot, type Vec3,
} from '@smashhole/shared';

export interface PropHooks {
  owner(msg: PropOwnerMsg): void;
  broken(msg: PropBrokenMsg): void;
  /** A prop was destroyed (broken, blown up or knocked over) and `by` gets the credit. Chain reactions credit whoever started them. */
  destroyed(by: string, value: number): void;
  strike(by: string): void;
  now(): number;
  /** The player's car position from its latest accepted snapshot. */
  carPos(id: string): Vec3 | undefined;
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * The server's side of world destruction (SPEC "Props and world objects"): which props are broken (persistent, so late
 * joiners see them), who owns each moving prop, where moved props came to rest, and chain reactions. No physics here:
 * owners simulate and report; the server decides ownership, breaks and credit.
 */
export class PropSim {
  readonly list: PropInfo[];
  readonly broken = new Set<number>();
  readonly owners = new Map<number, { id: string; at: number }>();
  readonly poses = new Map<number, number[]>();
  private readonly poseAt = new Map<number, number>();
  private readonly knocked = new Set<number>();
  private readonly strikes = new Set<string>();
  private pending: { at: number; idx: number; by: string | null }[] = [];
  private readonly map: MapDef;
  private readonly hooks: PropHooks;

  constructor(map: MapDef, hooks: PropHooks) {
    this.map = map;
    this.hooks = hooks;
    this.list = expandProps(map, C);
  }

  get mapId() { return this.map.id; }

  snapshot(): PropsSnapshot {
    return {
      mapId: this.map.id, broken: [...this.broken], poses: Object.fromEntries(this.poses),
      owners: Object.fromEntries([...this.owners].map(([i, o]) => [i, o.id])),
    };
  }

  /** Where a prop is now: its last reported pose, else where the map put it. */
  position(idx: number): Vec3 {
    const p = this.poses.get(idx);
    return p ? [p[0]!, p[1]!, p[2]!] : this.list[idx]!.position;
  }

  private movable(p: PropInfo | undefined) {
    return !!p && !this.broken.has(p.idx) && (p.def.kind === 'loose' || (p.def.kind === 'explosive' && !p.def.fixed && !p.def.hidden));
  }

  private near(id: string, idx: number, max: number) {
    const car = this.hooks.carPos(id);
    return !!car && dist(car, this.position(idx)) <= max;
  }

  /** First client to touch a prop owns it; a new toucher takes over once the owner has gone quiet. Only a car near the prop can ask. */
  request(id: string, idxs: number[]) {
    const now = this.hooks.now();
    for (const idx of idxs) {
      if (!this.movable(this.list[idx]) || !this.near(id, idx, C.maxOwnDistance)) continue;
      const o = this.owners.get(idx);
      if (o && o.id !== id && now - o.at <= C.ownerStaleSeconds) continue;
      this.owners.set(idx, { id, at: now });
      if (o?.id !== id) this.hooks.owner({ idx, owner: id });
    }
  }

  /** An owner's prop states. Returns the ones it really owns, for relaying. A sleeping prop goes back to the server. */
  state(id: string, poses: PropPose[]): PropPose[] {
    const now = this.hooks.now();
    const ok: PropPose[] = [];
    for (const s of poses) {
      const o = this.owners.get(s.idx);
      if (o?.id !== id) continue;
      // Plausibility, as for car snapshots: a unit quaternion, sane velocities, no teleporting since the last accepted pose.
      const qLen = Math.hypot(...s.rot);
      if (Math.abs(qLen - 1) > 0.05 || Math.hypot(...s.vel) > C.maxPropSpeed || Math.hypot(...s.angVel) > 100) continue;
      const since = now - (this.poseAt.get(s.idx) ?? o.at);
      if (dist(s.pos, this.position(s.idx)) > C.maxPropSpeed * (since + C.ownerStaleSeconds)) continue;
      o.at = now;
      s.rot = s.rot.map((x) => x / qLen) as PropPose['rot'];
      const pose = [...s.pos, ...s.rot];
      this.poses.set(s.idx, pose);
      this.poseAt.set(s.idx, now);
      ok.push(s);
      this.checkKnocked(id, s);
      if (s.asleep) { this.owners.delete(s.idx); this.hooks.owner({ idx: s.idx, owner: '', pose }); }
    }
    return ok;
  }

  private checkKnocked(id: string, s: PropPose) {
    const p = this.list[s.idx]!;
    if (p.def.kind !== 'loose' || this.knocked.has(s.idx)) return;
    const rest: Vec3 = [p.position[0], p.position[1] + p.def.size[1] / 2, p.position[2]];
    if (dist(s.pos, rest) < C.knockDistance && upDot(s.rot) > C.knockUpDot) return;
    if (!this.near(id, s.idx, C.maxOwnDistance)) return; // only pay a player who was actually there
    this.knocked.add(s.idx);
    this.hooks.destroyed(id, p.def.value);
    // Bowling: every pin in the group down is a strike, once.
    if (!p.group || this.strikes.has(p.group)) return;
    const group = this.list.filter((q) => q.group === p.group);
    if (group.every((q) => this.knocked.has(q.idx))) { this.strikes.add(p.group); this.hooks.strike(id); }
  }

  /** A client says its car broke or set off a prop. Accepted if that car is actually near it. */
  breakBy(id: string, idx: number, dir: Vec3, carPos: Vec3 | undefined) {
    const p = this.list[idx];
    if (!p || !carPos || (p.def.kind !== 'breakable' && p.def.kind !== 'explosive') || (p.def.kind === 'explosive' && p.def.hidden)) return false;
    if (dist(carPos, this.position(idx)) > C.maxBreakDistance) return false;
    return this.break(idx, id, dir);
  }

  /** Break once (first report wins), credit it, then queue what it sets off: explosives and walls in the blast, the next stage of a set piece. */
  break(idx: number, by: string | null, dir: Vec3 = [0, 1, 0]) {
    const p = this.list[idx];
    if (!p || this.broken.has(idx)) return false;
    this.broken.add(idx);
    this.owners.delete(idx);
    this.hooks.broken({ idx, by, dir });
    if (by && p.def.kind !== 'pad') this.hooks.destroyed(by, p.def.value);
    const now = this.hooks.now();
    if (p.def.kind === 'explosive') this.ignite(this.position(idx), p.def.explode.radius, by);
    if (p.group !== undefined && p.stage !== undefined) {
      for (const q of this.list) if (q.group === p.group && q.stage === p.stage + 1) this.queue(q.idx, by, now + C.stageDelaySeconds);
    }
    return true;
  }

  /** An explosion at `at` (a prop's or a wrecked car's) sets off explosives in its radius and breaks walls within part of it. */
  ignite(at: Vec3, r: number, by: string | null) {
    const when = this.hooks.now() + C.chainDelaySeconds;
    for (const q of this.list) {
      if (this.broken.has(q.idx)) continue;
      const d = dist(at, this.position(q.idx));
      if ((q.def.kind === 'explosive' && !q.def.hidden && d <= r) || (q.def.kind === 'breakable' && d <= r * C.breakRadiusFactor)) this.queue(q.idx, by, when);
    }
  }

  private queue(idx: number, by: string | null, at: number) {
    if (!this.pending.some((x) => x.idx === idx)) this.pending.push({ idx, by, at });
  }

  tick() {
    const now = this.hooks.now();
    const due = this.pending.filter((x) => x.at <= now);
    if (!due.length) return;
    this.pending = this.pending.filter((x) => x.at > now);
    for (const x of due) this.break(x.idx, x.by);
  }

  /** A leaving player's props freeze where they last were. */
  release(id: string) {
    for (const [idx, o] of [...this.owners]) {
      if (o.id !== id) continue;
      this.owners.delete(idx);
      this.hooks.owner({ idx, owner: '', pose: this.poses.get(idx) });
    }
  }
}
