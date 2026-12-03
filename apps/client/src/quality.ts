import type { QualityName } from '@smashhole/shared';

/**
 * The first-launch benchmark: start at the top preset, and every `seconds` of measured play step down one while the
 * average is under `target`. The first `warmup` seconds of each step don't count (shader compiles, texture uploads),
 * and a hidden tab pauses the clock instead of reading as a slow GPU.
 */
export class AutoQuality {
  quality: QualityName;
  settled = false;
  private t = 0;
  private frames = 0;
  private warm = 0;
  private readonly order: readonly QualityName[];
  private readonly seconds: number;
  private readonly target: number;
  private readonly warmup: number;
  constructor(start: QualityName, order: readonly QualityName[], seconds: number, target: number, warmup: number) {
    this.quality = start; this.order = order; this.seconds = seconds; this.target = target; this.warmup = warmup;
  }
  /** Feed one frame's real duration. Returns the new preset when it steps down. */
  frame(realDt: number, hidden = false): QualityName | undefined {
    if (this.settled || hidden) return undefined;
    if ((this.warm += realDt) < this.warmup) return undefined;
    this.t += realDt; this.frames++;
    if (this.t < this.seconds) return undefined;
    const fps = this.frames / this.t;
    const idx = this.order.indexOf(this.quality);
    this.t = 0; this.frames = 0; this.warm = 0;
    if (fps < this.target && idx > 0) return (this.quality = this.order[idx - 1]!);
    this.settled = true;
    return undefined;
  }
}
