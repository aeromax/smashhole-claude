import * as THREE from 'three';
import dusk from '../../../../content/skies/qwantani.webp?url';
import day from '../../../../content/skies/kloofendal.webp?url';

// Equirectangular source coordinates, measured before compressing the HDR data.
const afternoon = { url: dusk, azimuth: 36.12, elevation: 19.07, key: 0xffcf99, intensity: 4.15 };
const daylight = { url: day, azimuth: 35.95, elevation: 37.88, key: 0xffe7c7, intensity: 3.65 };

export function lightProfile(id: string) {
  const warm = ['the-pit', 'junkyard', 'the-plate'].includes(id);
  const preset = warm ? afternoon : daylight;
  const mall = id === 'dead-mall', quarry = id === 'quarry-pit';
  const heading = THREE.MathUtils.degToRad(quarry ? 131 : mall ? -50 : warm ? 134 : 42);
  const el = THREE.MathUtils.degToRad(preset.elevation);
  return {
    ...preset, rotation: THREE.MathUtils.degToRad(preset.azimuth) - heading,
    direction: new THREE.Vector3(Math.cos(el) * Math.cos(heading), Math.sin(el), Math.cos(el) * Math.sin(heading)),
    fog: mall ? 0x94a0ac : warm ? 0xc4b39e : quarry ? 0xc6b198 : id === 'stunt-quarry' ? 0xb6b7b5 : 0xc5d6df,
    near: mall ? 16 : quarry ? 25 : 55, far: mall ? 145 : quarry ? 246 : id === 'stunt-quarry' ? 690 : warm ? 425 : 385,
    fill: mall ? .44 : warm ? .54 : .65,
    probe: mall ? new THREE.Vector3(-28, 1.6, 4) : new THREE.Vector3(0, 3.5, 6),
  };
}

