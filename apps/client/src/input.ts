import { controlsConfig } from '@smashhole/shared';
import type { DriveInput } from './sim/vehicle.ts';
import { dragAxis, loadBindings, loadSettings, resetBindings as clearBindings, saveBinding, type Action, type Settings } from './settings.ts';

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

// Touch and mouse driving. Only pointers on the 3D view count, so menus and buttons keep working.
let controls = loadSettings();
export function setControls(s: Settings) {
  controls = { ...s };
  buttons.hidden = !s.touch;
  if (!s.touch) thumbs.forEach(release);
}

/** On-screen keys for what the thumbs can't do. They feed the same actions as the keyboard. CSS shows them on touch screens only. */
const buttons = document.createElement('div');
buttons.id = 'touch-buttons'; buttons.hidden = !controls.touch;
for (const [action, icon, label] of [['reset', '↻', 'Flip / reset (hold)'], ['camera', '🎥', 'Camera'], ['horn', '📣', 'Horn']] as const) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'ghost'; b.textContent = icon; b.setAttribute('aria-label', label);
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); held.add(action); pressed.add(action); });
  for (const type of ['pointerup', 'pointercancel'] as const) b.addEventListener(type, () => held.delete(action));
  b.addEventListener('contextmenu', (e) => e.preventDefault()); // long press is "hold", not a menu
  buttons.append(b);
}
document.body.append(buttons);

const RANGE = 60; // px of thumb travel from centre to full lock / full pedal
/** Left half of the screen is the pedal thumb, right half the steering thumb. Each stick centres where the thumb lands. */
const thumbs = (['left', 'right'] as const).map((side) => {
  const el = document.createElement('div');
  el.className = 'thumb'; el.hidden = true; el.setAttribute('aria-hidden', 'true');
  el.append(document.createElement('i'));
  document.body.append(el);
  return { side, el, id: undefined as number | undefined, x: 0, y: 0, dx: 0, dy: 0 };
});
type Thumb = (typeof thumbs)[number];
function release(t: Thumb) { t.id = undefined; t.dx = t.dy = 0; t.el.hidden = true; }
let mouseX: number | undefined; // cursor offset from screen centre, while over the 3D view

const onScene = (e: Event) => e.target instanceof HTMLCanvasElement && e.target.id === 'scene';
addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' || !controls.touch || !onScene(e)) return;
  const t = thumbs[e.clientX < innerWidth / 2 ? 0 : 1]!;
  if (t.id !== undefined) return;
  e.preventDefault();
  t.id = e.pointerId; t.x = e.clientX; t.y = e.clientY; t.dx = t.dy = 0;
  t.el.style.left = `${t.x}px`; t.el.style.top = `${t.y}px`; t.el.style.setProperty('--dx', '0px'); t.el.style.setProperty('--dy', '0px'); t.el.hidden = false;
});
addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse') { mouseX = onScene(e) ? e.clientX - innerWidth / 2 : undefined; return; }
  const t = thumbs.find((t) => t.id === e.pointerId);
  if (!t) return;
  t.dx = e.clientX - t.x; t.dy = e.clientY - t.y;
  const knob = (v: number) => `${Math.max(-RANGE, Math.min(RANGE, v))}px`;
  t.el.style.setProperty('--dx', knob(t.dx)); t.el.style.setProperty('--dy', t.side === 'left' ? knob(t.dy) : '0px');
});
for (const type of ['pointerup', 'pointercancel'] as const) addEventListener(type, (e) => { const t = thumbs.find((t) => t.id === e.pointerId); if (t) release(t); });
document.documentElement.addEventListener('pointerleave', () => { mouseX = undefined; });
addEventListener('blur', () => { held.clear(); thumbs.forEach(release); mouseX = undefined; });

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

  const [pedal, wheel] = thumbs as [Thumb, Thumb];
  const drive = -dragAxis(pedal.dy, RANGE);
  input.throttle = Math.max(input.throttle, drive);
  input.brake = Math.max(input.brake, -drive);
  input.handbrake ||= pedal.dx < -RANGE; // left thumb pulled left
  const clamp = (v: number) => Math.max(-1, Math.min(1, v));
  if (wheel.id !== undefined) input.steer = clamp(dragAxis(wheel.dx, RANGE) * controls.steerSensitivity) || input.steer;
  // Mouse steering: full lock a quarter of the screen from centre. Keys and thumbs win.
  else if (controls.mouseSteer && !input.steer && mouseX !== undefined) input.steer = clamp(dragAxis(mouseX, innerWidth / 4) * controls.steerSensitivity);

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
