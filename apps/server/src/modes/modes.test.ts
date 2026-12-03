import { describe, expect, it } from 'vitest';
import { modesConfig } from '@smashhole/shared';
import { MatchState, Player } from '../rooms/state.ts';
import { ClassicDerby } from './ClassicDerby.ts';
import type { GameEvent } from '@smashhole/shared';
import type { GameMode, ModeContext } from './GameMode.ts';
import { CaptureTheFlag } from './CaptureTheFlag.ts';
import { HotPotato } from './HotPotato.ts';
import { Sumo } from './Sumo.ts';
import { Juggernaut } from './Juggernaut.ts';
import { Infection } from './Infection.ts';
import { WreckTheWorld } from './WreckTheWorld.ts';
import { InsuranceFraud } from './InsuranceFraud.ts';
import { TaxiFromHell } from './TaxiFromHell.ts';
import { damageConfig } from '@smashhole/shared';

function ctx(n: number, rolls: number[] = []) {
  const state = new MatchState();
  for (let i = 0; i < n; i++) state.players.set(`p${i}`, new Player({ nickname: `p${i}`, color: '#000000', car: 'sedan', slot: i, connected: true, alive: true, life: 0, health: 1, score: 0, wrecks: 0, deaths: 0, ready: false, role: '', keep: 1, swaps: 0, bot: '' }));
  let t = 0;
  const events: GameEvent[] = [];
  let mode: GameMode | undefined;
  const c: ModeContext = {
    state, emit: (e) => events.push(e), now: () => t, lastHit: new Map(), cars: new Map(),
    // Mirrors MatchRoom: one wreck per life, then the mode hears about it.
    wreck: (id, cause) => { const p = state.players.get(id); if (!p?.alive) return; mode!.onEvent({ type: 'wreck', victim: id, attacker: null, cause }); p.alive = false; },
    respawn: (id) => { const p = state.players.get(id)!; p.life++; p.alive = true; },
    random: () => rolls.shift() ?? 0,
  };
  const wreck = (victim: string, attacker: string | null) => {
    const p = state.players.get(victim)!;
    mode!.onEvent({ type: 'wreck', victim, attacker, cause: 'crash' });
    p.alive = false;
    if (mode!.respawns) c.respawn(victim);
  };
  const car = (id: string, pos: [number, number, number], vel: [number, number, number] = [0, 0, 0]) => c.cars.set(id, { pos, vel, at: t });
  return { c, state, events, wreck, car, use: (m: GameMode) => { mode = m; m.onStart(); return m; }, advance: (s: number) => { t += s; mode?.onTick(s); } };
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

const roles = (st: MatchState) => [...st.players.entries()].filter(([, p]) => p.role).map(([id, p]) => `${id}:${p.role}`);

describe('Capture the Flag (4 players)', () => {
  it('grab, steal, immunity, drop and a full round: most seconds held wins', () => {
    const { c, state, use, advance, car, wreck, events } = ctx(4);
    state.mapId = 'the-pit';
    const m = use(new CaptureTheFlag(c));
    car('p0', [0, 1, 0]); car('p1', [20, 1, 0]); car('p2', [-20, 1, 0]); car('p3', [0, 1, 20]);
    advance(0.1);
    expect(state.holderId).toBe('p0');
    advance(10);
    // p1 rams the carrier: the steal goes to the car that drove into it.
    car('p1', [3, 1, 0], [-15, 0, 0]); car('p0', [0, 1, 0], [2, 0, 0]);
    m.onEvent({ type: 'contact', a: 'p0', b: 'p1', impulse: modesConfig.ctf.flagStealImpulse + 1 });
    expect(state.holderId).toBe('p1');
    // Immunity: p2's hit a moment later (and p0's own report of the same crash) changes nothing.
    car('p2', [5, 1, 0], [-15, 0, 0]);
    m.onEvent({ type: 'contact', a: 'p2', b: 'p1', impulse: 99999 });
    m.onEvent({ type: 'contact', a: 'p1', b: 'p0', impulse: 99999 });
    expect(state.holderId).toBe('p1');
    expect(roles(state)).toEqual(['p1:carrier']);
    // Below the threshold: no steal even after immunity.
    advance(modesConfig.claimImmunitySeconds + 0.1);
    m.onEvent({ type: 'contact', a: 'p2', b: 'p1', impulse: modesConfig.ctf.flagStealImpulse - 1 });
    expect(state.holderId).toBe('p1');
    advance(20);
    // Carrier wrecks itself: flag drops where it was, can't be grabbed for a second.
    car('p1', [30, 1, 5]);
    advance(0.1);
    wreck('p1', null);
    expect(state.holderId).toBe('');
    expect([state.objX, state.objZ]).toEqual([30, 5]);
    car('p3', [30, 1, 5]);
    advance(0.5);
    expect(state.holderId).toBe('');
    advance(modesConfig.ctf.dropLockSeconds);
    expect(state.holderId).toBe('p3');
    advance(modesConfig.ctf.roundSeconds);
    expect(m.isRoundOver()).toBe(true);
    const r = m.getResults();
    expect(r.winner).toBe('p3');
    expect(state.players.get('p0')!.score).toBe(10);
    expect(state.players.get('p1')!.score).toBe(21);
    expect(events.filter((e) => e.type === 'transfer').map((e) => e.type === 'transfer' && e.what)).toEqual(['flagGrab', 'flagSteal', 'flagDrop', 'flagGrab']);
  });

  it('a steal is never awarded to two players, whatever order the claims arrive in', () => {
    for (let trial = 0; trial < 50; trial++) {
      const { c, state, use, advance, car, events } = ctx(4);
      state.mapId = 'the-pit';
      const m = use(new CaptureTheFlag(c));
      car('p0', [0, 1, 0]);
      advance(0.1);
      advance(modesConfig.claimImmunitySeconds + 0.1);
      car('p1', [3, 1, 0], [-10, 0, 0]); car('p2', [-3, 1, 0], [10, 0, 0]); car('p3', [0, 1, 3], [0, 0, -10]);
      // Every attacker's claim and every victim-side report, shuffled.
      const claims = ['p1', 'p2', 'p3'].flatMap((x) => [{ a: x, b: 'p0' }, { a: 'p0', b: x }]).sort(() => Math.random() - 0.5);
      for (const k of claims) m.onEvent({ type: 'contact', ...k, impulse: 20000 });
      const steals = events.filter((e) => e.type === 'transfer' && e.what === 'flagSteal');
      expect(steals.length).toBe(1);
      expect(roles(state).length).toBe(1);
    }
  });
});

describe('Hot Potato (4 players)', () => {
  it('passes on contact, blows the holder up, re-arms and ends with one car', () => {
    // rolls: first holder p0 (0), fuse 20s (0); second holder index 1 of [p1,p2,p3] (0.4), fuse 20 (0); third p2 (0.0), fuse (0)
    const { c, state, use, advance, events } = ctx(4, [0, 0, 0.4, 0, 0, 0]);
    const m = use(new HotPotato(c));
    advance(0.1);
    expect(state.holderId).toBe('p0');
    expect(state.fuse).toBe(-1); // hidden until the last seconds
    advance(modesConfig.claimImmunitySeconds);
    m.onEvent({ type: 'contact', a: 'p3', b: 'p0', impulse: modesConfig['hot-potato'].bombPassImpulse + 1 });
    expect(state.holderId).toBe('p3');
    // No pass-back inside the immunity window.
    m.onEvent({ type: 'contact', a: 'p3', b: 'p0', impulse: 99999 });
    expect(state.holderId).toBe('p3');
    advance(16);
    expect(state.fuse).toBeGreaterThan(0);
    advance(4);
    expect(state.players.get('p3')!.alive).toBe(false);
    expect(score(state)).toEqual({ p0: 1, p1: 1, p2: 1, p3: 0 });
    advance(modesConfig['hot-potato'].nextBombSeconds + 0.1);
    expect(state.holderId).toBe('p1');
    advance(21);
    expect(state.players.get('p1')!.alive).toBe(false);
    advance(modesConfig['hot-potato'].nextBombSeconds + 0.1);
    expect(state.holderId).toBe('p0');
    expect(m.isRoundOver()).toBe(false);
    advance(21);
    expect(m.isRoundOver()).toBe(true);
    expect(m.getResults().winner).toBe('p2');
    expect(score(state)).toEqual({ p0: 2, p1: 1, p2: 3 + modesConfig['hot-potato'].winPoints, p3: 0 });
    expect(events.filter((e) => e.type === 'transfer').length).toBe(4);
  });
});

const score = (st: MatchState) => Object.fromEntries([...st.players.entries()].map(([id, p]) => [id, p.score]));

describe('Sumo (4 players)', () => {
  it('crumbles a ring every 30 s and the last car on the plate wins', () => {
    const { c, state, use, advance, wreck, events } = ctx(4);
    state.mapId = 'the-plate';
    const m = use(new Sumo(c));
    expect(state.ringsLeft).toBe(4);
    advance(modesConfig.sumo.crumbleSeconds + 0.1);
    expect(state.ringsLeft).toBe(3);
    wreck('p0', 'p1');
    wreck('p2', null);
    expect(m.isRoundOver()).toBe(false);
    advance(modesConfig.sumo.crumbleSeconds);
    expect(state.ringsLeft).toBe(2);
    wreck('p3', 'p1');
    expect(m.isRoundOver()).toBe(true);
    expect(m.getResults().winner).toBe('p1');
    expect(score(state)).toEqual({ p0: 0, p1: modesConfig.sumo.winPoints, p2: 0, p3: 0 });
    expect(events.filter((e) => e.type === 'crumble').length).toBe(2);
  });
});

describe('Juggernaut (4 players)', () => {
  it('scores wrecks for the Juggernaut and crowns whoever kills it', () => {
    const { c, state, use, advance, wreck } = ctx(4, [0.5]); // p2 starts as Juggernaut
    const m = use(new Juggernaut(c));
    expect(roles(state)).toEqual(['p2:jugg']);
    wreck('p0', 'p2');
    wreck('p1', 'p2');
    expect(state.players.get('p2')!.score).toBe(2 * modesConfig.juggernaut.wreckPoints);
    const life = state.players.get('p3')!.life;
    wreck('p2', 'p3');
    expect(roles(state)).toEqual(['p3:jugg']);
    expect(state.players.get('p3')!.life).toBe(life + 1); // fresh truck
    expect(state.players.get('p3')!.score).toBe(modesConfig.juggernaut.killPoints);
    wreck('p0', 'p1'); // not the Juggernaut: no points
    expect(state.players.get('p1')!.score).toBe(0);
    advance(modesConfig.juggernaut.roundSeconds);
    expect(m.isRoundOver()).toBe(true);
    expect(m.getResults().winner).toBe('p3');
  });
});

describe('Infection (4 players)', () => {
  it('spreads by contact and wrecks; infected win when nobody is clean', () => {
    const { c, state, use, advance, wreck } = ctx(4, [0]); // p0 patient zero
    const m = use(new Infection(c));
    expect(roles(state)).toEqual(['p0:infected']);
    m.onEvent({ type: 'contact', a: 'p1', b: 'p0', impulse: modesConfig.infection.infectImpulse - 1 });
    expect(roles(state)).toEqual(['p0:infected']);
    m.onEvent({ type: 'contact', a: 'p1', b: 'p0', impulse: modesConfig.infection.infectImpulse + 1 });
    expect(roles(state)).toEqual(['p0:infected', 'p1:infected']);
    wreck('p2', 'p1');
    expect(m.isRoundOver()).toBe(false);
    advance(30);
    wreck('p3', null); // last survivor drove off a ledge
    expect(m.isRoundOver()).toBe(true);
    const r = m.getResults();
    expect(r.text).toContain('Infected win');
    expect(r.text).toContain('p3');
    expect(score(state)).toEqual({ p0: 1, p1: 1, p2: 0, p3: modesConfig.infection.lastSurvivorPoints });
  });

  it('survivors win if anyone is clean at the buzzer', () => {
    const { c, state, use, advance } = ctx(4, [0]);
    const m = use(new Infection(c));
    m.onEvent({ type: 'contact', a: 'p0', b: 'p1', impulse: 99999 });
    advance(modesConfig.infection.roundSeconds);
    expect(m.isRoundOver()).toBe(true);
    const r = m.getResults();
    expect(r.text).toMatch(/Survivors win \(2 clean\)/);
    expect(state.players.get('p2')!.score).toBe(modesConfig.infection.survivePoints);
    expect(['p2', 'p3']).toContain(r.winner);
  });
});

describe('WreckTheWorld', () => {
  it('stacks a combo for destruction within 2 s, caps it, and pays $5,000 per car wrecked', () => {
    const { c, state, events, use, advance, wreck } = ctx(2);
    const m = use(new WreckTheWorld(c)) as WreckTheWorld;
    const W = modesConfig['wreck-the-world'];
    m.onProp('p0', 1000);
    advance(1);
    m.onProp('p0', 1000);
    expect(state.players.get('p0')!.score).toBe(1000 + 1500);
    for (let i = 0; i < 20; i++) { advance(0.5); m.onProp('p0', 100); }
    expect(events.filter((e) => e.type === 'bill').at(-1)).toMatchObject({ mult: W.comboMax });
    advance(W.comboWindowSeconds + 0.1);
    m.onProp('p0', 100);
    expect(events.at(-1)).toMatchObject({ type: 'bill', mult: 1, amount: 100 });
    wreck('p0', 'p1');
    expect(state.players.get('p1')!.score).toBe(W.carWreckValue);
    advance(W.roundSeconds);
    expect(m.isRoundOver()).toBe(true);
    expect(m.getResults().winner).toBe('p0');
  });
});

describe('InsuranceFraud', () => {
  it('pays the victim, scaled by the attacker\'s speed; a hit you drove into pays 25%; self-damage pays nothing', () => {
    const { c, state, use, car } = ctx(2);
    const m = use(new InsuranceFraud(c)) as InsuranceFraud;
    const F = modesConfig['insurance-fraud'];
    const impulse = damageConfig.minImpulse + 10000;
    // p1 drives into a parked p0 at 30 m/s.
    car('p0', [0, 0, 0]); car('p1', [-3, 0, 0], [30, 0, 0]);
    m.onDamage('p0', 'p1', impulse);
    const full = Math.round(10000 * F.dollarsPerImpulse * (30 / F.speedBonusPerMs));
    expect(state.players.get('p0')!.score).toBe(full);
    // p0 drives into a slow p1: p0 was the hitter, so 25%, and no speed bonus below speedBonusPerMs.
    car('p0', [0, 0, 0], [20, 0, 0]); car('p1', [3, 0, 0], [2, 0, 0]);
    m.onDamage('p0', 'p1', impulse);
    expect(state.players.get('p0')!.score).toBe(full + Math.round(10000 * F.dollarsPerImpulse * F.ownFaultScale));
    m.onDamage('p1', 'p1', impulse);
    expect(state.players.get('p1')!.score).toBe(0);
  });
});

describe('Taxi from Hell (3 players)', () => {
  const fixed = (st: MatchState) => { st.mapId = 'suburbia'; };
  it('picks up, delivers for a fare, and a hard hit throws the passenger off where it lies', () => {
    const { c, state, use, advance, car, events, wreck } = ctx(3, [0, 0, 0, 0, 0, 0, 0, 0]);
    fixed(state);
    const m = use(new TaxiFromHell(c));
    const at = [state.objX, 1, state.objZ] as [number, number, number];
    expect(state.objOnGround).toBe(true);
    car('p0', at);
    advance(modesConfig.taxi.dropLockSeconds - 0.5);
    expect(state.holderId).toBe(''); // lock after a fresh spawn
    advance(1);
    expect(state.holderId).toBe('p0');
    expect(state.players.get('p0')!.role).toBe('carrier');
    expect(state.dropOn).toBe(true);
    expect(Math.hypot(state.dropX - at[0], state.dropZ - at[2])).toBeGreaterThanOrEqual(modesConfig.taxi.minDropDistance);

    // A bump below the threshold keeps them on; above it, the passenger lands where the cab was.
    car('p0', [at[0] + 20, 1, at[2]]);
    advance(0.1);
    m.onEvent({ type: 'contact', a: 'p1', b: 'p0', impulse: modesConfig.taxi.passengerEjectImpulse - 1 });
    expect(state.holderId).toBe('p0');
    m.onEvent({ type: 'contact', a: 'p1', b: 'p0', impulse: modesConfig.taxi.passengerEjectImpulse + 1 });
    expect(state.holderId).toBe('');
    expect([state.objX, state.objZ]).toEqual([at[0] + 20, at[2]]);
    expect(state.dropOn).toBe(false);
    // Anyone can grab them where they land, after the lock.
    car('p1', [at[0] + 20, 1, at[2]]);
    advance(0.5);
    expect(state.holderId).toBe('');
    advance(modesConfig.taxi.dropLockSeconds);
    expect(state.holderId).toBe('p1');

    // Drive to the drop-off: fare paid, one point, a new passenger waiting somewhere else.
    car('p1', [state.dropX, 1, state.dropZ]);
    advance(0.1);
    expect(state.players.get('p1')!.score).toBe(modesConfig.taxi.fareScore);
    expect(state.holderId).toBe('');
    const fare = events.find((e) => e.type === 'fare');
    expect(fare).toMatchObject({ type: 'fare', by: 'p1' });
    const amount = fare?.type === 'fare' ? fare.amount : 0;
    expect(amount).toBeGreaterThan(modesConfig.taxi.fare);
    expect(amount).toBeLessThanOrEqual(modesConfig.taxi.fare + modesConfig.taxi.speedBonusMax);

    // Wrecking the carrier also drops the passenger. The round ends on the clock; most fares wins.
    advance(modesConfig.taxi.dropLockSeconds + 0.1);
    car('p2', [state.objX, 1, state.objZ]);
    advance(0.1);
    expect(state.holderId).toBe('p2');
    car('p2', [10, 1, 10]);
    advance(0.1);
    wreck('p2', 'p0');
    expect(state.holderId).toBe('');
    expect([state.objX, state.objZ]).toEqual([10, 10]);
    advance(modesConfig.taxi.roundSeconds);
    expect(m.isRoundOver()).toBe(true);
    expect(m.getResults().winner).toBe('p1');
  });

  it('a late bonus shrinks to nothing, and the fare is still paid', () => {
    const { c, state, use, advance, car, events } = ctx(2, [0, 0, 0, 0]);
    fixed(state);
    use(new TaxiFromHell(c));
    car('p0', [state.objX, 1, state.objZ]);
    advance(modesConfig.taxi.dropLockSeconds + 0.1);
    advance(modesConfig.taxi.speedBonusSeconds + 5);
    car('p0', [state.dropX, 1, state.dropZ]);
    advance(0.1);
    expect(events.find((e) => e.type === 'fare')).toMatchObject({ amount: modesConfig.taxi.fare });
  });
});
