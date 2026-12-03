import {
  STATS, comedyConfig as C, damageConfig, packs, pickLine, ratingAllowed,
  type Cue, type GameEvent, type Line, type Rating, type ResultsMsg, type StatMsg, type StatName, type WreckedMsg,
} from '@smashhole/shared';
import type { MatchState } from './rooms/state.ts';

type Stats = Record<StatName, number>;
const blank = (): Stats => Object.fromEntries(STATS.map((s) => [s, 0])) as Stats;

export interface ComedyDeps {
  state: MatchState;
  random(): number;
  now(): number;
  /** Who is still in the round in an elimination mode (Derby, Hot Potato, Sumo, Infection's clean cars); null where nobody is eliminated. */
  survivors(): string[] | null;
}

/**
 * The humor layer's server half (SPEC "Humor layer"): per-match stats, the kill feed line, announcer cues, then at the
 * end the awards and Repair Bills. It never changes game rules. All text comes from the content packs; this file has
 * no joke in it. Names and ratings are decided here so every screen reads the same line at the host's Filth Level.
 */
export class Comedy {
  readonly stats = new Map<string, Stats>();
  private readonly d: ComedyDeps;
  private wreckSeq = 0;
  private firstBlood = false;
  private lastSurvivorCued = false;
  private lastWreckAt = -Infinity;
  private readonly rolledAt = new Map<string, number>();
  private best: { seq: number; victim: string; attacker: string | null; victimName: string; attackerName: string; impulse: number; text: string } | null = null;

  constructor(deps: ComedyDeps) { this.d = deps; }

  get filth(): Rating { return (this.d.state.filth || C.defaultFilth) as Rating; }
  private nick = (id: string | null) => (id ? this.d.state.players.get(id)?.nickname ?? '???' : '');
  private of(id: string): Stats {
    let s = this.stats.get(id);
    if (!s) this.stats.set(id, (s = blank()));
    return s;
  }
  /** A line from a pack at the current Filth Level. Lines that name an attacker are skipped when there isn't one. */
  line(list: Line[], vars: Record<string, string> = {}) {
    const noAttacker = (l: Line) => !l.text.includes('{attacker}');
    const text = vars.attacker === '' ? pickLine(list, this.filth, vars, this.d.random, noAttacker) : '';
    return text || pickLine(list, this.filth, vars, this.d.random);
  }

  /** New match: stats, the best wreck and the wreck numbering start over. */
  reset() {
    this.stats.clear(); this.rolledAt.clear();
    this.wreckSeq = 0; this.best = null;
    this.startRound();
  }
  startRound() { this.firstBlood = false; this.lastSurvivorCued = false; this.lastWreckAt = -Infinity; }

  private cue(cue: Cue, who?: string[]): GameEvent { return { type: 'cue', cue, text: this.line(packs.announcer[cue]), ...(who ? { who } : {}) }; }

  /** The victim's own impact event, in dollars: what the bill, "biggest hit" and the damage awards are made of. */
  onImpact(victim: string, attacker: string | null, impulse: number) {
    const dollars = Math.max(0, impulse - damageConfig.minImpulse) * C.stats.dollarsPerImpulse;
    const v = this.of(victim);
    v.dmgTaken += dollars;
    v.biggestHit = Math.max(v.biggestHit, dollars);
    if (attacker && attacker !== victim) this.of(attacker).dmgDealt += dollars;
  }

  /** Driver-side stats, clamped so a buggy client can't mint awards. Returns the cues they set off. */
  onStat(id: string, m: StatMsg): GameEvent[] {
    const s = this.of(id), k = C.stats, out: GameEvent[] = [];
    const air = Math.min(m.air ?? 0, k.maxAirPerReport);
    s.longestAir = Math.max(s.longestAir, air);
    if (air >= C.bigAirSeconds) out.push(this.cue('big_air'));
    const flips = Math.min(m.flips ?? 0, k.maxFlipsPerReport);
    s.flips += flips;
    if (flips > 0 && this.d.now() - (this.rolledAt.get(id) ?? -Infinity) >= C.rolloverCooldownSeconds) { this.rolledAt.set(id, this.d.now()); out.push(this.cue('rollover')); }
    s.partsLost += Math.min(m.parts ?? 0, k.maxPartsPerReport);
    s.fireSeconds += Math.min(m.fire ?? 0, k.maxFirePerReport);
    s.reverseMeters += Math.min(m.reverse ?? 0, k.maxReversePerReport);
    return out;
  }
  onHorn(id: string) { this.of(id).horns++; }

