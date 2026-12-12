import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { CarDef } from '@smashhole/shared';
import { createRenderer, createScene } from '../render/arena.ts';
import { initRapier } from '../sim/world.ts';
import { endpoint } from '../net/session.ts';
import { parseCarAsset } from '../carAsset.ts';
import { TestBay } from './bay.ts';
import * as prep from './prep.ts';

const $ = <T extends HTMLElement = HTMLInputElement>(s: string) => document.querySelector<T>(s)!;
/** Names come from the imported file: escape before they go into HTML. */
// Inputs show imperial; settings and car.json stay SI (m, kg, km/h). Shown value = SI value * factor.
const FT = 3.28084, IN = 39.3701, LB = 2.20462, MPH = 0.621371;
const lengthM = () => Number($<HTMLInputElement>('#length').value) / FT;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const status = (text: string, kind: '' | 'ok' | 'bad' = '') => { const el = $('#status'); el.textContent = text; el.className = kind; };

// ---- Sign in -----------------------------------------------------------------------------------------------------
let password = sessionStorage.getItem('adminPassword') ?? '';
const auth = () => ({ Authorization: `Bearer ${password}` });
async function signIn(pw: string) {
  const r = await fetch(`${endpoint}/api/admin/login`, { method: 'POST', headers: { Authorization: `Bearer ${pw}` } });
  if (r.status === 204) { password = pw; sessionStorage.setItem('adminPassword', pw); $('#login').remove(); return true; }
  $('#login-error').textContent = r.status === 503 ? 'Admin is off: set ADMIN_PASSWORD on the server.' : 'Wrong password.';
  return false;
}
$('#login form').addEventListener('submit', (e) => { e.preventDefault(); void signIn($('#admin-password').value); });
if (password) void signIn(password);

// ---- Viewport ----------------------------------------------------------------------------------------------------
const canvas = $<HTMLCanvasElement>('#canvas');
const renderer = createRenderer(canvas);
const studio = createScene(renderer);
const { scene } = studio;
void studio.lightMap('studio');
const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 2000);
camera.position.set(6, 3.5, 7);
const orbit = new OrbitControls(camera, canvas);
orbit.target.set(0, 0, 0);
scene.add(new THREE.GridHelper(20, 40, 0x666666, 0x333333).translateY(-prep.RIDE_HEIGHT));
scene.add(new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, -prep.RIDE_HEIGHT + 0.01, 3), 2.5, 0xffb020, 0.5, 0.3));
const wrapper = new THREE.Group(); // the imported scene as loaded, re-oriented: the "materials" view
wrapper.matrixAutoUpdate = false;
scene.add(wrapper);
const overlay = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
scene.add(overlay);
// Selected pieces, over both views and through other parts: a see-through fill plus their edges.
const highlight = new THREE.Group();
const hlFill = new THREE.MeshBasicMaterial({ color: 0xff2bd6, transparent: true, opacity: 0.35, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
const hlEdge = new THREE.LineBasicMaterial({ color: 0xffe14d, depthTest: false, transparent: true });
// Painted triangles: red on the surface (pulled slightly forward), so they show over the materials view too.
const hlPaint = new THREE.MeshBasicMaterial({ color: 0xff2020, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
scene.add(highlight);
function drawHighlight() {
  for (const o of highlight.children as (THREE.Mesh | THREE.LineSegments)[]) o.geometry.dispose();
  highlight.clear();
  if (!model) return;
  const src = overlay.geometry.getAttribute('position').array as Float32Array;
  const tris = (keep: (t: number) => boolean) => {
    const out: number[] = [];
    for (let t = 0; t < model!.piece.length; t++) if (keep(t)) for (let k = 0; k < 9; k++) out.push(src[t * 9 + k]!);
    return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  };
  if (paint.size) { const p = new THREE.Mesh(tris((t) => paint.has(t)), hlPaint); p.renderOrder = 2; highlight.add(p); }
  if (!selected.size) return;
  const g = tris((t) => selected.has(model!.piece[t]!));
  const fill = new THREE.Mesh(g, hlFill), edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 35), hlEdge);
  fill.renderOrder = edges.renderOrder = 3;
  highlight.add(fill, edges);
}
const extras = new THREE.Group(); // wheel markers, colliders, centre of mass
scene.add(extras);
const comMarker = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff2bd6, depthTest: false }));
comMarker.renderOrder = 5;
const gizmo = new TransformControls(camera, canvas);
gizmo.addEventListener('dragging-changed', (e) => { orbit.enabled = !e.value; if (!e.value && moving) drawExtras(); });
// The gizmo drags the centre of mass, or a wheel ring while that wheel's Move is on.
gizmo.addEventListener('objectChange', () => {
  const o = gizmo.object;
  if (moving && o) settings.wheelCenter[moving] = o.position.toArray().map((x) => Math.round(x * 1000) / 1000) as [number, number, number];
  else { settings.centerOfMass = comMarker.position.toArray().map(r2) as prep.Settings['centerOfMass']; syncInputs(); }
});
scene.add(gizmo.getHelper());

