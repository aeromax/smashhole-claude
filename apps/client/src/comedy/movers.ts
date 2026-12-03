import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { MapDef } from '@smashhole/shared';
import type { Rapier } from '../sim/world.ts';
import { moverPose } from '../sim/movers.ts';

/** The Junkyard's wrecking ball and crusher: kinematic bodies (they push cars, nothing pushes them) plus their meshes. */
export class Movers {
  private readonly parts: { m: MapDef['movers'][number]; body: RAPIER.RigidBody; mesh: THREE.Object3D; chain?: THREE.Mesh }[] = [];
  private readonly world: RAPIER.World;
  private readonly group = new THREE.Group();

  constructor(R: Rapier, world: RAPIER.World, scene: THREE.Scene, map: MapDef) {
    this.world = world;
    const steel = new THREE.MeshStandardMaterial({ color: 0x555a60, metalness: 0.8, roughness: 0.45 });
    for (const m of map.movers) {
      const at = moverPose(m, 0);
      const body = world.createRigidBody(R.RigidBodyDesc.kinematicPositionBased().setTranslation(at.x, at.y, at.z));
      if (m.kind === 'pendulum') {
        world.createCollider(R.ColliderDesc.ball(m.radius).setFriction(0.6), body);
        const ball = new THREE.Mesh(new THREE.SphereGeometry(m.radius, 24, 16), new THREE.MeshStandardMaterial({ color: 0x2b2b2b, metalness: 0.9, roughness: 0.35 }));
        const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 1, 6), steel);
        ball.castShadow = true;
        this.group.add(ball, chain);
        this.parts.push({ m, body, mesh: ball, chain });
      } else {
        world.createCollider(R.ColliderDesc.cuboid(...m.half).setFriction(0.8), body);
        const slab = new THREE.Mesh(new THREE.BoxGeometry(m.half[0] * 2, m.half[1] * 2, m.half[2] * 2), new THREE.MeshStandardMaterial({ color: 0xb08a1a, metalness: 0.5, roughness: 0.6 }));
        slab.castShadow = true;
        this.group.add(slab);
        this.parts.push({ m, body, mesh: slab });
      }
    }
    scene.add(this.group);
  }

  /** Move the bodies for the next physics step (kinematic: Rapier derives their velocity from the move). */
  step(t: number) { for (const { m, body } of this.parts) body.setNextKinematicTranslation(moverPose(m, t)); }

  /** Put the meshes where the clock says. */
  update(t: number) {
    for (const { m, mesh, chain } of this.parts) {
      const p = moverPose(m, t);
      mesh.position.set(p.x, p.y, p.z);
      if (chain && m.kind === 'pendulum') {
        const pivot = new THREE.Vector3(...m.pivot), ball = new THREE.Vector3(p.x, p.y, p.z);
        chain.position.copy(pivot).add(ball).multiplyScalar(0.5);
        chain.scale.y = pivot.distanceTo(ball);
        chain.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), ball.clone().sub(pivot).normalize());
      }
    }
  }

  dispose() {
    for (const { body } of this.parts) this.world.removeRigidBody(body);
    this.group.removeFromParent();
  }
}
