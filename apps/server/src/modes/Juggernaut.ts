import { modesConfig } from '@smashhole/shared';
import { alive, pick, topScorer, type GameMode, type ModeContext, type ModeEvent } from './GameMode.ts';

const cfg = modesConfig.juggernaut;

/** One heavy, tough Juggernaut against everyone. It scores per wreck; whoever kills it takes over and scores big. */
export class Juggernaut implements GameMode {
  readonly id = 'juggernaut' as const;
  readonly respawns = true;
  private readonly ctx: ModeContext;
  private elapsed = 0;
  constructor(ctx: ModeContext) { this.ctx = ctx; }

  private get jugg() { return [...this.ctx.state.players.entries()].find(([, p]) => p.role === 'jugg')?.[0] ?? null; }

  private crown(to: string | null, from: string | null) {
    const s = this.ctx.state;
    if (from) s.players.get(from)!.role = '';
    if (!to) return;
    s.players.get(to)!.role = 'jugg';
    this.ctx.respawn(to); // a fresh truck
    this.ctx.emit({ type: 'transfer', what: 'jugg', from, to });
  }

  onStart() {
    const s = this.ctx.state;
    s.timeLeft = cfg.roundSeconds;
    this.elapsed = 0;
    this.crown(pick(alive(s).map(([id]) => id), this.ctx.random) ?? null, null);
  }

  onTick(dt: number) {
    const s = this.ctx.state;
    this.elapsed += dt;
    s.timeLeft = Math.max(0, cfg.roundSeconds - this.elapsed);
    if (!this.jugg && alive(s).length) this.crown(pick(alive(s).map(([id]) => id), this.ctx.random) ?? null, null);
  }

  onEvent(e: ModeEvent) {
    if (e.type !== 'wreck') return;
    const s = this.ctx.state;
    const victim = s.players.get(e.victim);
    if (victim) victim.deaths++;
    const attacker = e.attacker && e.attacker !== e.victim ? s.players.get(e.attacker) : undefined;
    if (attacker) attacker.wrecks++;
    const jugg = this.jugg;
    if (e.victim === jugg) {
      if (attacker) { attacker.score += cfg.killPoints; this.crown(e.attacker, jugg); return; }
      // Killed itself: crown someone else at random.
      const others = alive(s).map(([id]) => id).filter((id) => id !== jugg);
      this.crown(pick(others, this.ctx.random) ?? null, jugg);
    } else if (attacker && e.attacker === jugg) attacker.score += cfg.wreckPoints;
  }

  onPlayerJoin() { /* joins alive */ }
  onPlayerLeave() { /* onTick crowns a new one if the Juggernaut left */ }
  isRoundOver() { return this.ctx.state.timeLeft <= 0; }
  getResults() { return { winner: topScorer(this.ctx.state) }; }
}
