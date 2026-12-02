import { modesConfig, maps } from '@smashhole/shared';
import { alive, type GameMode, type ModeContext, type ModeEvent } from './GameMode.ts';

const cfg = modesConfig.sumo;

/** Push everyone off The Plate. The outer ring crumbles every 30 s. Last car on wins the round. */
export class Sumo implements GameMode {
  readonly id = 'sumo' as const;
  readonly respawns = false;
  private readonly ctx: ModeContext;
  private elapsed = 0;
  private starters = 0;
  constructor(ctx: ModeContext) { this.ctx = ctx; }

  onStart() {
    const s = this.ctx.state;
    Object.assign(s, { timeLeft: cfg.roundSeconds, ringsLeft: maps[s.mapId]?.plate?.rings ?? 0, objTimer: cfg.crumbleSeconds });
    this.elapsed = 0;
    this.starters = alive(s).length;
  }

  onTick(dt: number) {
    const s = this.ctx.state;
    this.elapsed += dt;
    s.timeLeft = Math.max(0, cfg.roundSeconds - this.elapsed);
    if (s.ringsLeft === 0) return;
    s.objTimer -= dt;
    if (s.objTimer > 0) return;
    s.ringsLeft--;
    s.objTimer = cfg.crumbleSeconds;
    this.ctx.emit({ type: 'crumble', ringsLeft: s.ringsLeft });
  }

  onEvent(e: ModeEvent) {
    if (e.type !== 'wreck') return;
    const p = this.ctx.state.players.get(e.victim);
    if (!p) return;
    p.alive = false;
    p.deaths++;
    const a = e.attacker ? this.ctx.state.players.get(e.attacker) : undefined;
    if (a && e.attacker !== e.victim) a.wrecks++;
  }

  onPlayerJoin(id: string) { const p = this.ctx.state.players.get(id); if (p) p.alive = false; }
  onPlayerLeave() { /* counted out via connected=false */ }
  isRoundOver() {
    const n = alive(this.ctx.state).length;
    return this.ctx.state.timeLeft <= 0 || (this.starters >= 2 ? n <= 1 : n === 0);
  }
  getResults() {
    const left = alive(this.ctx.state);
    // Time out with several still on: nobody wins the round.
    const w = left.length === 1 ? left[0]! : undefined;
    if (w) w[1].score += cfg.winPoints;
    return { winner: w?.[0] ?? null };
  }
}
