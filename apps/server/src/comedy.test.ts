import { describe, expect, it } from 'vitest';
import { CUES, MODES, comedyConfig, modesConfig, packs, type Cue, type GameEvent, type Rating } from '@smashhole/shared';
import { MatchState, Player } from './rooms/state.ts';
import { Comedy } from './comedy.ts';
import type { GameMode, ModeContext } from './modes/GameMode.ts';
import { ClassicDerby } from './modes/ClassicDerby.ts';
import { CaptureTheFlag } from './modes/CaptureTheFlag.ts';
import { HotPotato } from './modes/HotPotato.ts';
import { Infection } from './modes/Infection.ts';
import { TaxiFromHell } from './modes/TaxiFromHell.ts';

/** A room's worth of wiring: modes emit through the comedy layer exactly as MatchRoom does. */
function room(n: number, filth: Rating = 'filthy', seed = 1) {
  const state = new MatchState();
  for (let i = 0; i < n; i++) state.players.set(`p${i}`, new Player({ nickname: `Pl${i}`, color: '#123456', car: 'sedan', slot: i, connected: true, alive: true, life: 0, health: 1, score: 0, wrecks: 0, deaths: 0, ready: false, role: '', keep: 1, swaps: 0, bot: '' }));
  state.filth = filth;
  let t = 0, s = seed;
  const random = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const events: GameEvent[] = [];
  let mode: GameMode | undefined;
  const comedy = new Comedy({
    state, random, now: () => t,
    survivors: () => {
      const living = [...state.players].filter(([, p]) => p.alive);
      if (state.mode === 'infection') return living.filter(([, p]) => p.role !== 'infected').map(([id]) => id);
      return mode?.respawns ? null : living.map(([id]) => id);
    },
  });
  const ctx: ModeContext = {
    state, now: () => t, lastHit: new Map(), cars: new Map(), random,
    emit: (e) => { events.push(e, ...comedy.observe(e)); },
    wreck: (id, cause) => wreck(id, null, cause),
    respawn: (id) => { const p = state.players.get(id)!; p.life++; p.alive = true; },
  };
  /** Mirrors MatchRoom.handleWreck: the mode hears it, the car is out, then the wreck and its feed line and cue go out. */
  function wreck(victim: string, attacker: string | null, cause: 'crash' | 'fire' | 'engine' | 'fall' | 'bomb' = 'crash', impulse = 0) {
    const p = state.players.get(victim)!;
    if (!p.alive) return;
    mode!.onEvent({ type: 'wreck', victim, attacker, cause });
    p.alive = false;
    events.push(...comedy.wreck({ victim, attacker, cause, impulse }));
    if (mode!.respawns) ctx.respawn(victim);
  }
  const cues = () => events.filter((e): e is Extract<GameEvent, { type: 'cue' }> => e.type === 'cue').map((e) => e.cue);
  const feed = () => events.filter((e): e is Extract<GameEvent, { type: 'feed' }> => e.type === 'feed').map((e) => e.text);
  const car = (id: string, pos: [number, number, number], vel: [number, number, number] = [0, 0, 0]) => ctx.cars.set(id, { pos, vel, at: t });
  return { state, comedy, ctx, events, cues, feed, car, wreck, use: (m: GameMode, mapId?: string) => { if (mapId) state.mapId = mapId; state.mode = m.id; mode = m; m.onStart(); return m; }, advance: (dt: number) => { t += dt; mode?.onTick(dt); } };
}

