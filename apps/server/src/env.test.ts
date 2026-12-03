import { describe, expect, it } from 'vitest';
import { checkEnv } from './env.ts';

describe('checkEnv', () => {
  it('accepts a missing or valid PORT and refuses a bad one', () => {
    expect(checkEnv({}).port).toBeUndefined();
    expect(checkEnv({ PORT: '3000' }).port).toBe(3000);
    for (const PORT of ['abc', '0', '70000', '12.5']) expect(checkEnv({ PORT }).error).toMatch(/PORT/);
  });
  it('is quiet in dev and warns about every missing production secret', () => {
    expect(checkEnv({}).warnings).toEqual([]);
    const w = checkEnv({ NODE_ENV: 'production' }).warnings.join('\n');
    expect(w).toMatch(/SERVER_PASSWORD/); expect(w).toMatch(/ADMIN_PASSWORD/); expect(w).toMatch(/CARS_DIR/);
  });
  it('flags a half-set LiveKit config but never throws', () => {
    expect(checkEnv({ LIVEKIT_URL: 'wss://x.livekit.cloud' }).warnings.join()).toMatch(/must all be set/);
    expect(checkEnv({ LIVEKIT_URL: 'https://x', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's' }).warnings.join()).toMatch(/wss/);
    expect(checkEnv({ LIVEKIT_URL: 'wss://x', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's' }).warnings).toEqual([]);
  });
});
