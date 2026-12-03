// Generates content/maps/{suburbia,stunt-quarry,junkyard}/map.json: blockout geometry plus every placed prop.
// Run: node scripts/build-maps.ts. Edit the layout here, or hand-edit the JSON it writes.
import { writeFileSync } from 'node:fs';

type V3 = [number, number, number];
interface Block { center: V3; half: V3; rot?: V3; color: string; solid?: boolean }
interface Prop { type: string; position: V3; yaw?: number; group?: string; stage?: number }
const r2 = (n: number) => Math.round(n * 100) / 100;
const v = (x: number, y: number, z: number): V3 => [r2(x), r2(y), r2(z)];

function ringSpawns(radius: number, cx = 0, cz = 0) {
  return Array.from({ length: 8 }, (_, i) => {
    const a = (i / 8) * Math.PI * 2;
    return { position: v(cx + Math.cos(a) * radius, 1, cz + Math.sin(a) * radius), yaw: r2(Math.atan2(-Math.cos(a), -Math.sin(a))) };
  });
}

/** One prop per line inside arrays, so diffs stay readable. */
function write(file: string, map: Record<string, unknown>) {
  const body = Object.entries(map).map(([k, val]) => {
    if (Array.isArray(val) && val.length && typeof val[0] === 'object') return `  "${k}": [\n${val.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]`;
    return `  "${k}": ${JSON.stringify(val)}`;
  });
  writeFileSync(file, `{\n${body.join(',\n')}\n}\n`);
}

// ---- Suburbia: 400 x 400 m of cul-de-sac, a gas station, and nobody's insurance --------------
{
  const blocks: Block[] = [], props: Prop[] = [];
  const road = (cx: number, cz: number, hx: number, hz: number) => blocks.push({ center: v(cx, 0.01, cz), half: v(hx, 0.01, hz), color: '#3a3a3d', solid: false });
  for (const s of [-120, 0, 120]) { road(0, s, 200, 7); road(s, 0, 7, 200); }

  // Houses: a solid core you can't drive through, wrapped in breakable walls, with a roof. A fence and mailbox out front.
  const house = (x: number, z: number, facing: number) => {
    const roofColors = ['#7a3b2e', '#40464f', '#5d4a36', '#2f4f3a'];
    blocks.push({ center: v(x, 2.4, z), half: v(5.4, 2.4, 3.4), rot: v(0, facing, 0), color: '#4a3d33' });
    blocks.push({ center: v(x, 5.3, z), half: v(6.4, 0.5, 4.4), rot: v(0, facing, 0), color: roofColors[Math.abs(Math.round(x + z)) % 4]! });
    const c = Math.cos(facing), s = Math.sin(facing);
    const at = (lx: number, lz: number) => v(x + lx * c + lz * s, 0, z - lx * s + lz * c);
    for (const lx of [-3, 3]) props.push({ type: 'wall', position: at(lx, 3.75), yaw: r2(facing) }, { type: 'wall', position: at(lx, -3.75), yaw: r2(facing) });
    for (const lx of [-5.85, 5.85]) props.push({ type: 'wall', position: at(lx, 0), yaw: r2(facing + Math.PI / 2) });
    for (const lx of [-6, -2, 2, 6]) props.push({ type: 'fence', position: at(lx, 11), yaw: r2(facing) });
    props.push({ type: 'mailbox', position: at(8.5, 12), yaw: r2(facing) });
  };
  for (const bx of [-180, -60, 60, 180]) {
    for (const bz of [-180, -60, 60, 180]) {
      if (bx === 60 && bz === 60) continue; // gas station lot
      if (bx === -60 && bz === 60) continue; // park
      for (const dx of [-22, 22]) {
        house(bx + dx, bz - 28, 0);
        house(bx + dx, bz + 28, Math.PI);
      }
    }
  }

  // Gas station set piece: pumps chain, the canopy collapses, then the buried tank goes up.
  const gx = 60, gz = 60;
  for (const [px, pz] of [[-4, -2], [4, -2], [-4, 2], [4, 2]] as const) props.push({ type: 'gasPump', position: v(gx + px, 0, gz + pz), group: 'gas', stage: 0 });
  for (const [cx, cz] of [[-7, -4.5], [7, -4.5], [-7, 4.5], [7, 4.5]] as const) blocks.push({ center: v(gx + cx, 2.6, gz + cz), half: v(0.25, 2.6, 0.25), color: '#d8d8d8' });
  props.push({ type: 'canopy', position: v(gx, 5.2, gz), group: 'gas', stage: 1 });
  props.push({ type: 'fuelTank', position: v(gx, -1, gz), group: 'gas', stage: 2 });
  blocks.push({ center: v(gx, 0.02, gz), half: v(14, 0.02, 10), color: '#77777a', solid: false });
  // The shop behind it.
  blocks.push({ center: v(gx, 2.2, gz + 20), half: v(9, 2.2, 4), color: '#4a3d33' });
  blocks.push({ center: v(gx, 4.7, gz + 20), half: v(9.6, 0.3, 4.6), color: '#c23b22' });
  for (const lx of [-6, 0, 6]) props.push({ type: 'wall', position: v(gx + lx, 0, gz + 15.6) });
  props.push({ type: 'billboard', position: v(gx + 18, 0, gz - 8), yaw: r2(-Math.PI / 4) });
  for (let i = 0; i < 6; i++) props.push({ type: 'propane', position: v(gx - 16 + (i % 3) * 1.3, 0, gz + 12 + Math.floor(i / 3) * 1.3) });
  for (let i = 0; i < 5; i++) props.push({ type: 'explosiveBarrel', position: v(gx + 14 + i * 1.1, 0, gz + 12) });

  // Park: porta-john dominoes and a trebuchet aimed at the neighbours.
  for (let i = 0; i < 14; i++) props.push({ type: 'portaJohn', position: v(-80 + i * 2.1, 0, 52), yaw: 0 });
  props.push({ type: 'trebuchet', position: v(-60, 0, 80), yaw: r2(Math.PI) });
  blocks.push({ center: v(-60, 0.02, 60), half: v(28, 0.02, 28), color: '#4c8a3c', solid: false });

  // Construction lot along the main road: crates and pallets.
  for (let i = 0; i < 12; i++) props.push({ type: i % 3 ? 'crate' : 'pallet', position: v(-24 + (i % 4) * 1.6, 0, 18 + Math.floor(i / 4) * 1.6) });
  for (let i = 0; i < 4; i++) props.push({ type: 'crate', position: v(-24 + i * 1.6, 1.2, 18) });
  for (const z of [-170, -90, -30, 30, 90, 170]) props.push({ type: 'lightPole', position: v(9.5, 0, z) }, { type: 'lightPole', position: v(-9.5, 0, z) });
  for (const [x, z, yaw] of [[-100, 10, 0], [10, -100, 1.57], [130, -10, 0]] as const) props.push({ type: 'billboard', position: v(x, 0, z), yaw });

  write('content/maps/suburbia/map.json', {
    id: 'suburbia', name: 'Suburbia', blurb: 'A quiet street where nothing ever happens. Until you.',
    modes: ['wreck-the-world', 'free-roam', 'taxi'],
    ground: { size: 440, color: '#56703a' }, killY: -20,
    spawns: ringSpawns(16), blocks, props,
    // Fares wait on the roads and want to go to the far side of town.
    taxi: {
      pickups: [v(-60, 0, 0), v(60, 0, 0), v(0, 0, -60), v(0, 0, 60), v(-150, 0, 120), v(150, 0, -120), v(-120, 0, -60), v(120, 0, 150)],
      dropoffs: [v(-170, 0, 0), v(170, 0, 0), v(0, 0, -170), v(0, 0, 170), v(-120, 0, 120), v(120, 0, -120), v(-60, 0, -120), v(60, 0, 120)],
    },
  });
}

