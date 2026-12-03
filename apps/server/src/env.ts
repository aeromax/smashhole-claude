import { accessSync, constants } from 'node:fs';
import { publishDir } from './cars.ts';

/**
 * Production sanity check, run once at startup. Returns warnings, never throws: a missing optional setting must not stop
 * the server from booting (Coolify would loop on a failing health check). `PORT` is the one hard error, because a bad
 * value would make `listen` bind a random port that the proxy can't reach.
 */
export function checkEnv(env: NodeJS.ProcessEnv = process.env): { port: number | undefined; warnings: string[]; error?: string } {
  const warnings: string[] = [];
  let port: number | undefined;
  if (env.PORT !== undefined && env.PORT !== '') {
    port = Number(env.PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { port: undefined, warnings, error: `PORT must be 1-65535, got "${env.PORT}"` };
  }
  if (env.NODE_ENV === 'production') {
    if (!env.SERVER_PASSWORD) warnings.push('SERVER_PASSWORD is unset: anyone with the link can create rooms and join.');
    if (!env.ADMIN_PASSWORD) warnings.push('ADMIN_PASSWORD is unset: Car Prep (/admin/cars/) is off.');
    else if (env.ADMIN_PASSWORD.length < 12) warnings.push('ADMIN_PASSWORD is short; the admin API can be guessed at 20 tries per 10 minutes. Use 12+ characters.');
    if (!env.CARS_DIR) warnings.push('CARS_DIR is unset: cars published with Car Prep are lost on every redeploy. Point it at a persistent volume.');
    else {
      try { accessSync(publishDir(), constants.W_OK); } catch { warnings.push(`CARS_DIR (${publishDir()}) is missing or not writable; publishing a car will fail.`); }
    }
  }
  const lk = [env.LIVEKIT_URL, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET].filter(Boolean).length;
  if (lk > 0 && lk < 3) warnings.push('LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET must all be set; voice is off until they are.');
  if (env.LIVEKIT_URL && !/^wss?:\/\//.test(env.LIVEKIT_URL)) warnings.push('LIVEKIT_URL should start with wss:// (or ws:// locally).');
  return { port, warnings };
}
