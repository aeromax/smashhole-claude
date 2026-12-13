import * as THREE from 'three';
import type { MapDef } from '@smashhole/shared';

const urls = import.meta.glob('../../../../content/surfaces/*/*.webp', { query: '?url', import: 'default', eager: true }) as Record<string, string>;
type Surface = 'dirt' | 'muddy_tracks' | 'asphalt_01' | 'rough_concrete' | 'rock_wall_15' | 'sparse_grass';

/** Textures belong to one map. Reuse image data and samplers between surfaces with equivalent UVs. */
export class Surfaces {
  private readonly textures = new Map<string, THREE.Texture>();
  private readonly pending: Promise<unknown>[] = [];
  private readonly loader = new THREE.TextureLoader();

  private layer(name: Surface, channel: 'color' | 'normal' | 'roughness', u: number, v: number) {
    const key = [name, channel, u, v].join('/');
    const cached = this.textures.get(key);
    if (cached) return cached;
    const url = urls[`../../../../content/surfaces/${name}/${channel}.webp`]!;
    let texture!: THREE.Texture;
    this.pending.push(new Promise<void>((resolve) => {
      texture = this.loader.load(url, () => resolve(), undefined, () => {
        console.warn('Surface layer could not load', name, channel);
        resolve();
      });
    }));
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(u, v);
    texture.anisotropy = 8;
    if (channel === 'color') texture.colorSpace = THREE.SRGBColorSpace;
    this.textures.set(key, texture);
    return texture;
  }

  material(name: Surface, u = 1, v = u, tint = 0xffffff, relief = .7) {
    return new THREE.MeshStandardMaterial({
      color: tint, roughness: 1, normalScale: new THREE.Vector2(relief, relief),
      map: this.layer(name, 'color', u, v),
      normalMap: this.layer(name, 'normal', u, v),
      roughnessMap: this.layer(name, 'roughness', u, v),
    });
  }