// ---- Stunt Quarry: 500 x 500 m pit of ramps, a loop, a half-pipe, and bowling for cars -------
{
  const blocks: Block[] = [], props: Prop[] = [];
  const rock = '#a0866a';
  for (const [x, z, hx, hz] of [[0, -255, 260, 6], [0, 255, 260, 6], [-255, 0, 6, 260], [255, 0, 6, 260]] as const) blocks.push({ center: v(x, 15, z), half: v(hx, 15, hz), color: rock });
  // Terraces along the walls.
  for (let i = 0; i < 6; i++) blocks.push({ center: v(-200 + i * 80, 3, -238), half: v(30, 3, 10), color: '#8f7a60' });

  // Loop: 32 slabs around a vertical circle, drifting sideways so the exit clears the entry.
  const L = { z0: -120, r: 9, w: 4, n: 32, drift: 10 };
  for (let i = 0; i < L.n; i++) {
    const th = ((i + 0.5) / L.n) * Math.PI * 2;
    const seg = (2 * Math.PI * L.r) / L.n;
    const x = -L.drift / 2 + (L.drift * i) / L.n;
    blocks.push({ center: v(x, L.r - (L.r + 0.25) * Math.cos(th), L.z0 + (L.r + 0.25) * Math.sin(th)), half: v(L.w, 0.25, seg / 2 + 0.08), rot: v(-th, 0, 0), color: '#d24a2a' });
  }

  // Half-pipe: a flat bottom and two quarter-pipes.
  const H = { x0: 130, z0: 0, r: 7, flat: 8, len: 22, n: 12 };
  blocks.push({ center: v(H.x0, -0.2, H.z0), half: v(H.flat / 2, 0.2, H.len), color: '#c9c3b4' });
  for (const side of [-1, 1]) {
    for (let i = 0; i < H.n; i++) {
      const a = ((i + 0.5) / H.n) * (Math.PI / 2);
      const seg = (Math.PI / 2 * H.r) / H.n;
      blocks.push({ center: v(H.x0 + side * (H.flat / 2 + (H.r + 0.25) * Math.sin(a)), H.r - (H.r + 0.25) * Math.cos(a), H.z0), half: v(seg / 2 + 0.06, 0.25, H.len), rot: v(0, 0, side * a), color: '#c9c3b4' });
    }
  }

  // Bowling lane and ten giant pins.
  blocks.push({ center: v(0, 0.02, 100), half: v(6, 0.02, 40), color: '#c49a5a', solid: false });
  const pinRows = [[0], [-1, 1], [-2, 0, 2], [-3, -1, 1, 3]];
  pinRows.forEach((row, r) => { for (const c of row) props.push({ type: 'bowlingPin', position: v(c * 2.1, 0, 135 + r * 3.2), group: 'pins-1' }); });

  // Explosive barrel pyramids (4-3-2-1).
  for (const [px, pz] of [[-90, -40], [70, 120], [-60, 150]] as const) {
    for (let layer = 0; layer < 4; layer++) {
      for (let i = 0; i < 4 - layer; i++) props.push({ type: 'explosiveBarrel', position: v(px + (i - (3 - layer) / 2) * 0.95, layer * 1.21, pz) });
    }
  }
  // Container dominoes, crate and tire stacks.
  for (let i = 0; i < 10; i++) props.push({ type: 'containerUp', position: v(-160 + i * 4.2, 0, 40), yaw: 0 });
  for (let i = 0; i < 9; i++) props.push({ type: 'crate', position: v(40 + (i % 3) * 1.25, Math.floor(i / 3) * 1.21, -60) });
  for (let i = 0; i < 8; i++) props.push({ type: 'tires', position: v(-40, i * 0.46, -70) }, { type: 'tires', position: v(-38.6, i * 0.46, -70) });
  for (let i = 0; i < 6; i++) props.push({ type: 'propane', position: v(170 + (i % 3) * 1.3, 0, -120 + Math.floor(i / 3) * 1.3) });

  write('content/maps/stunt-quarry/map.json', {
    id: 'stunt-quarry', name: 'Stunt Quarry', blurb: 'Half a square kilometre of gravel, ramps and bad decisions.',
    modes: ['free-roam', 'wreck-the-world'],
    ground: { size: 520, color: '#9a8a72' }, killY: -20,
    spawns: ringSpawns(20),
    ramps: [
      { position: [-120, 0, 40], yaw: 3.1416, width: 10, length: 36, height: 12 },
      { position: [-120, 0, -40], yaw: 0, width: 12, length: 30, height: 9 },
      { position: [60, 0, 30], yaw: 1.5708, width: 6, length: 9, height: 2 },
      { position: [-30, 0, -30], yaw: -0.8, width: 6, length: 12, height: 3.5 },
    ],
    blocks,
    props: [
      ...props,
      { type: 'catapult', position: [30, 0, -10], yaw: 0 },
      { type: 'catapult', position: [-10, 0, 40], yaw: 3.1416 },
    ],
  });
}

