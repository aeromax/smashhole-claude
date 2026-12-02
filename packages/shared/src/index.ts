import gameJson from '../../../content/config/game.json' with { type: 'json' };
import serverJson from '../../../content/config/server.json' with { type: 'json' };
import physicsJson from '../../../content/config/physics.json' with { type: 'json' };
import cameraJson from '../../../content/config/camera.json' with { type: 'json' };
import controlsJson from '../../../content/config/controls.json' with { type: 'json' };
import damageJson from '../../../content/config/damage.json' with { type: 'json' };
import graphicsJson from '../../../content/config/graphics.json' with { type: 'json' };
import audioJson from '../../../content/config/audio.json' with { type: 'json' };
import sedanJson from '../../../content/cars/placeholder-sedan/car.json' with { type: 'json' };
import thePitJson from '../../../content/maps/the-pit/map.json' with { type: 'json' };
import { GameNamesSchema, ServerConfigSchema, parseConfig } from './config.ts';
import {
  AudioConfigSchema, DamageConfigSchema, GraphicsConfigSchema, CameraConfigSchema, CarDefSchema, ControlsConfigSchema, MapDefSchema, PhysicsConfigSchema,
} from './schemas.ts';

export * from './config.ts';
export * from './schemas.ts';

export const names = parseConfig('game.json', GameNamesSchema, gameJson);
export const serverConfig = parseConfig('server.json', ServerConfigSchema, serverJson);
export const physicsConfig = parseConfig('physics.json', PhysicsConfigSchema, physicsJson);
export const cameraConfig = parseConfig('camera.json', CameraConfigSchema, cameraJson);
export const controlsConfig = parseConfig('controls.json', ControlsConfigSchema, controlsJson);
export const damageConfig = parseConfig('damage.json', DamageConfigSchema, damageJson);
export const graphicsConfig = parseConfig('graphics.json', GraphicsConfigSchema, graphicsJson);
export const audioConfig = parseConfig('audio.json', AudioConfigSchema, audioJson);

// ponytail: content is bundled statically for now; the server-side content manifest lands with M4/M7.
export const cars = { 'placeholder-sedan': parseConfig('cars/placeholder-sedan/car.json', CarDefSchema, sedanJson) };
export const maps = { 'the-pit': parseConfig('maps/the-pit/map.json', MapDefSchema, thePitJson) };
export * from './events.ts';
