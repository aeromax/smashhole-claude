import { modesConfig } from '@smashhole/shared';
import { countWreck, topScorer, type GameMode, type ModeContext, type ModeEvent } from './GameMode.ts';

const cfg = modesConfig['wreck-the-world'];

/** Cause the most property damage in 5 minutes. Destruction within 2 s of your last one stacks a combo multiplier. */
export class WreckTheWorld implements GameMode {
  readonly id = 'wreck-the-world' as const;
  readonly respawns = true;
  private readonly ctx: ModeContext;
  private elapsed = 0;
  private readonly combo = new Map<string, { mult: number; at: number }>();
  constructor(ctx: ModeContext) { this.ctx = ctx; }

  onStart() { this.ctx.state.timeLeft = cfg.roundSeconds; }
  onTick(dt: number) { this.elapsed += dt; this.ctx.state.timeLeft = Math.max(0, cfg.roundSeconds - this.elapsed); }

  private pay(by: string, value: number) {
    const p = this.ctx.state.players.get(by);
    if (!p || value <= 0) return;
    const now = this.ctx.now(), c = this.combo.get(by);
    const mult = c && now - c.at <= cfg.comboWindowSeconds ? Math.min(cfg.comboMax, c.mult + cfg.comboStep) : 1;
    this.combo.set(by, { mult, at: now });
    const amount = Math.round(value * mult);
    p.score += amount;
    this.ctx.emit({ type: 'bill', by, amount, mult });
  }

  onProp(by: string, value: number) { this.pay(by, value); }
  onEvent(e: ModeEvent) {
    if (e.type !== 'wreck') return;
    if (countWreck(this.ctx.state, e)) this.pay(e.attacker!, cfg.carWreckValue);
  }
  onPlayerJoin() { /* joins alive */ }
  onPlayerLeave() { /* nothing */ }
  isRoundOver() { return this.ctx.state.timeLeft <= 0; }
  getResults() { return { winner: topScorer(this.ctx.state) }; }
}