// ---- Junkyard: 300 x 300 m of car stacks, a wrecking-ball crane, a crusher and ramps made of other ramps ----
{
  const blocks: Block[] = [], props: Prop[] = [];
  const rust = ['#7d4b32', '#5b6770', '#8a7a3a', '#4b5b48', '#6e3b3b', '#9a9488'];
  const hash = (a: number, b: number) => Math.abs(Math.round(Math.sin(a * 12.9898 + b * 78.233) * 43758.5453)) % 1000;
  // Fence of stacked wrecks around the yard.
  for (const [x, z, hx, hz] of [[0, -155, 156, 3], [0, 155, 156, 3], [-155, 0, 3, 156], [155, 0, 3, 156]] as const) blocks.push({ center: v(x, 4, z), half: v(hx, 4, hz), color: '#5a4a3c' });

  // Car stacks: 2-4 flattened wrecks high, in rows with gaps, leaving the middle open for flags and spawns.
  for (const z of [-120, -80, 80, 120]) {
    for (let x = -130; x <= 130; x += 20) {
      if (Math.abs(x) < 16 || (z === 80 && x < -60 && x > -120)) continue; // the middle lane, and the crusher's yard
      const h = hash(x, z), n = 2 + (h % 3);
      for (let i = 0; i < n; i++) blocks.push({ center: v(x + ((h >> 2) % 3) - 1, 0.7 + i * 1.35, z), half: v(2.2, 0.65, 1.05), rot: v(0, ((h % 7) - 3) * 0.05 + (i % 2) * 0.1, 0), color: rust[(h + i) % rust.length]! });
    }
  }
  // Scrap piles: slopes you can drive up.
  for (const [x, z, yaw] of [[-100, -30, 0.5], [100, 30, 3.6], [-30, 100, 1.6], [40, -100, -1.2], [120, -60, 2.2], [-120, 40, -0.4]] as const) {
    blocks.push({ center: v(x, 1.2, z), half: v(6, 0.3, 9), rot: v(0.25, yaw, 0), color: '#6b5d4d' });
    blocks.push({ center: v(x, 0.5, z), half: v(5, 0.5, 6), rot: v(0, yaw, 0), color: '#55493d' });
  }
  // Crusher yard: a frame around the press.
  for (const [dx, dz] of [[-8, -8], [8, -8], [-8, 8], [8, 8]] as const) blocks.push({ center: v(-90 + dx, 4, 80 + dz), half: v(0.8, 4, 0.8), color: '#c9a227' });
  blocks.push({ center: v(-90, 8.4, 80), half: v(9.5, 0.6, 9.5), color: '#c9a227' });
  // Crane: a tower, a boom and the chain's pivot at its tip.
  blocks.push({ center: v(70, 14, 0), half: v(1.4, 14, 1.4), color: '#d9a21b' });
  blocks.push({ center: v(50, 28.5, 0), half: v(21, 0.9, 1), color: '#d9a21b' });
  blocks.push({ center: v(70, 1, 0), half: v(5, 1, 5), color: '#4a4a4a' });
  // Open ground for the middle: a few tire stacks, crates, barrels and explosive barrels to wreck.
  for (let i = 0; i < 8; i++) props.push({ type: 'tires', position: v(-40, i * 0.46, -30) }, { type: 'tires', position: v(-38.6, i * 0.46, -30) });
  for (let i = 0; i < 9; i++) props.push({ type: 'crate', position: v(30 + (i % 3) * 1.25, Math.floor(i / 3) * 1.21, -40) });
  for (let i = 0; i < 6; i++) props.push({ type: 'barrel', position: v(-20 + (i % 3) * 1.1, 0, 40 + Math.floor(i / 3) * 1.1) });
  for (const [px, pz] of [[-60, -60], [60, 60], [20, 60]] as const) {
    for (let layer = 0; layer < 3; layer++) for (let i = 0; i < 3 - layer; i++) props.push({ type: 'explosiveBarrel', position: v(px + (i - (2 - layer) / 2) * 0.95, layer * 1.21, pz) });
  }
  for (let i = 0; i < 6; i++) props.push({ type: 'pallet', position: v(-10 + (i % 3) * 1.6, 0, -50 + Math.floor(i / 3) * 1.4) });

  write('content/maps/junkyard/map.json', {
    id: 'junkyard', name: 'Junkyard', blurb: 'Every car you have ever hated, stacked. A crane with opinions.',
    modes: ['free-roam', 'ctf', 'juggernaut', 'infection', 'taxi'],
    ground: { size: 320, color: '#6e6554' }, killY: -20,
    spawns: ringSpawns(22),
    ramps: [
      { position: [-60, 0, -20], yaw: 1.5708, width: 8, length: 14, height: 3 },
      { position: [60, 0, -50], yaw: -1.5708, width: 8, length: 14, height: 3 },
      { position: [0, 0, 60], yaw: 3.1416, width: 8, length: 16, height: 4 },
      { position: [-20, 0, -90], yaw: 0, width: 8, length: 12, height: 2.5 },
    ],
    blocks, props,
    movers: [
      { kind: 'pendulum', pivot: v(30, 27.6, 0), length: 24.8, radius: 2.4, amplitudeDeg: 50, periodSeconds: 6, phase: 0, axis: 'z' },
      { kind: 'press', center: v(-90, 0.9, 80), half: v(5.5, 0.9, 5.5), rise: 6, periodSeconds: 5, phase: 0 },
    ],
    taxi: {
      pickups: [v(-100, 0, 0), v(100, 0, 0), v(0, 0, -100), v(-40, 0, 60), v(40, 0, -60), v(-110, 0, -100), v(110, 0, 100), v(0, 0, 140)],
      dropoffs: [v(-140, 0, -20), v(140, 0, 20), v(30, 0, 100), v(-30, 0, -140), v(-110, 0, 100), v(110, 0, -100), v(0, 0, 20), v(60, 0, -20)],
    },
  });
}
