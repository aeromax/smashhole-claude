import type { GameEvent, ModeId, Vec3, WreckedMsg } from '@smashhole/shared';
import type { MatchState } from '../rooms/state.ts';

export type ModeEvent =
  | { type: 'wreck'; victim: string; attacker: string | null; cause: WreckedMsg['cause'] }
  /** Two cars hit hard enough to matter (from a hitClaim or an impact naming its attacker). Order is who reported it, not who hit whom. */
  | { type: 'contact'; a: string; b: string; impulse: number };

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
  getResults(): { winner: string | null; text?: string };
  /** Wreck the World: `by` destroyed a prop worth `value` dollars. */
  onProp?(by: string, value: number): void;
  /** Insurance Fraud: `victim` took a hit from `attacker` (victim's own impact report). */
  onDamage?(victim: string, attacker: string, impulse: number): void;
}

export interface CarTrack { pos: Vec3; vel: Vec3; at: number }

export interface ModeContext {
  state: MatchState;
  emit(e: GameEvent): void;
  /** Seconds since the room started; used for credit windows. */
  now(): number;
  /** Last player to hit each victim, with the time. */
  lastHit: Map<string, { attacker: string; at: number; impulse?: number }>;
  /** Latest position/velocity from each car's snapshots. */
  cars: Map<string, CarTrack>;
  /** Server-decided wreck (Hot Potato detonation): same path as a client's wreck report. */
  wreck(id: string, cause: WreckedMsg['cause']): void;
  /** Give a player a fresh car at a spawn point. */
  respawn(id: string): void;
  random(): number;
}

/** Wreck bookkeeping shared by the free-for-all modes. */
export function countWreck(s: MatchState, e: { victim: string; attacker: string | null }) {
  const p = s.players.get(e.victim);
  if (p) p.deaths++;
  const a = e.attacker && e.attacker !== e.victim ? s.players.get(e.attacker) : undefined;
  if (a) a.wrecks++;
  return a;
}

/** Players still in the round. */
export const alive = (s: MatchState) => [...s.players.entries()].filter(([, p]) => p.alive && p.connected);

export function pick<T>(list: T[], random: () => number): T | undefined {
  return list[Math.floor(random() * list.length)];
}

/** Of two cars in contact, the one that was driving into the other harder (closing speed along the line between them). */
export function hitter(ctx: ModeContext, a: string, b: string): string {
  const ca = ctx.cars.get(a), cb = ctx.cars.get(b);
  if (!ca || !cb) return a;
  const d = [cb.pos[0] - ca.pos[0], cb.pos[2] - ca.pos[2]];
  const len = Math.hypot(d[0]!, d[1]!) || 1;
  const into = (v: Vec3, s: number) => s * (v[0] * d[0]! + v[2] * d[1]!) / len;
  return into(ca.vel, 1) >= into(cb.vel, -1) ? a : b;
}

/** Highest score wins; a tie (or nobody) is no winner. */
export function topScorer(s: MatchState): string | null {
  const ranked = [...s.players.entries()].filter(([, p]) => p.connected).sort((x, y) => y[1].score - x[1].score);
  if (!ranked.length || (ranked[1] && ranked[1][1].score === ranked[0]![1].score)) return null;
  return ranked[0]![0];
}
