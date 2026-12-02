import { modesConfig } from '@smashhole/shared';
import { alive, pick, type GameMode, type ModeContext, type ModeEvent } from './GameMode.ts';

const cfg = modesConfig['hot-potato'];

/** One bomb on a hidden fuse. Touch someone hard enough to pass it; whoever holds it at zero is out. Last car alive wins. */
export class HotPotato implements GameMode {
  readonly id = 'hot-potato' as const;
  readonly respawns = false;
  private readonly ctx: ModeContext;
  private fuse = 0;
  private nextBombIn = 0;
  private immuneUntil = 0;
  private starters = 0;
  constructor(ctx: ModeContext) { this.ctx = ctx; }

  onStart() {
    const s = this.ctx.state;
    Object.assign(s, { timeLeft: 0, holderId: '', fuse: -1, immune: 0 });
    this.starters = alive(s).length;
    this.nextBombIn = 0;
  }

  private arm() {
    const s = this.ctx.state;
    const to = pick(alive(s).map(([id]) => id), this.ctx.random);
    if (!to) return;
    this.fuse = cfg.fuseMinSeconds + this.ctx.random() * (cfg.fuseMaxSeconds - cfg.fuseMinSeconds);
    this.pass(null, to);
  }

  private pass(from: string | null, to: string) {
    const s = this.ctx.state;
    if (from) s.players.get(from)!.role = '';
    s.holderId = to;
    s.players.get(to)!.role = 'bomb';
    this.immuneUntil = this.ctx.now() + modesConfig.claimImmunitySeconds;
    this.ctx.emit({ type: 'transfer', what: 'bombPass', from, to });
  }

  onTick(dt: number) {
    const s = this.ctx.state;
    s.immune = Math.max(0, this.immuneUntil - this.ctx.now());
    if (!s.holderId) {
      s.fuse = -1;
      this.nextBombIn -= dt;
      if (this.nextBombIn <= 0 && alive(s).length >= 2) this.arm();
      return;
    }
    this.fuse -= dt;
    s.fuse = this.fuse <= cfg.fuseVisibleSeconds ? Math.max(0, this.fuse) : -1;
    if (this.fuse <= 0) this.ctx.wreck(s.holderId, 'bomb'); // comes back through onEvent
  }

  onEvent(e: ModeEvent) {
    const s = this.ctx.state;
    if (e.type === 'wreck') {
      const p = s.players.get(e.victim);
      if (!p) return;
      p.alive = false;
      p.deaths++;
      if (e.victim !== s.holderId) return;
      // The bomb went off (or its holder wrecked some other way): everyone left standing survived a blast.
      p.role = '';
      s.holderId = '';
      for (const [, q] of alive(s)) q.score += cfg.surviveBlastPoints;
      this.nextBombIn = cfg.nextBombSeconds;
      return;
    }
    // Any hard contact with the holder passes the bomb to the other car.
    if (!s.holderId || (e.a !== s.holderId && e.b !== s.holderId)) return;
    if (e.impulse < cfg.bombPassImpulse || this.ctx.now() < this.immuneUntil) return;
    const to = e.a === s.holderId ? e.b : e.a;
    if (s.players.get(to)?.alive) this.pass(s.holderId, to);
  }

  onPlayerJoin(id: string) { const p = this.ctx.state.players.get(id); if (p) p.alive = false; }
  onPlayerLeave(id: string) {
    const s = this.ctx.state;
    if (id === s.holderId) { s.holderId = ''; this.nextBombIn = cfg.nextBombSeconds; }
  }
  isRoundOver() { const n = alive(this.ctx.state).length; return this.starters >= 2 ? n <= 1 : n === 0; }
  getResults() {
    const [w] = alive(this.ctx.state);
    if (w) w[1].score += cfg.winPoints;
    return { winner: w?.[0] ?? null };
  }
}
