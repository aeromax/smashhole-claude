import type { GameMode, ModeContext, ModeEvent } from './GameMode.ts';

/** No objective, no timer, infinite respawns. The default lobby state. */
export class FreeRoam implements GameMode {
  readonly id = 'free-roam' as const;
  readonly respawns = true;
  private readonly ctx: ModeContext;
  constructor(ctx: ModeContext) { this.ctx = ctx; }
  onStart() { this.ctx.state.timeLeft = 0; this.ctx.state.arenaScale = 1; }
  onTick() { /* nothing to referee */ }
  onEvent(e: ModeEvent) {
    if (e.type !== 'wreck') return;
    const p = this.ctx.state.players.get(e.victim);
    if (p) p.deaths++;
    const a = e.attacker && this.ctx.state.players.get(e.attacker);
    if (a) a.wrecks++;
  }
  onPlayerJoin() { /* joins alive */ }
  onPlayerLeave() { /* nothing */ }
  isRoundOver() { return false; }
  getResults() { return { winner: null }; }
}
