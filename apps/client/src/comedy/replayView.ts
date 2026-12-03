import * as THREE from 'three';
import { comedyConfig } from '@smashhole/shared';
import { sampleClip, type Clip } from './replay.ts';

const R = comedyConfig.replay;

/**
 * Plays the match's best wreck on the results screen: proxy boxes for every car, replayed from the clip the client
 * recorded, slowed to `slowmoScale` around the impact. Own little renderer so the main scene stays untouched.
 */
export class ReplayView {
  private canvas?: HTMLCanvasElement;
  private renderer?: THREE.WebGLRenderer;
  private raf = 0;
  /** What's on screen now (for tests): clip seq and playback position in clip seconds. */
  playing: { seq: number; at: number } | null = null;

  /** Start (or keep) playing `clip` on `canvas`; `colors` paints each car. Same canvas + clip is a no-op. */
  show(canvas: HTMLCanvasElement | null, clip: Clip | undefined, colors: (id: string) => string) {
    if (canvas === this.canvas && (!clip || this.playing?.seq === clip.seq)) return;
    this.stop();
    if (!canvas || !clip || clip.frames.length < 2) return;
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
    this.renderer.setSize(canvas.clientWidth || 480, canvas.clientHeight || 270, false);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1b2430);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6), new THREE.DirectionalLight(0xffffff, 1.4));
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: 0x39434f }));
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    const meshes = new Map<string, THREE.Mesh>();
    for (const id of clip.frames[0]!.cars.keys()) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.3, 4.4), new THREE.MeshStandardMaterial({ color: colors(id) }));
      m.position.y = 0.7;
      meshes.set(id, m);
      scene.add(m);
    }
    const flash = new THREE.PointLight(0xffa030, 0, 40);
    scene.add(flash);
    const cam = new THREE.PerspectiveCamera(50, (canvas.clientWidth || 480) / (canvas.clientHeight || 270), 0.1, 500);
    const t0 = clip.frames[0]!.t, t1 = clip.frames.at(-1)!.t;
    this.playing = { seq: clip.seq, at: 0 };
    let t = t0, last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      // Slow-mo for the half second around the hit, normal speed otherwise.
      t += dt * (Math.abs(t - clip.impactAt) < 0.5 ? R.slowmoScale : 1);
      if (t > t1 + 0.8) t = t0;
      const poses = sampleClip(clip, Math.min(t, t1))!;
      for (const [id, pose] of poses) { const m = meshes.get(id); if (m) { m.position.set(...pose.p); m.quaternion.set(...pose.q); } }
      const victim = poses.get(clip.victim)?.p ?? [0, 0, 0];
      const a = (t - t0) * 0.35;
      cam.position.set(victim[0] + Math.cos(a) * 16, victim[1] + 7, victim[2] + Math.sin(a) * 16);
      cam.lookAt(victim[0], victim[1], victim[2]);
      const near = Math.abs(t - clip.impactAt) < 0.15;
      flash.position.set(victim[0], victim[1] + 1, victim[2]);
      flash.intensity = near ? 400 : 0;
      this.playing = { seq: clip.seq, at: t - t0 };
      this.renderer?.render(scene, cam);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.renderer?.dispose();
    this.renderer = undefined;
    this.canvas = undefined;
    this.playing = null;
  }
}
