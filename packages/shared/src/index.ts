import gameJson from '../../../content/config/game.json' with { type: 'json' };
import serverJson from '../../../content/config/server.json' with { type: 'json' };
import { GameNamesSchema, ServerConfigSchema, parseConfig } from './config.ts';

export * from './config.ts';

export const names = parseConfig('game.json', GameNamesSchema, gameJson);
export const serverConfig = parseConfig('server.json', ServerConfigSchema, serverJson);
