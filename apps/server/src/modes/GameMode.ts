import type { GameEvent, ModeId } from '@smashhole/shared';
import type { MatchState } from '../rooms/state.ts';

export interface ModeEvent { type: 'wreck'; victim: string; attacker: string | null; cause: string }

/** Every mode is a server-side class with this shape (SPEC "Game modes"). */
export interface GameMode {
  readonly id: ModeId;
  /** Does a wrecked car come back this round? */
  readonly respawns: boolean;
  onStart(): void;
  onTick(dt: number): void;
  onEvent(e: ModeEvent): void;
  onPlayerJoin(id: string): void;
  onPlayerLeave(id: string): void;
  isRoundOver(): boolean;
  getResults(): { winner: string | null };
}

export interface ModeContext {
  state: MatchState;
  emit(e: GameEvent): void;
  /** Seconds since the room started; used for credit windows. */
  now(): number;
  /** Last player to hit each victim, with the time. */
  lastHit: Map<string, { attacker: string; at: number }>;
}
