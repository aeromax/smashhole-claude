import type { MapDef, Vec3 } from '@smashhole/shared';

// Turns map.json into plain boxes/wedges that both the physics world and the renderer build from.

export interface Box { center: Vec3; half: Vec3; yaw: number; kind: 'wall' | 'stand' }

export function arenaBoxes(map: MapDef): Box[] {
  const { radiusX, radiusZ, wallSegments, wallHeight, wallThickness } = map.arena;
  const boxes: Box[] = [];
  const point = (a: number) => [Math.cos(a) * radiusX, Math.sin(a) * radiusZ] as const;
  for (let i = 0; i < wallSegments; i++) {
    const [x0, z0] = point((i / wallSegments) * Math.PI * 2);
    const [x1, z1] = point(((i + 1) / wallSegments) * Math.PI * 2);
    const len = Math.hypot(x1 - x0, z1 - z0);
    boxes.push({
      center: [(x0 + x1) / 2, wallHeight / 2, (z0 + z1) / 2],
      half: [len / 2 + 0.05, wallHeight / 2, wallThickness / 2],
      yaw: Math.atan2(-(z1 - z0), x1 - x0),
      kind: 'wall',
    });
  }
  // Grandstands: stepped tiers rising away from the arena.
  for (const s of map.grandstands) {
    const [sx, , sz] = s.position;
    const back = [Math.sin(s.yaw + Math.PI), Math.cos(s.yaw + Math.PI)] as const; // away from arena
    for (let r = 0; r < s.rows; r++) {
      const h = 0.6 * (r + 1);
      boxes.push({
        center: [sx + back[0] * r * 1.1, h / 2, sz + back[1] * r * 1.1],
        half: [s.length / 2, h / 2, 0.55],
        yaw: s.yaw,
        kind: 'stand',
      });
    }
  }
  return boxes;
}

/** Wedge in local space: low edge at -length/2, high edge (vertical back face) at +length/2. */
export function rampPoints(r: MapDef['ramps'][number]): number[] {
  const w = r.width / 2, l = r.length / 2, h = r.height;
  return [-w, 0, -l, w, 0, -l, -w, 0, l, w, 0, l, -w, h, l, w, h, l];
}

export function yawQuat(yaw: number) {
  return { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
}
