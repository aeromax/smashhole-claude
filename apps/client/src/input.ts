import { controlsConfig } from '@smashhole/shared';
import type { DriveInput } from './sim/vehicle.ts';

type Action = keyof typeof controlsConfig.keys;
const keyToAction = new Map<string, Action>();
for (const [action, codes] of Object.entries(controlsConfig.keys) as [Action, string[]][]) {
  for (const code of codes) keyToAction.set(code, action);
}

const held = new Set<Action>();
const pressed = new Set<Action>(); // edge-triggered, cleared each frame

addEventListener('keydown', (e) => {
  const action = keyToAction.get(e.code);
  if (!action) return;
  e.preventDefault();
  if (!e.repeat) pressed.add(action);
  held.add(action);
});
addEventListener('keyup', (e) => {
  const action = keyToAction.get(e.code);
  if (action) held.delete(action);
});
addEventListener('blur', () => held.clear());

const gp = controlsConfig.gamepad;
let lastPad: boolean[] = [];

export interface FrameInput extends DriveInput {
  reset: boolean;
  lookBack: boolean;
  horn: boolean;
  cameraPressed: boolean;
  debugPressed: boolean;
  usingGamepad: boolean;
}

/** Poll keyboard + first connected standard gamepad once per frame. */
export function pollInput(): FrameInput {
  const k = (a: Action) => (held.has(a) ? 1 : 0);
  const input: FrameInput = {
    throttle: k('throttle'),
    brake: k('brake'),
    steer: k('right') - k('left'),
    handbrake: held.has('handbrake'),
    reset: held.has('reset'),
    lookBack: held.has('lookBack'),
    horn: held.has('horn'),
    cameraPressed: pressed.has('camera'),
    debugPressed: pressed.has('debug'),
    usingGamepad: false,
  };
  pressed.clear();

  const pad = navigator.getGamepads?.().find((p) => p && p.mapping === 'standard');
  if (pad) {
    const btn = (i: number) => pad.buttons[i]?.value ?? 0;
    const down = (i: number) => pad.buttons[i]?.pressed ?? false;
    const stick = pad.axes[0] ?? 0;
    const steer = Math.abs(stick) < gp.deadzone ? 0 : (stick - Math.sign(stick) * gp.deadzone) / (1 - gp.deadzone);
    if (btn(gp.throttle) > 0.02 || btn(gp.brake) > 0.02 || steer !== 0) input.usingGamepad = true;
    input.throttle = Math.max(input.throttle, btn(gp.throttle));
    input.brake = Math.max(input.brake, btn(gp.brake));
    if (steer !== 0) input.steer = steer;
    input.handbrake ||= down(gp.handbrake);
    input.reset ||= down(gp.reset);
    input.lookBack ||= down(gp.lookBack);
    input.horn ||= down(gp.horn);
    input.cameraPressed ||= down(gp.camera) && !lastPad[gp.camera];
    lastPad = pad.buttons.map((b) => b.pressed);
  }
  return input;
}
