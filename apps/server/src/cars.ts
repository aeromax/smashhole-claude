import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, simplify, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { CarDefSchema, type CarDef } from '@smashhole/shared';
import { parseEsgx, wav } from './esgx.ts';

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

const ID = /^[a-z0-9-]+$/;
/** Recorded engines a car can use (`engineSound`): every content dir's <id>/engine/engine.json. */
export function listEngines() {
  return [...new Set(dirs().flatMap((d) => (existsSync(d) ? readdirSync(d) : []).filter((id) => existsSync(`${d}/${id}/engine/engine.json`))))].sort();
}

/** Path of one engine-bank file, published dir first. */
export function enginePath(id: string, file: string) {
  if (!ID.test(id) || !/^((engine|exhaust)_\d+\.wav|engine\.json)$/.test(file)) return null;
  return dirs().reverse().map((d) => `${d}/${id}/engine/${file}`).find(existsSync) ?? null;
}

/**
 * Car Prep upload: decode a GT .esgx into <publishDir>/<id>/engine/<bank>_<rpm>.wav and list them in engine.json,
 * replacing that bank's previous layers. Returns the manifest.
 */
export function saveEngine(id: string, bank: 'engine' | 'exhaust', esgx: Uint8Array) {
  if (!ID.test(id)) throw new Error('Sound name: lowercase letters, digits and dashes only');
  const layers = parseEsgx(esgx);
  const dir = `${publishDir()}/${id}/engine`, manifest = `${dir}/engine.json`;
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (f.startsWith(`${bank}_`)) unlinkSync(`${dir}/${f}`);
  const man = (existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : { source: 'upload' }) as Record<string, unknown>;
  man[bank] = layers.map((l) => {
    const file = `${bank}_${l.rpm}.wav`;
    writeFileSync(`${dir}/${file}`, wav(l.pcm, l.rate));
    return { file, rpm: l.rpm, loop: l.loop.map((s) => Math.round(s * 1e5) / 1e5) };
  });
  writeFileSync(manifest, `${JSON.stringify(man, null, 1)}\n`);
  return man;
}

/**
 * Car Prep delete: remove a published car's model and car.json. An engine bank in the same folder stays, since other
 * cars may use it as their engineSound. Built-in cars (outside CARS_DIR) can't be deleted from here.
 */
export function deleteCar(id: string) {
  if (!ID.test(id)) throw new Error('Bad car id');
  const dir = `${publishDir()}/${id}`;
  if (!existsSync(`${dir}/car.json`)) throw new Error(listCars().some((c) => c.def.id === id) ? `${id} is built into the game and can't be deleted here` : `No car "${id}"`);
  for (const f of ['car.json', 'car.glb']) rmSync(`${dir}/${f}`, { force: true });
  if (!readdirSync(dir).length) rmdirSync(dir);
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