describe('announcer cues fire in their modes', () => {
  it('Classic Derby: round start, first blood, wreck, double wreck, suicide, last survivor, round end, winner and loser', () => {
    const r = room(4);
    r.use(new ClassicDerby(r.ctx));
    r.ctx.emit({ type: 'roundStart', round: 1 });
    r.wreck('p0', 'p1');
    r.advance(10);
    r.wreck('p1', 'p2');
    r.advance(1);
    r.wreck('p2', 'p3'); // within doubleWreckSeconds of the last one
    // p3 is the only car left (and it's a 4-player room).
    r.ctx.emit({ type: 'roundEnd', winner: 'p3', round: 1 });
    const cues = r.cues();
    expect(cues).toContain('round_start');
    expect(cues).toContain('first_blood');
    expect(cues).toContain('wreck');
    expect(cues).toContain('double_wreck');
    expect(cues).toContain('last_survivor');
    expect(cues).toContain('round_end');
    expect(cues).toContain('winner');
    expect(cues).toContain('loser');
    // Winner and loser cues go only to the people they are about.
    const win = r.events.find((e) => e.type === 'cue' && e.cue === 'winner');
    const lose = r.events.find((e) => e.type === 'cue' && e.cue === 'loser');
    expect(win).toMatchObject({ who: ['p3'] });
    expect(lose).toMatchObject({ who: ['p0', 'p1', 'p2'] });
  });

  it('a wreck nobody caused is a suicide', () => {
    const r = room(3);
    r.use(new ClassicDerby(r.ctx));
    r.wreck('p0', null); // first blood takes the cue
    r.advance(10);
    r.wreck('p1', null, 'crash');
    expect(r.cues()).toEqual(['first_blood', 'suicide', 'last_survivor']);
    expect(r.feed()).toHaveLength(2);
    const stats = r.comedy.stats;
    expect(stats.get('p1')!.suicides).toBe(1);
  });

  it('Capture the Flag: flag taken and flag stolen', () => {
    const r = room(3);
    r.use(new CaptureTheFlag(r.ctx), 'the-pit');
    r.car('p0', [0, 1, 0]); r.car('p1', [3, 1, 0], [-15, 0, 0]);
    r.advance(0.1);
    r.advance(modesConfig.claimImmunitySeconds + 0.1);
    r.car('p0', [0, 1, 0], [2, 0, 0]);
    r.ctx.cars.get('p1')!.vel = [-15, 0, 0];
    r.wreck('p0', 'p1'); // the carrier is wrecked: p1 takes the flag
    expect(r.cues()).toEqual(expect.arrayContaining(['flag_taken', 'flag_stolen']));
  });

  it('Hot Potato: bomb passed and bomb boom', () => {
    const r = room(4);
    const m = r.use(new HotPotato(r.ctx));
    r.advance(0.1);
    r.advance(modesConfig.claimImmunitySeconds);
    const holder = r.state.holderId;
    m.onEvent({ type: 'contact', a: holder, b: holder === 'p3' ? 'p2' : 'p3', impulse: modesConfig['hot-potato'].bombPassImpulse + 1 });
    r.advance(45); // the fuse runs out
    expect(r.cues()).toEqual(expect.arrayContaining(['bomb_passed', 'bomb_boom']));
    expect(r.cues().filter((c) => c === 'bomb_passed')).toHaveLength(1); // the first bomb is not a pass
  });

  it('Infection: infected, and last survivor when one clean car is left', () => {
    const r = room(4);
    const m = r.use(new Infection(r.ctx));
    const patientZero = [...r.state.players].find(([, p]) => p.role === 'infected')![0];
    expect(r.cues()).not.toContain('infected'); // patient zero gets no cue
    const clean = [...r.state.players.keys()].filter((id) => id !== patientZero);
    for (const id of clean.slice(0, 2)) m.onEvent({ type: 'contact', a: patientZero, b: id, impulse: modesConfig.infection.infectImpulse + 1 });
    expect(r.cues().filter((c) => c === 'infected')).toHaveLength(2);
    expect(r.cues()).toContain('last_survivor');
  });

  it('Taxi from Hell: taxi_eject when a hit throws the passenger off', () => {
    const r = room(3);
    const m = r.use(new TaxiFromHell(r.ctx), 'suburbia');
    const spot = [r.state.objX, 1, r.state.objZ] as [number, number, number];
    r.car('p0', spot); r.car('p1', [spot[0] + 8, 1, spot[2]]);
    r.advance(modesConfig.taxi.dropLockSeconds + 0.1);
    expect(r.state.holderId).toBe('p0');
    m.onEvent({ type: 'contact', a: 'p1', b: 'p0', impulse: modesConfig.taxi.passengerEjectImpulse + 1 });
    expect(r.state.holderId).toBe('');
    expect(r.cues()).toContain('taxi_eject');
  });

  it('big air and rollover come from driver stats, with a cooldown on rollovers', () => {
    const r = room(2);
    r.use(new ClassicDerby(r.ctx));
    expect(r.comedy.onStat('p0', { air: comedyConfig.bigAirSeconds - 0.1 })).toEqual([]);
    expect(r.comedy.onStat('p0', { air: comedyConfig.bigAirSeconds + 1 }).map((e) => e.type === 'cue' && e.cue)).toEqual(['big_air']);
    expect(r.comedy.onStat('p0', { flips: 1 }).map((e) => e.type === 'cue' && e.cue)).toEqual(['rollover']);
    expect(r.comedy.onStat('p0', { flips: 1 })).toEqual([]); // inside the cooldown
    r.advance(comedyConfig.rolloverCooldownSeconds);
    expect(r.comedy.onStat('p0', { flips: 2 })).toHaveLength(1);
    expect(r.comedy.stats.get('p0')!.flips).toBe(4);
  });

  it('every cue in the spec list has lines at every filth level, and all 17 are covered above', () => {
    expect(CUES).toHaveLength(17);
    for (const cue of CUES) for (const level of ['mild', 'crude', 'filthy'] as const) {
      const r = room(2, level);
      const e = r.comedy['cue'](cue as Cue);
      expect(e.type === 'cue' && e.text.length).toBeGreaterThan(0);
    }
    expect(MODES).toContain('taxi');
  });
});