  /** A wreck: the event itself (numbered, with the hit that did it), its kill feed line, and whatever the announcer says. */
  wreck(w: { victim: string; attacker: string | null; cause: WreckedMsg['cause']; impulse: number }): GameEvent[] {
    const { victim, cause, impulse } = w;
    const attacker = w.attacker && w.attacker !== victim ? w.attacker : null;
    const seq = ++this.wreckSeq;
    this.of(victim).deaths++;
    if (attacker) this.of(attacker).wrecks++; else if (cause !== 'bomb') this.of(victim).suicides++;
    const pick = attacker ? (cause === 'fire' ? packs.killfeed.fire : impulse >= C.killfeed.hugeImpulse ? packs.killfeed.crashHuge : impulse >= C.killfeed.heavyImpulse ? packs.killfeed.crashHeavy : packs.killfeed.crash)
      : packs.killfeed[cause === 'crash' ? 'suicide' : cause];
    const text = this.line(pick, { attacker: this.nick(attacker), victim: this.nick(victim) });
    const out: GameEvent[] = [{ type: 'wreck', victim, attacker, cause, impulse, seq }, { type: 'feed', text }];
    if (!this.best || impulse > this.best.impulse) this.best = { seq, victim, attacker, victimName: this.nick(victim), attackerName: this.nick(attacker), impulse, text };

    const t = this.d.now();
    if (cause === 'bomb') out.push(this.cue('bomb_boom'));
    else if (!this.firstBlood) out.push(this.cue('first_blood'));
    else if (t - this.lastWreckAt <= C.doubleWreckSeconds) out.push(this.cue('double_wreck'));
    else out.push(this.cue(attacker ? 'wreck' : 'suicide'));
    this.firstBlood = true;
    this.lastWreckAt = t;
    const last = this.checkLast();
    if (last) out.push(last);
    return out;
  }

  private checkLast(): GameEvent | undefined {
    const left = this.d.survivors();
    if (!left || left.length !== 1 || this.lastSurvivorCued || this.d.state.players.size < 3) return undefined;
    this.lastSurvivorCued = true;
    return this.cue('last_survivor');
  }

  /** Everything the room emits that isn't a wreck: the feed line and cue it earns. */
  observe(e: GameEvent): GameEvent[] {
    const out: GameEvent[] = [];
    if (e.type === 'roundStart') out.push(this.cue('round_start'));
    else if (e.type === 'roundEnd') {
      out.push(this.cue('round_end'));
      if (e.winner) {
        out.push(this.cue('winner', [e.winner]));
        const rest = [...this.d.state.players].filter(([id, p]) => p.connected && id !== e.winner).map(([id]) => id);
        if (rest.length) out.push(this.cue('loser', rest));
      }
    } else if (e.type === 'fare') out.push({ type: 'feed', text: this.line(packs.killfeed.taxiFare, { attacker: this.nick(e.by) }) });
    else if (e.type === 'transfer') {
      const KEY = { flagGrab: 'flagGrab', flagSteal: 'flagSteal', flagDrop: 'flagDrop', bombPass: 'bombPass', infect: 'infect', jugg: 'jugg', pickup: 'taxiPickup', eject: 'taxiEject' } as const;
      // Steals and passes name the taker as {attacker}; an infection names the infector; an ejected passenger names whoever hit the cab.
      const vars = e.what === 'infect' ? { attacker: this.nick(e.from), victim: this.nick(e.to) }
        : e.what === 'flagDrop' ? { attacker: '', victim: this.nick(e.from) }
          : e.what === 'pickup' ? { attacker: this.nick(e.to), victim: '' }
            : { attacker: this.nick(e.to), victim: this.nick(e.from) };
      // The first bomb and patient zero have no previous holder: no feed line, no cue.
      const first = (e.what === 'bombPass' || e.what === 'infect') && !e.from;
      if (!first) out.push({ type: 'feed', text: this.line(packs.killfeed[KEY[e.what]], vars) });
      const CUE: Partial<Record<typeof e.what, Cue>> = { flagGrab: 'flag_taken', flagSteal: 'flag_stolen', bombPass: 'bomb_passed', infect: 'infected', eject: 'taxi_eject' };
      const cue = CUE[e.what];
      if (cue && !first) out.push(this.cue(cue));
      if (e.what === 'infect') { const last = this.checkLast(); if (last) out.push(last); }
    }
    return out;
  }

