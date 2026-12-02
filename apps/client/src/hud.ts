import type { Car } from './car.ts';

/** Top-down damage silhouette: each part green -> red, missing parts drawn as gaps. */
export function drawDamage(canvas: HTMLCanvasElement, car: Car) {
  const g = canvas.getContext('2d')!;
  const { width: w, height: h } = canvas;
  g.clearRect(0, 0, w, h);
  const scale = Math.min(w / 2.4, h / 5);
  const color = (frac: number) => `hsl(${Math.round(120 * frac)}, 80%, 50%)`;
  const box = (cx: number, cz: number, sx: number, sz: number, frac: number) => {
    g.fillStyle = color(frac);
    // Car +X is its left; draw nose up with left on the left.
    g.fillRect(w / 2 - (cx + sx / 2) * scale, h / 2 - (cz + sz / 2) * scale, sx * scale, sz * scale);
  };
  for (const p of car.def.parts) {
    const st = car.states.get(p.id)!;
    if (st.gone || !p.box || p.type === 'glass' || p.type === 'light') continue;
    const [cx, , cz] = p.box.center, [sx, , sz] = p.box.size;
    box(cx, cz, Math.max(sx, 0.12), Math.max(sz, 0.12), st.health / st.maxHealth);
  }
  for (const wd of car.def.wheels) {
    const st = car.states.get(wd.part)!;
    if (!st.gone) box(wd.position[0] + Math.sign(wd.position[0]) * 0.12, wd.position[2], 0.22, wd.radius * 2, st.health / st.maxHealth);
  }
  const engine = [...car.states.values()].find((s) => s.type === 'engine')!;
  g.fillStyle = color(engine.health / engine.maxHealth);
  g.beginPath(); g.arc(w / 2, h / 2 - 1.45 * scale, 6, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#fff8'; g.stroke();
}
