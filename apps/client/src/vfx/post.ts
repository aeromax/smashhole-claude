import * as THREE from 'three';
import { BloomEffect, EffectComposer, EffectPass, RenderPass, SMAAEffect, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { graphicsConfig, type QualityName } from '@smashhole/shared';

/**
 * Post chain from the spec: N8AO -> ACES tone mapping -> bloom -> SMAA. Bloom runs after tone mapping so the
 * HDR sky (values far above 1) can't bloom the whole frame into haze. LUT grade and replay DOF come later.
 */
export function createPost(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, sun: THREE.DirectionalLight) {
  renderer.toneMapping = THREE.NoToneMapping; // tone mapping happens in the chain
  let composer: EffectComposer | undefined;
  // ?quality=low|medium|high|ultra pins a preset and skips the auto-benchmark.
  const forced = new URLSearchParams(location.search).get('quality') as QualityName | null;
  const pinned = !!forced && graphicsConfig.order.includes(forced);
  let quality: QualityName = pinned ? forced : graphicsConfig.default;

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
    composer.addPass(new EffectPass(camera, new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC })));
    composer.addPass(new EffectPass(camera, ...[
      ...(p.bloom ? [new BloomEffect({ intensity: 1.2, luminanceThreshold: 0.92, luminanceSmoothing: 0.06, mipmapBlur: true })] : []),
      new SMAAEffect(),
    ]));
    composer.setSize(innerWidth, innerHeight);
  }
  build(quality);

  // Auto-benchmark: step the preset down while the first seconds run under target.
  let benchT = 0, frames = 0, settled = pinned;
  return {
    get quality() { return quality; },
    setSize(w: number, h: number) { composer!.setSize(w, h); },
    render(dt: number, realDt: number) {
      composer!.render(dt);
      if (settled) return;
      benchT += realDt; frames++;
      if (benchT < graphicsConfig.benchmarkSeconds) return;
      const fps = frames / benchT;
      const idx = graphicsConfig.order.indexOf(quality);
      if (fps < graphicsConfig.targetFps && idx > 0) { build(graphicsConfig.order[idx - 1]!); benchT = 0; frames = 0; }
      else settled = true;
    },
  };
}
