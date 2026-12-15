import gameJson from '../../../content/config/game.json' with { type: 'json' };
import serverJson from '../../../content/config/server.json' with { type: 'json' };
import physicsJson from '../../../content/config/physics.json' with { type: 'json' };
import cameraJson from '../../../content/config/camera.json' with { type: 'json' };
import controlsJson from '../../../content/config/controls.json' with { type: 'json' };
import damageJson from '../../../content/config/damage.json' with { type: 'json' };
import groundJson from '../../../content/config/ground.json' with { type: 'json' };
import { GROUND_CHUNK_BYTES, GROUND_CHUNK_HEADER } from './net.ts';
import graphicsJson from '../../../content/config/graphics.json' with { type: 'json' };
import modesJson from '../../../content/config/modes.json' with { type: 'json' };
import netJson from '../../../content/config/net.json' with { type: 'json' };
import killfeedJson from '../../../content/packs/killfeed.json' with { type: 'json' };
import tauntsJson from '../../../content/packs/taunts.json' with { type: 'json' };
import voiceJson from '../../../content/config/voice.json' with { type: 'json' };
import audioJson from '../../../content/config/audio.json' with { type: 'json' };
import sedanJson from '../../../content/cars/placeholder-sedan/car.json' with { type: 'json' };
import thePitJson from '../../../content/maps/the-pit/map.json' with { type: 'json' };
import thePlateJson from '../../../content/maps/the-plate/map.json' with { type: 'json' };
import suburbiaJson from '../../../content/maps/suburbia/map.json' with { type: 'json' };
import stuntQuarryJson from '../../../content/maps/stunt-quarry/map.json' with { type: 'json' };
import propsJson from '../../../content/config/props.json' with { type: 'json' };
import claimsJson from '../../../content/packs/claims.json' with { type: 'json' };
import announcerJson from '../../../content/packs/announcer.json' with { type: 'json' };
import awardsJson from '../../../content/packs/awards.json' with { type: 'json' };
import jokesJson from '../../../content/packs/jokes.json' with { type: 'json' };
import comedyJson from '../../../content/config/comedy.json' with { type: 'json' };
import botsJson from '../../../content/config/bots.json' with { type: 'json' };
import mutatorsJson from '../../../content/config/mutators.json' with { type: 'json' };
import junkyardJson from '../../../content/maps/junkyard/map.json' with { type: 'json' };
import quarryPitJson from '../../../content/maps/quarry-pit/map.json' with { type: 'json' };
import deadMallJson from '../../../content/maps/dead-mall/map.json' with { type: 'json' };
import airportSchonefeldJson from '../../../content/maps/airport-schonefeld/map.json' with { type: 'json' };
import { PropsConfigSchema } from './props.ts';
import { GameNamesSchema, ServerConfigSchema, parseConfig } from './config.ts';
import {
  BotsConfigSchema, AudioConfigSchema, VoiceConfigSchema, ClaimsPackSchema, AnnouncerPackSchema, AwardsPackSchema, JokesPackSchema, ComedyConfigSchema, MutatorsConfigSchema, type MapDef, KillfeedPackSchema, TauntsPackSchema, DamageConfigSchema, GroundConfigSchema, GraphicsConfigSchema, ModesConfigSchema, NetConfigSchema, CameraConfigSchema, CarDefSchema, ControlsConfigSchema, MapDefSchema, PhysicsConfigSchema,
} from './schemas.ts';

export * from './config.ts';
export * from './schemas.ts';
export * from './props.ts';

export const names = parseConfig('game.json', GameNamesSchema, gameJson);
export const serverConfig = parseConfig('server.json', ServerConfigSchema, serverJson);
export const physicsConfig = parseConfig('physics.json', PhysicsConfigSchema, physicsJson);
export const cameraConfig = parseConfig('camera.json', CameraConfigSchema, cameraJson);
export const controlsConfig = parseConfig('controls.json', ControlsConfigSchema, controlsJson);
export const damageConfig = parseConfig('damage.json', DamageConfigSchema, damageJson);
export const groundConfig = parseConfig('ground.json', GroundConfigSchema, groundJson);
/** The most chunks one ground snapshot (≤ snapshotMaxBytes packed) can take. */
export const GROUND_MAX_CHUNKS = Math.ceil(groundConfig.snapshotMaxBytes / (GROUND_CHUNK_BYTES - GROUND_CHUNK_HEADER));
export const graphicsConfig = parseConfig('graphics.json', GraphicsConfigSchema, graphicsJson);
export const modesConfig = parseConfig('modes.json', ModesConfigSchema, modesJson);
export const netConfig = parseConfig('net.json', NetConfigSchema, netJson);
export const voiceConfig = parseConfig('voice.json', VoiceConfigSchema, voiceJson);
export const audioConfig = parseConfig('audio.json', AudioConfigSchema, audioJson);
export const comedyConfig = parseConfig('comedy.json', ComedyConfigSchema, comedyJson);
export const mutatorsConfig = parseConfig('mutators.json', MutatorsConfigSchema, mutatorsJson);
export const botsConfig = parseConfig('bots.json', BotsConfigSchema, botsJson);
export const propsConfig = parseConfig('props.json', PropsConfigSchema, propsJson);

/** The garage's default pick; published cars come from the server's /api/cars manifest. */
export const DEFAULT_CAR = 'sedan';
// The box-built placeholder stays bundled: headless tests drive it, and it is the fallback if the manifest fails.
export const cars = { 'placeholder-sedan': parseConfig('cars/placeholder-sedan/car.json', CarDefSchema, sedanJson) };
export const maps: Record<string, MapDef> = {
  'the-pit': parseConfig('maps/the-pit/map.json', MapDefSchema, thePitJson),
  'the-plate': parseConfig('maps/the-plate/map.json', MapDefSchema, thePlateJson),
  suburbia: parseConfig('maps/suburbia/map.json', MapDefSchema, suburbiaJson),
  'stunt-quarry': parseConfig('maps/stunt-quarry/map.json', MapDefSchema, stuntQuarryJson),
  junkyard: parseConfig('maps/junkyard/map.json', MapDefSchema, junkyardJson),
  'quarry-pit': parseConfig('maps/quarry-pit/map.json', MapDefSchema, quarryPitJson),
  'dead-mall': parseConfig('maps/dead-mall/map.json', MapDefSchema, deadMallJson),
  'airport-schonefeld': parseConfig('maps/airport-schonefeld/map.json', MapDefSchema, airportSchonefeldJson),
};
/** The lobby map, and the map each mode plays on (first map that lists it). */
export const LOBBY_MAP = 'the-pit';
export const mapForMode = (mode: string) => Object.values(maps).find((m) => m.modes.includes(mode))?.id ?? LOBBY_MAP;
export * from './events.ts';
export * from './net.ts';
export const packs = {
  killfeed: parseConfig('packs/killfeed.json', KillfeedPackSchema, killfeedJson),
  taunts: parseConfig('packs/taunts.json', TauntsPackSchema, tauntsJson),
  claims: parseConfig('packs/claims.json', ClaimsPackSchema, claimsJson),
  announcer: parseConfig('packs/announcer.json', AnnouncerPackSchema, announcerJson),
  awards: parseConfig('packs/awards.json', AwardsPackSchema, awardsJson),
  jokes: parseConfig('packs/jokes.json', JokesPackSchema, jokesJson),
};