function resize() {
  const r = canvas.parentElement!.getBoundingClientRect();
  renderer.setSize(r.width, r.height, false);
  camera.aspect = r.width / r.height; camera.updateProjectionMatrix();
  bay?.cam.resize(r.width / r.height);
}
addEventListener('resize', resize);

// ---- State -------------------------------------------------------------------------------------------------------
let model: prep.Model | null = null;
let source: THREE.Object3D | null = null;
let orient = new THREE.Matrix4();
let settings: prep.Settings;
const selected = new Set<number>();   // pieces
let paint = new Set<number>();        // paint-split triangles
let tool: 'select' | 'brush' | 'box' | 'orbit' = 'select';
let neighbours: ((t: number) => Set<number>) | null = null;
let centroids = new Float32Array(), normals = new Float32Array();
let wheels: prep.WheelInfo[] = [];
let placing: string | null = null; // wheel id waiting for a click on the model
let moving: string | null = null; // wheel id whose ring the gizmo drags
const r2 = (x: number) => Math.round(x * 100) / 100;
Object.assign(window, { __carprep: { camera, get model() { return model; }, get settings() { return settings; }, get wheels() { return wheels; }, get bay() { return bay; }, prep } });

const TAGS = ['', 'hood', 'trunk', 'door_FL', 'door_FR', 'door_RL', 'door_RR', 'bumper_F', 'bumper_R', 'fender_FL', 'fender_FR', 'fender_RL', 'fender_RR',
  'spoiler', 'glass_front', 'glass_rear', 'glass_left', 'glass_right', 'light_FL', 'light_FR', 'light_RL', 'light_RR', 'wheel'];
const tagOptions = (cur: string) => [...new Set([...TAGS, cur])].map((t) => `<option value="${esc(t)}"${t === cur ? ' selected' : ''}>${esc(t) || 'body (auto)'}</option>`).join('');
$('#newtag').innerHTML = tagOptions('hood');

// ---- Import ------------------------------------------------------------------------------------------------------
async function loadFile(file: File) {
  status(`Loading ${file.name}…`);
  const buf = await file.arrayBuffer();
  const root = /\.fbx$/i.test(file.name) ? new FBXLoader().parse(buf, '') : (await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(buf, '')).scene;
  model = prep.importScene(root);
  orient = prep.autoOrient(model, lengthM());
  settings = prep.defaultSettings(model);
  prep.autoSplit(model);
  prep.autoTag(model);
  const id = file.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'new-car';
  Object.assign(settings, { id, name: id.replace(/(^|-)(\w)/g, (_, s: string, c: string) => `${s ? ' ' : ''}${c.toUpperCase()}`) });
  opened(root, file.name);
}
/** A model and its settings are in: reset the editor around them. */
// Unsaved work guard: once a model is open, reloading or leaving asks first, until it's published with no edits since.
let unsaved = false;
addEventListener('beforeunload', (e) => { if (unsaved) e.preventDefault(); });
document.addEventListener('change', () => { if (model) unsaved = true; });
canvas.addEventListener('pointerdown', () => { if (model) unsaved = true; });
function opened(root: THREE.Object3D, label: string) {
  unsaved = true;
  source = root;
  wrapper.clear(); wrapper.add(root);
  wheels = prep.detectWheels(model!);
  selected.clear(); paint.clear(); neighbours = null; placing = null; moving = null;
  $('#paintmat').innerHTML = `<option value="">None: keep the model's own materials</option>` + model!.materials.map((m) => `<option${m.name === settings.paintMaterial ? ' selected' : ''}>${esc(m.name)}</option>`).join('');
  $('#drop').hidden = true;
  geometryChanged();
  syncInputs();
  status(`${label}: ${prep.triCount(model!).toLocaleString()} triangles, ${prep.livePieces(model!).length} pieces, ${wheels.length} wheels found.`, wheels.length >= 4 ? 'ok' : '');
}

