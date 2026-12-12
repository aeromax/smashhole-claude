import type * as THREE from 'three';
import { audioConfig as cfg, type CarDef } from '@smashhole/shared';

const rand = (a: number, b: number) => a + Math.random() * (b - a);
type P = THREE.Vector3;

/**
 * Recorded engine banks, served from content/cars/<id>/engine/ (built-in or uploaded in Car Prep): engine.json lists
 * looping layers, each recorded at one rpm. `/api/engines` lists the ids.
 */
interface Layer { file: string; rpm: number; loop: [number, number] }
interface Bank { engine: Layer[]; exhaust?: Layer[] }
interface Voice { rpm: number; src: AudioBufferSourceNode; gain: GainNode }

/** Per-layer weights for `rpm`: an equal-power crossfade between the two layers either side of it. */
export function layerWeights(rpms: number[], rpm: number): number[] {
  const w = rpms.map(() => 0);
  const hi = rpms.findIndex((r) => r > rpm);
  if (hi === 0) w[0] = 1;
  else if (hi < 0) w[rpms.length - 1] = 1;
  else {
    const x = (rpm - rpms[hi - 1]!) / (rpms[hi]! - rpms[hi - 1]!);
    w[hi - 1] = Math.cos((x * Math.PI) / 2);
    w[hi] = Math.sin((x * Math.PI) / 2);
  }
  return w;
}

/** Whine pitch tracks rpm; it's silent off the throttle and gets louder with revs (a blower spins with the crank). */
export function chargerWhine(rpm: number, throttle: number, c: NonNullable<CarDef['supercharger']>) {
  const lift = Math.max(0, (throttle - 0.15) / 0.85);
  return { freq: Math.min(9000, (c.order * rpm) / 60), gain: rpm > 0 ? c.level * lift * Math.min(1, rpm / 6000) : 0 };
}

/**
 * One Web Audio graph, four buses (SFX, Engine, Announcer, Voice). Everything is synthesized for now:
 * no samples ship yet. World sounds are HRTF-panned relative to the camera.
 */
export class GameAudio {
  /** `base`: the server origin that serves /content (the net endpoint). */
  private readonly base: string;
  constructor(base = '') { this.base = base; }

  private ctx?: AudioContext;
  private bus!: Record<'sfx' | 'engine' | 'announcer' | 'voice', GainNode>;
  private noise!: AudioBuffer;
  private oscs: OscillatorNode[] = [];
  private filter!: BiquadFilterNode;
  private engineGain!: GainNode;
  private readonly clips = new Map<string, AudioBuffer>();
  private announcerSrc?: AudioBufferSourceNode;
  private scrapeGain!: GainNode;
  /** The recorded engine in use; while undefined (no bank for this car, or still loading) the synth plays. */
  private sampled?: { engine: Voice[]; exhaust: Voice[]; out: GainNode };
  private engineId?: string;
  private enginePitch = 1;
  /** Supercharger whine: a sine (the whistle) and two detuned saws (the whine) through a tracking low-pass, plus a little air. */
  private whine!: { sine: OscillatorNode; saws: OscillatorNode[]; sineGain: GainNode; sawGain: GainNode; lp: BiquadFilterNode; air: BiquadFilterNode; airGain: GainNode; out: GainNode };

  /** The player's per-bus volume (settings), multiplied onto audio.json's mix. Applies before and after start(). */
  private readonly userVolume: Record<'sfx' | 'engine' | 'announcer' | 'voice', number> = { sfx: 1, engine: 1, announcer: 1, voice: 1 };
  setVolume(bus: keyof GameAudio['userVolume'], v: number) {
    this.userVolume[bus] = v;
    if (this.ctx) this.bus[bus].gain.value = cfg.buses[bus] * v;
  }

  get state() { return this.ctx?.state ?? 'not started'; }
  /** For voice: the shared context and the Voice bus (undefined until start()). */
  get context() { return this.ctx; }
  get voiceBus() { return this.ctx ? this.bus.voice : undefined; }
  get noiseBuffer() { return this.noise; }

