import { industrialBackdrop } from './industrial.ts';
import { addScrapCars } from './salvage.ts';
import { dressSuburbia } from './suburbia.ts';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { MapDef } from '@smashhole/shared';
import { boxUVs, type Surfaces } from './surfaces.ts';
import { eulerQuat } from '../sim/layout.ts';

/** Fine soil over the existing large-scale quarry grading. Preserve the artist's UVs
 * on the wood and rock; use world coordinates for the loose surface layer. */
export function finishModel(root: THREE.Group, map: MapDef, surfaces: Surfaces) {
  const edited = new Set<THREE.MeshStandardMaterial>();
  const soil = map.id === 'quarry-pit' ? surfaces.material('dirt') : null;
  root.traverseVisible(o => {
    if (!(o instanceof THREE.Mesh)) return;
    const mat = o.material;
    if (!(mat instanceof THREE.MeshStandardMaterial)) return;
    if (mat.transparent || /beam|water|puddle|glass/i.test(mat.name)) o.castShadow = false;
    if (edited.has(mat)) return;
    edited.add(mat);
    for (const tex of [mat.map, mat.normalMap, mat.roughnessMap]) if (tex) tex.anisotropy = 8;
    if (mat.name === 'DM_terrazzo') { mat.roughness = .37; mat.normalScale.setScalar(.2); }
    if (mat.name === 'DM_ceiling' || mat.name === 'DM_terrazzo') mallLighting(mat);
    if (mat.name === 'DM_glass') { mat.metalness = .36; mat.roughness = .32; mat.color.set(0x92aab5); }
    if (mat.name === 'Galleria aged sign faces') mat.emissiveIntensity = 2.8;
    if (mat.name === 'QP_water') { mat.roughness = .24; mat.normalScale.setScalar(.26); }
    if (mat.name === 'QP_rock') { mat.color.set(0xb8a591); mat.normalScale.setScalar(1.28); }
    if (!soil || !['QP_dirt','QP_gravel'].includes(mat.name)) return;
    mat.onBeforeCompile = shader => {
      shader.uniforms.grit = { value: soil.map };
      shader.uniforms.gritNormal = { value: soil.normalMap };
      shader.vertexShader = 'varying vec2 dirtUv;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
        #include <begin_vertex>
        dirtUv = (modelMatrix * vec4(position,1.)).xz / 3.4;`);
      shader.fragmentShader = 'uniform sampler2D grit, gritNormal; varying vec2 dirtUv;\n' + shader.fragmentShader
        .replace('#include <map_fragment>', `
          #include <map_fragment>
          vec3 soil = texture2D(grit,dirtUv).rgb;
          float broad = texture2D(grit,dirtUv*.143).r;
          diffuseColor.rgb = mix(diffuseColor.rgb,soil,.48) * clamp(.53+3.6*broad,.62,1.2);`)
        .replace('#include <normal_fragment_maps>', `
          #include <normal_fragment_maps>
          vec2 relief = texture2D(gritNormal, dirtUv).rg * 2.-1.;
          normal = normalize(normal + mat3(viewMatrix)*vec3(relief.x,0.,relief.y)*.56);`);
    };
  });
}

/** Recessed fluorescent tubes and broken rows of reflected light in the mall.
 * Shared world-space coordinates keep the pools aligned across separate meshes. */
function mallLighting(mat: THREE.MeshStandardMaterial) {
  const ceiling = mat.name === 'DM_ceiling';
  mat.customProgramCacheKey = () => mat.name;
  mat.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec3 mallPos;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      mallPos = (modelMatrix*vec4(position,1.)).xyz;`);
    shader.fragmentShader = 'varying vec3 mallPos;\n' + shader.fragmentShader.replace('#include <emissivemap_fragment>', `
      #include <emissivemap_fragment>
      vec2 grid = (mallPos.xz+vec2(4.,1.))/vec2(8.,6.);
      vec2 delta = abs(fract(grid+.5)-.5)*vec2(8.,6.);
      float row = mod(dot(floor(grid+.5),vec2(3.,7.)),11.);
      float activeLamp = step(2.,row);
      vec3 lamp = mix(vec3(.59,.85,1.), vec3(1.,.8,.51),step(8.,row));
      ${ceiling ? `
        vec2 inset = 1.-smoothstep(vec2(1.21,.22),vec2(1.27,.26),delta);
        float tube = 1.-smoothstep(.024,.064,abs(delta.y-.104));
        float trim = 1.-smoothstep(1.04,1.095,delta.x);
        diffuseColor.rgb *= 1.-.84*inset.x*inset.y;
        totalEmissiveRadiance += lamp*activeLamp*(tube*trim*2.45+.16*exp(-2.*dot(delta,delta)));
      ` : `
        float pool = exp(-dot(delta,delta)*.24);
        totalEmissiveRadiance += lamp * activeLamp * pool * .068;
      `}
    `);
  };
}

type Block = MapDef['blocks'][number];
function batch(group: THREE.Group, geos: THREE.BufferGeometry[], mat: THREE.Material, cast = true) {
  if (!geos.length) return;
  const mesh = new THREE.Mesh(mergeGeometries(geos), mat);
  mesh.castShadow = cast;
  mesh.receiveShadow = true;
  group.add(mesh);
}

/** Keep collision boxes as-is, but split roads and retaining walls by material and use
 * metre-scale coordinates so the texture doesn't stretch along an entire street. */
export function finishBlocks(group: THREE.Group, map: MapDef, surfaces: Surfaces) {
  const remaining: Block[] = [], roads: THREE.BufferGeometry[] = [], walls: THREE.BufferGeometry[] = [];
  const stripes: THREE.BufferGeometry[] = [], edges: THREE.BufferGeometry[] = [];
  for (const b of map.blocks) {
    if (!b.visible) continue;
    const [x, y, z] = b.half, [cx, cy, cz] = b.center;
    if (map.id === 'junkyard' && x === 2.2) continue;
    const road = map.id === 'suburbia' && y < .03 && Math.max(x,z) > 130;
    const wall = map.id !== 'suburbia' && Math.max(x,z) > 120;
    if (!road && !wall) { remaining.push(b); continue; }
    const geo = boxUVs(new THREE.BoxGeometry(x*2, y*2, z*2), road ? 3.1 : 9);
    geo.applyQuaternion(new THREE.Quaternion().copy(eulerQuat(b.rot)));
    geo.translate(cx, cy + (road && z>x ? .001 : 0), cz);
    (road ? roads : walls).push(geo);
    if (!road) continue;
    for (let d = -195; d <= 195; d += 6) {
      if (Math.abs(d) < 9 || Math.abs(Math.abs(d)-120) < 9) continue;
      const segment = (offset: number, w: number, length: number) => new THREE.PlaneGeometry(w,length)
        .rotateX(-Math.PI/2).rotateY(x>z ? Math.PI/2 : 0)
        .translate(cx+(x>z ? d : offset),cy+y+.004,cz+(x>z ? offset : d));
      stripes.push(segment(0,.15,3.6));
      for (const sign of [-1,1]) edges.push(segment(6.5*sign,.12,6));
    }
  }
  if (roads.length) {
    batch(group, roads, surfaces.material('asphalt_01',1,1,0xa1a4ad),false);
    batch(group, stripes, new THREE.MeshStandardMaterial({ color: 0xd4a450, roughness: .85 }), false);
    batch(group, edges, new THREE.MeshStandardMaterial({ color: 0xc5bda6, roughness: .8 }), false);
  }
  if (walls.length) batch(group, walls, surfaces.material(map.id === 'junkyard' ? 'rough_concrete' : 'rock_wall_15',1,1,0x988576));
  if (map.id === 'suburbia') dressSuburbia(group, map);
  if (map.id === 'junkyard') addScrapCars(group, map.blocks);
  if (map.id === 'junkyard' || map.id === 'stunt-quarry') industrialBackdrop(group, map, surfaces);
  return remaining;
}

export function trackFixtures(group: THREE.Group, map: MapDef, bale: { radius: number; halfLength: number }) {
  const steel: THREE.BufferGeometry[] = [], bulbs: THREE.BufferGeometry[] = [];
  for (const [x,,z] of map.lightPoles) {
    steel.push(new THREE.CylinderGeometry(.18,.35,22,10).translate(x,11,z));
    const lamp = new THREE.Matrix4().lookAt(new THREE.Vector3(),new THREE.Vector3(-x,-22,-z),new THREE.Vector3(0,1,0)).setPosition(x,22,z);
    steel.push(new THREE.BoxGeometry(4.2,1.76,.35).applyMatrix4(lamp));
    for (let i=-2; i<=2; i++) for (const j of [-1,1]) {
      bulbs.push(new THREE.CylinderGeometry(.31,.29,.1,12).rotateX(-Math.PI/2).translate(i*.8,j*.407,-.22).applyMatrix4(lamp));
    }
  }
  batch(group, steel, new THREE.MeshStandardMaterial({color:0x545459,metalness:.72,roughness:.51}));
  batch(group, bulbs, new THREE.MeshStandardMaterial({color:0xc1c5c0, emissive:0xffecd1, emissiveIntensity:3}), false);
  // Wrapped straw fibres and two dark binding straps, shared by all rolling bales.
  const canvas = Object.assign(document.createElement('canvas'), { width: 512, height: 256 });
  const ctx = canvas.getContext('2d')!;
  let seed = 18;
  const rand = () => (seed = Math.imul(seed,1664525)+1013904223 >>> 0) / 4294967296;
  ctx.fillStyle = '#97743f'; ctx.fillRect(0,0,512,256);
  for (let i=0;i<9500;i++) {
    const x=rand()*560-48, y=rand()*256;
    ctx.strokeStyle = `hsl(${31+rand()*17},${39+rand()*28}%,${23+rand()*52}%)`;
    ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(x+rand()*52,y+rand()*8-4); ctx.stroke();
  }
  ctx.fillStyle = '#443422';
  for (const y of [52,201]) ctx.fillRect(0,y,512,4);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return {
    baleGeo: new THREE.CylinderGeometry(bale.radius,bale.radius,bale.halfLength*2,32).rotateZ(Math.PI/2),
    baleMat: new THREE.MeshStandardMaterial({ map: tex, roughness: 1, bumpMap: tex, bumpScale: .016 }),
  };
}