function skyDome() {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { overcast: { value: null }, late: { value: false }, panorama: { value: null }, angle: { value: 0 }, horizon: { value: new THREE.Color() } },
    vertexShader: /* glsl */ `
      varying vec3 ray;
      void main(){
        ray = position;
        vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.);
        gl_Position = clip.xyww;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D panorama, overcast;
      uniform bool late;
      uniform float angle;
      uniform vec3 horizon;
      varying vec3 ray;
      void main(){
        vec3 d = normalize(ray);
        vec2 st = vec2((atan(d.z,d.x)+angle)*0.159154943+0.5,asin(clamp(d.y,-1.,1.))*0.318309886+0.5);
        // Keep the mip level continuous across atan's longitude seam.
        vec2 dx=dFdx(st), dy=dFdy(st);
        dx.x-=floor(dx.x+.5);
        dy.x-=floor(dy.x+.5);
        vec3 rgb = textureGrad(panorama,st,dx,dy).rgb;
        vec3 sky = rgb*rgb*rgb*rgb*8.;
        if (late) {
          // Thin cloud layer at sunset. Only carry the broad cloud values over
          // from the midday sky, leaving a single sun and a single shadow direction.
          vec2 uv = vec2(st.x+.31, (st.y-.5)*1.55+.536);
          uv.y = min(.994,uv.y);
          vec3 cover = textureGrad(overcast,uv,dx*vec2(1.,1.55),dy*vec2(1.,1.55)).rgb;
          vec3 clouds = min(vec3(1.4),cover*cover*cover*cover*8.);
          float weight = (1.-smoothstep(.16,.31,d.y))*smoothstep(.0,.07,d.y);
          sky *= mix(vec3(1.),clamp(.46 + clouds * vec3(1.38,1.12,.86),vec3(.58),vec3(1.38)),weight);
        }
        vec3 haze = mix(horizon*.23,horizon,smoothstep(-.16,0.,d.y));
        gl_FragColor = vec4(mix(haze,sky,smoothstep(-.018,.095,d.y)), 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), material);
  sky.frustumCulled = false;
  sky.renderOrder = 1000; // Draw behind opaque geometry, before transparent particles.
  return sky;
}

export function createScene(renderer: THREE.WebGLRenderer) {
  const scene = new THREE.Scene();
  const sky = skyDome();
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.00018;
  sun.shadow.normalBias = .021;
  sun.shadow.radius = 1.3;
  Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 1, far: 285 });
  const fill = new THREE.HemisphereLight(0xc4dcff, 0x795235);
  const fog = new THREE.Fog(0xc5d6df);
  scene.fog = fog;
  scene.add(sun, sun.target, fill, sky);
  const generator = new THREE.PMREMGenerator(renderer);
  const skies = new Map<string, Promise<THREE.Texture>>();
  let environment: THREE.WebGLRenderTarget | undefined;
  let current = 0;
  const offset = new THREE.Vector3();

  const pause = () => new Promise((r) => setTimeout(r, 0)); // not rAF: a hidden tab must still finish loading
  const eye = new THREE.PerspectiveCamera();
  const offscreen = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });

  /** Upload textures and link shaders now, a slice at a time, rather than in the first frame that draws the map. */
  async function warm(current: () => boolean) {
    const textures = new Set<THREE.Texture>();
    scene.traverse((o) => {
      for (const m of [(o as THREE.Mesh).material ?? []].flat()) {
        // userData.textures: ones that only reach the shader through onBeforeCompile.
        const values = m instanceof THREE.ShaderMaterial ? Object.values(m.uniforms).map((u) => u.value) : [...Object.values(m), ...(m.userData.textures ?? [])];
        for (const v of values) if (v instanceof THREE.Texture && v.image) textures.add(v);
      }
    });
    let since = performance.now();
    for (const texture of textures) {
      if (!current()) return;
      renderer.initTexture(texture);
      if (performance.now() - since > 8) { await pause(); since = performance.now(); }
    }
    // Composer and probe both draw into a half-float target, which is part of the shader's key; so is having an
    // environment map (the probe capture has none).
    const env = scene.environment;
    renderer.setRenderTarget(offscreen);
    scene.environment = null;
    renderer.compile(scene, eye);
    scene.environment = env;
    if (env) renderer.compile(scene, eye);
    renderer.setRenderTarget(null);
    // renderer.compileAsync() throws if a material is disposed mid-wait (another map switch), so poll the programs.
    while (current() && !renderer.info.programs!.every((p) => (p as unknown as { isReady(): boolean }).isReady())) await pause();
  }

  function follow(position: THREE.Vector3) {
    sun.target.position.copy(position);
    sun.position.copy(position).add(offset);
  }

  async function lightMap(id: string, group?: THREE.Group, ready?: Promise<unknown>) {
    const generation = ++current;
    const profile = lightProfile(id);
    const { url } = profile;
    offset.copy(profile.direction).multiplyScalar(125);
    follow(sun.target.position);
    sun.color.set(profile.key);
    sun.intensity = profile.intensity;
    fill.intensity = profile.fill;
    fog.color.set(profile.fog);
    fog.near = profile.near;
    fog.far = profile.far;
    sky.material.uniforms.horizon!.value.copy(fog.color);
    sky.material.uniforms.angle!.value = profile.rotation;
    function skyTexture(path: string) {
      if (!skies.has(path)) skies.set(path, new THREE.TextureLoader().loadAsync(path).catch(error => {
        skies.delete(path);
        throw error;
      }));
      return skies.get(path)!;
    }
    try {
      const [texture, cloud] = await Promise.all([skyTexture(url), skyTexture(day).catch(() => null)]);
      if (current !== generation) return;
      texture.wrapS = THREE.RepeatWrapping;
      if (cloud) cloud.wrapS = THREE.RepeatWrapping;
      sky.material.uniforms.overcast!.value = cloud;
      sky.material.uniforms.late!.value = url === dusk && !!cloud;
      sky.material.uniforms.panorama!.value = texture;
    } catch (error) {
      console.warn('Using horizon colour because the sky could not load', error);
      if (current !== generation) return;
      scene.background = fog.color;
      sky.visible = false;
      return;
    }
    scene.background = null;
    sky.visible = true;
    await ready;
    if (generation !== current) return;
    await warm(() => generation === current);
    if (generation !== current) return;
    // Capture the stationary surroundings only once per map. Keep moving vehicles,
    // particles and temporary flash lights out of the paint and window reflections.
    const excluded = scene.children.filter(o => o.visible && o !== group && o !== sun && o !== fill && o !== sky && o !== sun.target);
    for (const object of excluded) object.visible = false;
    scene.environment = null;
    try {
      const next = generator.fromScene(scene, 0, .1, 550, { size: 128, position: profile.probe });
      environment?.dispose();
      environment = next;
    } finally {
      for (const object of excluded) object.visible = true;
      scene.environment = environment?.texture ?? null;
      scene.environmentIntensity = id === 'dead-mall' ? .66 : .8;
    }
  }
  return { scene, sun, follow, lightMap };
}