  // ---- Results: awards and Repair Bills ------------------------------------------------------------------------

  private statOf(id: string, stat: StatName | 'score') { return stat === 'score' ? this.d.state.players.get(id)?.score ?? 0 : this.of(id)[stat]; }

  buildResults(): ResultsMsg {
    const st = this.d.state, rnd = this.d.random;
    const ids = [...st.players].filter(([, p]) => p.connected).sort((a, b) => a[1].slot - b[1].slot).map(([id]) => id);
    const who = (id: string) => ({ nickname: this.nick(id), color: st.players.get(id)?.color ?? '#ffffff' });
    const shuffled = <T>(xs: T[]) => xs.map((x) => [rnd(), x] as const).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

    const defs = shuffled(packs.awards.awards.filter((a) => ratingAllowed(a.rating, this.filth)));
    const won = new Map<string, number>();
    const picked: ResultsMsg['awards'] = [];
    const taken = new Set<string>();
    const award = (def: (typeof defs)[number], strict: boolean, cap: boolean) => {
      if (taken.has(def.id) || !ids.length) return;
      const ranked = ids.map((id) => ({ id, v: this.statOf(id, def.stat) })).sort((a, b) => (def.pick === 'max' ? b.v - a.v : a.v - b.v));
      const top = ranked.find((r) => !cap || (won.get(r.id) ?? 0) < C.awards.perPlayer);
      if (!top || (def.pick === 'max' && top.v < def.min)) return;
      if (strict && ranked.some((r) => r.id !== top.id && r.v === top.v)) return; // a tie is nobody's award
      taken.add(def.id);
      won.set(top.id, (won.get(top.id) ?? 0) + 1);
      const shown = def.unit === '$' ? Math.round(top.v) : def.unit === 's' || def.unit === 'm' ? Math.round(top.v * 10) / 10 : Math.round(top.v);
      picked.push({ id: def.id, name: def.name, blurb: def.blurb, winner: top.id, ...who(top.id), value: shown, unit: def.unit });
    };
    for (const d of defs) { if (picked.length >= C.awards.max) break; award(d, true, true); }
    // Tiny rooms and quiet matches still get their trophies: relax ties, then the per-player cap.
    for (const d of defs) { if (picked.length >= C.awards.min) break; award(d, false, true); }
    for (const d of defs) { if (picked.length >= C.awards.min) break; award(d, false, false); }

    const items = packs.jokes.billItems.filter((i) => ratingAllowed(i.rating, this.filth));
    const bills = ids.map((id) => {
      const s = this.of(id), b = C.bill;
      const round = (n: number) => Math.round(n / b.roundTo) * b.roundTo;
      const total = Math.max(round(b.baseFee), round(s.dmgTaken + s.partsLost * b.dollarsPerPartLost));
      const n = Math.min(items.length, Math.max(b.minLines, Math.min(b.maxLines, b.minLines + Math.floor(total / 5000))));
      const chosen = shuffled(items).slice(0, n);
      const wsum = chosen.reduce((a, i) => a + i.weight, 0);
      const lines = chosen.map((i) => ({ text: i.text, amount: Math.max(b.roundTo, round((total * i.weight) / wsum)) }));
      lines[lines.length - 1]!.amount += total - lines.reduce((a, l) => a + l.amount, 0); // the lines add up to the total, exactly
      return { id, ...who(id), lines, total: lines.reduce((a, l) => a + l.amount, 0) };
    });
    return { awards: picked, bills, best: this.best };
  }
}