  /** Browsers only allow audio after a user gesture; call from the first key/click. */
  start() {
    if (this.ctx) return;
    const ctx = (this.ctx = new AudioContext());
    const master = ctx.createGain();
    master.gain.value = cfg.master;
    master.connect(ctx.destination);
    this.bus = Object.fromEntries((['sfx', 'engine', 'announcer', 'voice'] as const).map((k) => {
      const g = ctx.createGain();
      g.gain.value = cfg.buses[k] * this.userVolume[k];
      g.connect(master);
      return [k, g];
    })) as typeof this.bus;

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // Engine: detuned sawtooths + sub square -> load low-pass -> soft clip.
    this.engineGain = ctx.createGain();
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.Q.value = 2;
    const shaper = ctx.createWaveShaper();
    shaper.curve = new Float32Array(256).map((_, i) => Math.tanh(((i / 255) * 2 - 1) * 2.5));
    this.filter.connect(shaper).connect(this.engineGain).connect(this.bus.engine);
    for (const [type, detune, gain] of [['sawtooth', -7, 0.5], ['sawtooth', 7, 0.5], ['square', -1200, 0.35]] as const) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.detune.value = detune;
      const g = ctx.createGain();
      g.gain.value = gain;
      osc.connect(g).connect(this.filter);
      osc.start();
      this.oscs.push(osc);
    }

    // Supercharger whine: silent until update() has a car with one.
    const [sine, ...saws] = (['sine', 'sawtooth', 'sawtooth'] as const).map((type, i) => {
      const o = ctx.createOscillator();
      o.type = type;
      o.detune.value = i === 2 ? 15 : 0; // the second saw beats against the first: that's the roughness of a whine
      o.start();
      return o;
    }) as [OscillatorNode, OscillatorNode, OscillatorNode];
    const [sineGain, sawGain, airGain, out] = [ctx.createGain(), ctx.createGain(), ctx.createGain(), ctx.createGain()] as const;
    const lp = ctx.createBiquadFilter(), air = ctx.createBiquadFilter();
    lp.type = 'lowpass'; air.type = 'bandpass'; air.Q.value = 1.5;
    out.gain.value = 0;
    sine.connect(sineGain).connect(out);
    for (const s of saws) s.connect(sawGain);
    sawGain.connect(lp).connect(out);
    const hiss = ctx.createBufferSource();
    hiss.buffer = this.noise; hiss.loop = true; hiss.start();
    hiss.connect(air).connect(airGain).connect(out);
    out.connect(this.bus.engine);
    this.whine = { sine, saws, sineGain, sawGain, lp, air, airGain, out };