  /** Distant areas need broad tonal variation. A second pair of frequencies
   * sampled from the existing maps breaks the repeated grid without more assets. */
  openGround(grass: boolean, size: number) {
    const mat = this.material(grass ? 'sparse_grass' : 'dirt', size / 3.5, size / 3.5, grass ? 0xb2c69f : 0xffffff);
    mat.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
        #include <map_fragment>
        vec2 rotated = mat2(.6,.8,-.8,.6) * vMapUv;
        vec3 medium = texture2D(map,rotated*.227).rgb;
        vec3 broad = texture2D(map,rotated*.048).rgb;
        float stain = clamp(2.7*medium.g+2.1*broad.r,.27,.98);
        diffuseColor.rgb *= mix(.62,1.52,stain);
      `);
    };
    return mat;
  }

  /** The driving surface and the grip circles share world coordinates. The painted mask
   * stores worn-in lanes in red, saturated soil in green, and broad colour variation in blue. */
  bowl(map: MapDef, width: number, depth: number) {
    const soil = this.material('dirt', width / 3.2, depth / 3.2, 0xfff2df, .8);
    if (!map.mud.length) return soil;
    const wet = this.layer('muddy_tracks', 'color', 1, 1);
    const normal = this.layer('muddy_tracks', 'normal', 1, 1);
    const rough = this.layer('muddy_tracks', 'roughness', 1, 1);
    const mask = raceLines(map, width, depth);
    this.textures.set('wear', mask);
    soil.userData.textures = [mask, wet, normal, rough];
    soil.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, { wear: { value: mask }, wetSoil: { value: wet }, wetNormal: { value: normal }, wetRough: { value: rough } });
      shader.fragmentShader = `uniform sampler2D wear, wetSoil, wetNormal, wetRough;\n` + shader.fragmentShader
        .replace('#include <map_fragment>', /* glsl */ `
          vec2 patchUv = vMapUv * vec2(${(3.2 / width).toFixed(8)}, ${(3.2 / depth).toFixed(8)});
          vec3 terrain = texture2D(wear,patchUv).rgb;
          vec2 wetUv = vMapUv * 1.21 + vec2(.065,-.05) * terrain.b;
          vec3 dirt = texture2D(map, vMapUv).rgb;
          float damp = smoothstep(.14, .85, terrain.g + (dirt.r-.12)*1.1 + .24*(terrain.b-.5));
          vec3 mud = texture2D(wetSoil, wetUv).rgb;
          diffuseColor.rgb *= mix(dirt * (1.15 + .65*terrain.b), mud*1.24, damp);
          diffuseColor.rgb *= 1.-.48*terrain.r;
        `)
        .replace('#include <roughnessmap_fragment>', /* glsl */ `
          float wetness = texture2D(wetRough,wetUv).g;
          float roughnessFactor = mix(texture2D(roughnessMap,vMapUv).g, .14+.46*wetness, damp);
          roughnessFactor = max(.13,roughnessFactor-.13*terrain.r);
        `)
        .replace('#include <normal_fragment_maps>', /* glsl */ `
          vec3 mapN = mix(texture2D(normalMap,vMapUv).xyz,texture2D(wetNormal,wetUv).xyz,damp)*2.-1.;
          mapN.xy *= normalScale * mix(1., .44 + .4*wetness, damp);
          normal = normalize(tbn * mapN);
        `);
    };
    return soil;
  }

  async ready() { await Promise.all(this.pending); }
  dispose() { for (const t of this.textures.values()) t.dispose(); }
}

function raceLines(map: MapDef, width: number, depth: number) {
  let seed = 3265;
  const rand = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
  const canvas = Object.assign(document.createElement('canvas'), { width: 1536, height: 1024 });
  const ctx = canvas.getContext('2d')!;
  ctx.scale(canvas.width / width, canvas.height / depth);
  ctx.translate(width / 2, depth / 2);
  ctx.fillStyle = '#00002c';
  ctx.fillRect(-width / 2, -depth / 2, width, depth);
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 410; i++) {
    const x = (rand() - .5) * width, z = (rand() - .5) * depth, r = 3 + rand() * 14;
    const g = ctx.createRadialGradient(x, z, 0, x, z, r);
    g.addColorStop(0, 'rgba(0,0,255,.17)'); g.addColorStop(1, 'rgba(0,0,255,0)');
    ctx.fillStyle = g; ctx.fillRect(x-r, z-r, r*2, r*2);
  }
  for (const { position: [x,,z], radius: r } of map.mud) {
    const g = ctx.createRadialGradient(x,z,r*.43,x,z,r*1.19);
    g.addColorStop(0, '#00fb00'); g.addColorStop(.55,'#00c000'); g.addColorStop(1, '#000000');
    ctx.fillStyle = g; ctx.fillRect(x-r*1.2,z-r*1.2,r*2.4,r*2.4);
    for (let i=0; i<90; i++) {
      const a = rand()*Math.PI*2, d = r*(.76+rand()*.42);
      ctx.fillStyle = 'rgba(0,255,0,.23)'; ctx.beginPath();
      ctx.ellipse(x+Math.cos(a)*d,z+Math.sin(a)*d,rand()*1.6,.12+rand()*.45,a,0,2*Math.PI); ctx.fill();
    }
  }
  for (let i=0; i<135; i++) {
    const x = rand()*11-5.5, z = rand()*9-4.5, r = 18+rand()*15;
    const a = rand()*Math.PI*2, span = .5+rand()*2.2, angle = (rand()-.5)*.3;
    const wide = i < 45;
    ctx.lineWidth = wide ? 2.5 : .15 + rand()*.18;
    ctx.strokeStyle = wide ? 'rgba(255,0,0,.052)' : 'rgba(255,0,0,.23)';
    for (const offset of [-.82,.82]) {
      ctx.beginPath(); ctx.ellipse(x,z,r+17+offset,r+offset,angle,a,a+span); ctx.stroke();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.anisotropy = 4;
  return texture;
}

/** Local metre-scale UVs for hard-surface meshes with planar faces. */
export function boxUVs(geo: THREE.BufferGeometry, scale: number) {
  const pos = geo.getAttribute('position'), normals = geo.getAttribute('normal');
  const uv = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const side = Math.abs(normals.getX(i)) > .7, top = Math.abs(normals.getY(i)) > .7;
    uv.setXY(i, (side ? -z : x) / scale, (top ? -z : y) / scale);
  }
  geo.setAttribute('uv', uv);
  return geo;
}
