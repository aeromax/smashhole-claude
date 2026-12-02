import type * as THREE from 'three';
import { audioConfig as cfg } from '@smashhole/shared';

const rand = (a: number, b: number) => a + Math.random() * (b - a);
type P = THREE.Vector3;

/**
 * One Web Audio graph, four buses (SFX, Engine, Announcer, Voice). Everything is synthesized for now:
 * no samples ship yet. World sounds are HRTF-panned relative to the camera.
 */
export class GameAudio {
  private ctx?: AudioContext;
  private bus!: Record<'sfx' | 'engine' | 'announcer' | 'voice', GainNode>;
  private noise!: AudioBuffer;
  private oscs: OscillatorNode[] = [];
  private filter!: BiquadFilterNode;
  private engineGain!: GainNode;
  private hornGain!: GainNode;
  private scrapeGain!: GainNode;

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
      g.gain.value = cfg.buses[k];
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

    this.hornGain = ctx.createGain();
    this.hornGain.gain.value = 0;
    this.hornGain.connect(this.bus.sfx);
    for (const f of [370, 466]) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      o.connect(this.hornGain);
      o.start();
    }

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

  update(rpm: number, throttle: number, horn: boolean, scrape: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime, k = cfg.engine.smoothing;
    const freq = (rpm / 60) * (cfg.engine.cylinders / 2);
    for (const o of this.oscs) o.frequency.setTargetAtTime(freq, t, k);
    const load = cfg.engine.idleLoad + (1 - cfg.engine.idleLoad) * throttle;
    this.filter.frequency.setTargetAtTime(cfg.engine.cutoffBase + cfg.engine.cutoffLoad * load * (rpm / 7000), t, k);
    this.engineGain.gain.setTargetAtTime(rpm > 0 ? 0.45 + 0.55 * load : 0, t, k);
    this.hornGain.gain.setTargetAtTime(horn ? 0.12 : 0, t, 0.01);
    this.scrapeGain.gain.setTargetAtTime(Math.min(0.5, scrape), t, 0.05);
  }
}
