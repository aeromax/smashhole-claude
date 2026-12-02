import { modesConfig } from '@smashhole/shared';
import type { GameMode, ModeContext, ModeEvent } from './GameMode.ts';

const cfg = modesConfig.derby;

/** Last car running wins. One life; the fire wall closes in after 3 min; +1 per credited wreck, +3 for the win. */
export class ClassicDerby implements GameMode {
  readonly id = 'derby' as const;
  readonly respawns = false;
  private readonly ctx: ModeContext;
  private elapsed = 0;
  private starters = 0;
  constructor(ctx: ModeContext) { this.ctx = ctx; }

  private alive() { return [...this.ctx.state.players.entries()].filter(([, p]) => p.alive && p.connected); }

  onStart() {
    const s = this.ctx.state;
    this.elapsed = 0;
    s.timeLeft = cfg.roundSeconds;
    s.arenaScale = 1;
    this.starters = 0;
    for (const p of s.players.values()) {
      p.alive = p.connected;
      p.health = 1;
      if (p.connected) this.starters++;
    }
  }

  onTick(dt: number) {
    const s = this.ctx.state;
    this.elapsed += dt;
    s.timeLeft = Math.max(0, cfg.roundSeconds - this.elapsed);
    const k = (this.elapsed - cfg.shrinkAfterSeconds) / (cfg.roundSeconds - cfg.shrinkAfterSeconds);
    s.arenaScale = k <= 0 ? 1 : 1 - (1 - cfg.shrinkToScale) * Math.min(1, k);
  }

  onEvent(e: ModeEvent) {
    if (e.type !== 'wreck') return;
    const s = this.ctx.state;
    const victim = s.players.get(e.victim);
    if (!victim?.alive) return;
    victim.alive = false;
    victim.deaths++;
    // Credit the last attacker within the window.
    const hit = this.ctx.lastHit.get(e.victim);
    const credited = e.attacker ?? (hit && this.ctx.now() - hit.at <= cfg.creditWindowSeconds ? hit.attacker : null);
    const a = credited && credited !== e.victim ? s.players.get(credited) : undefined;
    if (a) { a.score += cfg.wreckPoints; a.wrecks++; }
  }

  onPlayerJoin(id: string) { const p = this.ctx.state.players.get(id); if (p) p.alive = false; } // spectate until next round
  onPlayerLeave() { /* treated as out via connected=false */ }

  isRoundOver() {
    const alive = this.alive().length;
    return this.ctx.state.timeLeft <= 0 || (this.starters >= 2 ? alive <= 1 : alive === 0);
  }

  getResults() {
    const alive = this.alive();
    // Time out: highest remaining health wins.
    const winner = alive.length ? alive.reduce((a, b) => (b[1].health > a[1].health ? b : a))[0] : null;
    const p = winner ? this.ctx.state.players.get(winner) : undefined;
    if (p) p.score += cfg.winPoints;
    return { winner };
  }
}
