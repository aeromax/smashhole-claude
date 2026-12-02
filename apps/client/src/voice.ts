import * as THREE from 'three';
import { Room, RoomEvent, Track, createLocalAudioTrack, type LocalAudioTrack, type Participant, type RemoteTrack } from 'livekit-client';
import { voiceConfig as cfg } from '@smashhole/shared';
import type { GameAudio } from './audio.ts';

export type MicMode = 'open' | 'ptt';

/** Listener-side state of one remote voice. */
interface Voice {
  el: HTMLAudioElement;          // Chrome only feeds WebRTC audio into Web Audio while a media element plays it
  user: GainNode;                // mute / per-player volume
  panner: PannerNode;            // proximity
  dry: GainNode;                 // clean voice into the panner
  prox: GainNode;
  crackle: GainNode;             // engine-fire FX path
  radio: GainNode;               // walkie-talkie path
  out: GainNode;
  meter: AnalyserNode;
  onRadio: boolean;
}

export interface VoiceWorld {
  /** Where this player's voice comes from: their car, or their ragdoll while it flies. */
  positionOf(id: string): THREE.Vector3 | null;
  /** Wrecked or spectating players talk on radio only. */
  radioOnly(id: string): boolean;
  /** Engine on fire: their voice crackles. */
  burning(id: string): boolean;
}

/**
 * LiveKit voice: one mic track per player. Proximity voices are HRTF panners at the speaker's car (full volume within
 * 15 m, silent at 120 m). Holding radio sets a participant attribute, and listeners route that voice through a
 * band-passed, distorted walkie-talkie chain at full volume. All FX are applied by the listener.
 */
export class VoiceChat {
  readonly room = new Room({ adaptiveStream: false, dynacast: false });
  mic?: LocalAudioTrack;
  mode: MicMode = (localStorage.getItem('micMode') as MicMode | null) ?? cfg.defaultMode;
  readonly muted = new Set<string>();
  readonly volume = new Map<string, number>();
  speaking = new Set<string>();
  error = '';
  private voices = new Map<string, Voice>();
  private ctx: AudioContext;
  private bus: GainNode;
  private noise: AudioBuffer;
  private transmitting = false;
  private radioOn = false;
  private test?: { src: MediaStreamAudioSourceNode; meter: AnalyserNode; monitor: GainNode };

