import { damageConfig, modesConfig } from '@smashhole/shared';
import { countWreck, hitter, topScorer, type GameMode, type ModeContext, type ModeEvent } from './GameMode.ts';

const cfg = modesConfig['insurance-fraud'];

/**
 * Get hit, not hit. Each hit from another player pays the victim its damage in dollars times the attacker's speed bonus;
 * a hit you drove into (you were the faster car toward the impact) pays 25%. Walls and props pay nothing.
 */
export class InsuranceFraud implements GameMode {
  readonly id = 'insurance-fraud' as const;
  readonly respawns = true;
  private readonly ctx: ModeContext;
  private elapsed = 0;
  constructor(ctx: ModeContext) { this.ctx = ctx; }

  onStart() { this.ctx.state.timeLeft = cfg.roundSeconds; }
  onTick(dt: number) { this.elapsed += dt; this.ctx.state.timeLeft = Math.max(0, cfg.roundSeconds - this.elapsed); }

  onDamage(victim: string, attacker: string, impulse: number) {
    const p = this.ctx.state.players.get(victim);
    if (!p || victim === attacker || !this.ctx.state.players.has(attacker)) return;
    const v = this.ctx.cars.get(attacker)?.vel ?? [0, 0, 0];
    const bonus = Math.max(1, Math.hypot(v[0], v[2]) / cfg.speedBonusPerMs);
    const fault = hitter(this.ctx, victim, attacker) === victim ? cfg.ownFaultScale : 1;
    // The room has already checked both cars were close and capped the impulse at what their closing speed allows.
    const amount = Math.round(Math.max(0, impulse - damageConfig.minImpulse) * cfg.dollarsPerImpulse * bonus * fault);
    if (amount <= 0) return;
    p.score += amount;
    this.ctx.emit({ type: 'claim', victim, attacker, amount });
  }

  onEvent(e: ModeEvent) { if (e.type === 'wreck') countWreck(this.ctx.state, e); }
  onPlayerJoin() { /* joins alive */ }
  onPlayerLeave() { /* nothing */ }
  isRoundOver() { return this.ctx.state.timeLeft <= 0; }
  getResults() { return { winner: topScorer(this.ctx.state) }; }
}
