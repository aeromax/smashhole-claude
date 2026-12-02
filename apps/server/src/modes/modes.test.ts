import { describe, expect, it } from 'vitest';
import { modesConfig } from '@smashhole/shared';
import { MatchState, Player } from '../rooms/state.ts';
import { ClassicDerby } from './ClassicDerby.ts';
import type { ModeContext } from './GameMode.ts';

function ctx(n: number) {
  const state = new MatchState();
  for (let i = 0; i < n; i++) state.players.set(`p${i}`, new Player({ nickname: `p${i}`, color: '#000000', slot: i, connected: true, alive: true, life: 0, health: 1, score: 0, wrecks: 0, deaths: 0, ready: false }));
  let t = 0;
  const c: ModeContext = { state, emit: () => {}, now: () => t, lastHit: new Map() };
  return { c, state, advance: (s: number) => { t += s; } };
}

describe('ClassicDerby', () => {
  it('ends when one car is left and pays the winner', () => {
    const { c, state } = ctx(3);
    const d = new ClassicDerby(c);
    d.onStart();
    d.onEvent({ type: 'wreck', victim: 'p0', attacker: 'p1', cause: 'crash' });
    expect(d.isRoundOver()).toBe(false);
    d.onEvent({ type: 'wreck', victim: 'p2', attacker: null, cause: 'fire' });
    expect(d.isRoundOver()).toBe(true);
    expect(d.getResults().winner).toBe('p1');
    expect(state.players.get('p1')!.score).toBe(modesConfig.derby.wreckPoints + modesConfig.derby.winPoints);
    expect(state.players.get('p2')!.score).toBe(0);
  });

  it('on timeout the healthiest survivor wins, and the fire wall shrinks after 3 minutes', () => {
    const { c, state } = ctx(2);
    const d = new ClassicDerby(c);
    d.onStart();
    state.players.get('p0')!.health = 0.4;
    state.players.get('p1')!.health = 0.7;
    d.onTick(modesConfig.derby.shrinkAfterSeconds - 1);
    expect(state.arenaScale).toBe(1);
    d.onTick(30);
    expect(state.arenaScale).toBeLessThan(1);
    d.onTick(modesConfig.derby.roundSeconds);
    expect(state.arenaScale).toBeCloseTo(modesConfig.derby.shrinkToScale);
    expect(d.isRoundOver()).toBe(true);
    expect(d.getResults().winner).toBe('p1');
  });

  it('ignores a second wreck report for the same car', () => {
    const { c, state } = ctx(3);
    const d = new ClassicDerby(c);
    d.onStart();
    d.onEvent({ type: 'wreck', victim: 'p0', attacker: 'p1', cause: 'crash' });
    d.onEvent({ type: 'wreck', victim: 'p0', attacker: 'p1', cause: 'crash' });
    expect(state.players.get('p1')!.score).toBe(modesConfig.derby.wreckPoints);
  });
});