// ---- Edit a garage car: its published model and car.json back into the editor; Publish saves over it. ----------
let garageList: Promise<{ def: CarDef; v: number }[]>;
function loadGarage() {
  garageList = fetch(`${endpoint}/api/cars`).then((r) => r.json() as Promise<{ def: CarDef; v: number }[]>).then((l) => l.filter((c) => c.def.model));
  void garageList.then((l) => { $('#garage').innerHTML = `<option value="">Pick a car…</option>${l.map((c) => `<option value="${esc(c.def.id)}">${esc(c.def.name)} (${esc(c.def.id)})</option>`).join('')}`; })
    .catch(() => status('Garage list unavailable.', 'bad'));
}
loadGarage();
async function editCar(id: string) {
  const car = (await garageList).find((c) => c.def.id === id);
  if (!car) return;
  status(`Loading ${car.def.name}…`);
  const root = (await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(`${endpoint}/content/cars/${id}/${car.def.model}?v=${car.v}`)).scene;
  ({ model, settings } = prep.importCar(root, car.def));
  // Shown as loaded: wheel nodes need their centres back for the materials view.
  for (const w of car.def.wheels) root.getObjectByName(w.node ?? '')?.position.add(new THREE.Vector3(w.position[0], w.position[1] - car.def.suspension.restLength * prep.SAG, w.position[2]));
  orient = new THREE.Matrix4();
  $('#length').value = (prep.bounds(model).getSize(new THREE.Vector3()).z * FT).toFixed(1);
  opened(root, `Editing ${car.def.name}`);
}
$('#edit').onclick = () => { const id = $<HTMLSelectElement>('#garage').value; if (id) void editCar(id).catch((e) => status(String(e), 'bad')); };
$('#delete-car').onclick = async () => {
  const sel = $<HTMLSelectElement>('#garage'), id = sel.value;
  if (!id || !confirm(`Delete ${sel.selectedOptions[0]!.text} from the garage? This can't be undone.`)) return;
  const r = await fetch(`${endpoint}/api/admin/cars/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth() }).catch(() => undefined);
  if (!r?.ok) { status(((await r?.json().catch(() => ({}))) as { error?: string } | undefined)?.error ?? 'Delete failed', 'bad'); return; }
  loadGarage();
  status(`Deleted ${id}.`, 'ok');
};
$('#file').addEventListener('change', () => { const f = $('#file').files?.[0]; if (f) void loadFile(f).catch((e) => status(String(e), 'bad')); });
canvas.parentElement!.addEventListener('dragover', (e) => e.preventDefault());
canvas.parentElement!.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer?.files[0]; if (f) void loadFile(f).catch((err) => status(String(err), 'bad')); });

function reorient(mat: THREE.Matrix4) {
  if (!model) return;
  prep.transform(model, mat);
  orient = mat.clone().multiply(orient);
  orient = prep.fit(model, lengthM()).multiply(orient);
  wheels = prep.detectWheels(model);
  geometryChanged();
}
$('#orient').onclick = () => { if (!model || !source) return; model = prep.importScene(source); orient = prep.autoOrient(model, lengthM()); prep.autoSplit(model); prep.autoTag(model); wheels = prep.detectWheels(model); geometryChanged(); };
$('#turn').onclick = () => reorient(new THREE.Matrix4().makeRotationY(Math.PI));
$('#rot-x').onclick = () => reorient(new THREE.Matrix4().makeRotationX(Math.PI / 2));
$('#rot-z').onclick = () => reorient(new THREE.Matrix4().makeRotationZ(Math.PI / 2));
$('#length').onchange = () => reorient(new THREE.Matrix4());

/** Positions changed: rebuild the overlay, triangle centroids/normals and everything drawn from them. */
function geometryChanged() {
  if (!model) return;
  wrapper.matrix.copy(orient); wrapper.matrixWorldNeedsUpdate = true;
  const n = prep.triCount(model), pos = new Float32Array(n * 9);
  centroids = new Float32Array(n * 3); normals = new Float32Array(n * 3);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < n; t++) {
    a.fromArray(model.pos, model.index[t * 3]! * 3); b.fromArray(model.pos, model.index[t * 3 + 1]! * 3); c.fromArray(model.pos, model.index[t * 3 + 2]! * 3);
    a.toArray(pos, t * 9); b.toArray(pos, t * 9 + 3); c.toArray(pos, t * 9 + 6);
    a.clone().add(b).add(c).divideScalar(3).toArray(centroids, t * 3);
    b.sub(a).cross(c.sub(a)).normalize().toArray(normals, t * 3);
  }
  overlay.geometry.dispose();
  overlay.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3)).setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 9), 3));
  overlay.geometry.computeVertexNormals();
  overlay.geometry.computeBoundingSphere();
  neighbours = null;
  piecesChanged();
}

// ---- Pieces ------------------------------------------------------------------------------------------------------
const hue = (p: number) => new THREE.Color().setHSL(((p * 0.618034) % 1), 0.65, 0.55);
function piecesChanged() {
  if (!model) return;
  const m = model;
  const col = overlay.geometry.getAttribute('color') as THREE.BufferAttribute;
  const colors = m.pieces.map((p, i) => (selected.has(i) ? new THREE.Color(1, 1, 1) : p.tag ? hue(i) : new THREE.Color(0.32, 0.32, 0.34)));
  const red = new THREE.Color(1, 0.1, 0.1);
  for (let t = 0; t < m.piece.length; t++) {
    const cc = paint.has(t) ? red : colors[m.piece[t]!]!;
    for (let k = 0; k < 3; k++) col.setXYZ(t * 3 + k, cc.r, cc.g, cc.b);
  }
  col.needsUpdate = true;
  const showModel = $('#show-model').checked;
  wrapper.visible = showModel; overlay.visible = !showModel;
  const counts = new Map<number, number>();
  for (const p of m.piece) counts.set(p, (counts.get(p) ?? 0) + 1);
  const live = prep.livePieces(m).sort((a, b) => (m.pieces[a]!.tag || '~').localeCompare(m.pieces[b]!.tag || '~') || counts.get(b)! - counts.get(a)!);
  $('#pieces').innerHTML = live.map((i) => `<div class="p${selected.has(i) ? ' sel' : ''}" data-piece="${i}">
    <span class="sw" style="background:#${(m.pieces[i]!.tag ? hue(i) : new THREE.Color(0.32, 0.32, 0.34)).getHexString()}"></span>
    <span class="name" title="${esc(m.pieces[i]!.name)}">${esc(m.pieces[i]!.name)} <span class="hint">${counts.get(i)}</span></span>
    <select data-tag="${i}" aria-label="Part for ${esc(m.pieces[i]!.name)}">${tagOptions(m.pieces[i]!.tag)}</select></div>`).join('');
  $('#selcount').textContent = `${paint.size.toLocaleString()} triangles`;
  drawHighlight();
  drawExtras();
}
$('#pieces').addEventListener('click', (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('[data-piece]');
  if (!row || (e.target as HTMLElement).tagName === 'SELECT') return;
  pick(Number(row.dataset.piece), e.shiftKey);
});
$('#pieces').addEventListener('change', (e) => {
  const sel = e.target as HTMLSelectElement;
  if (!model || !sel.dataset.tag) return;
  const p = Number(sel.dataset.tag);
  for (const i of selected.has(p) ? selected : [p]) model.pieces[i]!.tag = sel.value;
  if (sel.value === 'wheel' || prep.typeOf(sel.value) === 'wheel') wheels = prep.detectWheels(model);
  piecesChanged();
});
function pick(p: number, add: boolean) {
  if (!add) selected.clear();
  if (selected.has(p) && add) selected.delete(p); else selected.add(p);
  piecesChanged();
}
$('#show-model').onchange = () => piecesChanged();
$('#split').onclick = () => { if (!model) return; status(`${prep.autoSplit(model)} pieces`); selected.clear(); wheels = []; piecesChanged(); };
$('#autotag').onclick = () => { if (!model) return; prep.autoTag(model); wheels = prep.detectWheels(model); piecesChanged(); status(`Tagged. ${wheels.length} wheels.`); };
$('#merge').onclick = () => {
  if (!model || selected.size < 2) return status('Select two or more pieces (shift-click) to merge.');
  const [first, ...rest] = [...selected];
  prep.merge(model, first!, rest);
  selected.clear(); selected.add(first!);
  piecesChanged();
};

// ---- Viewport picking, brush and box -----------------------------------------------------------------------------
const ray = new THREE.Raycaster();
const ndc = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); };
function hit(e: PointerEvent) {
  ray.setFromCamera(ndc(e), camera);
  return ray.intersectObject(overlay, false)[0];
}
for (const b of document.querySelectorAll<HTMLButtonElement>('#tools [data-tool]')) b.onclick = () => setTool(b.dataset.tool as typeof tool);
function setTool(t: typeof tool) {
  tool = t;
  for (const b of document.querySelectorAll<HTMLButtonElement>('#tools [data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === t));
  orbit.enabled = t === 'select' || t === 'orbit';
  if (t !== 'brush') cursor.visible = false;
}
let down: { x: number; y: number; shift: boolean } | null = null;
// Brush cursor: a ring the size of the brush, lying on the surface under the mouse.
const cursor = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 48), new THREE.MeshBasicMaterial({ color: 0x00e5ff, depthTest: false, transparent: true, side: THREE.DoubleSide }));
cursor.renderOrder = 6; cursor.visible = false;
scene.add(cursor);
function moveCursor(e: PointerEvent) {
  const h = tool === 'brush' && !placing && !bay?.car ? hit(e) : undefined;
  cursor.visible = Boolean(h?.face);
  if (!h?.face) return;
  cursor.position.copy(h.point);
  cursor.lookAt(h.point.clone().add(h.face.normal));
  cursor.scale.setScalar(Number($<HTMLInputElement>('#brush').value));
}
canvas.addEventListener('pointerleave', () => { cursor.visible = false; });
// The brush takes the triangle under the cursor plus every front-facing triangle with any part inside the brush
// radius (closest point, not centroid: long thin triangles have centroids far from where you click).
const triA = new THREE.Vector3(), triB = new THREE.Vector3(), triC = new THREE.Vector3(), triP = new THREE.Vector3(), tri = new THREE.Triangle();
function brushAt(e: PointerEvent) {
  const h = hit(e);
  if (h?.faceIndex == null || !model) return;
  const src = overlay.geometry.getAttribute('position').array as Float32Array;
  const r = Number($('#brush').value), r2b = r * r, p = h.point, d = ray.ray.direction;
  const mark = (t: number) => { if (down?.shift) paint.delete(t); else paint.add(t); };
  mark(h.faceIndex);
  for (let t = 0; t < centroids.length / 3; t++) {
    if (normals[t * 3]! * d.x + normals[t * 3 + 1]! * d.y + normals[t * 3 + 2]! * d.z > 0.3) continue; // back faces
    tri.set(triA.fromArray(src, t * 9), triB.fromArray(src, t * 9 + 3), triC.fromArray(src, t * 9 + 6));
    if (tri.closestPointToPoint(p, triP).distanceToSquared(p) <= r2b) mark(t);
  }
  piecesChanged();
}
canvas.addEventListener('pointerdown', (e) => {
  if (bay?.car || e.button !== 0) return;
  down = { x: e.clientX, y: e.clientY, shift: e.shiftKey };
  if (tool === 'brush' && !placing) brushAt(e);
});
canvas.addEventListener('pointermove', (e) => {
  moveCursor(e);
  if (!down || placing) return;
  if (tool === 'brush') brushAt(e);
  if (tool === 'box') {
    const r = canvas.getBoundingClientRect(), el = $('#boxsel');
    Object.assign(el.style, { display: 'block', left: `${Math.min(down.x, e.clientX) - r.left}px`, top: `${Math.min(down.y, e.clientY) - r.top}px`, width: `${Math.abs(e.clientX - down.x)}px`, height: `${Math.abs(e.clientY - down.y)}px` });
  }
});
canvas.addEventListener('pointerup', (e) => {
  if (!down || !model) { down = null; return; }
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
  if (placing) {
    const h = moved < 4 ? hit(e) : undefined, w = wheels.find((x) => x.id === placing);
    if (h?.faceIndex != null && w) {
      const c = prep.wheelCenterAt(model, model.piece[h.faceIndex]!, h.point, settings.wheelRadius[w.id] ?? w.radius);
      settings.wheelCenter[w.id] = c.toArray().map((x) => Math.round(x * 1000) / 1000) as [number, number, number];
      status(`${w.id} centre set. Test again to drive it.`, 'ok');
      placing = null;
      drawExtras();
    }
    down = null;
    return;
  }
  if (tool === 'select' && moved < 4) {
    const h = hit(e), t = h?.faceIndex;
    if (t != null && e.altKey) { if (!paint.delete(t) && !e.shiftKey) paint.add(t); piecesChanged(); } // one triangle
    else if (t != null) pick(model.piece[t]!, e.shiftKey);
  }
  if (tool === 'box') {
    $('#boxsel').style.display = 'none';
    const r = canvas.getBoundingClientRect();
    const x0 = (Math.min(down.x, e.clientX) - r.left) / r.width * 2 - 1, x1 = (Math.max(down.x, e.clientX) - r.left) / r.width * 2 - 1;
    const y1 = -((Math.min(down.y, e.clientY) - r.top) / r.height * 2 - 1), y0 = -((Math.max(down.y, e.clientY) - r.top) / r.height * 2 - 1);
    const v = new THREE.Vector3();
    for (let t = 0; t < centroids.length / 3; t++) {
      v.fromArray(centroids, t * 3);
      const facing = normals[t * 3]! * (v.x - camera.position.x) + normals[t * 3 + 1]! * (v.y - camera.position.y) + normals[t * 3 + 2]! * (v.z - camera.position.z) < 0;
      v.project(camera);
      if (!facing || v.x < x0 || v.x > x1 || v.y < y0 || v.y > y1 || v.z > 1) continue;
      if (down.shift) paint.delete(t); else paint.add(t);
    }
    piecesChanged();
  }
  down = null;
});
const nb = () => (neighbours ??= prep.adjacency(model!));
$('#grow').onclick = () => { if (model) { paint = prep.grow(paint, nb()); piecesChanged(); } };
$('#shrink').onclick = () => { if (model) { paint = prep.shrink(paint, nb()); piecesChanged(); } };
$('#clear').onclick = () => { paint.clear(); piecesChanged(); };
$('#makepart').onclick = () => {
  if (!model) return;
  if (!paint.size && !selected.size) return status('Click a piece (Select), or paint / box-select triangles first.');
  const tag = $<HTMLSelectElement>('#newtag').value;
  let p: number;
  if (paint.size) p = prep.newPiece(model, paint, tag, `${tag || 'body'} (painted)`);
  else { // selected pieces become one part with this tag
    [p] = [...selected] as [number];
    prep.merge(model, p, [...selected]);
    model.pieces[p]!.tag = tag;
  }
  paint.clear(); selected.clear(); selected.add(p);
  if (prep.typeOf(tag) === 'wheel') wheels = prep.detectWheels(model);
  piecesChanged();
  status(`New part: ${model.pieces[p]!.tag || 'body'}`, 'ok');
};

// ---- Wheels ------------------------------------------------------------------------------------------------------
$('#wheels-detect').onclick = () => { if (model) { wheels = prep.detectWheels(model); piecesChanged(); status(`${wheels.length} wheels`, wheels.length >= 4 && wheels.length <= 6 ? 'ok' : 'bad'); } };
$('#steer-rear').onchange = () => { settings.steerRear = $('#steer-rear').checked; };
function renderWheels() {
  $('#wheels').innerHTML = wheels.length ? wheels.map((w) => `<div class="row"><label>${w.id} radius (in) <input type="number" step="0.5" min="4" max="59" data-wheel="${w.id}" value="${((settings.wheelRadius[w.id] ?? w.radius) * IN).toFixed(1)}" /></label>`
    + `<button data-place="${w.id}" aria-pressed="${placing === w.id}" title="Click the middle of this wheel's hub on the model">Place</button>`
    + `<button data-move="${w.id}" aria-pressed="${moving === w.id}" title="Drag this wheel's ring with the arrows">Move</button>`
    + `<button data-reset="${w.id}"${settings.wheelCenter[w.id] ? '' : ' disabled'} title="Back to the detected centre">Auto</button>`
    + `<button data-remove="${w.id}" title="Not a wheel: make this piece body again">Remove</button></div>`).join('')
    + '<div>Place, then click the hub: the ring moves to that centre. Move: drag the ring with the arrows. Green rings are placed by hand. Remove: not a wheel.</div>'
    : 'Tag wheel pieces as "wheel" (or auto-tag), then detect.';
}
$('#wheels').addEventListener('change', (e) => { const i = e.target as HTMLInputElement; if (i.dataset.wheel) { settings.wheelRadius[i.dataset.wheel] = Number(i.value) / IN; drawExtras(); } });
$('#wheels').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (b?.dataset.place) {
    placing = placing === b.dataset.place ? null : b.dataset.place;
    if (placing) status(`Click the centre of ${placing}'s hub on the model.`);
  } else if (b?.dataset.move) moving = moving === b.dataset.move ? null : b.dataset.move;
  else if (b?.dataset.reset) delete settings.wheelCenter[b.dataset.reset];
  else if (b?.dataset.remove && model) {
    const id = b.dataset.remove, w = wheels.find((x) => x.id === id);
    if (w) model.pieces[w.piece]!.tag = '';
    wheels = wheels.filter((x) => x.id !== id);
    delete settings.wheelCenter[id]; delete settings.wheelRadius[id];
    if (moving === id) moving = null;
    if (placing === id) placing = null;
    piecesChanged();
    status(`Removed ${id}: that piece is body now.`);
    return;
  } else return;
  drawExtras();
});

