import type { StatMsg } from '@smashhole/shared';

export interface CarSample { dt: number; grounded: number; upY: number; speed: number; burning: boolean }

/**
 * The stats only the driver can see (SPEC "Stats tracked per round"): longest airtime, flips, parts lost, time on fire
 * and distance driven in reverse. `take()` hands the server what's new since the last report.
 */
export class DriverStats {
  private air = 0;
  private best = 0;
  private upside = 0;
  private flipped = false;
  private flips = 0;
  private parts = 0;
  private fire = 0;
  private reverse = 0;

  update(s: CarSample) {
    // Airtime: every wheel off the ground. Counted when the car lands, so a launch that never lands isn't a record.
    if (s.grounded === 0) this.air += s.dt;
    else { if (this.air >= 0.5) this.best = Math.max(this.best, this.air); this.air = 0; }
    // A flip is the roof pointing at the ground for a moment; it counts once until the car is back on its wheels.
    if (s.upY < 0) { this.upside += s.dt; if (this.upside > 0.25 && !this.flipped) { this.flipped = true; this.flips++; } }
    else { this.upside = 0; if (s.upY > 0.3) this.flipped = false; }
    if (s.burning) this.fire += s.dt;
    if (s.speed < -0.5) this.reverse += -s.speed * s.dt;
  }
  partLost() { this.parts++; }

  /** What changed since the last call, or null if nothing did. */
  take(): StatMsg | null {
    const m: StatMsg = {};
    if (this.best > 0) m.air = round(this.best);
    if (this.flips) m.flips = this.flips;
    if (this.parts) m.parts = this.parts;
    if (this.fire > 0.05) m.fire = round(this.fire);
    if (this.reverse > 0.5) m.reverse = round(this.reverse);
    this.best = 0; this.flips = 0; this.parts = 0; this.fire = 0; this.reverse = 0;
    return Object.keys(m).length ? m : null;
  }
}
const round = (n: number) => Math.round(n * 100) / 100;
