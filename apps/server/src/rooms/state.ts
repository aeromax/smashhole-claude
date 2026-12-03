import { schema, t, type SchemaType } from '@colyseus/schema';

export const Player = schema({
  nickname: t.string(),
  color: t.string(),
  car: t.string(),     // car id from the /api/cars manifest
  slot: t.uint8(),
  ready: t.boolean(),
  connected: t.boolean(),
  alive: t.boolean(),
  life: t.uint16(),   // bumps on every respawn; clients respawn their car when it changes
  health: t.number(), // 0..1, reported by the owner, used for Derby timeouts
  score: t.int32(),  // dollars in Wreck the World and Insurance Fraud
  wrecks: t.uint16(),
  deaths: t.uint16(),
  role: t.string(),   // Role: '' | carrier | bomb | jugg | infected
  keep: t.number(),   // Car Roulette: share of health this life's car starts with (1 = fresh)
  swaps: t.uint16(),  // Car Roulette: bumps with `life`, so the client spawns the new car where the old one was
  bot: t.string(),    // '' for people; for a computer driver, the session id of the host whose page drives it
}, 'Player');
export type Player = SchemaType<typeof Player>;

export const MatchState = schema({
  players: t.map(Player),
  hostId: t.string(),
  phase: t.string(),   // Phase
  mode: t.string(),    // ModeId
  mapId: t.string(),
  round: t.uint8(),
  rounds: t.uint8(),
  timeLeft: t.number(),
  arenaScale: t.number(), // Derby fire wall: 1 = full arena
  winnerId: t.string(),
  // Mode objects (only the fields the current mode uses are meaningful).
  holderId: t.string(),   // flag carrier / bomb holder
  objOnGround: t.boolean(), // CTF: flag lying at objX/objZ
  objX: t.number(),
  objZ: t.number(),
  immune: t.number(),     // seconds the current holder can't be claimed from
  fuse: t.number(),       // Hot Potato: seconds left, or -1 while still hidden
  ringsLeft: t.uint8(),   // Sumo: outer rings still standing
  objTimer: t.number(),   // Sumo: seconds to the next crumble
  dropOn: t.boolean(),    // Taxi: a passenger is aboard and wants to go to dropX/dropZ
  dropX: t.number(),
  dropZ: t.number(),
  filth: t.string(),      // Rating: the host's Filth Level
  mutators: t.string(),   // comma-separated MutatorIds the host switched on
}, 'MatchState');
export type MatchState = SchemaType<typeof MatchState>;