    // Scrape: looping band-passed noise, gain driven by contact.
    const scrape = ctx.createBufferSource();
    scrape.buffer = this.noise;
    scrape.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 2400; bp.Q.value = 3;
    this.scrapeGain = ctx.createGain();
    this.scrapeGain.gain.value = 0;
    scrape.connect(bp).connect(this.scrapeGain).connect(this.bus.sfx);
    scrape.start();
  }

  /** Move the listener with the camera. */
  listen(camera: THREE.Camera) {
    const ctx = this.ctx;
    if (!ctx) return;
    const l = ctx.listener, t = ctx.currentTime;
    const e = camera.matrixWorld.elements;
    l.positionX.setValueAtTime(e[12]!, t); l.positionY.setValueAtTime(e[13]!, t); l.positionZ.setValueAtTime(e[14]!, t);
    l.forwardX.setValueAtTime(-e[8]!, t); l.forwardY.setValueAtTime(-e[9]!, t); l.forwardZ.setValueAtTime(-e[10]!, t);
    l.upX.setValueAtTime(e[4]!, t); l.upY.setValueAtTime(e[5]!, t); l.upZ.setValueAtTime(e[6]!, t);
  }

  private at(pos: P, bus: GainNode = this.bus.sfx) {
    const p = new PannerNode(this.ctx!, {
      panningModel: 'HRTF', distanceModel: 'inverse', refDistance: cfg.impact.refDistance, maxDistance: cfg.impact.maxDistance,
      positionX: pos.x, positionY: pos.y, positionZ: pos.z,
    });
    p.connect(bus);
    return p;
  }

  private noiseHit(out: AudioNode, type: BiquadFilterType, freq: number, q: number, gain: number, dur: number, delay = 0) {
    const ctx = this.ctx!, t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = rand(0.8, 1.2);
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(out);
    src.start(t, rand(0, 1.5), dur + 0.05);
  }

  /** Three layers (thud, crunch, debris rattle) scaled by impulse; every parameter is randomized so no two hits match. */
  impact(impulse: number, pos: P) {
    if (!this.ctx || impulse < cfg.impact.minImpulse) return;
    const k = Math.min(1, impulse / cfg.impact.fullImpulse);
    const out = this.at(pos);
    this.noiseHit(out, 'lowpass', rand(110, 190), 1, 0.9 * (0.3 + k), rand(0.25, 0.4));
    this.noiseHit(out, 'bandpass', rand(700, 1600), 1.4, 0.7 * k, rand(0.15, 0.3));
    if (k > 0.3) for (let i = 0; i < 4; i++) this.noiseHit(out, 'highpass', rand(3000, 6000), 2, 0.25 * k, 0.06, rand(0.05, 0.4));
  }

  glass(pos: P) {
    if (!this.ctx) return;
    const out = this.at(pos);
    this.noiseHit(out, 'highpass', 4000, 1, 0.6, 0.35);
    for (let i = 0; i < 8; i++) {
      const o = this.ctx.createOscillator(), g = this.ctx.createGain(), t = this.ctx.currentTime + rand(0, 0.5);
      o.frequency.value = rand(3000, 7000);
      g.gain.setValueAtTime(0.06, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      o.connect(g).connect(out);
      o.start(t); o.stop(t + 0.15);
    }
  }

  explosion(pos: P) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime, out = this.at(pos);
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(2500, t);
    f.frequency.exponentialRampToValueAtTime(60, t + 2.5);
    const g = ctx.createGain();
    g.gain.setValueAtTime(2.2, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 3);
    src.connect(f).connect(g).connect(out);
    src.start(t, 0, 3);
    const thump = ctx.createOscillator(), tg = ctx.createGain();
    thump.frequency.setValueAtTime(90, t);
    thump.frequency.exponentialRampToValueAtTime(30, t + 0.8);
    tg.gain.setValueAtTime(1.4, t);
    tg.gain.exponentialRampToValueAtTime(0.001, t + 1);
    thump.connect(tg).connect(out);
    thump.start(t); thump.stop(t + 1);
  }

  /** A tone with an attack/release envelope, optionally gliding; the building block of every horn. */
  private tone(out: AudioNode, type: OscillatorType, from: number, to: number, start: number, dur: number, gain: number) {
    const ctx = this.ctx!, t = ctx.currentTime + start;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(from, t);
    if (to !== from) o.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.02);
    g.gain.setValueAtTime(gain, t + Math.max(0.02, dur - 0.05));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t); o.stop(t + dur + 0.02);
    return o;
  }

  /**
   * Horns and the soundboard, all synthesized: the car's own horn (`default`), `clown`, `cucaracha`, `trombone`, `fart`.
   * `pos` puts it in the world (other players' horns); without it, it plays flat (your own).
   */
  horn(kind: string, pos?: P) {
    const ctx = this.ctx;
    if (!ctx) return;
    const out = pos ? this.at(pos) : this.bus.sfx;
    const T = (type: OscillatorType, f: number, t: number, d: number, g = 0.22, to = f) => this.tone(out, type, f, to, t, d, g);
    if (kind === 'clown') {
      T('square', 520, 0, 0.16, 0.2, 760); T('square', 520, 0.2, 0.16, 0.2, 760); T('triangle', 260, 0, 0.16, 0.2, 380); T('triangle', 260, 0.2, 0.16, 0.2, 380);
    } else if (kind === 'cucaracha') {
      // La Cucaracha: C C C F A, F F E E D D C
      const notes: [number, number][] = [[262, 0.1], [262, 0.1], [262, 0.1], [349, 0.3], [440, 0.45], [349, 0.3], [349, 0.1], [330, 0.1], [330, 0.1], [294, 0.1], [294, 0.1], [262, 0.5]];
      let t = 0;
      for (const [f, d] of notes) { T('sawtooth', f, t, d * 0.9, 0.16); T('square', f * 2, t, d * 0.9, 0.04); t += d + 0.03; }
    } else if (kind === 'trombone') {
      // Sad trombone: four falling notes, the last one a long slide down.
      [[233, 0.4], [220, 0.4], [208, 0.4]].forEach(([f, d], i) => T('sawtooth', f!, i * 0.45, d!, 0.2));
      const o = T('sawtooth', 196, 1.35, 1.2, 0.22, 150);
      const lfo = ctx.createOscillator(), lg = ctx.createGain();
      lfo.frequency.value = 6; lg.gain.value = 5;
      lfo.connect(lg).connect(o.frequency);
      lfo.start(ctx.currentTime + 1.35); lfo.stop(ctx.currentTime + 2.6);
    } else if (kind === 'fart') {
      const d = rand(0.55, 0.9), t = ctx.currentTime;
      const o = ctx.createOscillator(), g = ctx.createGain(), lfo = ctx.createOscillator(), lg = ctx.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(rand(90, 120), t);
      o.frequency.exponentialRampToValueAtTime(rand(38, 55), t + d);
      lfo.frequency.value = rand(24, 38); lg.gain.value = 18;
      lfo.connect(lg).connect(o.frequency);
      g.gain.setValueAtTime(0.35, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g).connect(out);
      o.start(t); lfo.start(t); o.stop(t + d); lfo.stop(t + d);
      this.noiseHit(out, 'bandpass', 220, 2, 0.35, d);
    } else {
      T('square', 370, 0, 0.5, 0.12); T('square', 466, 0, 0.5, 0.12);
    }
  }

  /** A short stinger before a spoken line, so cues read as the announcer even when the browser has no voice. */
  stinger() {
    if (!this.ctx) return;
    const out = this.bus.announcer;
    this.tone(out, 'triangle', 660, 660, 0, 0.09, 0.18);
    this.tone(out, 'triangle', 880, 880, 0.1, 0.14, 0.18);
  }

  /** Fetch (once) and play a recorded announcer clip on the Announcer bus. Resolves false if it couldn't be played. */
  async playClip(url: string): Promise<boolean> {
    const ctx = this.ctx;
    if (!ctx) return false;
    try {
      let buf = this.clips.get(url);
      if (!buf) { buf = await ctx.decodeAudioData(await (await fetch(url)).arrayBuffer()); this.clips.set(url, buf); }
      this.stopAnnouncer();
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.bus.announcer);
      src.start();
      this.announcerSrc = src;
      return true;
    } catch { return false; }
  }

  /** Cut off whatever the announcer is saying (a priority cue interrupts). */
  stopAnnouncer() {
    try { this.announcerSrc?.stop(); } catch { /* already finished */ }
    this.announcerSrc = undefined;
  }

  /** Fuse beep, quicker as the fuse burns. */
  beep(pos: P) {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain(), t = this.ctx.currentTime;
    o.type = 'square'; o.frequency.value = 1760;
    g.gain.setValueAtTime(0.25, t);
    g.gain.setValueAtTime(0, t + 0.07);
    o.connect(g).connect(this.at(pos));
    o.start(t); o.stop(t + 0.08);
  }

  /** The Crash Test Dumbass screams on the announcer bus. Returns the panner so it can follow the ragdoll. */
  scream(pos: P) {
    if (!this.ctx) return undefined;
    const ctx = this.ctx, t = ctx.currentTime, dur = rand(1.1, 1.7), base = rand(380, 560);
    const out = this.at(pos, this.bus.announcer);
    const o = ctx.createOscillator(), vib = ctx.createOscillator(), vg = ctx.createGain();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(base, t);
    o.frequency.linearRampToValueAtTime(base * 1.8, t + 0.15);
    o.frequency.linearRampToValueAtTime(base * 0.8, t + dur);
    vib.frequency.value = rand(6, 9); vg.gain.value = base * 0.06;
    vib.connect(vg).connect(o.frequency);
    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass'; formant.frequency.value = 1100; formant.Q.value = 4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.9, t + 0.05);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(formant).connect(g).connect(out);
    o.start(t); vib.start(t); o.stop(t + dur); vib.stop(t + dur);
    return out;
  }

  /** Swap to `carId`'s recorded engine (fading the old one out); the synth covers the gap and cars without a bank. */
  private async loadEngine(carId: string) {
    const ctx = this.ctx!;
    this.engineId = carId;
    const old = this.sampled;
    this.sampled = undefined;
    if (old) {
      old.out.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
      for (const v of [...old.engine, ...old.exhaust]) v.src.stop(ctx.currentTime + 0.5);
    }
    const dir = `${this.base}/content/cars/${carId}/engine/`;
    const res = await fetch(`${dir}engine.json`, { cache: 'no-cache' }).catch(() => undefined);
    if (!res?.ok || this.engineId !== carId) return; // no bank: the synth plays
    const bank = (await res.json()) as Bank;
    const out = ctx.createGain();
    out.connect(this.bus.engine);
    const voices = (layers: Layer[]) => Promise.all(layers.map(async (l): Promise<Voice> => {
      const src = ctx.createBufferSource();
      src.buffer = await ctx.decodeAudioData(await (await fetch(dir + l.file, { cache: 'no-cache' })).arrayBuffer());
      src.loop = true;
      [src.loopStart, src.loopEnd] = l.loop;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(out);
      return { rpm: l.rpm, src, gain };
    }));
    try {
      const [engine, exhaust] = await Promise.all([voices(bank.engine), voices(bank.exhaust ?? [])]);
      if (this.engineId !== carId) { out.disconnect(); return; } // swapped again while loading
      for (const v of [...engine, ...exhaust]) v.src.start();
      this.sampled = { engine, exhaust, out };
    } catch (e) { console.warn(`engine sound for ${carId} failed, using synth`, e); }
  }

  /** Drop the loaded engine so the next update() fetches it again (after Car Prep re-uploads it). */
  reloadEngine() { this.engineId = undefined; }

  private mix(voices: Voice[], rpm: number, level: number, t: number, k: number) {
    const w = layerWeights(voices.map((v) => v.rpm), rpm);
    voices.forEach((v, i) => {
      v.gain.gain.setTargetAtTime(w[i]! * level, t, k);
      v.src.playbackRate.setTargetAtTime(Math.min(3, Math.max(0.3, (this.enginePitch * rpm) / v.rpm)), t, k);
    });
  }

  private updateWhine(rpm: number, throttle: number, c?: CarDef['supercharger']) {
    const w = this.whine, t = this.ctx!.currentTime, k = cfg.engine.smoothing;
    const { freq, gain } = c ? chargerWhine(rpm, throttle, c) : { freq: 0, gain: 0 };
    w.out.gain.setTargetAtTime(gain * 0.12, t, k); // 0.12: level 1 sits about as loud as the engine layers
    if (!c) return;
    for (const o of [w.sine, ...w.saws]) o.frequency.setTargetAtTime(Math.max(20, freq), t, k);
    w.sineGain.gain.setTargetAtTime(1 - c.whine, t, k);
    w.sawGain.gain.setTargetAtTime(c.whine * 0.5, t, k);
    w.lp.frequency.setTargetAtTime(Math.min(9000, 1200 + freq * (1 + 4 * c.whine)), t, k); // more whine = more harmonics let through
    w.air.frequency.setTargetAtTime(Math.min(9000, 2 * freq + 300), t, k);
    w.airGain.gain.setTargetAtTime(c.whine * 0.3, t, k);
  }

  update(rpm: number, throttle: number, scrape: number, car?: Pick<CarDef, 'id' | 'engineSound' | 'enginePitch' | 'supercharger'>) {
    const ctx = this.ctx;
    if (!ctx) return;
    const sound = car && (car.engineSound ?? car.id);
    if (sound && sound !== this.engineId) void this.loadEngine(sound);
    this.enginePitch = car?.enginePitch ?? 1;
    const t = ctx.currentTime, k = cfg.engine.smoothing;
    const load = cfg.engine.idleLoad + (1 - cfg.engine.idleLoad) * throttle;
    const s = this.sampled;
    if (s) {
      const on = rpm > 0 ? 1 : 0;
      this.mix(s.engine, rpm, on * (0.6 + 0.4 * load), t, k);
      this.mix(s.exhaust, rpm, on * (0.3 + 0.7 * load), t, k);
    }
    this.updateWhine(rpm, throttle, car?.supercharger);
    const freq = (rpm / 60) * (cfg.engine.cylinders / 2);
    for (const o of this.oscs) o.frequency.setTargetAtTime(freq, t, k);
    this.filter.frequency.setTargetAtTime(cfg.engine.cutoffBase + cfg.engine.cutoffLoad * load * (rpm / 7000), t, k);
    this.engineGain.gain.setTargetAtTime(rpm > 0 && !s ? 0.45 + 0.55 * load : 0, t, k);
    this.scrapeGain.gain.setTargetAtTime(Math.min(0.5, scrape), t, 0.05);
  }
}
