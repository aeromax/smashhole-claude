// Part health bookkeeping. Pure data in, events out; the client turns events into visuals.

export type PartType =
  | 'body' | 'hood' | 'trunk' | 'door' | 'bumper' | 'fender' | 'spoiler' | 'glass' | 'wheel' | 'light' | 'engine';

export const DETACHABLE: ReadonlySet<PartType> = new Set(['hood', 'trunk', 'door', 'bumper', 'fender', 'spoiler']);

export interface PartState { id: string; type: PartType; health: number; maxHealth: number; gone: boolean }

export type DamageEvent =
  | { kind: 'detach'; part: string }
  | { kind: 'shatter'; part: string }
  | { kind: 'crack'; part: string }
  | { kind: 'wheelLost'; part: string }
  | { kind: 'lightBroken'; part: string }
  | { kind: 'engineDead' };

export interface EngineThresholds { powerLossBelow: number; smokeBelow: number; blackSmokeBelow: number; fireBelow: number }

/** Subtract damage from a part and report what broke. Already-gone parts take no more damage. */
export function damagePart(part: PartState, amount: number): DamageEvent[] {
  if (part.gone || amount <= 0) return [];
  const before = part.health;
  part.health = Math.max(0, before - amount);
  const frac = part.health / part.maxHealth;
  const events: DamageEvent[] = [];
  if (part.type === 'glass' && before / part.maxHealth > 0.5 && frac <= 0.5 && part.health > 0) events.push({ kind: 'crack', part: part.id });
  if (part.health > 0) return events;
  if (DETACHABLE.has(part.type)) { part.gone = true; events.push({ kind: 'detach', part: part.id }); }
  else if (part.type === 'glass') { part.gone = true; events.push({ kind: 'shatter', part: part.id }); }
  else if (part.type === 'wheel') { part.gone = true; events.push({ kind: 'wheelLost', part: part.id }); }
  else if (part.type === 'light') { part.gone = true; events.push({ kind: 'lightBroken', part: part.id }); }
  else if (part.type === 'engine') { part.gone = true; events.push({ kind: 'engineDead' }); }
  return events;
}

/** Engine power multiplier: full above the threshold, linear down to 0 below it. */
export function enginePower(health: number, max: number, t: EngineThresholds): number {
  const pct = (100 * health) / max;
  return pct >= t.powerLossBelow ? 1 : Math.max(0, pct / t.powerLossBelow);
}

export type EngineVisual = 'ok' | 'smoke' | 'blackSmoke' | 'fire';
export function engineVisual(health: number, max: number, t: EngineThresholds): EngineVisual {
  const pct = (100 * health) / max;
  if (pct < t.fireBelow) return 'fire';
  if (pct < t.blackSmokeBelow) return 'blackSmoke';
  if (pct < t.smokeBelow) return 'smoke';
  return 'ok';
}

/** Total wreck when average body health falls below the threshold (engine death is handled by its fuse). */
export function bodyWrecked(parts: readonly PartState[], minAverage: number): boolean {
  const body = parts.filter((p) => p.type === 'body');
  if (!body.length) return false;
  const avg = body.reduce((s, p) => s + p.health / p.maxHealth, 0) / body.length;
  return avg < minAverage;
}
