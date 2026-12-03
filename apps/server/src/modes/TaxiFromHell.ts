import { maps, modesConfig, type Vec3 } from '@smashhole/shared';
import { countWreck, pick, topScorer, type GameMode, type ModeContext, type ModeEvent } from './GameMode.ts';

const cfg = modesConfig.taxi;
const dist = (a: Vec3, bx: number, bz: number) => Math.hypot(a[0] - bx, a[2] - bz);

/**
 * A screaming passenger waits at a pickup spot; the first car to reach them takes them on the roof and delivers them to
 * the marked drop-off. A hard hit on the cab throws the passenger off and anyone can grab them where they land.
 * Score = fares delivered. The passenger is room state (holder, or the spot where they lie); clients just draw them.
 * ponytail: spec has the carrier's client own the passenger's physics; here the server places them from the carrier's
 * last snapshot and clients animate the fall, so there is nothing to sync.
 */
export class TaxiFromHell implements GameMode {
  readonly id = 'taxi' as const;
  readonly respawns = true;
  private readonly ctx: ModeContext;
  private elapsed = 0;
  private pickupAt = 0;
  private pickedAt = 0;
  private lastSpot = -1;
  /** Dollars earned per player (fare + speed bonus), for the log; the score is the fare count. */
  readonly earned = new Map<string, number>();
  constructor(ctx: ModeContext) { this.ctx = ctx; }

  private get map() { return maps[this.ctx.state.mapId]; }

  /** A new passenger at a random pickup spot (never the same one twice running). */
  private spawnPassenger() {
    const s = this.ctx.state, spots = this.map?.taxi?.pickups ?? [[0, 0, 0] as Vec3];
    let i = Math.floor(this.ctx.random() * spots.length);
    if (i === this.lastSpot) i = (i + 1) % spots.length;
    this.lastSpot = i;
    Object.assign(s, { holderId: '', objOnGround: true, objX: spots[i]![0], objZ: spots[i]![2], dropOn: false, immune: 0 });
    this.pickupAt = this.ctx.now() + cfg.dropLockSeconds;
  }

  /** The drop-off: random among those far enough from the pickup, else the farthest. */
  private chooseDrop(from: Vec3) {
    const s = this.ctx.state, spots = this.map?.taxi?.dropoffs ?? [[0, 0, 0] as Vec3];
    const far = spots.filter((d) => dist(d, from[0], from[2]) >= cfg.minDropDistance);
    const d = pick(far.length ? far : [spots.reduce((a, b) => (dist(b, from[0], from[2]) > dist(a, from[0], from[2]) ? b : a))], this.ctx.random)!;
    Object.assign(s, { dropOn: true, dropX: d[0], dropZ: d[2] });
  }

  onStart() {
    this.elapsed = 0;
    this.lastSpot = -1;
    this.earned.clear();
    this.ctx.state.timeLeft = cfg.roundSeconds;
    this.spawnPassenger();
  }

  private load(id: string) {
    const s = this.ctx.state;
    this.chooseDrop([s.objX, 0, s.objZ]);
    s.holderId = id;
    s.objOnGround = false;
    s.players.get(id)!.role = 'carrier';
    this.pickedAt = this.ctx.now();
    this.ctx.emit({ type: 'transfer', what: 'pickup', from: null, to: id });
  }

  /** The passenger comes off at the carrier's last position (or back at a pickup spot if that's off the map). */
  private eject(by: string | null) {
    const s = this.ctx.state, from = s.holderId;
    if (!from) return;
    const at = this.ctx.cars.get(from)?.pos;
    const p = s.players.get(from);
    if (p) p.role = '';
    const ok = at && at[1] > (this.map?.killY ?? -20) + 2;
    const c = this.map?.center ?? [0, 0, 0];
    Object.assign(s, { holderId: '', objOnGround: true, objX: ok ? at[0] : c[0], objZ: ok ? at[2] : c[2], dropOn: false, immune: 0 });
    this.pickupAt = this.ctx.now() + cfg.dropLockSeconds;
    this.ctx.emit({ type: 'transfer', what: 'eject', from, to: by });
  }

  onTick(dt: number) {
    const s = this.ctx.state;
    this.elapsed += dt;
    s.timeLeft = Math.max(0, cfg.roundSeconds - this.elapsed);
    const now = this.ctx.now();
    if (s.holderId) {
      const car = this.ctx.cars.get(s.holderId);
      if (car) { s.objX = car.pos[0]; s.objZ = car.pos[2]; }
      if (car && s.dropOn && dist(car.pos, s.dropX, s.dropZ) <= cfg.dropRadius) {
        const by = s.holderId;
        const bonus = Math.round(cfg.speedBonusMax * Math.max(0, 1 - (now - this.pickedAt) / cfg.speedBonusSeconds));
        const amount = cfg.fare + bonus;
        s.players.get(by)!.role = '';
        s.players.get(by)!.score += cfg.fareScore;
        this.earned.set(by, (this.earned.get(by) ?? 0) + amount);
        this.ctx.emit({ type: 'fare', by, amount });
        this.spawnPassenger();
      }
      return;
    }
    if (now < this.pickupAt) return;
    let best: string | null = null, bestD = cfg.pickupRadius;
    for (const [id, p] of s.players) {
      const c = this.ctx.cars.get(id);
      if (!p.alive || !p.connected || !c) continue;
      const d = dist(c.pos, s.objX, s.objZ);
      if (d <= bestD) { best = id; bestD = d; }
    }
    if (best) this.load(best);
  }

  onEvent(e: ModeEvent) {
    const s = this.ctx.state;
    if (e.type === 'wreck') {
      countWreck(s, e);
      if (e.victim === s.holderId) this.eject(e.attacker && e.attacker !== e.victim ? e.attacker : null);
      return;
    }
    // A hit on the cab above the threshold, from whoever, throws the passenger off.
    if (!s.holderId || (e.a !== s.holderId && e.b !== s.holderId) || e.impulse < cfg.passengerEjectImpulse) return;
    this.eject(e.a === s.holderId ? e.b : e.a);
  }

  onPlayerJoin() { /* joins alive */ }
  onPlayerLeave(id: string) { if (id === this.ctx.state.holderId) this.eject(null); }
  isRoundOver() { return this.ctx.state.timeLeft <= 0; }
  getResults() { return { winner: topScorer(this.ctx.state), text: 'Most fares wins' }; }
}
