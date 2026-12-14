import { controlsConfig, graphicsConfig, type QualityName } from '@smashhole/shared';

export const BUSES = ['sfx', 'engine', 'announcer', 'voice'] as const;
export type Bus = (typeof BUSES)[number];
export type Action = keyof typeof controlsConfig.keys;
export type Units = 'metric' | 'imperial';
export interface Settings { quality: 'auto' | QualityName; volumes: Record<Bus, number>; units: Units; touch: boolean; mouseSteer: boolean; steerSensitivity: number }

/** Display-only conversion: everything in the game stays SI, only what's shown changes. */
export const speedUnit = (u: Units) => (u === 'imperial' ? 'mph' : 'km/h');
export const showSpeed = (metresPerSecond: number, u: Units) => Math.round(Math.abs(metresPerSecond) * (u === 'imperial' ? 2.236936 : 3.6));
/** A value tagged with a unit (awards use 'm', 's', '$', ''): only metres change, to feet. */
export const showAmount = (value: number, unit: string, u: Units): [number, string] =>
  unit === 'm' && u === 'imperial' ? [Math.round(value * 32.8084) / 10, 'ft'] : [value, unit];

/** The actions a player can rebind (the rest are fixed: debug, spectate arrows, soundboard digits). */
export const REBINDABLE: [Action, string][] = [
  ['throttle', 'Throttle'], ['brake', 'Brake / reverse'], ['left', 'Steer left'], ['right', 'Steer right'], ['handbrake', 'Handbrake'], ['reset', 'Flip / reset (hold)'],
  ['camera', 'Camera'], ['lookBack', 'Look back'], ['horn', 'Horn'], ['boost', 'Boost'], ['use', 'Use (catapult)'], ['pushToTalk', 'Push to talk'], ['radio', 'Radio'], ['scoreboard', 'Scoreboard'],
];

const KEY = 'settings', KEYS = 'bindings', AUTO = 'autoQuality';
export const DEFAULT_SETTINGS: Settings = { quality: 'auto', volumes: { sfx: 1, engine: 1, announcer: 1, voice: 1 }, units: 'metric', touch: true, mouseSteer: false, steerSensitivity: 1 };

/** Analog axis from a drag distance in px: dead for `dead`, full at `dead + range`. */
export const dragAxis = (px: number, range: number, dead = 8) => Math.sign(px) * Math.min(1, Math.max(0, Math.abs(px) - dead) / range);
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const parse = (raw: string | null): unknown => { try { return raw ? JSON.parse(raw) : undefined; } catch { return undefined; } };
const isQuality = (v: unknown): v is QualityName => typeof v === 'string' && (graphicsConfig.order as readonly string[]).includes(v);

/** Never throws: anything unreadable or out of range falls back to the default for that field. */
export function loadSettings(store: Store = localStorage): Settings {
  const raw = parse(store.getItem(KEY)) as { quality?: unknown; volumes?: Record<string, unknown>; units?: unknown; touch?: unknown; mouseSteer?: unknown; steerSensitivity?: unknown } | undefined;
  const volumes = { ...DEFAULT_SETTINGS.volumes };
  for (const b of BUSES) { const v = raw?.volumes?.[b]; if (typeof v === 'number' && Number.isFinite(v)) volumes[b] = Math.min(1.5, Math.max(0, v)); }
  return {
    quality: isQuality(raw?.quality) ? raw.quality : 'auto', volumes, units: raw?.units === 'imperial' ? 'imperial' : 'metric',
    touch: raw?.touch !== false, mouseSteer: raw?.mouseSteer === true,
    steerSensitivity: typeof raw?.steerSensitivity === 'number' && Number.isFinite(raw.steerSensitivity) ? Math.min(2, Math.max(0.5, raw.steerSensitivity)) : 1,
  };
}
export const saveSettings = (s: Settings, store: Store = localStorage) => store.setItem(KEY, JSON.stringify(s));

/** The preset the first-launch benchmark settled on, so later launches don't re-run it. */
export const savedAutoQuality = (store: Store = localStorage): QualityName | undefined => { const v = store.getItem(AUTO); return isQuality(v) ? v : undefined; };
export const saveAutoQuality = (q: QualityName | undefined, store: Store = localStorage) => (q ? store.setItem(AUTO, q) : store.removeItem(AUTO));

/** Keyboard bindings: controls.json plus the player's overrides (one key per rebound action). */
export function loadBindings(store: Store = localStorage): Record<Action, string[]> {
  const out = Object.fromEntries(Object.entries(controlsConfig.keys).map(([a, k]) => [a, [...k]])) as Record<Action, string[]>;
  const raw = parse(store.getItem(KEYS)) as Record<string, unknown> | undefined;
  for (const [a] of REBINDABLE) { const v = raw?.[a]; if (typeof v === 'string' && /^[A-Za-z0-9]{1,20}$/.test(v)) out[a] = [v]; }
  return out;
}
export function saveBinding(action: Action, code: string, store: Store = localStorage) {
  const raw = (parse(store.getItem(KEYS)) as Record<string, string> | undefined) ?? {};
  store.setItem(KEYS, JSON.stringify({ ...raw, [action]: code }));
}
export const resetBindings = (store: Store = localStorage) => store.removeItem(KEYS);
