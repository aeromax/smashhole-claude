import RAPIER from '@dimforge/rapier3d-compat';
import { groundConfig, type MapDef, type PhysicsConfig } from '@smashhole/shared';
import { arenaBoxes, eulerQuat, plateSegments, rampPoints, yawQuat } from './layout.ts';

export type Rapier = typeof RAPIER;
export { RAPIER };

export async function initRapier(): Promise<Rapier> {
  await RAPIER.init();
  return RAPIER;
}

export const HAY_BALE = { radius: 0.75, halfLength: 0.7, mass: 250 };

export function createWorld(R: Rapier, cfg: PhysicsConfig) {
  const world = new R.World({ x: 0, y: cfg.gravity, z: 0 });
  world.timestep = 1 / cfg.fixedHz;
  return world;
}

/** Top of the slab under deformable terrain: twice as deep as the deepest hole any surface allows (mud: 0.7 m). */
const TERRAIN_CATCH_TOP = -2 * Math.max(...Object.values(groundConfig.surfaces).map((s) => s.maxDepth));

/** Static colliders for one map on a single fixed body, plus loose hay bales and The Plate's ring colliders. */
export function buildMapPhysics(R: Rapier, world: RAPIER.World, map: MapDef) {
  const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
  const floor = map.arena ? Math.max(300, map.arena.radiusX + 20, map.arena.radiusZ + 20) : map.ground ? map.ground.size / 2 : 0;
  const slab = (x0: number, x1: number, z0: number, z1: number, top = 0) => {
    if (x1 > x0 && z1 > z0) world.createCollider(R.ColliderDesc.cuboid((x1 - x0) / 2, 0.5, (z1 - z0) / 2).setTranslation((x0 + x1) / 2, top - 0.5, (z0 + z1) / 2).setFriction(1), ground);
  };
  const terrain = map.terrain;
  if (floor && !terrain) slab(-floor, floor, -floor, floor);
  else if (terrain) {
    // Four slabs around the terrain rectangle so the heightfield tiles are the only floor inside it.
    const { center: [cx, cz], size: [sx, sz] } = terrain;
    const [ax0, ax1, az0, az1] = [cx - sx / 2, cx + sx / 2, cz - sz / 2, cz + sz / 2];
    if (floor) {
      slab(-floor, ax0, -floor, floor);
      slab(ax1, floor, -floor, floor);
      slab(ax0, ax1, -floor, az0);
      slab(ax0, ax1, az1, floor);
    }
    // Heightfield tiles have no thickness: this catches whatever (debris, props without CCD) tunnels through them.
    slab(ax0, ax1, az0, az1, TERRAIN_CATCH_TOP);
  }
  for (const b of map.blocks) {
    if (b.solid) world.createCollider(R.ColliderDesc.cuboid(...b.half).setTranslation(...b.center).setRotation(eulerQuat(b.rot)).setFriction(b.friction), ground);
  }
  for (const t of map.trimeshes) {
    world.createCollider(R.ColliderDesc.trimesh(new Float32Array(t.vertices), new Uint32Array(t.indices), R.TriMeshFlags.FIX_INTERNAL_EDGES).setFriction(t.friction), ground);
  }
  for (const h of map.hulls) {
    const hull = R.ColliderDesc.convexHull(new Float32Array(h.points));
    if (hull) world.createCollider(hull.setFriction(h.friction), ground); // flat or degenerate hulls are skipped
  }
  for (const b of map.arena ? arenaBoxes(map) : []) {
    world.createCollider(R.ColliderDesc.cuboid(...b.half).setTranslation(...b.center).setRotation(yawQuat(b.yaw)).setFriction(0.4), ground);
  }
  for (const r of map.ramps) {
    const hull = R.ColliderDesc.convexHull(new Float32Array(rampPoints(r)));
    if (!hull) throw new Error('ramp hull failed');
    world.createCollider(hull.setTranslation(...r.position).setRotation(yawQuat(r.yaw)).setFriction(0.9), ground);
  }
  if (map.plate) {
    const t = map.plate.thickness / 2;
    world.createCollider(R.ColliderDesc.cylinder(t, map.plate.coreRadius).setTranslation(0, -t, 0).setFriction(1), ground);
  }
  const rings: RAPIER.Collider[][] = Array.from({ length: map.plate?.rings ?? 0 }, () => []);
  for (const s of plateSegments(map)) {
    rings[s.ring]!.push(world.createCollider(R.ColliderDesc.cuboid(...s.half).setTranslation(...s.center).setRotation(yawQuat(s.yaw)).setFriction(1), ground));
  }

  const bales = map.hayBales.map(([x, , z], i) => {
    const body = world.createRigidBody(
      R.RigidBodyDesc.dynamic().setTranslation(x, HAY_BALE.radius, z).setRotation(yawQuat(i * 1.3)),
    );
    // Round bale lying on its side: cylinder axis along local X.
    world.createCollider(
      R.ColliderDesc.cylinder(HAY_BALE.halfLength, HAY_BALE.radius)
        .setRotation({ x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 })
        .setMass(HAY_BALE.mass)
        .setFriction(0.8),
      body,
    );
    return body;
  });

  return {
    bales, rings, groundBody: ground,
    dispose() { world.removeRigidBody(ground); for (const b of bales) world.removeRigidBody(b); },
  };
}
