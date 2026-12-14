import { graphicsConfig, type QualityName } from '@smashhole/shared';
import { BUSES, DEFAULT_SETTINGS, REBINDABLE, loadSettings, saveSettings, type Action, type Bus, type Units } from './settings.ts';
import { keysFor, rebind, resetBindings, setControls } from './input.ts';

const BUS_LABEL: Record<Bus, string> = { sfx: 'Effects', engine: 'Engines', announcer: 'Announcer', voice: 'Voice chat' };
const QUALITY_LABEL: Record<QualityName, string> = { low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' };
export const keyLabel = (code: string) => ({ ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: 'Space', ShiftLeft: 'Shift', ShiftRight: 'Shift' } as Record<string, string>)[code] ?? code.replace(/^Key|^Digit/, '');

export interface SettingsHooks {
  setVolume(bus: Bus, v: number): void;
  /** Applies a preset immediately ('auto' re-runs the benchmark). */
  setQuality(q: 'auto' | QualityName): void;
  /** What the renderer is using right now, for the "Auto (now High)" label. */
  currentQuality(): QualityName;
  /** Mic test, only offered once voice is connected. */
  micTest?: { available(): boolean; active(): boolean; toggle(): void };
}

let units: Units = DEFAULT_SETTINGS.units;
/** The player's chosen display units, for the HUD and results. */
export const currentUnits = () => units;

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;

/** The Settings panel: graphics preset, units, the four audio bus volumes, key rebinding, mic test. Esc or the gear toggles it. */
export function initSettings(hooks: SettingsHooks) {
  const el = $('#settings');
  const settings = loadSettings();
  let capturing: Action | undefined;
  units = settings.units;
  for (const b of BUSES) hooks.setVolume(b, settings.volumes[b]);

  const render = () => {
    const key = (a: Action) => keysFor(a).map((c) => `<kbd>${keyLabel(c)}</kbd>`).join('');
    el.innerHTML = `<h2>Settings <button class="ghost mini" data-act="close" aria-label="Close settings">✕</button></h2>
      <h3>Graphics</h3>
      <select data-act="quality" aria-label="Graphics quality">
        <option value="auto"${settings.quality === 'auto' ? ' selected' : ''}>Auto (now ${QUALITY_LABEL[hooks.currentQuality()]})</option>
        ${graphicsConfig.order.map((q) => `<option value="${q}"${settings.quality === q ? ' selected' : ''}>${QUALITY_LABEL[q]}</option>`).join('')}
      </select>
      <h3>Units</h3>
      <select data-act="units" aria-label="Units">
        <option value="metric"${settings.units === 'metric' ? ' selected' : ''}>Metric (km/h, m)</option>
        <option value="imperial"${settings.units === 'imperial' ? ' selected' : ''}>Imperial (mph, ft)</option>
      </select>
      <h3>Volume</h3>
      ${BUSES.map((b) => `<label class="vol"><span>${BUS_LABEL[b]}</span><input type="range" min="0" max="150" step="5" value="${Math.round(settings.volumes[b] * 100)}" data-vol="${b}" aria-label="${BUS_LABEL[b]} volume" /><output>${Math.round(settings.volumes[b] * 100)}%</output></label>`).join('')}
      ${hooks.micTest?.available() ? `<button class="ghost" data-act="mictest">${hooks.micTest.active() ? 'Stop mic test' : 'Mic test'}</button>` : ''}
      <h3>Controls</h3>
      <label class="check"><input type="checkbox" data-act="touch"${settings.touch ? ' checked' : ''} /> Touch controls</label>
      <p class="note">Left thumb: up gas, down brake/reverse, left handbrake. Right thumb: steer.</p>
      <label class="check"><input type="checkbox" data-act="mouseSteer"${settings.mouseSteer ? ' checked' : ''} /> Mouse steering</label>
      <label class="vol"><span>Sensitivity</span><input type="range" min="50" max="200" step="10" value="${Math.round(settings.steerSensitivity * 100)}" data-sens aria-label="Touch and mouse steering sensitivity" /><output>${Math.round(settings.steerSensitivity * 100)}%</output></label>
      <div class="keys">${REBINDABLE.map(([a, label]) => `<span>${label}</span><button class="ghost mini" data-key="${a}" aria-label="Rebind ${label}">${capturing === a ? 'Press a key…' : key(a)}</button>`).join('')}</div>
      <button class="ghost" data-act="reset-keys">Reset controls</button>
      <p class="note">Gamepad uses the standard mapping. Esc closes this.</p>`;
  };
  const open = (on: boolean) => { el.hidden = !on; capturing = undefined; if (on) render(); };
  const save = () => { saveSettings(settings); setControls(settings); };

  el.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if ('sens' in t.dataset) { settings.steerSensitivity = Number(t.value) / 100; save(); t.nextElementSibling!.textContent = `${t.value}%`; return; }
    if (!t.dataset.vol) return;
    const bus = t.dataset.vol as Bus, v = Number(t.value) / 100;
    settings.volumes[bus] = v; hooks.setVolume(bus, v); save();
    t.nextElementSibling!.textContent = `${t.value}%`;
  });
  el.addEventListener('change', (e) => {
    const t = e.target as HTMLSelectElement;
    if (t.dataset.act === 'units') { units = settings.units = t.value as Units; save(); t.blur(); return; }
    if (t.dataset.act === 'touch' || t.dataset.act === 'mouseSteer') { settings[t.dataset.act] = (e.target as HTMLInputElement).checked; save(); t.blur(); return; }
    if (t.dataset.act !== 'quality') return;
    settings.quality = t.value as Settings['quality']; save(); hooks.setQuality(settings.quality); render(); t.blur();
  });
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    if (b.dataset.key) { capturing = b.dataset.key as Action; render(); return; }
    if (b.dataset.act === 'close') open(false);
    else if (b.dataset.act === 'reset-keys') { resetBindings(); render(); }
    else if (b.dataset.act === 'mictest') { hooks.micTest?.toggle(); render(); }
    b.blur(); // keep the keyboard for driving
  });

  // Capture phase, so the pressed key becomes the binding instead of also driving the car.
  addEventListener('keydown', (e) => {
    if (capturing) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.code !== 'Escape') rebind(capturing, e.code);
      capturing = undefined; render();
      return;
    }
    if (e.code === 'Escape' && !(e.target instanceof HTMLElement && e.target.matches('input[type=text], input[type=password]'))) { e.preventDefault(); open(!!el.hidden); }
  }, true);
  $('#settings-btn').addEventListener('click', (e) => { open(!!el.hidden); (e.currentTarget as HTMLElement).blur(); });
  return { render, get open() { return !el.hidden; } };
}
type Settings = ReturnType<typeof loadSettings>;
