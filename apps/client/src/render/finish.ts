import * as THREE from 'three';

// One tile shared by the whole garage. The red channel carries fine grit, green
// carries larger deposits and blue is a field of scratches along the body.
let patina: THREE.DataTexture | undefined;
function weatherTile() {
  if (patina) return patina;
  const size = 256;
  let seed = 31;
  const rand = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
  const noise = new Float32Array(size * size).map(rand);
  const value = (x: number, y: number) => noise[(x & 255) + (y & 255) * size]!;
  const tile = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (x + y * size) * 4;
    tile[i] = 255 * value(x, y);
    let f = 0;
    for (const d of [2, 4, 8, 16]) {
      const x0 = x - x % d, y0 = y - y % d;
      const u = (x % d) / d, v = (y % d) / d;
      f += THREE.MathUtils.lerp(THREE.MathUtils.lerp(value(x0,y0), value(x0+d,y0), u),
        THREE.MathUtils.lerp(value(x0,y0+d), value(x0+d,y0+d), u), v);
    }
    tile[i+1] = 255 * f / 4;
    tile[i+2] = 255 * value(Math.floor(x / 24), y);
    tile[i+3] = 255;
  }
  patina = new THREE.DataTexture(tile, size, size);
  patina.wrapS = patina.wrapT = THREE.RepeatWrapping;
  patina.generateMipmaps = true;
  patina.minFilter = THREE.LinearMipmapLinearFilter;
  patina.magFilter = THREE.LinearFilter;
  patina.needsUpdate = true;
  return patina;
}

/** Work in the part's original coordinates so grit stays attached through dents
 * and hinge movement. The existing deformation also drives primer/metal exposure. */
export function weatherPaint(paint: THREE.MeshPhysicalMaterial) {
  const dust = { value: .13 };
  paint.onBeforeCompile = shader => {
    shader.uniforms.dustLoad = dust;
    shader.uniforms.patina = { value: weatherTile() };
    shader.vertexShader = 'attribute vec3 restPosition; varying vec4 bodyPoint;\n' + shader.vertexShader
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        bodyPoint = vec4(restPosition, length(position-restPosition));`);
    shader.fragmentShader = 'varying vec4 bodyPoint; uniform float dustLoad; uniform sampler2D patina;\n' + shader.fragmentShader
      .replace('#include <map_fragment>', `
        #include <map_fragment>
        vec2 panelUv = vec2(bodyPoint.z+bodyPoint.x*.84,bodyPoint.y+bodyPoint.z*.14-bodyPoint.x*.09);
        vec3 grain = texture2D(patina,panelUv*.84).rgb;
        float deposits = texture2D(patina,panelUv*.37).g;
        float low = 1.-smoothstep(-.47,.32,bodyPoint.y+.28*(grain.g-.5)+.58*(deposits-.5));
        float dirt = clamp(dustLoad*low*(.42 + .5*grain.r + 2.4*max(0.,deposits+grain.g-.94)),0.,.92);
        float scuff = smoothstep(.035,.26,bodyPoint.w);
        float chip = smoothstep(.51,.72,grain.r*.28+grain.g*.65+grain.b*.28+scuff*.23)*scuff;
        diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.25,.255,.244)*(.55+grain.b),chip);
        diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.167,.096,.049)*(.46+.95*grain.g),dirt);
      `)
      .replace('#include <lights_physical_fragment>', `
        #include <lights_physical_fragment>
        material.roughness = mix(material.roughness,.83,max(chip*.72,dirt));
        material.clearcoat *= (1.-scuff*.88)*(1.-dirt);
      `);
  };
  return dust;
}

let plate: THREE.Texture | undefined;
function numberPlate() {
  if (plate) return plate;
  const c = Object.assign(document.createElement('canvas'), { width: 512, height: 112 });
  const g = c.getContext('2d')!;
  g.fillStyle = '#171b20'; g.fillRect(0,0,512,112);
  g.fillStyle = '#e8dfc4'; g.fillRect(6,6,500,100);
  g.fillStyle = '#153459'; g.fillRect(6,6,47,100); g.fillRect(468,6,38,100);
  g.fillStyle = '#14171b'; g.textAlign = 'center'; g.font = '900 92px Arial, sans-serif';
  g.fillText('SMASH 01',260,89,383);
  g.fillStyle = '#ffc447'; g.fillRect(16,20,26,11);
  g.fillStyle = '#f1e8dc'; g.font = 'bold 25px Arial'; g.fillText('SH',28,88);
  plate = new THREE.CanvasTexture(c);
  plate.colorSpace = THREE.SRGBColorSpace;
  plate.anisotropy = 4;
  return plate;
}

/** Car Prep may export a blank, unwrapped plate within a multi-material part.
 * Preserve imported livery UVs and touch only the plate's own geometry group. */
export function plateDetail(geo: THREE.BufferGeometry, material: THREE.Material | THREE.Material[]) {
  if (typeof document === 'undefined') return;
  const mats = [material].flat();
  const index = mats.findIndex(m => m.name === 'Plate' && m instanceof THREE.MeshStandardMaterial && !m.map);
  if (index < 0) return;
  const pos = geo.getAttribute('position');
  const group = geo.groups.find(g => g.materialIndex === index) ?? { start: 0, count: geo.index?.count ?? pos.count };
  const bounds = new THREE.Box3(), p = new THREE.Vector3();
  const vertex = (i: number) => geo.index?.getX(i) ?? i;
  for (let i = group.start; i < group.start + group.count; i++) bounds.expandByPoint(p.fromBufferAttribute(pos, vertex(i)));
  const extent = bounds.getSize(new THREE.Vector3());
  if (extent.y < .01 || extent.x / extent.y < 2.5) return;
  const uv = geo.getAttribute('uv') ?? new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2);
  for (let i = group.start; i < group.start + group.count; i++) {
    const j = vertex(i);
    const u = (pos.getX(j)-bounds.min.x)/extent.x;
    uv.setXY(j, pos.getZ(j) < 0 ? 1-u : u, (pos.getY(j)-bounds.min.y)/extent.y);
  }
  geo.setAttribute('uv', uv);
  const m = mats[index] as THREE.MeshStandardMaterial;
  m.map = numberPlate();
  m.color.set(0xffffff);
  m.metalness = .08;
  m.roughness = .48;
}
