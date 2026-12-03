import { z } from 'zod';

// Every tunable number and name lives in content/config/*.json and is validated here at load.

export const GameNamesSchema = z.object({
  name: z.string().min(1),
  mainEvent: z.string().min(1),
  ragdoll: z.string().min(1),
});

export const ServerConfigSchema = z.object({
  defaultPort: z.number().int().positive(),
  maxPlayers: z.number().int().min(2).max(16),
  roomName: z.string().min(1),
  /** How long a dropped player keeps their seat. */
  reconnectSeconds: z.number().positive(),
  /** Backstop on SIGTERM: exit after this long even if rooms haven't closed (Docker kills at 10 s). */
  shutdownGraceSeconds: z.number().positive(),
});

export type GameNames = z.infer<typeof GameNamesSchema>;
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

/** Validate one config file; throws with the file name and zod's path-level messages. */
export function parseConfig<T extends z.ZodType>(file: string, schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) throw new Error(`Invalid ${file}:\n${z.prettifyError(result.error)}`);
  return result.data;
}
