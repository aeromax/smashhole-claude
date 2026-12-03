import { comedyConfig, type Cue } from '@smashhole/shared';
import type { GameAudio } from '../audio.ts';

/** Max one clip per `minGapSeconds`; a priority cue gets through (and cuts in) regardless. */
export function shouldPlay(cue: Cue, lastAtMs: number, nowMs: number, cfg = comedyConfig.announcer): boolean {
  return cfg.priority.includes(cue) || nowMs - lastAtMs >= cfg.minGapSeconds * 1000;
}

/** A random clip that isn't the one this cue played last (unless it's the only one). */
export function pickClip(clips: readonly string[], last: string | undefined, random: () => number = Math.random): string | undefined {
  const pool = clips.length > 1 ? clips.filter((c) => c !== last) : clips;
  return pool[Math.floor(random() * pool.length)];
}

/**
 * Plays announcer cues from the server. A cue with recorded clips (content/packs/announcer/<cue>/*.ogg) plays one;
 * otherwise the server's caption is shown and spoken by the browser's voice. Never the same clip twice in a row.
 */
export class Announcer {
  clips: Record<string, string[]> = {};
  /** Every cue that got through, newest last (for tests and the debug overlay). */
  readonly played: { cue: Cue; text: string; clip?: string }[] = [];
  private lastAt = -Infinity;
  private readonly lastClip = new Map<Cue, string>();
  private readonly audio: GameAudio;
  private readonly caption: (text: string) => void;

  constructor(audio: GameAudio, caption: (text: string) => void) { this.audio = audio; this.caption = caption; }

  async load(endpoint: string) {
    try { this.clips = (await (await fetch(`${endpoint}/api/announcer`)).json()) as Record<string, string[]>; } catch { this.clips = {}; }
  }

  cue(cue: Cue, text: string, endpoint = '', now = performance.now()) {
    if (!shouldPlay(cue, this.lastAt, now)) return false;
    if (comedyConfig.announcer.priority.includes(cue)) this.audio.stopAnnouncer();
    this.lastAt = now;
    const clip = pickClip(this.clips[cue] ?? [], this.lastClip.get(cue));
    this.played.push({ cue, text, clip });
    if (this.played.length > 50) this.played.shift();
    this.caption(text);
    if (clip) {
      this.lastClip.set(cue, clip);
      void this.audio.playClip(`${endpoint}${clip}`).then((ok) => { if (!ok) this.audio.speak(text); });
    } else { this.audio.stinger(); this.audio.speak(text); }
    return true;
  }
}
