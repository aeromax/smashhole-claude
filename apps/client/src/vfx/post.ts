import * as THREE from 'three';
import { BlendFunction, Effect, BloomEffect, EffectComposer, EffectPass, RenderPass, SMAAEffect, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { graphicsConfig, type QualityName } from '@smashhole/shared';
import { AutoQuality } from '../quality.ts';
import { loadSettings, saveAutoQuality, savedAutoQuality } from '../settings.ts';

/**
 * Post chain from the spec: N8AO -> ACES tone mapping -> bloom -> SMAA. Bloom runs after tone mapping so the
 * HDR sky (values far above 1) can't bloom the whole frame into haze. LUT grade and replay DOF come later.
 */
export function createPost(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, sun: THREE.DirectionalLight) {
  renderer.toneMapping = THREE.NoToneMapping; // tone mapping happens in the chain
  let composer: EffectComposer | undefined;
  // Preset order of precedence: ?quality=... (tests, bug reports) > the player's choice in Settings > what the first-launch
  // benchmark settled on > the benchmark itself, which runs once and is remembered.
  const forced = new URLSearchParams(location.search).get('quality') as QualityName | null;
  const pinned = !!forced && graphicsConfig.order.includes(forced);
  const chosen = loadSettings().quality;
  const remembered = savedAutoQuality();
  let quality: QualityName = pinned ? forced : chosen !== 'auto' ? chosen : remembered ?? graphicsConfig.default;
  const startBench = () => new AutoQuality(graphicsConfig.default, graphicsConfig.order, graphicsConfig.benchmarkSeconds, graphicsConfig.targetFps, graphicsConfig.warmupSeconds);
  let bench: AutoQuality | undefined = !pinned && chosen === 'auto' && !remembered ? startBench() : undefined;

  function build(q: QualityName) {
    const p = graphicsConfig.presets[q];
    quality = q;
    composer?.dispose();
    renderer.setPixelRatio(Math.min(devicePixelRatio, p.pixelRatio));
    if (sun.shadow.mapSize.x !== p.shadowMapSize) {
      sun.shadow.mapSize.set(p.shadowMapSize, p.shadowMapSize);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    }
    composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType });
    composer.addPass(new RenderPass(scene, camera));
    if (p.ao !== 'off') {
      const ao = new N8AOPostPass(scene, camera, innerWidth, innerHeight);
      Object.assign(ao.configuration, { aoRadius: 2, distanceFalloff: 1, intensity: 2.5, gammaCorrection: false });
      ao.setQualityMode(p.ao);
      composer.addPass(ao);
    }
    // A gentle lens falloff and cooler toe share the tone-mapping draw.
    const finish = new Effect('TrackGrade', `
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec2 fromCenter = (uv-.5)*vec2(1.1,.95);
        float falloff = smoothstep(.055,.59,dot(fromCenter,fromCenter));
        vec3 rgb = inputColor.rgb;
        float tone = dot(rgb,vec3(.2126,.7152,.0722));
        rgb *= mix(vec3(.94,.99,1.08), vec3(1.02,1.,.978),smoothstep(.008,.49,tone));
        outputColor = vec4(rgb*(1.-falloff*.19), inputColor.a);
      }`, { blendFunction: BlendFunction.NORMAL });
    composer.addPass(new EffectPass(camera, new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC }), finish));
    composer.addPass(new EffectPass(camera, ...[
      ...(p.bloom ? [new BloomEffect({ intensity: 1.2, luminanceThreshold: 0.92, luminanceSmoothing: 0.06, mipmapBlur: true })] : []),
      new SMAAEffect(),
    ]));
    composer.setSize(innerWidth, innerHeight);
  }
  build(quality);

  return {
    get quality() { return quality; },
    get benchmarking() { return !!bench; },
    setSize(w: number, h: number) { composer!.setSize(w, h); },
    /** Settings menu: a preset, or 'auto' to forget the benchmark's result and run it again. */
    choose(q: 'auto' | QualityName) {
      saveAutoQuality(undefined);
      if (q === 'auto') { bench = startBench(); build(graphicsConfig.default); } else { bench = undefined; build(q); }
    },
    render(dt: number, realDt: number) {
      composer!.render(dt);
      if (!bench) return;
      const next = bench.frame(realDt, document.hidden);
      if (next) build(next);
      if (bench.settled) { saveAutoQuality(bench.quality); bench = undefined; }
    },
  };
}
