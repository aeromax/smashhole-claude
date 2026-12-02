import { audioConfig as cfg } from '@smashhole/shared';

/**
 * Engine sound synthesized with Web Audio (no samples yet): two detuned sawtooths at the firing
 * frequency plus a sub-octave square, through a load-driven low-pass and a little distortion.
 */
export class GameAudio {
  private ctx?: AudioContext;
  private oscs: OscillatorNode[] = [];
  private filter?: BiquadFilterNode;
  private engineGain?: GainNode;
  private horn?: { osc: OscillatorNode[]; gain: GainNode };

  get state() { return this.ctx?.state ?? 'not started'; }

  /** Browsers only allow audio after a user gesture; call from the first key/click. */
  start() {
    if (this.ctx) return;
    const ctx = (this.ctx = new AudioContext());
    const master = ctx.createGain();
    master.gain.value = cfg.master;
    master.connect(ctx.destination);

    const engineBus = ctx.createGain();
    engineBus.gain.value = cfg.engine.volume;
    engineBus.connect(master);
    this.engineGain = ctx.createGain();
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.Q.value = 2;
    const shaper = ctx.createWaveShaper();
    shaper.curve = new Float32Array(256).map((_, i) => Math.tanh(((i / 255) * 2 - 1) * 2.5));
    this.filter.connect(shaper).connect(this.engineGain).connect(engineBus);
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

    const hornGain = ctx.createGain();
    hornGain.gain.value = 0;
    hornGain.connect(master);
    const hornOsc = [370, 466].map((f) => {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      o.connect(hornGain);
      o.start();
      return o;
    });
    this.horn = { osc: hornOsc, gain: hornGain };
  }

  update(rpm: number, throttle: number, horn: boolean) {
    const ctx = this.ctx;
    if (!ctx || !this.filter || !this.engineGain || !this.horn) return;
    const t = ctx.currentTime, k = cfg.engine.smoothing;
    const freq = (rpm / 60) * (cfg.engine.cylinders / 2);
    for (const o of this.oscs) o.frequency.setTargetAtTime(freq, t, k);
    const load = cfg.engine.idleLoad + (1 - cfg.engine.idleLoad) * throttle;
    this.filter.frequency.setTargetAtTime(cfg.engine.cutoffBase + cfg.engine.cutoffLoad * load * (rpm / 7000), t, k);
    this.engineGain.gain.setTargetAtTime(0.45 + 0.55 * load, t, k);
    this.horn.gain.gain.setTargetAtTime(horn ? 0.12 : 0, t, 0.01);
  }
}
