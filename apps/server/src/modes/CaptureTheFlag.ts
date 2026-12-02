import { modesConfig, maps } from '@smashhole/shared';
import { hitter, topScorer, type GameMode, type ModeContext, type ModeEvent } from './GameMode.ts';

const cfg = modesConfig.ctf;

/** Keep-away: hold the flag for points; ram the carrier to steal it. Score = whole seconds held. */
export class CaptureTheFlag implements GameMode {
  readonly id = 'ctf' as const;
  readonly respawns = true;
  private readonly ctx: ModeContext;
  private elapsed = 0;
  private immuneUntil = 0;
  private pickupAt = 0;
  private readonly held = new Map<string, number>();
  constructor(ctx: ModeContext) { this.ctx = ctx; }

  onStart() {
    const s = this.ctx.state;
    const c = maps[s.mapId]?.center ?? [0, 0, 0];
    Object.assign(s, { timeLeft: cfg.roundSeconds, holderId: '', objOnGround: true, objX: c[0], objZ: c[2], immune: 0 });
    this.pickupAt = this.ctx.now();
  }

  private give(to: string, what: 'flagGrab' | 'flagSteal') {
    const s = this.ctx.state;
    const from = s.holderId || null;
    if (from) s.players.get(from)!.role = '';
    s.holderId = to;
    s.objOnGround = false;
    s.players.get(to)!.role = 'carrier';
    this.immuneUntil = this.ctx.now() + modesConfig.claimImmunitySeconds;
    this.ctx.emit({ type: 'transfer', what, from, to });
  }

  private drop() {
    const s = this.ctx.state;
    const from = s.holderId;
    if (!from) return;
    const at = this.ctx.cars.get(from)?.pos;
    const p = s.players.get(from);
    if (p) p.role = '';
    // Dropped off the map? Put it back in the middle.
    const c = maps[s.mapId]?.center ?? [0, 0, 0];
    const ok = at && at[1] > (maps[s.mapId]?.killY ?? -20) + 2;
    Object.assign(s, { holderId: '', objOnGround: true, objX: ok ? at[0] : c[0], objZ: ok ? at[2] : c[2] });
    this.pickupAt = this.ctx.now() + cfg.dropLockSeconds;
    this.ctx.emit({ type: 'transfer', what: 'flagDrop', from, to: null });
  }

  onTick(dt: number) {
    const s = this.ctx.state;
    this.elapsed += dt;
    s.timeLeft = Math.max(0, cfg.roundSeconds - this.elapsed);
    s.immune = Math.max(0, this.immuneUntil - this.ctx.now());
    if (s.holderId) {
      const t = (this.held.get(s.holderId) ?? 0) + dt;
      this.held.set(s.holderId, t);
      s.players.get(s.holderId)!.score = Math.floor(t);
      const at = this.ctx.cars.get(s.holderId)?.pos;
      if (at) { s.objX = at[0]; s.objZ = at[2]; }
      return;
    }
    if (this.ctx.now() < this.pickupAt) return;
    // Drive through it to grab it: nearest living car inside the pickup radius.
    let best: string | null = null, bestD = cfg.pickupRadius;
    for (const [id, p] of s.players) {
      const c = this.ctx.cars.get(id);
      if (!p.alive || !p.connected || !c) continue;
      const d = Math.hypot(c.pos[0] - s.objX, c.pos[2] - s.objZ);
      if (d <= bestD) { best = id; bestD = d; }
    }
    if (best) this.give(best, 'flagGrab');
  }

  onEvent(e: ModeEvent) {
    const s = this.ctx.state;
    if (e.type === 'wreck') {
      const p = s.players.get(e.victim);
      if (p) p.deaths++;
      const a = e.attacker ? s.players.get(e.attacker) : undefined;
      if (a) a.wrecks++;
      if (e.victim !== s.holderId) return;
      if (e.attacker && a?.alive && e.attacker !== e.victim) this.give(e.attacker, 'flagSteal');
      else this.drop();
      return;
    }
    // Steal: only the car that drove into the carrier, above the threshold, outside immunity.
    if (!s.holderId || (e.a !== s.holderId && e.b !== s.holderId)) return;
    if (e.impulse < cfg.flagStealImpulse || this.ctx.now() < this.immuneUntil) return;
    const thief = e.a === s.holderId ? e.b : e.a;
    if (!s.players.get(thief)?.alive || hitter(this.ctx, e.a, e.b) !== thief) return;
    this.give(thief, 'flagSteal');
  }

  onPlayerJoin() { /* joins alive */ }
  onPlayerLeave(id: string) { if (id === this.ctx.state.holderId) this.drop(); }
  isRoundOver() { return this.ctx.state.timeLeft <= 0; }
  getResults() { return { winner: topScorer(this.ctx.state) }; }
}
