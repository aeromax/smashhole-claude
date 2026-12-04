import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { CarDefSchema } from '@smashhole/shared';
import { SAG, autoOrient, autoSplit, autoTag, bounds, buildCar, defaultSettings, detectWheels, importCar, importScene, livePieces, merge, newPiece, peakHp, powertrain, trisOf, wheelCenterAt, type Model } from './prep.ts';

async function load(id: string): Promise<Model> {
  const buf = readFileSync(new URL(`../../../../content/sources/${id}.glb`, import.meta.url));
  const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
  return importScene(gltf.scene);
}
const tags = (m: Model) => livePieces(m).map((p) => m.pieces[p]!.tag).filter(Boolean).sort();

describe('Car Prep pipeline', () => {
  it('derives the engine and gearing from horsepower, redline, gears and top speed', () => {
    const spec = { hp: 300, redlineRpm: 7000, gearCount: 6, shiftTime: 0.2, topSpeedKph: 250 };
    const p = powertrain(spec, 0.33);
    expect(peakHp(p.torqueCurve)).toBe(300);
    expect(powertrain({ ...spec, hp: 600 }, 0.33).torqueCurve[2]![1]).toBeCloseTo(2 * p.torqueCurve[2]![1], -1);
    expect(p.gears).toHaveLength(6);
    expect(p.gears[0]!).toBeGreaterThan(p.gears[5]! * 3);
    // Top gear at 95% of redline is the top speed.
    expect(((0.95 * 7000 * 2 * Math.PI) / 60 / (p.gears[5]! * p.finalDrive)) * 0.33 * 3.6).toBeCloseTo(250, 0);
    expect(powertrain({ ...spec, gearCount: 1 }, 0.33).gears).toHaveLength(1);
  });

  it('leaves the paint slot empty when the only material is textured, so the car keeps its texture', () => {
    const mesh = (mat: THREE.Material) => new THREE.Mesh(new THREE.BoxGeometry(), mat);
    const tex = new THREE.MeshStandardMaterial({ name: 'Atlas', map: new THREE.Texture() });
    expect(defaultSettings(importScene(mesh(tex))).paintMaterial).toBe('');
    expect(defaultSettings(importScene(mesh(new THREE.MeshStandardMaterial({ name: 'Mat1' })))).paintMaterial).toBe('Mat1');
    expect(defaultSettings(importScene(mesh(new THREE.MeshStandardMaterial({ name: 'CarPaint', map: new THREE.Texture() })))).paintMaterial).toBe('CarPaint');
  });

  it('orients a +X, centimetre, single-mesh download to 4.5 m facing +Z, ground below the origin', async () => {
    const m = await load('sedan');
    autoOrient(m, 4.5);
    const b = bounds(m), s = b.getSize(new THREE.Vector3());
    expect(s.z).toBeCloseTo(4.5, 3);
    expect(s.x).toBeLessThan(2.2);
    expect(b.min.y).toBeCloseTo(-0.75, 3);
    // Headlights ended up at the front.
    const head = m.materials.findIndex((x) => x.name === 'Headlight');
    const t = m.triMat.indexOf(head);
    expect(m.pos[m.index[t * 3]! * 3 + 2]!).toBeGreaterThan(2);
  });

  it('splits by material and island, then tags panels, glass, lights, bumpers and four wheels', async () => {
    const m = await load('sedan');
    autoOrient(m, 4.7);
    expect(autoSplit(m)).toBeGreaterThan(20);
    autoTag(m);
    const t = tags(m);
    for (const id of ['hood', 'trunk', 'door_FL', 'door_FR', 'door_RL', 'door_RR', 'glass_front', 'glass_rear', 'glass_left', 'glass_right',
      'light_FL', 'light_FR', 'light_RL', 'light_RR', 'bumper_F', 'bumper_R', 'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']) expect(t).toContain(id);
    const fl = detectWheels(m).find((w) => w.id === 'wheel_FL')!;
    expect(fl.center.x).toBeGreaterThan(0); // +x is the car's left
    expect(fl.center.z).toBeGreaterThan(0);
    expect(fl.radius).toBeCloseTo(0.33, 1);
  });

  it('a car-length piece tagged wheel (an "Underbody & Wheel Arches" mesh) is untagged, not merged into every wheel', async () => {
    const m = await load('shitbox');
    autoOrient(m, 3.9);
    autoSplit(m);
    autoTag(m);
    const shell = livePieces(m).reduce((a, b) => (trisOf(m, a).length > trisOf(m, b).length ? a : b));
    m.pieces[shell]!.tag = 'wheel';
    const ws = detectWheels(m);
    expect(ws.map((w) => w.id).sort()).toEqual(['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']);
    expect(m.pieces[shell]!.tag).toBe('');
  });

  it('builds a valid car.json with hull colliders and a mesh per part; untagged shell becomes body panels', async () => {
    const m = await load('shitbox');
    autoOrient(m, 3.9);
    autoSplit(m);
    autoTag(m);
    const { def, scene } = buildCar(m, { ...defaultSettings(m), drivetrain: 'FWD' as const, engineSound: 'shitbox', id: 'shitbox' });
    expect(def.paintMaterial).toBe('Body_Paint');
    expect(def.colliders).toHaveLength(4);
    expect([def.engineSound, def.enginePitch]).toEqual(['shitbox', undefined]);
    expect(buildCar(m, { ...defaultSettings(m), id: 'x', engineSound: '', enginePitch: 0.8 }).def).toMatchObject({ enginePitch: 0.8 });
    expect(def.wheels.filter((w) => w.steer).map((w) => w.part).sort()).toEqual(['wheel_FL', 'wheel_FR']);
    expect(def.wheels.filter((w) => w.drive).map((w) => w.part).sort()).toEqual(['wheel_FL', 'wheel_FR']); // FWD
    const ids = def.parts.map((p) => p.id);
    for (const id of ['body_front', 'body_rear', 'body_left', 'body_right', 'roof', 'hood', 'engine']) expect(ids).toContain(id);
    for (const p of def.parts) if (p.node) expect(scene.getObjectByName(p.node)).toBeDefined();
    for (const w of def.wheels) {
      const o = scene.getObjectByName(w.node!) as THREE.Mesh;
      o.geometry.computeBoundingBox();
      expect(o.geometry.boundingBox!.getCenter(new THREE.Vector3()).length()).toBeLessThan(0.02); // centred for spinning
    }
  });

  it('a clicked wheel centre overrides the detected one in car.json and the wheel mesh, and survives re-detect', async () => {
    const m = await load('shitbox');
    autoOrient(m, 3.9);
    autoSplit(m);
    autoTag(m);
    const auto = detectWheels(m).find((w) => w.id === 'wheel_FL')!.center;
    const s = { ...defaultSettings(m), drivetrain: 'FWD' as const, engineSound: 'shitbox', id: 'shitbox' };
    const at = auto.clone().add(new THREE.Vector3(0.03, 0.05, 0.1));
    s.wheelCenter.wheel_FL = at.toArray();
    detectWheels(m); // "Detect wheels" again
    const { def, scene } = buildCar(m, s);
    const w = def.wheels.find((x) => x.part === 'wheel_FL')!;
    expect(w.position[0]).toBeCloseTo(at.x, 3);
    expect(w.position[1]).toBeCloseTo(at.y + def.suspension.restLength * SAG, 3);
    expect(w.position[2]).toBeCloseTo(at.z, 3);
    const g = (scene.getObjectByName('wheel_FL') as THREE.Mesh).geometry;
    g.computeBoundingBox();
    expect(g.boundingBox!.getCenter(new THREE.Vector3()).add(at).distanceTo(auto)).toBeLessThan(1e-4); // mesh pivots on the override
  });

  it('wheelCenterAt puts x mid-tyre on the clicked side, even when one piece is the whole axle', async () => {
    const m = await load('shitbox');
    autoOrient(m, 3.9);
    autoSplit(m);
    autoTag(m);
    const ws = detectWheels(m);
    const fl = ws.find((w) => w.id === 'wheel_FL')!, fr = ws.find((w) => w.id === 'wheel_FR')!;
    merge(m, fl.piece, [fr.piece]); // a model that ships the front axle as one mesh
    const hitOnHub = fl.center.clone().setX(fl.center.x + 0.08);
    const c = wheelCenterAt(m, fl.piece, hitOnHub, fl.radius);
    expect(c.distanceTo(fl.center)).toBeLessThan(0.01);
  });

  it('paint-split moves triangles into a new tagged part', async () => {
    const m = await load('sedan');
    autoOrient(m, 4.7);
    autoSplit(m);
    autoTag(m);
    // Everything of the main shell ahead of the front wheels and above the bumper: a fender-ish chunk.
    const shell = m.piece[0]!;
    const sel = [];
    for (let t = 0; t < m.piece.length; t++) {
      const i = m.index[t * 3]! * 3;
      if (m.piece[t] === shell && m.pos[i + 2]! > 1.8 && m.pos[i]! > 0.5) sel.push(t);
    }
    expect(sel.length).toBeGreaterThan(10);
    newPiece(m, sel, 'fender_FL');
    const { def } = buildCar(m, { ...defaultSettings(m), id: 'sedan' });
    expect(def.parts.find((p) => p.id === 'fender_FL')?.type).toBe('fender');
  });

  it('finds six wheels on the garbage truck and steers only the front axle', async () => {
    const m = await load('garbage-truck');
    autoOrient(m, 8.4);
    autoSplit(m);
    autoTag(m);
    const { def } = buildCar(m, { ...defaultSettings(m), id: 'garbage-truck' });
    expect(def.wheels.map((w) => w.part).sort()).toEqual(['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RL2', 'wheel_RR', 'wheel_RR2']);
    expect(def.wheels.filter((w) => w.steer)).toHaveLength(2);
  });

  it('opens a published car for editing and rebuilds the same car from it', async () => {
    const dir = new URL('../../../../content/cars/muscle/', import.meta.url);
    const def = CarDefSchema.parse(JSON.parse(readFileSync(new URL('car.json', dir), 'utf8')));
    const buf = readFileSync(new URL('car.glb', dir));
    const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
    const { model, settings } = importCar(gltf.scene, def);
    expect(settings).toMatchObject({ id: 'muscle', hp: peakHp(def.torqueCurve), gearCount: def.gears.length, redlineRpm: def.redlineRpm, mass: def.mass, hullCount: def.colliders.length, paintMaterial: def.paintMaterial, engine: 'front', steerRear: false });
    const again = buildCar(model, settings).def;
    expect(again.parts.map((p) => p.id).sort()).toEqual(def.parts.map((p) => p.id).sort());
    expect(Math.abs(peakHp(again.torqueCurve) - settings.hp)).toBeLessThanOrEqual(1);
    for (const w of def.wheels) {
      const v = again.wheels.find((x) => x.node === w.node)!;
      expect(Math.hypot(...v.position.map((x, i) => x - w.position[i]!))).toBeLessThan(0.01);
      expect([v.radius, v.steer, v.drive]).toEqual([w.radius, w.steer, w.drive]);
    }
  });
});
