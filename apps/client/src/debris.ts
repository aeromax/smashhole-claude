import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { damageConfig } from '@smashhole/shared';

interface Item { body: RAPIER.RigidBody; obj: THREE.Object3D; t: number; life: number }

/** Cosmetic, locally simulated rigid bodies (detached parts, wheels) with lifetimes and a body budget. */
export class Debris {
  private items: Item[] = [];
  private readonly world: RAPIER.World;
  private readonly scene: THREE.Scene;
  /** Other active dynamic bodies (cars, awake props) that share the budget with debris. */
  others: () => number = () => 0;
  constructor(world: RAPIER.World, scene: THREE.Scene) { this.world = world; this.scene = scene; }

  add(body: RAPIER.RigidBody, obj: THREE.Object3D, life = damageConfig.debrisSeconds) {
    obj.position.copy(body.translation());
    obj.quaternion.copy(body.rotation());
    obj.userData.moved?.();
    this.scene.add(obj);
    this.items.push({ body, obj, t: 0, life });
    // Oldest first when over the active dynamic body budget.
    while (this.items.length + this.others() > damageConfig.maxDynamicBodies && this.items.length) this.remove(this.items[0]!);
  }

  private remove(item: Item) {
    this.items.splice(this.items.indexOf(item), 1);
    if (this.world.getRigidBody(item.body.handle)) this.world.removeRigidBody(item.body);
    this.scene.remove(item.obj);
    item.obj.userData.removed?.();
  }

  get count() { return this.items.length; }

  update(dt: number) {
    for (const it of [...this.items]) {
      it.t += dt;
      if (it.t >= it.life) { this.remove(it); continue; }
      it.obj.position.copy(it.body.translation());
      it.obj.quaternion.copy(it.body.rotation());
      // Shrink away during the last second instead of popping.
      it.obj.scale.setScalar(Math.min(1, it.life - it.t));
      it.obj.userData.moved?.(); // batched prop pieces (carBatch.ts) copy the pose across
    }
  }
}
