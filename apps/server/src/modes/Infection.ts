import { modesConfig } from '@smashhole/shared';
import { alive, pick, type GameMode, type ModeContext, type ModeEvent } from './GameMode.ts';

const cfg = modesConfig.infection;

/** One infected car spreads it by wrecking or hard contact. Survivors win if anyone is clean when time runs out. */
export class Infection implements GameMode {
  readonly id = 'infection' as const;
  readonly respawns = true; // wrecked survivors come back infected; the infected respawn forever
  private readonly ctx: ModeContext;
  private elapsed = 0;
  private lastSurvivor: string | null = null;
  constructor(ctx: ModeContext) { this.ctx = ctx; }

  private survivors() { return alive(this.ctx.state).filter(([, p]) => p.role !== 'infected'); }

  private infect(victim: string, by: string | null) {
    const s = this.ctx.state;
    const p = s.players.get(victim);
    if (!p || p.role === 'infected') return;
    p.role = 'infected';
    const a = by ? s.players.get(by) : undefined;
    if (a && by !== victim) a.score += cfg.infectPoints;
    this.ctx.emit({ type: 'transfer', what: 'infect', from: by, to: victim });
    const left = this.survivors();
    if (left.length === 1) this.lastSurvivor = left[0]![0];
  }

  onStart() {
    const s = this.ctx.state;
    s.timeLeft = cfg.roundSeconds;
    this.elapsed = 0;
    this.lastSurvivor = null;
    const first = pick(alive(s).map(([id]) => id), this.ctx.random);
    if (first) this.infect(first, null);
  }

  onTick(dt: number) {
    this.elapsed += dt;
    this.ctx.state.timeLeft = Math.max(0, cfg.roundSeconds - this.elapsed);
  }

  onEvent(e: ModeEvent) {
    const s = this.ctx.state;
    if (e.type === 'wreck') {
      const v = s.players.get(e.victim);
      if (v) v.deaths++;
      const a = e.attacker && e.attacker !== e.victim ? s.players.get(e.attacker) : undefined;
      if (a) a.wrecks++;
      // A wrecked survivor comes back infected, credited to an infected attacker.
      this.infect(e.victim, a?.role === 'infected' ? e.attacker : null);
      return;
    }
    if (e.impulse < cfg.infectImpulse) return;
    const pa = s.players.get(e.a), pb = s.players.get(e.b);
    if (!pa?.alive || !pb?.alive || (pa.role === 'infected') === (pb.role === 'infected')) return;
    if (pa.role === 'infected') this.infect(e.b, e.a); else this.infect(e.a, e.b);
  }

  onPlayerJoin(id: string) { const p = this.ctx.state.players.get(id); if (p) p.role = 'infected'; } // late = zombie
  onPlayerLeave() { /* survivors() ignores disconnected players */ }
  isRoundOver() {
    return this.ctx.state.timeLeft <= 0 || this.survivors().length === 0;
  }
  getResults() {
    const s = this.ctx.state;
    const left = this.survivors();
    const last = this.lastSurvivor ? s.players.get(this.lastSurvivor) : undefined;
    if (left.length) {
      for (const [, p] of left) p.score += cfg.survivePoints;
      const best = left.reduce((x, y) => (y[1].score > x[1].score ? y : x));
      return { winner: best[0], text: left.length === 1 ? `${best[1].nickname} survived the outbreak alone` : `Survivors win (${left.length} clean)` };
    }
    if (last) last.score += cfg.lastSurvivorPoints;
    const infected = [...s.players.entries()].filter(([, p]) => p.connected).sort((x, y) => y[1].score - x[1].score);
    return { winner: infected[0]?.[0] ?? null, text: `Infected win${last ? ` · last survivor: ${last.nickname}` : ''}` };
  }
}