function drawExtras() {
  extras.clear();
  if (moving && !wheels.some((w) => w.id === moving)) moving = null; // re-detected away
  if (!moving) gizmo.detach();
  if (!model) return;
  for (const w of wheels) {
    const r = settings.wheelRadius[w.id] ?? w.radius;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.02, 6, 32).rotateY(Math.PI / 2), new THREE.MeshBasicMaterial({ color: settings.wheelCenter[w.id] ? 0x40e070 : 0xffb020, depthTest: false }));
    ring.position.copy(prep.wheelCenter(w, settings)); ring.renderOrder = 4;
    extras.add(ring);
    if (moving === w.id) gizmo.attach(ring);
  }
  renderWheels();
  const show = $('#show-colliders').checked;
  if (show) {
    const skip = (t: number) => wheels.some((w) => w.piece === model!.piece[t]);
    for (const pts of prep.hulls(model, settings.hullCount, skip)) {
      const v: THREE.Vector3[] = [];
      for (let i = 0; i < pts.length; i += 3) v.push(new THREE.Vector3(pts[i], pts[i + 1], pts[i + 2]));
      extras.add(new THREE.Mesh(new ConvexGeometry(v), new THREE.MeshBasicMaterial({ color: 0x3fd0ff, wireframe: true, transparent: true, opacity: 0.6 })));
    }
    comMarker.position.fromArray(settings.centerOfMass);
    extras.add(comMarker);
    if (!moving) gizmo.attach(comMarker);
  } else if (!moving) gizmo.detach();
}
$('#show-colliders').onchange = () => drawExtras();