describe('filth level', () => {
  const ORDER: Rating[] = ['mild', 'crude', 'filthy'];
  it('never shows a line above the host\'s level, across every pack surface', () => {
    for (const level of ORDER) {
      const allowed = (text: string) => {
        const all = [...Object.values(packs.killfeed).flat(), ...Object.values(packs.announcer).flat(), ...packs.jokes.tips];
        return all.filter((l) => l.text === text).some((l) => ORDER.indexOf(l.rating) <= ORDER.indexOf(level));
      };
      for (let seed = 1; seed < 40; seed++) {
        const r = room(3, level, seed);
        r.use(new ClassicDerby(r.ctx));
        r.ctx.emit({ type: 'roundStart', round: 1 });
        r.wreck('p0', 'p1', 'crash', seed * 2500);
        r.wreck('p1', null, 'fire');
        r.ctx.emit({ type: 'transfer', what: 'flagSteal', from: 'p0', to: 'p1' });
        for (const e of r.events) if (e.type === 'cue') expect(allowed(e.text)).toBe(true);
        // Feed lines have names filled in, so compare against the templates.
        for (const text of r.feed()) {
          const fits = Object.values(packs.killfeed).flat().some((l) => ORDER.indexOf(l.rating) <= ORDER.indexOf(level) && new RegExp(`^${l.text.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\w+\}/g, '.*')}$`).test(text));
          expect(fits, `${level}: ${text}`).toBe(true);
        }
      }
    }
  });

  it('kill feed verbs follow the size of the hit', () => {
    const k = comedyConfig.killfeed;
    const lineFor = (impulse: number) => {
      const r = room(2, 'mild');
      r.use(new ClassicDerby(r.ctx));
      r.wreck('p0', 'p1', 'crash', impulse);
      return r.feed()[0]!;
    };
    const tier = (list: { text: string }[], text: string) => list.some((l) => new RegExp(`^${l.text.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\w+\}/g, '.*')}$`).test(text));
    for (let i = 0; i < 20; i++) {
      expect(tier(packs.killfeed.crash, lineFor(k.heavyImpulse - 1))).toBe(true);
      expect(tier(packs.killfeed.crashHeavy, lineFor(k.heavyImpulse))).toBe(true);
      expect(tier(packs.killfeed.crashHuge, lineFor(k.hugeImpulse))).toBe(true);
    }
  });
});