  constructor(audio: GameAudio) {
    audio.start();
    this.ctx = audio.context!;
    this.bus = audio.voiceBus!;
    this.noise = audio.noiseBuffer;
    this.room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub, p: Participant) => { if (track.kind === Track.Kind.Audio) this.addVoice(p.identity, track); });
    this.room.on(RoomEvent.TrackUnsubscribed, (_t, _pub, p: Participant) => this.removeVoice(p.identity));
    this.room.on(RoomEvent.ParticipantDisconnected, (p: Participant) => this.removeVoice(p.identity));
    this.room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => { this.speaking = new Set(speakers.map((s) => s.identity)); });
    this.room.on(RoomEvent.ParticipantAttributesChanged, (_c, p: Participant) => {
      const v = this.voices.get(p.identity);
      if (v && (p.attributes.radio === '1') !== v.onRadio) this.click();
    });
  }

  async connect(url: string, token: string) {
    await this.room.connect(url, token, { autoSubscribe: true });
    this.mic = await createLocalAudioTrack({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    await this.room.localParticipant.publishTrack(this.mic);
    await this.applyTransmit(false, false);
  }

  setMode(m: MicMode) { this.mode = m; localStorage.setItem('micMode', m); }

  /** Per frame: who is talking, on which channel, and where every voice sits. */
  update(ptt: boolean, radio: boolean, forcedRadio: boolean, world: VoiceWorld) {
    const wantRadio = radio || forcedRadio;
    const transmit = this.mode === 'open' || ptt || radio;
    if (transmit !== this.transmitting || wantRadio !== this.radioOn) void this.applyTransmit(transmit, wantRadio);
    const t = this.ctx.currentTime;
    for (const [id, v] of this.voices) {
      const p = world.positionOf(id);
      if (p) { v.panner.positionX.setTargetAtTime(p.x, t, 0.05); v.panner.positionY.setTargetAtTime(p.y, t, 0.05); v.panner.positionZ.setTargetAtTime(p.z, t, 0.05); }
      const lk = this.room.remoteParticipants.get(id);
      v.onRadio = lk?.attributes.radio === '1' || world.radioOnly(id);
      const burning = !v.onRadio && world.burning(id);
      v.prox.gain.setTargetAtTime(v.onRadio ? 0 : 1, t, 0.02);
      v.dry.gain.setTargetAtTime(burning ? 0 : 1, t, 0.02);
      v.crackle.gain.setTargetAtTime(burning ? 1 : 0, t, 0.02);
      v.radio.gain.setTargetAtTime(v.onRadio ? cfg.radio.gain : 0, t, 0.02);
      v.user.gain.setTargetAtTime(this.muted.has(id) ? 0 : this.volume.get(id) ?? 1, t, 0.02);
    }
  }

  /** RMS level (0..1) of a remote voice after all routing; used by tests and talk indicators. */
  level(id: string) {
    const v = this.voices.get(id);
    return v ? rms(v.meter) : 0;
  }

  /** Mic test: level meter plus hear-yourself loopback (use headphones). */
  micTest(on: boolean) {
    if (!on) { this.test?.monitor.disconnect(); this.test?.src.disconnect(); this.test = undefined; return; }
    if (!this.mic || this.test) return;
    const src = this.ctx.createMediaStreamSource(new MediaStream([this.mic.mediaStreamTrack]));
    const meter = this.ctx.createAnalyser();
    const monitor = this.ctx.createGain();
    monitor.gain.value = 0.8;
    src.connect(meter);
    src.connect(monitor).connect(this.bus);
    this.test = { src, meter, monitor };
  }
  get micLevel() { return this.test ? rms(this.test.meter) : 0; }

  disconnect() { void this.room.disconnect(); for (const id of [...this.voices.keys()]) this.removeVoice(id); }

  private async applyTransmit(transmit: boolean, radio: boolean) {
    this.transmitting = transmit;
    this.radioOn = radio;
    if (!this.mic) return;
    if (transmit) await this.mic.unmute(); else await this.mic.mute();
    await this.room.localParticipant.setAttributes({ radio: radio ? '1' : '0' });
  }

  private addVoice(id: string, track: RemoteTrack) {
    this.removeVoice(id);
    const ctx = this.ctx;
    const stream = new MediaStream([track.mediaStreamTrack]);
    const el = new Audio();
    el.srcObject = stream;
    el.muted = true;
    void el.play().catch(() => undefined);
    const src = ctx.createMediaStreamSource(stream);
    const user = ctx.createGain();
    const panner = new PannerNode(ctx, { panningModel: 'HRTF', distanceModel: 'linear', refDistance: cfg.fullVolumeMeters, maxDistance: cfg.silentMeters, rolloffFactor: 1 });
    const prox = ctx.createGain();
    const dry = ctx.createGain();
    const out = ctx.createGain();
    // Walkie-talkie: band-pass + soft clip, full volume, no panning.
    const hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: cfg.radio.lowHz });
    const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: cfg.radio.highHz });
    const clip = new WaveShaperNode(ctx, { curve: softClip(cfg.radio.drive) });
    const radio = new GainNode(ctx, { gain: 0 });
    // Engine-fire crackle: heavy clipping on the proximity voice.
    const crackleShaper = new WaveShaperNode(ctx, { curve: softClip(cfg.crackle.drive) });
    const crackle = new GainNode(ctx, { gain: 0 });
    const meter = ctx.createAnalyser();
    src.connect(user);
    user.connect(dry).connect(panner).connect(prox).connect(out);
    user.connect(crackleShaper).connect(new GainNode(ctx, { gain: 0.6 })).connect(crackle).connect(panner);
    user.connect(hp).connect(lp).connect(clip).connect(radio).connect(out);
    out.connect(this.bus);
    out.connect(meter);
    this.voices.set(id, { el, user, panner, dry, prox, crackle, radio, out, meter, onRadio: false });
  }

  private removeVoice(id: string) {
    const v = this.voices.get(id);
    if (!v) return;
    v.out.disconnect();
    v.el.srcObject = null;
    this.voices.delete(id);
  }

  /** Radio press/release click, heard through the radio chain. */
  private click() {
    const t = this.ctx.currentTime;
    const src = new AudioBufferSourceNode(this.ctx, { buffer: this.noise });
    const g = new GainNode(this.ctx, { gain: 0.5 });
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + cfg.radio.clickMs / 1000);
    src.connect(g).connect(this.bus);
    src.start(t, Math.random(), cfg.radio.clickMs / 1000 + 0.02);
  }
}

function softClip(drive: number) {
  return new Float32Array(512).map((_, i) => Math.tanh(((i / 511) * 2 - 1) * drive));
}

function rms(a: AnalyserNode) {
  const d = new Float32Array(a.fftSize);
  a.getFloatTimeDomainData(d);
  return Math.sqrt(d.reduce((s, x) => s + x * x, 0) / d.length);
}
