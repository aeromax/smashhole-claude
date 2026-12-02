import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, simplify, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { CarDefSchema, type CarDef } from '@smashhole/shared';

const builtIn = fileURLToPath(new URL('../../../content/cars', import.meta.url));
/** Where Car Prep publishes. In production point CARS_DIR at a persistent volume so published cars survive redeploys. */
export const publishDir = () => resolve(process.env.CARS_DIR ?? builtIn);
const dirs = () => [...new Set([builtIn, publishDir()])];
export const MAX_TRIANGLES = 60_000;

/** Every valid car.json, published cars overriding built-in ones with the same id. `v` busts the browser cache. */
export function listCars() {
  const out = new Map<string, { def: CarDef; v: number }>();
  for (const dir of dirs()) {
    if (!existsSync(dir)) continue;
    for (const id of readdirSync(dir)) {
      const file = `${dir}/${id}/car.json`;
      if (!existsSync(file)) continue;
      const parsed = CarDefSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
      if (!parsed.success) { console.warn(`Skipping ${file}: ${parsed.error.message}`); continue; }
      const glb = `${dir}/${id}/car.glb`;
      out.set(parsed.data.id, { def: parsed.data, v: Math.round(statSync(existsSync(glb) ? glb : file).mtimeMs) });
    }
  }
  return [...out.values()];
}

/** Path of a car's model, from whichever content dir has it. */
export function carModelPath(id: string) {
  if (!/^[a-z0-9-]+$/.test(id)) return null;
  return dirs().reverse().map((d) => `${d}/${id}/car.glb`).find(existsSync) ?? null;
}

const sha = (s: string) => createHash('sha256').update(s).digest();
/** Bearer token must equal ADMIN_PASSWORD. Admin is off entirely when it is unset. */
export function isAdmin(authorization: string | undefined) {
  const want = process.env.ADMIN_PASSWORD;
  const got = authorization?.replace(/^Bearer /, '');
  return Boolean(want && got && timingSafeEqual(sha(want), sha(got)));
}

/**
 * Car Prep publish: the glb carries its car.json in the scene's extras. Validate it, optimise the model (triangle
 * budget, meshopt compression) and write content/cars/<id>/car.glb + car.json.
 */
export async function publishCar(glb: Uint8Array): Promise<CarDef> {
  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]);
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
  const doc = await io.readBinary(glb);
  const scene = doc.getRoot().listScenes()[0];
  if (!scene) throw new Error('No scene in the model');
  const def = CarDefSchema.parse({ ...(scene.getExtras() as { smashhole?: object }).smashhole, model: 'car.glb' });
  scene.setExtras({});
  const nodes = new Set(doc.getRoot().listNodes().map((n) => n.getName()));
  const missing = [...def.parts.map((p) => p.node), ...def.wheels.map((w) => w.node)].filter((n) => n && !nodes.has(n));
  if (missing.length) throw new Error(`Model has no node for: ${missing.join(', ')}`);

  let tris = 0;
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) tris += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION')!.getCount()) / 3;
  if (tris > MAX_TRIANGLES) await doc.transform(weld(), simplify({ simplifier: MeshoptSimplifier, ratio: MAX_TRIANGLES / tris, error: 0.002 }));
  await doc.transform(dedup(), prune(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));

  const dir = `${publishDir()}/${def.id}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/car.glb`, await io.writeBinary(doc));
  writeFileSync(`${dir}/car.json`, `${JSON.stringify(def, null, 2)}\n`);
  return def;
}