describe('Repair Bill and awards', () => {
  function played(filth: Rating = 'filthy', n = 4) {
    const r = room(n, filth);
    r.use(new ClassicDerby(r.ctx));
    r.ctx.emit({ type: 'roundStart', round: 1 });
    r.comedy.onImpact('p0', 'p1', 30000);
    r.comedy.onImpact('p0', null, 12000);
    r.comedy.onImpact('p1', 'p0', 6000);
    r.comedy.onStat('p2', { air: 3.5, flips: 2, parts: 3, fire: 4, reverse: 80 });
    r.comedy.onHorn('p2'); r.comedy.onHorn('p2'); r.comedy.onHorn('p2');
    r.wreck('p0', 'p1', 'crash', 30000);
    r.wreck('p3', null, 'engine');
    return r;
  }

  it('itemizes a bill per player whose lines add up to the total', () => {
    for (const level of ['mild', 'crude', 'filthy'] as const) {
      const res = played(level).comedy.buildResults();
      expect(res.bills).toHaveLength(4);
      for (const b of res.bills) {
        expect(b.lines.length).toBeGreaterThanOrEqual(comedyConfig.bill.minLines);
        expect(b.lines.length).toBeLessThanOrEqual(comedyConfig.bill.maxLines);
        expect(b.lines.reduce((a, l) => a + l.amount, 0)).toBe(b.total);
        expect(b.total).toBeGreaterThanOrEqual(comedyConfig.bill.baseFee);
        for (const l of b.lines) {
          const item = packs.jokes.billItems.find((i) => i.text === l.text)!;
          expect(item, l.text).toBeDefined();
          expect(['mild', 'crude', 'filthy'].indexOf(item.rating)).toBeLessThanOrEqual(['mild', 'crude', 'filthy'].indexOf(level));
        }
      }
      // The player who took the most damage pays the most.
      const [top] = [...res.bills].sort((a, b) => b.total - a.total);
      expect(top!.id).toBe('p0');
    }
  });

  it('hands out 3 to 5 awards, never the same award twice, to people who earned them', () => {
    for (const n of [2, 3, 4, 8]) for (const level of ['mild', 'crude', 'filthy'] as const) {
      const res = played(level, Math.max(n, 4)).comedy.buildResults();
      expect(res.awards.length).toBeGreaterThanOrEqual(comedyConfig.awards.min);
      expect(res.awards.length).toBeLessThanOrEqual(comedyConfig.awards.max);
      expect(new Set(res.awards.map((a) => a.id)).size).toBe(res.awards.length);
    }
    const tiny = room(2);
    tiny.use(new ClassicDerby(tiny.ctx));
    expect(tiny.comedy.buildResults().awards.length).toBeGreaterThanOrEqual(3); // a quiet 2-player match still gets trophies
  });

  it('awards go to the right stats', () => {
    // Give every award a fair chance by checking against the stats directly across many shuffles.
    for (let seed = 1; seed < 30; seed++) {
      const r = room(4, 'filthy', seed);
      r.use(new ClassicDerby(r.ctx));
      r.comedy.onImpact('p0', 'p1', 40000); r.comedy.onStat('p2', { air: 5, flips: 3 }); r.comedy.onHorn('p3'); r.comedy.onHorn('p3'); r.comedy.onHorn('p3');
      const { awards } = r.comedy.buildResults();
      const by = Object.fromEntries(awards.map((a) => [a.id, a.winner]));
      if (by.sued) expect(by.sued).toBe('p0');      // biggest hit taken
      if (by.victim) expect(by.victim).toBe('p0');  // most damage taken
      if (by.air) expect(by.air).toBe('p2');
      if (by.turtle) expect(by.turtle).toBe('p2');
      if (by.horn) expect(by.horn).toBe('p3');
    }
  });

  it('counts only impacts above the minimum as damage, and credits the attacker', () => {
    const r = room(2);
    r.comedy.onImpact('p0', 'p1', 100);
    expect(r.comedy.stats.get('p0')!.dmgTaken).toBe(0);
    r.comedy.onImpact('p0', 'p1', 12500);
    const taken = r.comedy.stats.get('p0')!.dmgTaken;
    expect(taken).toBeGreaterThan(0);
    expect(r.comedy.stats.get('p1')!.dmgDealt).toBe(taken);
    expect(r.comedy.stats.get('p0')!.biggestHit).toBe(taken);
  });

  it('remembers the match\'s biggest wreck for the replay and clamps stat reports', () => {
    const r = played();
    const res = r.comedy.buildResults();
    expect(res.best).toMatchObject({ victim: 'p0', attacker: 'p1', impulse: 30000, seq: 1 });
    r.comedy.onStat('p1', { air: 9999, parts: 9999, reverse: 1e9 });
    const s = r.comedy.stats.get('p1')!;
    expect(s.longestAir).toBe(comedyConfig.stats.maxAirPerReport);
    expect(s.partsLost).toBe(comedyConfig.stats.maxPartsPerReport);
    expect(s.reverseMeters).toBe(comedyConfig.stats.maxReversePerReport);
    r.comedy.reset();
    expect(r.comedy.buildResults().best).toBeNull();
    expect(r.comedy.stats.size).toBe(4); // buildResults counted everyone again from zero
  });
});