// ---- Physics + paint + publish fields ----------------------------------------------------------------------------
const fields: [string, keyof prep.Settings, 'n' | 's', number?][] = [
  ['#mass', 'mass', 'n', LB], ['#drivetrain', 'drivetrain', 's'], ['#topspeed', 'topSpeedKph', 'n', MPH], ['#hp', 'hp', 'n'], ['#redline', 'redlineRpm', 'n'], ['#gears', 'gearCount', 'n'], ['#shifttime', 'shiftTime', 'n'],
  ['#stiffness', 'stiffness', 'n'], ['#ride', 'restLength', 'n', IN], ['#toughness', 'toughness', 'n'], ['#engine', 'engine', 's'],
  ['#hulls', 'hullCount', 'n'], ['#horn', 'horn', 's'], ['#enginesound', 'engineSound', 's'], ['#enginepitch', 'enginePitch', 'n'], ['#paintmat', 'paintMaterial', 's'], ['#paintcolor', 'paintColor', 's'],
  ['#car-id', 'id', 's'], ['#car-name', 'name', 's'], ['#car-blurb', 'blurb', 's'], ['#rating', 'rating', 's'],
];
/** Fill the Engine sound dropdown from the server (built-in and uploaded banks), keeping the car's pick. */
async function loadEngineSounds() {
  const ids = await fetch(`${endpoint}/api/engines`).then((r) => r.json() as Promise<string[]>).catch(() => [] as string[]);
  $('#enginesound').innerHTML = `${ids.map((id) => `<option>${esc(id)}</option>`).join('')}`;
  if (settings) pickEngineSound();
}
/** Show the car's engine sound; one with no recording plays the sedan's, so say so. */
function pickEngineSound() {
  const el = $<HTMLSelectElement>('#enginesound');
  el.value = settings.engineSound;
  if (el.selectedIndex < 0 && el.options.length) el.value = settings.engineSound = 'sedan';
}
void loadEngineSounds();
$('#snd-upload').onclick = async () => {
  const name = $<HTMLInputElement>('#snd-name').value.trim();
  const files = (['engine', 'exhaust'] as const).map((bank) => [bank, $<HTMLInputElement>(`#snd-${bank}`).files?.[0]] as const).filter(([, f]) => f);
  if (!/^[a-z0-9-]+$/.test(name)) { status('Sound name: lowercase letters, digits and dashes only', 'bad'); return; }
  if (!files.length) { status('Pick an engine and/or exhaust .esgx', 'bad'); return; }
  try {
    for (const [bank, file] of files) {
      status(`Uploading ${bank}…`);
      const r = await fetch(`${endpoint}/api/admin/engines/${name}/${bank}`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/octet-stream' }, body: file });
      if (!r.ok) throw new Error(`${bank}: ${((await r.json().catch(() => ({}))) as { error?: string }).error ?? r.statusText}`);
    }
    if (settings) settings.engineSound = name;
    await loadEngineSounds();
    bay?.ctx.audio.reloadEngine();
    liveUpdate();
    status(`Uploaded engine sound "${name}"${settings ? ' and picked it for this car' : ''}.`, 'ok');
  } catch (e) { status(String(e instanceof Error ? e.message : e), 'bad'); }
};
/** Supercharger sliders: audio only, so they edit the test car's def in place (no respawn) and you can drag them mid-drive. */
const chargerSliders = [['#chg-level', 'chargerLevel'], ['#chg-order', 'chargerOrder'], ['#chg-whine', 'chargerWhine']] as const;
function showCharger() { for (const [sel, key] of chargerSliders) { $(sel).value = String(settings[key]); $(`${sel}-v`).textContent = String(settings[key]); } }
for (const [sel, key] of chargerSliders) {
  $(sel).addEventListener('input', () => {
    if (!settings) return;
    settings[key] = Number($(sel).value);
    showCharger();
    if (bay?.car) bay.car.def.supercharger = prep.chargerOf(settings);
  });
}
function syncInputs() {
  showCharger();
  for (const [sel, key, , f] of fields) ($(sel) as HTMLInputElement).value = String(f ? Math.round(Number(settings[key]) * f) : settings[key]);
  settings.centerOfMass.forEach((v, i) => { $(`#com-${'xyz'[i]}`).value = String(Math.round(v * IN * 10) / 10); });
  $('#steer-rear').checked = settings.steerRear;
  pickEngineSound();
}
for (const [sel, key, kind, f] of fields) {
  $(sel).addEventListener('change', () => {
    if (!settings) return;
    const v = ($(sel) as HTMLInputElement).value;
    (settings as unknown as Record<string, unknown>)[key] = kind === 'n' ? Number(v) / (f ?? 1) : v;
    if (key === 'hullCount') drawExtras();
    liveUpdate();
  });
}
for (const [i, a] of ['x', 'y', 'z'].entries()) $(`#com-${a}`).addEventListener('change', () => { settings.centerOfMass[i] = Math.round((Number($(`#com-${a}`).value) / IN) * 1000) / 1000; drawExtras(); liveUpdate(); });

function build() {
  if (!model) throw new Error('Import a model first');
  if (!/^[a-z0-9-]+$/.test(settings.id)) throw new Error('Car id: lowercase letters, digits and dashes only');
  return prep.buildCar(model, settings);
}
async function exportGlb(def: CarDef, carScene: THREE.Scene) {
  carScene.userData = { smashhole: def };
  return await new GLTFExporter().parseAsync(carScene, { binary: true, maxTextureSize: 2048 }) as ArrayBuffer;
}

// ---- Test bay ----------------------------------------------------------------------------------------------------
let bay: TestBay | undefined;
let bayAsset: Awaited<ReturnType<typeof parseCarAsset>> | undefined;
$('#test').onclick = async () => {
  try {
    const { def, scene: carScene } = build();
    bayAsset = await parseCarAsset(await exportGlb(def, carScene), def); // the same round trip the game does
    bay ??= new TestBay(renderer, await initRapier());
    bay.spawn(def, bayAsset, settings.paintColor);
    resize();
    $('#bayhud').style.display = 'block';
    status('Test bay: drive it into the wall.', 'ok');
  } catch (e) { status(e instanceof Error ? e.message : String(e), 'bad'); }
};
$('#test-exit').onclick = () => { bay?.leave(); $('#bayhud').style.display = 'none'; };
$('#test-reset').onclick = () => bay?.reset(settings.paintColor);
/** Physics changes respawn the test car with the new car.json (the model is unchanged). */
function liveUpdate() {
  if (!bay?.car || !bayAsset) return;
  try { bay.spawn(build().def, bayAsset, settings.paintColor); } catch (e) { status(String(e), 'bad'); }
}

$('#publish').onclick = async () => {
  try {
    const { def, scene: carScene } = build();
    const glb = await exportGlb(def, carScene);
    status(`Publishing ${def.id} (${(glb.byteLength / 1e6).toFixed(1)} MB)…`);
    const r = await fetch(`${endpoint}/api/admin/cars`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'model/gltf-binary' }, body: glb });
    const body = await r.json() as { id?: string; error?: string };
    if (!r.ok) throw new Error(body.error ?? r.statusText);
    unsaved = false;
    status(`Published "${def.name}" (${body.id}). It's in the garage now.`, 'ok');
  } catch (e) { status(`Publish failed: ${e instanceof Error ? e.message : String(e)}`, 'bad'); }
};
$('#template').onclick = () => {
  const text = [
    'Smashhole Car Prep: parts list template',
    'Split the model in Blender, name each object after its part, export .glb and re-import here.',
    'Forward is +Z (Blender: -Y forward, Z up converts automatically), +X is the car\'s left. Anything unnamed becomes body.',
    '', ...TAGS.filter(Boolean).map((t) => (t === 'wheel' ? 'wheel_FL, wheel_FR, wheel_RL, wheel_RR (wheel_RL2, wheel_RR2 for a third axle)' : t)),
  ].join('\n');
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: 'smashhole-parts.txt' });
  a.click();
};

// ---- Loop --------------------------------------------------------------------------------------------------------
resize();
let last = performance.now();
renderer.setAnimationLoop((now) => {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (bay?.car) {
    bay.frame(dt);
    const c = bay.car;
    $('#bayhud').textContent = `${Math.round(Math.abs(c.vehicle.speed) * 2.236936)} mph · ${c.wrecked ? 'WRECKED' : `engine ${Math.round(c.engine.health)}%`}`;
    renderer.render(bay.scene, bay.cam.camera);
    return;
  }
  orbit.update();
  renderer.render(scene, camera);
});
