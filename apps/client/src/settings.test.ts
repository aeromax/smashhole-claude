import { describe, expect, it } from 'vitest';
import { controlsConfig } from '@smashhole/shared';
import { DEFAULT_SETTINGS, dragAxis, loadBindings, showAmount, showSpeed, speedUnit, loadSettings, resetBindings, saveAutoQuality, saveBinding, saveSettings, savedAutoQuality } from './settings.ts';

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };

describe('settings', () => {
  it('defaults when nothing is stored, and round-trips what is', () => {
    const s = mem();
    expect(loadSettings(s)).toEqual(DEFAULT_SETTINGS);
    saveSettings({ quality: 'medium', volumes: { sfx: 0.5, engine: 0, announcer: 1, voice: 1.2 }, units: 'imperial', touch: false, mouseSteer: true, steerSensitivity: 1.5 }, s);
    expect(loadSettings(s)).toEqual({ quality: 'medium', volumes: { sfx: 0.5, engine: 0, announcer: 1, voice: 1.2 }, units: 'imperial', touch: false, mouseSteer: true, steerSensitivity: 1.5 });
  });
  it('shrugs off garbage and clamps volumes', () => {
    const s = mem();
    s.setItem('settings', '{not json');
    expect(loadSettings(s)).toEqual(DEFAULT_SETTINGS);
    s.setItem('settings', JSON.stringify({ quality: 'ludicrous', volumes: { sfx: 99, engine: -4, announcer: 'loud', voice: null }, units: 'furlongs' }));
    expect(loadSettings(s)).toEqual({ quality: 'auto', volumes: { sfx: 1.5, engine: 0, announcer: 1, voice: 1 }, units: 'metric', touch: true, mouseSteer: false, steerSensitivity: 1 });
  });
  it('remembers the benchmark result and ignores a bogus one', () => {
    const s = mem();
    expect(savedAutoQuality(s)).toBeUndefined();
    saveAutoQuality('high', s); expect(savedAutoQuality(s)).toBe('high');
    s.setItem('autoQuality', 'nope'); expect(savedAutoQuality(s)).toBeUndefined();
    saveAutoQuality(undefined, s); expect(s.getItem('autoQuality')).toBeNull();
  });
});

describe('drag axis', () => {
  it('has a dead zone and saturates, both ways', () => {
    expect([dragAxis(5, 60), dragAxis(38, 60), dragAxis(-500, 60)]).toEqual([0, 0.5, -1]);
  });
});

describe('units', () => {
  it('converts SI for display only', () => {
    expect([showSpeed(-25, 'metric'), speedUnit('metric')]).toEqual([90, 'km/h']);
    expect([showSpeed(25, 'imperial'), speedUnit('imperial')]).toEqual([56, 'mph']);
    expect(showAmount(12.5, 'm', 'metric')).toEqual([12.5, 'm']);
    expect(showAmount(12.5, 'm', 'imperial')).toEqual([41, 'ft']);
    expect(showAmount(3.2, 's', 'imperial')).toEqual([3.2, 's']);
  });
});

describe('bindings', () => {
  it('is controls.json until a key is rebound, and reset goes back', () => {
    const s = mem();
    expect(loadBindings(s).horn).toEqual(controlsConfig.keys.horn);
    saveBinding('horn', 'KeyG', s); saveBinding('throttle', 'KeyI', s);
    expect(loadBindings(s).horn).toEqual(['KeyG']);
    expect(loadBindings(s).throttle).toEqual(['KeyI']); // replaces the alternate arrow key too
    expect(loadBindings(s).brake).toEqual(controlsConfig.keys.brake);
    resetBindings(s);
    expect(loadBindings(s).horn).toEqual(controlsConfig.keys.horn);
  });
  it('ignores a stored binding for an action that cannot be rebound, or a malformed code', () => {
    const s = mem();
    s.setItem('bindings', JSON.stringify({ debug: 'KeyX', horn: '<script>' }));
    expect(loadBindings(s).debug).toEqual(controlsConfig.keys.debug);
    expect(loadBindings(s).horn).toEqual(controlsConfig.keys.horn);
  });
});
