import { controlsConfig } from '@smashhole/shared';
import type { DriveInput } from './sim/vehicle.ts';
import { loadBindings, resetBindings as clearBindings, saveBinding, type Action } from './settings.ts';

// One key can serve several actions (arrows steer while driving and cycle targets while spectating).
let bindings = loadBindings();
let keyToActions = new Map<string, Action[]>();
function index() {
  keyToActions = new Map();
  for (const [action, codes] of Object.entries(bindings) as [Action, string[]][]) {
    for (const code of codes) keyToActions.set(code, [...(keyToActions.get(code) ?? []), action]);
  }
}
index();
export const keysFor = (a: Action) => bindings[a];
export function rebind(action: Action, code: string) { saveBinding(action, code); bindings = loadBindings(); index(); }
export function resetBindings() { clearBindings(); bindings = loadBindings(); index(); }

const held = new Set<Action>();
const pressed = new Set<Action>(); // edge-triggered, cleared each frame

const typing = (e: Event) => e.target instanceof HTMLElement && e.target.matches('input, textarea, select');

addEventListener('keydown', (e) => {
  if (typing(e)) return;
  const actions = keyToActions.get(e.code);
  if (!actions) return;
  e.preventDefault();
  for (const a of actions) { if (!e.repeat) pressed.add(a); held.add(a); }
});
addEventListener('keyup', (e) => {
  for (const a of keyToActions.get(e.code) ?? []) held.delete(a);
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
  scoreboard: boolean;
  spectate: -1 | 0 | 1;
  pushToTalk: boolean;
  radio: boolean;
  usePressed: boolean;
  /** Rocket Boost (Shift). */
  boost: boolean;
  /** Horn soundboard: 1-4 on the keys or D-pad, 0 when none was pressed this frame. */
  sound: 0 | 1 | 2 | 3 | 4;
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
    scoreboard: held.has('scoreboard'),
    spectate: pressed.has('spectateNext') ? 1 : pressed.has('spectatePrev') ? -1 : 0,
    pushToTalk: held.has('pushToTalk'),
    radio: held.has('radio'),
    usePressed: pressed.has('use'),
    boost: held.has('boost'),
    sound: pressed.has('sound1') ? 1 : pressed.has('sound2') ? 2 : pressed.has('sound3') ? 3 : pressed.has('sound4') ? 4 : 0,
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
    input.pushToTalk ||= down(gp.pushToTalk);
    input.radio ||= down(gp.radio);
    input.scoreboard ||= down(gp.scoreboard);
    input.cameraPressed ||= down(gp.camera) && !lastPad[gp.camera];
    input.usePressed ||= down(gp.use) && !lastPad[gp.use];
    input.boost ||= down(gp.boost);
    if (!input.sound) input.sound = ([gp.sound1, gp.sound2, gp.sound3, gp.sound4].findIndex((b) => down(b) && !lastPad[b]) + 1) as 0 | 1 | 2 | 3 | 4;
    lastPad = pad.buttons.map((b) => b.pressed);
  }
  return input;
}
