// Procedural builders for Crossroads Hub Lobby + all 5 official Roadblocks places.
// Populates WorldState's preallocated brick pool cleanly with zero memory leaks.

import { BRICK_COLOR, type RGB } from './colors';
import { getBrickRGB } from './avatar';
import { MAX_STUDIO_BRICKS, type SerializedBrick, type JointDef, type CustomToolDef, type PlaceTeamDef } from '../../server/types';
import {
  WorldState,
  MODE_HUB,
  MODE_OBBY,
  MODE_SFOTH,
  MODE_DOOMSPIRE,
  MODE_DISASTER,
  MODE_SPLEEF,
  MAT_STUDDED,
  MAT_SMOOTH,
  MAT_NEON,
  MAT_TRUSS,
  MAT_SPAWN,
  BF_NPC_SPAWN,
  BF_START_HIDDEN,
  NPC_DEFAULT_PARAM,
  BF_SOLID,
  BF_KILL,
  BF_BOUNCE,
  BF_TRUSS,
  BF_DESTRUCTIBLE,
  BF_VANISHING,
  BF_SPLEEF,
  BF_PORTAL,
  BF_CHECKPOINT,
  BF_FINISH,
  BF_TEAM_SPAWN,
  BF_FOLIAGE,
  BF_DYNAMIC,
  SHAPE_WEDGE,
  SHAPE_CYLINDER,
  SHAPE_SPHERE,
  SHAPE_CORNER_WEDGE,
  type JointRecord,
  DISASTER_NONE,
  DISASTER_METEOR,
  DISASTER_ACID,
  DISASTER_COUNT,
  DISASTER_PHASE_INTERMISSION,
  DISASTER_PHASE_ACTIVE,
  EVENT_NONE,
  EVENT_DOUBLE_DISASTER,
  DISASTER_EVENT_COUNT,
  areDisastersCompatible,
  MAX_PLAYERS,
} from './physics';

export interface DisasterMapMeta {
  id: number;
  name: string;
  tagline: string;
  highGround: readonly (readonly [number, number])[];
  shelters: readonly (readonly [number, number])[];
  trusses: readonly (readonly [number, number])[];
}

export const DISASTER_MAP_COUNT = 5;

export const DISASTER_MAPS: readonly DisasterMapMeta[] = [
  {
    id: 0,
    name: 'Classic Island',
    tagline: 'Yellow brick house, stone watchtower, and western hill.',
    highGround: [[18, -6]],
    shelters: [[-4, 8]],
    trusses: [[11.8, -6], [6.2, 8]],
  },
  {
    id: 1,
    name: 'Glass Office Tower',
    tagline: '4-story glass skyscraper with exterior fire-escape ladders and rooftop helipad.',
    highGround: [[0, 0]],
    shelters: [[0, 0], [-16, 14]],
    trusses: [[0, 12.2], [0, -12.2]],
  },
  {
    id: 2,
    name: 'Alpine Ski Lodge',
    tagline: 'Snowy mountain peak, wooden ski lodge, ravine bridge, and lift tower.',
    highGround: [[-19, -17], [20, 14]],
    shelters: [[10, -10]],
    trusses: [[20, 8.2], [-3.2, -14]],
  },
  {
    id: 3,
    name: 'Harbor Lighthouse & Pier',
    tagline: '4-tier coastal lighthouse, dock warehouse, crane, and ocean pier.',
    highGround: [[-16, -12], [18, -12]],
    shelters: [[14, 12]],
    trusses: [[-16, -5.2], [18, -9.2]],
  },
  {
    id: 4,
    name: 'Sandstone Fortress',
    tagline: 'Desert castle with 4 corner towers, battlements, and inner keep.',
    highGround: [[0, -2], [-20, -20], [20, 20]],
    shelters: [[0, -2]],
    trusses: [[0, 7.5], [-13.6, -20], [13.6, 20]],
  },
];

function addBox(
  w: WorldState,
  x: number, y: number, z: number,
  sx: number, sy: number, sz: number,
  col: RGB,
  mat = MAT_STUDDED,
  flags = BF_SOLID,
  alpha = 1.0,
  param = 0
): number {
  return w.addBrick(x, y, z, sx, sy, sz, col[0], col[1], col[2], mat, flags, alpha, param);
}

function addBlockyTree(w: WorldState, x: number, baseY: number, z: number, destructible = false, snowy = false): void {
  const fl = destructible ? BF_SOLID | BF_DESTRUCTIBLE : BF_SOLID;
  const leafFl = fl | BF_FOLIAGE;
  addBox(w, x, baseY + 3.0, z, 2.0, 6.0, 2.0, BRICK_COLOR.REDDISH_BROWN, MAT_STUDDED, fl);
  addBox(w, x, baseY + 7.5, z, 7.0, 3.0, 7.0, snowy ? BRICK_COLOR.EARTH_GREEN : BRICK_COLOR.DARK_GREEN, MAT_STUDDED, leafFl);
  addBox(w, x, baseY + 10.2, z, 4.6, 2.6, 4.6, snowy ? BRICK_COLOR.INSTITUTIONAL_WHITE : BRICK_COLOR.BRIGHT_GREEN, MAT_STUDDED, leafFl);
}

export function loadMap(
  world: WorldState,
  mode: number,
  disasterOverride?: number,
  mapOverride?: number,
  skipLobby = false
): void {
  const prevDisasterMap = world.disasterMapId;
  world.resetPools();
  world.customTools = null;
  world.mode = mode;
  world.winnerSlot = -1;
  world.winnerText = '';

  for (let i = 0; i < MAX_PLAYERS; i++) {
    world.pCheckpoint[i] = -1;
    world.pRoundKos[i] = 0;
    world.pEliminated[i] = 0;
    world.pTeam[i] = i % 4;
    world.pToolSlot[i] = mode === MODE_HUB ? 1 : 1;
  }

  switch (mode) {
    case MODE_HUB:
      buildHubLobby(world);
      world.roundPhase = 'intermission';
      world.roundTimer = 24;
      break;
    case MODE_OBBY:
      buildObbyRace(world);
      world.roundPhase = 'active';
      world.roundTimer = 75;
      break;
    case MODE_SFOTH:
      buildSFOTH(world);
      world.roundPhase = 'active';
      world.roundTimer = 70;
      break;
    case MODE_DOOMSPIRE:
      buildDoomspire(world);
      world.roundPhase = 'active';
      world.roundTimer = 90;
      break;
    case MODE_DISASTER: {
      world.fallDamageEnabled = true;
      world.debrisDamageEnabled = true;
      world.roundId = (world.roundId + 1) & 0xff;
      let mapId = 0;
      if (mapOverride !== undefined && mapOverride >= 0 && mapOverride < DISASTER_MAP_COUNT) {
        mapId = mapOverride;
      } else if (disasterOverride && disasterOverride >= 1 && disasterOverride <= DISASTER_COUNT) {
        mapId = 0;
      } else {
        const candidate = (prevDisasterMap + 1 + Math.floor(world.rand() * (DISASTER_MAP_COUNT - 1))) % DISASTER_MAP_COUNT;
        mapId = candidate;
      }
      world.disasterMapId = mapId;
      if (!skipLobby) {
        buildDisasterLobby(world);
      }
      buildDisasterMapById(world, mapId);

      if (disasterOverride && disasterOverride >= 1 && disasterOverride <= DISASTER_COUNT) {
        world.disasterType = disasterOverride;
        world.disasterType2 = DISASTER_NONE;
        world.disasterEvent = EVENT_NONE;
        world.roundPhase = 'active';
        world.disasterPhase = DISASTER_PHASE_ACTIVE;
        world.roundTimer = 55;
        world.acidLevel = world.disasterType === DISASTER_ACID ? -3.0 : -18.0;
      } else {
        const primary = 1 + Math.floor(world.rand() * DISASTER_COUNT);
        world.disasterType = primary;
        const rollEvent = world.rand() < 0.48 ? 1 + Math.floor(world.rand() * DISASTER_EVENT_COUNT) : EVENT_NONE;
        world.disasterEvent = rollEvent;
        if (rollEvent === EVENT_DOUBLE_DISASTER) {
          let sec = 1 + Math.floor(world.rand() * DISASTER_COUNT);
          for (let tries = 0; tries < 24 && !areDisastersCompatible(primary, sec); tries++) {
            sec = 1 + Math.floor(world.rand() * DISASTER_COUNT);
          }
          world.disasterType2 = areDisastersCompatible(primary, sec) ? sec : DISASTER_NONE;
          if (world.disasterType2 === DISASTER_NONE) world.disasterEvent = EVENT_NONE;
        } else {
          world.disasterType2 = DISASTER_NONE;
        }
        world.roundPhase = 'intermission';
        world.disasterPhase = DISASTER_PHASE_INTERMISSION;
        world.roundTimer = 12;
        world.acidLevel = -18.0;
      }
      break;
    }
    case MODE_SPLEEF:
      buildSpleef(world);
      world.roundPhase = 'active';
      world.roundTimer = 65;
      break;
  }

  world.rebuildSpatialGrid();
  for (let i = 0; i < MAX_PLAYERS; i++) {
    if (world.pConnected[i]) {
      if (mode === MODE_DISASTER && world.roundPhase === 'intermission' && world.lobbySpawnCount > 0) {
        world.spawnPlayerAtLobby(i);
      } else {
        world.spawnPlayerAtMapSpawn(i);
      }
    }
  }
}

/**
 * 0. Crossroads-Inspired Hub Lobby
 * Sunlit studded green & stone baseplate, central scoreboard tower with truss ladders,
 * bounce pads, spawn pads, blocky trees, brick arches, and 5 color-coded minigame portals!
 */
function buildHubLobby(w: WorldState): void {
  // Huge classic green studded baseplate
  addBox(w, 0, -1, 0, 140, 2, 140, BRICK_COLOR.BRIGHT_GREEN, MAT_STUDDED, BF_SOLID);
  // Central Crossroads stone plaza & intersecting roads (+0.04 Y offset avoids Z-fighting!)
  addBox(w, 0, 0.04, 0, 38, 0.12, 38, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 0.06, 0, 12, 0.12, 110, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 0.06, 0, 110, 0.12, 12, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);

  // 4 Classic Spawn Pads around the central plaza
  const spawns: Array<[number, number]> = [
    [-12, 14], [12, 14], [-12, -14], [12, -14],
    [0, 20], [0, -20], [20, 0], [-20, 0],
  ];
  for (let i = 0; i < spawns.length; i++) {
    const [sx, sz] = spawns[i];
    if (i < 4) {
      addBox(w, sx, 0.35, sz, 6, 0.6, 6, BRICK_COLOR.LIGHT_STONE_GREY, MAT_SPAWN, BF_SOLID);
    }
    w.addSpawn(sx, 1.0, sz, i % 4);
  }

  // Central Intermission / Scoreboard Monument Tower (landmark visible on spawn!)
  addBox(w, 0, 1.2, 0, 12, 2.2, 12, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  // Walkable stone wedge ramps leading smoothly onto the monument base
  w.addWedge(9.0, 1.15, 0, 6.0, 2.3, 5.5, BRICK_COLOR.MED_STONE_GREY[0], BRICK_COLOR.MED_STONE_GREY[1], BRICK_COLOR.MED_STONE_GREY[2], 3, MAT_STUDDED, BF_SOLID);
  w.addWedge(-9.0, 1.15, 0, 6.0, 2.3, 5.5, BRICK_COLOR.MED_STONE_GREY[0], BRICK_COLOR.MED_STONE_GREY[1], BRICK_COLOR.MED_STONE_GREY[2], 1, MAT_STUDDED, BF_SOLID);
  // Interactive [E] Sky & Weather Control Kiosk in Crossroads Plaza
  addBox(w, 8.5, 1.6, 10.5, 2.4, 3.2, 1.4, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  const hubKiosk = addBox(w, 8.5, 2.4, 11.25, 1.8, 1.4, 0.3, BRICK_COLOR.NEON_CYAN, MAT_NEON, BF_SOLID);
  w.setBrickTag(hubKiosk, 'hub_weather_board');
  w.setBrickPrompt(hubKiosk, 'Cycle Sky Atmosphere');
  // 4 Corner pillars
  const pillarOff = 4.5;
  for (const px of [-pillarOff, pillarOff]) {
    for (const pz of [-pillarOff, pillarOff]) {
      addBox(w, px, 10.2, pz, 2.2, 16, 2.2, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);
    }
  }
  // Upper observation deck + blue roof accents
  addBox(w, 0, 18.8, 0, 14, 1.4, 14, BRICK_COLOR.BRIGHT_BLUE, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 22.8, 0, 8, 6.5, 8, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 26.8, 0, 10, 1.4, 10, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 29.8, 0, 3, 5, 3, BRICK_COLOR.BRIGHT_YELLOW, MAT_NEON, BF_SOLID);

  // Climbable Truss Ladders up two sides of the central tower
  addBox(w, 0, 10.5, 6.4, 2.4, 18, 1.0, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);
  addBox(w, 0, 10.5, -6.4, 2.4, 18, 1.0, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  // 4 Neon Cyan Bounce Pads around plaza
  const bounces: Array<[number, number]> = [[16, 16], [-16, 16], [16, -16], [-16, -16]];
  for (const [bx, bz] of bounces) {
    addBox(w, bx, 0.45, bz, 5, 0.8, 5, BRICK_COLOR.NEON_CYAN, MAT_NEON, BF_SOLID | BF_BOUNCE);
  }

  // 5 Color-Coded Minigame Portals lined along a semi-circle on the North side (Z = -28..-34)
  const portals: Array<{ x: number; z: number; col: RGB; mode: number }> = [
    { x: -32, z: -26, col: BRICK_COLOR.NEON_LIME, mode: MODE_OBBY },
    { x: -16, z: -32, col: BRICK_COLOR.BRIGHT_BLUE, mode: MODE_SFOTH },
    { x: 0, z: -35, col: BRICK_COLOR.BRIGHT_RED, mode: MODE_DOOMSPIRE },
    { x: 16, z: -32, col: BRICK_COLOR.BRIGHT_ORANGE, mode: MODE_DISASTER },
    { x: 32, z: -26, col: BRICK_COLOR.NEON_MAGENTA, mode: MODE_SPLEEF },
  ];

  for (const p of portals) {
    // Stepped stone pedestal
    addBox(w, p.x, 0.5, p.z, 9.5, 1.0, 7.5, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, BF_SOLID);
    // Portal arch pillars & lintel
    addBox(w, p.x - 3.6, 5.2, p.z, 1.6, 8.6, 2.2, p.col, MAT_STUDDED, BF_SOLID);
    addBox(w, p.x + 3.6, 5.2, p.z, 1.6, 8.6, 2.2, p.col, MAT_STUDDED, BF_SOLID);
    addBox(w, p.x, 10.2, p.z, 9.2, 1.8, 2.6, p.col, MAT_STUDDED, BF_SOLID);
    // Glowing translucent portal gate trigger
    addBox(w, p.x, 5.2, p.z, 5.4, 7.8, 0.8, p.col, MAT_NEON, BF_PORTAL, 0.55, p.mode);
  }

  // Classic Crossroads Red Castle & Blue Watchtower scenic side landmarks (destructible bricks for hub fun!)
  // West Red Fort ruins
  addBox(w, -42, 4.5, 18, 12, 9, 2, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
  addBox(w, -42, 4.5, 30, 12, 9, 2, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
  addBox(w, -48, 4.5, 24, 2, 9, 12, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
  addBox(w, -42, 9.6, 24, 14, 1.2, 14, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, -35.5, 5.0, 24, 1.0, 9.6, 2.4, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  // East Yellow/Blue Trampoline Tower
  addBox(w, 42, 5, 22, 12, 10, 12, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE);
  addBox(w, 42, 10.6, 22, 14, 1.2, 14, BRICK_COLOR.BRIGHT_BLUE, MAT_STUDDED, BF_SOLID);
  addBox(w, 42, 11.5, 22, 5, 0.7, 5, BRICK_COLOR.NEON_GOLD, MAT_NEON, BF_SOLID | BF_BOUNCE);

  // Blocky Pine Trees framing perimeter
  const trees: Array<[number, number]> = [
    [-46, -12], [-50, -34], [46, -12], [50, -34],
    [-28, 38], [28, 38], [-52, 42], [52, 42],
  ];
  for (const [tx, tz] of trees) {
    addBlockyTree(w, tx, 0, tz, false);
  }
}

/**
 * 1. Classic Obby Race
 * Floating plastic/neon obstacle course with kill-bricks, moving platforms,
 * vanishing tiles, truss climbs, checkpoints, and golden Finish Trophy Pad.
 */
function buildObbyRace(w: WorldState): void {
  // Start platform
  addBox(w, 0, 0, 0, 16, 2, 16, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 1.3, 0, 6, 0.6, 6, BRICK_COLOR.BRIGHT_BLUE, MAT_SPAWN, BF_SOLID);
  for (let i = 0; i < 8; i++) {
    w.addSpawn((i % 4 - 1.5) * 3.0, 2.5, (Math.floor(i / 4) - 0.5) * 3.0, i % 4);
  }

  // Stage 1: Bright stepping stones with Neon Red Kill-Bricks
  const colors: RGB[] = [
    BRICK_COLOR.BRIGHT_RED, BRICK_COLOR.BRIGHT_ORANGE,
    BRICK_COLOR.BRIGHT_YELLOW, BRICK_COLOR.BRIGHT_GREEN,
    BRICK_COLOR.BRIGHT_BLUE, BRICK_COLOR.BRIGHT_VIOLET,
  ];
  for (let s = 0; s < 5; s++) {
    const z = -13 - s * 8.5;
    const x = (s % 2 === 0 ? -3.5 : 3.5);
    addBox(w, x, 0.5 + s * 0.6, z, 6.5, 1.4, 5.5, colors[s % colors.length], MAT_STUDDED, BF_SOLID);
    // Floating red neon kill-bar over platform 2 and 4
    if (s === 1 || s === 3) {
      addBox(w, x, 2.3 + s * 0.6, z, 6.6, 0.9, 1.1, BRICK_COLOR.NEON_RED, MAT_NEON, BF_KILL);
    }
  }

  // Checkpoint 1
  const cp1Z = -58;
  addBox(w, 0, 3.6, cp1Z, 12, 1.8, 10, BRICK_COLOR.INSTITUTIONAL_WHITE, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 4.7, cp1Z, 5, 0.5, 5, BRICK_COLOR.NEON_LIME, MAT_SPAWN, BF_SOLID | BF_CHECKPOINT, 1.0, 0);
  w.addCheckpoint(0, 5.2, cp1Z);

  // Stage 2: Moving Horizontal Platforms
  for (let m = 0; m < 3; m++) {
    const z = cp1Z - 11 - m * 10;
    const idx = addBox(w, 0, 4.2 + m * 0.8, z, 6.5, 1.2, 5.5, BRICK_COLOR.TEAL, MAT_STUDDED, BF_SOLID);
    w.setBrickMotion(idx, 1, 7.5, 1.65 + m * 0.25, m * 1.9);
  }

  // Stage 3: Vanishing Neon Stepping Grid
  const vanBaseZ = cp1Z - 42;
  for (let row = 0; row < 3; row++) {
    for (let col = -1; col <= 1; col++) {
      addBox(
        w, col * 6.0, 6.8, vanBaseZ - row * 6.5,
        4.8, 1.0, 4.8,
        row % 2 === 0 ? BRICK_COLOR.NEON_MAGENTA : BRICK_COLOR.NEON_CYAN,
        MAT_NEON, BF_SOLID | BF_VANISHING, 0.85
      );
    }
  }

  // Checkpoint 2 + Tall Truss Climb Tower
  const cp2Z = vanBaseZ - 24;
  addBox(w, 0, 6.8, cp2Z, 12, 1.8, 10, BRICK_COLOR.INSTITUTIONAL_WHITE, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 7.9, cp2Z, 5, 0.5, 5, BRICK_COLOR.NEON_LIME, MAT_SPAWN, BF_SOLID | BF_CHECKPOINT, 1.0, 1);
  w.addCheckpoint(0, 8.4, cp2Z);

  // Vertical Truss Wall climb up +14 studs
  addBox(w, 0, 14.5, cp2Z - 7.5, 6, 15, 2, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 14.5, cp2Z - 6.0, 3.2, 15.5, 1.2, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);
  // Bounce pad alternative helper on side
  addBox(w, 5.5, 7.8, cp2Z - 3.5, 3.8, 0.7, 3.8, BRICK_COLOR.NEON_CYAN, MAT_NEON, BF_SOLID | BF_BOUNCE);

  // Upper Final Bridge with moving sweeper kill-brick
  addBox(w, 0, 22.0, cp2Z - 14, 10, 1.4, 12, BRICK_COLOR.BRIGHT_BLUE, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 22.0, cp2Z - 28, 4.0, 1.2, 18, BRICK_COLOR.BRIGHT_YELLOW, MAT_STUDDED, BF_SOLID);
  const sweep = addBox(w, 0, 23.6, cp2Z - 28, 7.0, 1.0, 1.2, BRICK_COLOR.NEON_RED, MAT_NEON, BF_KILL);
  w.setBrickMotion(sweep, 3, 6.5, 2.2, 0);

  // Golden Finish Trophy Pad!
  const finZ = cp2Z - 44;
  addBox(w, 0, 22.0, finZ, 16, 2.0, 14, BRICK_COLOR.INSTITUTIONAL_WHITE, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 23.4, finZ, 8, 0.9, 8, BRICK_COLOR.NEON_GOLD, MAT_NEON, BF_SOLID | BF_FINISH);
  // Decorative blocky gold trophy monument
  addBox(w, 0, 25.5, finZ - 4.5, 2.4, 3.2, 2.4, BRICK_COLOR.BRIGHT_YELLOW, MAT_SMOOTH, BF_SOLID);
  addBox(w, 0, 28.0, finZ - 4.5, 4.6, 2.4, 4.6, BRICK_COLOR.NEON_GOLD, MAT_NEON, BF_SOLID);
}

/**
 * 2. Sword Fight on the Heights (SFOTH)
 * Iconic multi-tier floating stone/plastic brick sky arena with jump pads & narrow bridges.
 */
function buildSFOTH(w: WorldState): void {
  // Central floating main fighting arena (grey studded stone with red/blue battle ring)
  addBox(w, 0, 0, 0, 30, 3, 30, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 1.56, 0, 16, 0.14, 16, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 1.62, 0, 6, 0.14, 6, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, BF_SOLID);

  // 4 Outer Cardinal Floating Islands connected by narrow stone catwalks
  const dirs: Array<[number, number, RGB]> = [
    [0, -28, BRICK_COLOR.BRIGHT_BLUE],
    [0, 28, BRICK_COLOR.BRIGHT_RED],
    [-28, 0, BRICK_COLOR.BRIGHT_GREEN],
    [28, 0, BRICK_COLOR.BRIGHT_YELLOW],
  ];
  for (let i = 0; i < dirs.length; i++) {
    const [dx, dz, col] = dirs[i];
    // Bridge
    const isZ = dx === 0;
    addBox(w, dx * 0.62, 0.5, dz * 0.62, isZ ? 4.5 : 14, 1.2, isZ ? 14 : 4.5, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, BF_SOLID);
    // Island
    addBox(w, dx, 1.2, dz, 14, 2.4, 14, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);
    addBox(w, dx, 2.55, dz, 5.5, 0.5, 5.5, col, MAT_SPAWN, BF_SOLID);
    w.addSpawn(dx, 3.5, dz, i);
    w.addSpawn(dx * 0.4, 2.5, dz * 0.4, i);
    // Jump Pad on each outer island launching toward upper sky ring!
    addBox(w, dx * 0.82, 2.7, dz * 0.82, 3.8, 0.6, 3.8, BRICK_COLOR.NEON_CYAN, MAT_NEON, BF_SOLID | BF_BOUNCE);
  }

  // Upper Sky Ring ("The Heights") 4 floating high platforms + central sky crown
  const corners: Array<[number, number]> = [[-17, -17], [17, -17], [-17, 17], [17, 17]];
  for (const [cx, cz] of corners) {
    addBox(w, cx, 11.5, cz, 11, 1.8, 11, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
    // Truss ladder down to lower corners
    addBox(w, cx * 0.72, 6.2, cz * 0.72, 2.2, 11, 2.2, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);
  }
  // Upper Sky Ring cross bridges & top golden duel altar
  addBox(w, 0, 12.0, 0, 32, 1.0, 3.4, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 12.0, 0, 3.4, 1.0, 32, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 12.6, 0, 10, 1.4, 10, BRICK_COLOR.BRIGHT_YELLOW, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 13.4, 0, 4, 0.3, 4, BRICK_COLOR.NEON_GOLD, MAT_NEON, BF_SOLID);

  // Corner Bounce Pads on main deck
  for (const [cx, cz] of [[-12, -12], [12, -12], [-12, 12], [12, 12]]) {
    addBox(w, cx, 1.75, cz, 3.6, 0.6, 3.6, BRICK_COLOR.NEON_GOLD, MAT_NEON, BF_SOLID | BF_BOUNCE);
  }
}

/**
 * 3. Mini-Doomspire Brickbattle
 * 4 multi-story destructible colored towers linked by bridges around a central hub.
 * Every wall, floor, pillar, and bridge brick unanchors into real Rapier3D rigid bodies on blast!
 */
function buildDoomspire(w: WorldState): void {
  w.teamDefs = [
    { id: 0, name: 'Red', colorIdx: 3, hex: '#c4281c', autoAssign: true },
    { id: 1, name: 'Blue', colorIdx: 1, hex: '#0d69ac', autoAssign: true },
    { id: 2, name: 'Yellow', colorIdx: 0, hex: '#f5cd30', autoAssign: true },
    { id: 3, name: 'Green', colorIdx: 2, hex: '#4b974b', autoAssign: true },
  ];
  w.teamScores.fill(0);
  // Central indestructible small hub stone pad
  addBox(w, 0, 0, 0, 16, 2, 16, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 1.2, 0, 6, 0.5, 6, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);

  const towers: Array<{ x: number; z: number; col: RGB; team: number }> = [
    { x: 0, z: -28, col: BRICK_COLOR.BRIGHT_RED, team: 0 },
    { x: 0, z: 28, col: BRICK_COLOR.BRIGHT_BLUE, team: 1 },
    { x: -28, z: 0, col: BRICK_COLOR.BRIGHT_YELLOW, team: 2 },
    { x: 28, z: 0, col: BRICK_COLOR.BRIGHT_GREEN, team: 3 },
  ];

  const flD = BF_SOLID | BF_DESTRUCTIBLE;

  for (const t of towers) {
    // Segmented destructible bridge connecting tower to central hub
    const isZ = t.x === 0;
    const sign = isZ ? Math.sign(t.z) : Math.sign(t.x);
    for (let seg = 0; seg < 3; seg++) {
      const dist = 10.5 + seg * 4.4;
      const bx = isZ ? 0 : sign * dist;
      const bz = isZ ? sign * dist : 0;
      addBox(w, bx, 0.5, bz, isZ ? 5.2 : 4.2, 1.1, isZ ? 4.2 : 5.2, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, flD);
    }

    // Indestructible dark stone foundation plinth under each tower (grounds tower independently of bridge)
    addBox(w, t.x, -1.2, t.z, 14.4, 1.3, 14.4, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);

    // 3-story destructible colored brick tower (each story made of distinct detachable bricks)
    for (let floor = 0; floor < 3; floor++) {
      const fy = floor * 7.0;
      // Floor slab (2 halves so explosions blast holes cleanly)
      addBox(w, t.x - 3.6, fy, t.z, 7.0, 1.1, 14.0, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, flD);
      addBox(w, t.x + 3.6, fy, t.z, 7.0, 1.1, 14.0, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, flD);

      // 4 Corner Columns
      for (const cx of [-6.0, 6.0]) {
        for (const cz of [-6.0, 6.0]) {
          addBox(w, t.x + cx, fy + 3.5, t.z + cz, 2.2, 5.9, 2.2, t.col, MAT_STUDDED, flD);
        }
      }
      // Side wall panels (2 per wall leaving central doorway openings)
      addBox(w, t.x, fy + 3.5, t.z - 6.2, 8.2, 5.6, 1.5, t.col, MAT_STUDDED, flD);
      addBox(w, t.x, fy + 3.5, t.z + 6.2, 8.2, 5.6, 1.5, t.col, MAT_STUDDED, flD);
      addBox(w, t.x - 6.2, fy + 3.5, t.z, 1.5, 5.6, 8.2, t.col, MAT_STUDDED, flD);
      addBox(w, t.x + 6.2, fy + 3.5, t.z, 1.5, 5.6, 8.2, t.col, MAT_STUDDED, flD);
    }

    // Top roof deck + battlements
    const topY = 21.0;
    addBox(w, t.x, topY, t.z, 14.8, 1.2, 14.8, t.col, MAT_STUDDED, flD);
    addBox(w, t.x - 6.4, topY + 1.5, t.z - 6.4, 2.2, 1.8, 2.2, t.col, MAT_STUDDED, flD);
    addBox(w, t.x + 6.4, topY + 1.5, t.z - 6.4, 2.2, 1.8, 2.2, t.col, MAT_STUDDED, flD);
    addBox(w, t.x - 6.4, topY + 1.5, t.z + 6.4, 2.2, 1.8, 2.2, t.col, MAT_STUDDED, flD);
    addBox(w, t.x + 6.4, topY + 1.5, t.z + 6.4, 2.2, 1.8, 2.2, t.col, MAT_STUDDED, flD);

    // Interior truss ladder up to roof
    addBox(w, t.x, 10.5, t.z, 2.0, 20.5, 2.0, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

    // Destructible Team Spawn Pad on Floor 2 (blasting it eliminates team respawns!)
    addBox(w, t.x, 21.9, t.z, 5.5, 0.7, 5.5, t.col, MAT_SPAWN, BF_SOLID | BF_DESTRUCTIBLE | BF_TEAM_SPAWN, 1.0, t.team);
    w.addSpawn(t.x, 23.0, t.z, t.team);
    w.addSpawn(t.x + 2.5, 23.0, t.z + 2.5, t.team);
  }
}

/**
 * 4. Natural Disaster Island
 * Compact green studded island with a destructible brick house, stone watchtower,
 * stepped hills, and trees subjected to meteors, acid flood, tornado, or earthquake.
 */
function buildNaturalDisasterIsland(w: WorldState): void {
  // Island landmass + sandy beach border
  addBox(w, 0, -1.5, 0, 68, 3, 68, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 0.1, 0, 58, 1.2, 58, BRICK_COLOR.BRIGHT_GREEN, MAT_STUDDED, BF_SOLID);
  // Surrounding ocean blue visual water plane (low below island)
  addBox(w, 0, -6.5, 0, 220, 1.0, 220, BRICK_COLOR.WATER_BLUE, MAT_SMOOTH, BF_KILL, 0.85);

  // Elevated grassy hill on West side (high ground escape for Acid Flood) + walkable wedge ramp
  addBox(w, -18, 2.5, -14, 18, 4.0, 18, BRICK_COLOR.DARK_GREEN, MAT_STUDDED, BF_SOLID);
  w.addWedge(-5.5, 2.6, -16.5, 5.0, 3.8, 7.0, BRICK_COLOR.DARK_GREEN[0], BRICK_COLOR.DARK_GREEN[1], BRICK_COLOR.DARK_GREEN[2], 3, MAT_STUDDED, BF_SOLID);
  addBox(w, -19, 6.0, -15, 11, 3.2, 11, BRICK_COLOR.BRIGHT_GREEN, MAT_STUDDED, BF_SOLID);

  const flD = BF_SOLID | BF_DESTRUCTIBLE;

  // Yellow Brick House (Destructible multi-brick house!)
  const hx = -4, hz = 8;
  // Base foundation
  addBox(w, hx, 0.9, hz, 18, 0.8, 16, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);
  // House walls (yellow classic walls with doorway gap, zero coplanar corner overlap)
  addBox(w, hx - 8.2, 4.5, hz, 1.5, 6.4, 15.9, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, hx + 8.2, 4.5, hz, 1.5, 6.4, 15.9, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, hx, 4.5, hz + 7.2, 14.8, 6.4, 1.5, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  // Front wall split around doorway
  addBox(w, hx - 5.1, 4.5, hz - 7.2, 4.6, 6.4, 1.5, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, hx + 5.1, 4.5, hz - 7.2, 4.6, 6.4, 1.5, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, hx, 6.8, hz - 7.2, 5.6, 1.8, 1.5, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  // Second floor & stepped Bright Red roof
  addBox(w, hx, 8.2, hz, 19.2, 1.0, 17.2, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, flD);
  addBox(w, hx, 9.8, hz, 14.4, 2.2, 13.0, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, flD);
  addBox(w, hx, 11.8, hz, 9.0, 2.0, 8.4, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, flD);
  // Truss ladder flush OUTSIDE roof overhang (roof edge X = hx + 9.6 = 5.6 -> truss at 6.2)
  addBox(w, hx + 10.55, 5.0, hz, 1.1, 9.0, 2.4, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  // Destructible 3-Story Watchtower on East side (x=18, z=-6)
  const tx = 18, tz = -6;
  for (let lv = 0; lv < 3; lv++) {
    const ly = 1.0 + lv * 5.8;
    addBox(w, tx, ly, tz, 10, 1.0, 10, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, flD);
    for (const cx of [-4.2, 4.2]) {
      for (const cz of [-4.2, 4.2]) {
        addBox(w, tx + cx, ly + 2.9, tz + cz, 1.5, 4.8, 1.5, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, flD);
      }
    }
  }
  addBox(w, tx, 18.4, tz, 11.2, 1.1, 11.2, BRICK_COLOR.BRIGHT_BLUE, MAT_STUDDED, flD);
  // Watchtower truss flush OUTSIDE roof overhang (roof edge X = tx - 5.6 = 12.4 -> truss at 11.8, topY = 19.5)
  addBox(w, tx - 6.55, 10.1, tz, 1.1, 18.8, 2.4, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  // Trees around island
  addBlockyTree(w, -22, 0.7, 16, true);
  addBlockyTree(w, 20, 0.7, 16, true);
  addBlockyTree(w, 2, 0.7, -20, true);

  // Open-clearing spawns (verified zero overlap with house/tower/hill)
  const islandSpawns: Array<[number, number]> = [
    [-2, -10], [4, -10], [4, -4], [-2, -4],
    [10, 10], [10, 16], [-12, 22], [2, 22],
  ];
  for (let i = 0; i < islandSpawns.length; i++) {
    w.addSpawn(islandSpawns[i][0], 1.2, islandSpawns[i][1], i % 4);
  }
}

/**
 * Elevated Natural Disaster Observation Lobby Tower at (0, 26, 62).
 * Completely immune to all disasters, facing -Z toward the arena below.
 */
function buildDisasterLobby(w: WorldState): void {
  const lx = 0, ly = 26, lz = 62;
  // Main indestructible observation deck (24 x 1.5 x 18 -> x in [-12,12], z in [53,71])
  addBox(w, lx, ly, lz, 24, 1.5, 18, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, BF_SOLID);
  // Dark stone trim around deck
  addBox(w, lx, ly - 1.0, lz, 25.2, 0.8, 19.2, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  // Structural support column down to ocean (purely visual anchor far from island)
  addBox(w, lx, 9.5, lz + 4, 6, 32, 6, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);

  // Front panoramic translucent glass railing (facing -Z arena)
  addBox(w, lx, ly + 2.5, lz - 8.7, 23.4, 3.5, 0.45, BRICK_COLOR.NEON_CYAN, MAT_SMOOTH, BF_SOLID, 0.34);
  addBox(w, lx, ly + 4.35, lz - 8.7, 24.0, 0.35, 0.7, BRICK_COLOR.DARK_STONE_GREY, MAT_SMOOTH, BF_SOLID);

  // Side & low rear guardrails (rear height 2.2 keeps 3rd-person camera unobstructed while preventing walk-offs)
  addBox(w, lx - 11.75, ly + 2.4, lz, 0.5, 3.2, 17.6, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, lx + 11.75, ly + 2.4, lz, 0.5, 3.2, 17.6, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, lx, ly + 1.85, lz + 8.75, 23.0, 2.2, 0.5, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);

  // Rear half elevated canopy roof (y=36) with open back edge so 3rd-person camera never clips
  addBox(w, lx - 10.5, ly + 5.5, lz + 2.0, 1.4, 9.5, 1.4, BRICK_COLOR.BRIGHT_BLUE, MAT_STUDDED, BF_SOLID);
  addBox(w, lx + 10.5, ly + 5.5, lz + 2.0, 1.4, 9.5, 1.4, BRICK_COLOR.BRIGHT_BLUE, MAT_STUDDED, BF_SOLID);
  addBox(w, lx, ly + 10.2, lz + 4.5, 23.0, 1.1, 10.0, BRICK_COLOR.BRIGHT_BLUE, MAT_STUDDED, BF_SOLID);

  // Decorative seating benches on sides
  addBox(w, lx - 8.5, ly + 1.3, lz + 2.0, 2.2, 1.1, 7.0, BRICK_COLOR.REDDISH_BROWN, MAT_STUDDED, BF_SOLID);
  addBox(w, lx + 8.5, ly + 1.3, lz + 2.0, 2.2, 1.1, 7.0, BRICK_COLOR.REDDISH_BROWN, MAT_STUDDED, BF_SOLID);
  // Interactive [E] Disaster Briefing Terminal on the observation deck
  addBox(w, lx, ly + 1.8, lz - 7.3, 3.2, 2.2, 1.0, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  const infoScreen = addBox(w, lx, ly + 2.3, lz - 6.72, 2.4, 1.2, 0.25, BRICK_COLOR.NEON_CYAN, MAT_NEON, BF_SOLID);
  w.setBrickTag(infoScreen, 'disaster_info_board');
  w.setBrickPrompt(infoScreen, 'Check Disaster Briefing');

  // 4 Lobby Spawn Pads along z=58..63
  for (let i = 0; i < 8; i++) {
    const sx = ((i % 4) - 1.5) * 4.2;
    const sz = i < 4 ? lz - 3.2 : lz + 1.5;
    if (i < 4) {
      addBox(w, sx, ly + 0.9, sz, 3.4, 0.35, 3.4, BRICK_COLOR.BRIGHT_BLUE, MAT_SPAWN, BF_SOLID);
    }
    w.addLobbySpawn(sx, ly + 1.6, sz);
  }
}

function buildDisasterMapById(w: WorldState, mapId: number): void {
  switch (mapId) {
    case 1: buildDisasterOfficeTower(w); break;
    case 2: buildDisasterAlpineLodge(w); break;
    case 3: buildDisasterHarbor(w); break;
    case 4: buildDisasterFortress(w); break;
    default: buildNaturalDisasterIsland(w); break;
  }
}

/**
 * Disaster Map 1: Glass Office Tower
 * 4-story urban skyscraper with destructible cyan glass curtain walls,
 * sturdy central stairwell core, rooftop helipad, and side bus shelter.
 */
function buildDisasterOfficeTower(w: WorldState): void {
  const flD = BF_SOLID | BF_DESTRUCTIBLE;
  addBox(w, 0, -1.5, 0, 66, 3, 66, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 0.1, 0, 58, 1.2, 58, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, -6.5, 0, 240, 1.0, 240, BRICK_COLOR.WATER_BLUE, MAT_SMOOTH, BF_KILL, 0.85);

  // 4-Story Glass Office Tower centered at (0, 0, 0) with 6.4-stud story height (5.6 clear headroom > PLAYER_HEIGHT 4.8)
  for (let floor = 0; floor < 4; floor++) {
    const fy = 0.8 + floor * 6.4;
    addBox(w, -5.5, fy, 0, 10.9, 0.8, 21.8, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, floor === 0 ? BF_SOLID : flD);
    addBox(w, 5.5, fy, 0, 10.9, 0.8, 21.8, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, floor === 0 ? BF_SOLID : flD);
    const colFl = floor < 2 ? BF_SOLID : flD;
    for (const cx of [-9.8, 9.8]) {
      for (const cz of [-9.8, 9.8]) {
        addBox(w, cx, fy + 3.2, cz, 1.9, 5.5, 1.9, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, colFl);
      }
    }
    addBox(w, -10.2, fy + 3.2, 0, 0.8, 5.5, 17.4, BRICK_COLOR.TEAL, MAT_SMOOTH, flD, 0.55);
    addBox(w, 10.2, fy + 3.2, 0, 0.8, 5.5, 17.4, BRICK_COLOR.TEAL, MAT_SMOOTH, flD, 0.55);
    if (floor > 0) {
      addBox(w, 0, fy + 3.2, -10.2, 17.4, 5.5, 0.8, BRICK_COLOR.TEAL, MAT_SMOOTH, flD, 0.55);
      addBox(w, 0, fy + 3.2, 10.2, 17.4, 5.5, 0.8, BRICK_COLOR.TEAL, MAT_SMOOTH, flD, 0.55);
    } else {
      addBox(w, -6.2, fy + 3.2, -10.2, 5.2, 5.5, 0.8, BRICK_COLOR.TEAL, MAT_SMOOTH, flD, 0.55);
      addBox(w, 6.2, fy + 3.2, -10.2, 5.2, 5.5, 0.8, BRICK_COLOR.TEAL, MAT_SMOOTH, flD, 0.55);
      addBox(w, -6.2, fy + 3.2, 10.2, 5.2, 5.5, 0.8, BRICK_COLOR.TEAL, MAT_SMOOTH, flD, 0.55);
      addBox(w, 6.2, fy + 3.2, 10.2, 5.2, 5.5, 0.8, BRICK_COLOR.TEAL, MAT_SMOOTH, flD, 0.55);
    }
  }
  // Rooftop deck + Helipad (y=26.4, edge Z = ±11.5)
  addBox(w, 0, 26.4, 0, 23.0, 1.2, 23.0, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 27.12, 0, 10.0, 0.24, 10.0, BRICK_COLOR.BRIGHT_YELLOW, MAT_SMOOTH, BF_SOLID);
  addBox(w, 0, 27.28, 0, 6.0, 0.16, 6.0, BRICK_COLOR.DARK_STONE_GREY, MAT_SMOOTH, BF_SOLID);
  // Exterior fire-escape trusses flush OUTSIDE roof edge (Z = ±12.15, topY = 27.5)
  addBox(w, 0, 14.1, 12.45, 2.4, 26.8, 1.1, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);
  addBox(w, 0, 14.1, -12.45, 2.4, 26.8, 1.1, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  // Side concrete bus shelter (clear headroom 6.0 studs > 4.8!)
  addBox(w, -20.5, 3.8, 14, 1.2, 6.2, 9.0, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, flD);
  addBox(w, -16, 7.2, 14, 10.2, 0.8, 10.0, BRICK_COLOR.BRIGHT_BLUE, MAT_STUDDED, flD);

  // Plaza street trees
  addBlockyTree(w, 22, 0.7, 20, true);
  addBlockyTree(w, -22, 0.7, -20, true);
  addBlockyTree(w, 22, 0.7, -20, true);

  // Open plaza spawns (verified zero overlap with tower, bus shelter, or trees)
  const officeSpawns: Array<[number, number]> = [
    [16, 0], [-16, 0], [0, 18], [0, -18],
    [16, 12], [16, -12], [-16, -12], [-6, 20],
  ];
  for (let i = 0; i < officeSpawns.length; i++) {
    w.addSpawn(officeSpawns[i][0], 1.2, officeSpawns[i][1], i % 4);
  }
}

/**
 * Disaster Map 2: Alpine Ski Lodge
 * Snowy stepped mountain peak, timber ski lodge, ravine footbridge, and ski-lift tower.
 */
function buildDisasterAlpineLodge(w: WorldState): void {
  const flD = BF_SOLID | BF_DESTRUCTIBLE;
  // Rocky snow baseplate + ocean
  addBox(w, 0, -1.5, 0, 68, 3, 68, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 0.1, 0, 60, 1.2, 60, BRICK_COLOR.INSTITUTIONAL_WHITE, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, -6.5, 0, 240, 1.0, 240, BRICK_COLOR.WATER_BLUE, MAT_SMOOTH, BF_KILL, 0.85);

  // Stepped Alpine Peak on NW (-18, -16) reaching y=14
  addBox(w, -16, 2.5, -14, 24, 4.0, 24, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, -18, 6.5, -16, 17, 4.0, 17, BRICK_COLOR.INSTITUTIONAL_WHITE, MAT_STUDDED, BF_SOLID);
  addBox(w, -19, 10.5, -17, 11, 4.0, 11, BRICK_COLOR.INSTITUTIONAL_WHITE, MAT_STUDDED, BF_SOLID);
  addBox(w, -19, 13.8, -17, 6, 2.5, 6, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, BF_SOLID);
  // Exterior truss on East face of mountain base (base edge X = -4.0 -> truss at -3.3, topY = 15.5)
  addBox(w, -3.3, 8.1, -14, 1.2, 14.8, 2.4, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  // Timber Ski Lodge on NE (x=10, z=-10) with clean non-overlapping corners
  const lx = 10, lz = -10;
  addBox(w, lx, 0.9, lz, 20, 0.8, 16, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, lx - 9.2, 4.4, lz, 1.4, 6.2, 15.8, BRICK_COLOR.REDDISH_BROWN, MAT_STUDDED, flD);
  addBox(w, lx + 9.2, 4.4, lz, 1.4, 6.2, 15.8, BRICK_COLOR.REDDISH_BROWN, MAT_STUDDED, flD);
  addBox(w, lx, 4.4, lz - 7.2, 16.8, 6.2, 1.4, BRICK_COLOR.REDDISH_BROWN, MAT_STUDDED, flD);
  addBox(w, lx - 5.8, 4.4, lz + 7.2, 5.2, 6.2, 1.4, BRICK_COLOR.REDDISH_BROWN, MAT_STUDDED, flD);
  addBox(w, lx + 5.8, 4.4, lz + 7.2, 5.2, 6.2, 1.4, BRICK_COLOR.REDDISH_BROWN, MAT_STUDDED, flD);
  // Pitched snow-capped roof
  addBox(w, lx, 8.0, lz, 21.5, 1.1, 17.5, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, flD);
  addBox(w, lx, 9.8, lz, 16.0, 2.2, 13.5, BRICK_COLOR.INSTITUTIONAL_WHITE, MAT_STUDDED, flD);
  addBox(w, lx, 11.7, lz, 10.0, 1.8, 9.0, BRICK_COLOR.INSTITUTIONAL_WHITE, MAT_STUDDED, flD);
  // Chimney
  addBox(w, lx + 6.5, 11.0, lz - 4.0, 2.4, 8.5, 2.4, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, flD);

  // Steel Ski-Lift Tower on SE (x=20, z=14) reaching y=19
  const tx = 20, tz = 14;
  for (const cx of [-3.5, 3.5]) {
    for (const cz of [-3.5, 3.5]) {
      addBox(w, tx + cx, 9.5, tz + cz, 1.4, 18.0, 1.4, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
    }
  }
  addBox(w, tx, 10.0, tz, 9.0, 1.0, 9.0, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, flD);
  addBox(w, tx, 18.8, tz, 10.0, 1.2, 10.0, BRICK_COLOR.BRIGHT_ORANGE, MAT_STUDDED, BF_SOLID);
  // Lift tower truss flush OUTSIDE top deck edge (deck Z edge = 9.0 -> truss at 8.35, topY = 19.9)
  addBox(w, tx, 10.3, tz - 5.95, 2.4, 19.2, 1.1, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  // Wooden footbridge connecting central ridge
  addBox(w, -6, 3.8, 12, 16, 1.0, 5.0, BRICK_COLOR.REDDISH_BROWN, MAT_STUDDED, flD);
  addBox(w, -14, 2.2, 12, 4, 3.2, 5.5, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 2, 2.2, 12, 4, 3.2, 5.5, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, BF_SOLID);

  // Snowy pines
  addBlockyTree(w, -22, 0.7, 18, true, true);
  addBlockyTree(w, 6, 0.7, 22, true, true);
  addBlockyTree(w, 24, 0.7, -22, true, true);

  const alpineSpawns: Array<[number, number]> = [
    [0, 2], [6, 2], [12, 2], [-4, 2],
    [10, 8], [10, 16], [14, 22], [-4, 22],
  ];
  for (let i = 0; i < alpineSpawns.length; i++) {
    w.addSpawn(alpineSpawns[i][0], 1.2, alpineSpawns[i][1], i % 4);
  }
}

/**
 * Disaster Map 3: Harbor Lighthouse & Pier
 * Coastal stone quay, wooden pier, 4-tier striped Lighthouse, dock warehouse, and crane.
 */
function buildDisasterHarbor(w: WorldState): void {
  const flD = BF_SOLID | BF_DESTRUCTIBLE;
  // Stone harbor island + wooden pier + ocean
  addBox(w, 0, -1.5, 0, 64, 3, 60, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 0.1, 0, 56, 1.2, 52, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, -6.5, 0, 240, 1.0, 240, BRICK_COLOR.WATER_BLUE, MAT_SMOOTH, BF_KILL, 0.85);

  // Wooden pier extending North (-Z)
  addBox(w, 0, 0.3, -30, 10, 1.0, 14, BRICK_COLOR.REDDISH_BROWN, MAT_STUDDED, flD);

  // 4-Tier Red & White Coastal Lighthouse at (-16, 0, -12) reaching y=24
  const lx = -16, lz = -12;
  const tiers: Array<[number, number, typeof BRICK_COLOR.BRIGHT_RED]> = [
    [12, 5.5, BRICK_COLOR.INSTITUTIONAL_WHITE],
    [10, 5.5, BRICK_COLOR.BRIGHT_RED],
    [8.5, 5.5, BRICK_COLOR.INSTITUTIONAL_WHITE],
    [7.2, 5.0, BRICK_COLOR.BRIGHT_RED],
  ];
  let curY = 0.8;
  for (let t = 0; t < tiers.length; t++) {
    const [wSize, h, col] = tiers[t];
    addBox(w, lx, curY + h * 0.5, lz, wSize, h, wSize, col, MAT_STUDDED, t === 0 ? BF_SOLID : flD);
    curY += h;
  }
  // Lantern room + glowing beacon + roof
  addBox(w, lx, curY + 0.5, lz, 8.6, 1.0, 8.6, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, lx, curY + 2.8, lz, 4.5, 3.6, 4.5, BRICK_COLOR.NEON_GOLD, MAT_NEON, BF_SOLID, 0.8);
  addBox(w, lx, curY + 5.0, lz, 7.0, 1.2, 7.0, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, BF_SOLID);
  // Lighthouse truss flush OUTSIDE base (base edge Z = -6.0 -> truss at -5.3, topY = 23.8 + stepping platform at y=22.5)
  addBox(w, lx, 22.4, lz + 4.8, 5.0, 0.8, 2.4, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
  addBox(w, lx, 12.2, lz + 6.95, 2.4, 23.0, 1.1, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  // Dock Warehouse (sturdy shelter at x=14, z=12, clean non-overlapping corners)
  const wx = 14, wz = 12;
  addBox(w, wx - 9.0, 4.4, wz, 1.4, 6.6, 15.8, BRICK_COLOR.BRIGHT_BLUE, MAT_STUDDED, flD);
  addBox(w, wx + 9.0, 4.4, wz, 1.4, 6.6, 15.8, BRICK_COLOR.BRIGHT_BLUE, MAT_STUDDED, flD);
  addBox(w, wx, 4.4, wz + 7.2, 16.4, 6.6, 1.4, BRICK_COLOR.BRIGHT_BLUE, MAT_STUDDED, flD);
  addBox(w, wx, 8.2, wz, 19.6, 1.2, 16.4, BRICK_COLOR.LIGHT_STONE_GREY, MAT_STUDDED, flD);

  // Cargo Crane on NE (x=18, z=-12) reaching y=17 (truss flush OUTSIDE boom Z edge = -9.9 -> truss at -9.25)
  addBox(w, 18, 8.5, -12, 3.0, 16.0, 3.0, BRICK_COLOR.BRIGHT_YELLOW, MAT_STUDDED, BF_SOLID);
  addBox(w, 14, 16.5, -12, 14.0, 1.4, 4.2, BRICK_COLOR.BRIGHT_YELLOW, MAT_STUDDED, BF_SOLID);
  addBox(w, 18, 9.2, -8.95, 2.4, 17.6, 1.1, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  // Shipping containers (destructible cover)
  addBox(w, -14, 2.8, 14, 11.0, 4.4, 5.0, BRICK_COLOR.BRIGHT_ORANGE, MAT_STUDDED, flD);
  addBox(w, -14, 7.2, 14, 10.5, 4.2, 4.8, BRICK_COLOR.BRIGHT_GREEN, MAT_STUDDED, flD);

  const harborSpawns: Array<[number, number]> = [
    [-2, -2], [4, -2], [-2, 4], [4, 4],
    [0, -14], [6, -14], [-2, 16], [0, -20],
  ];
  for (let i = 0; i < harborSpawns.length; i++) {
    w.addSpawn(harborSpawns[i][0], 1.2, harborSpawns[i][1], i % 4);
  }
}

/**
 * Disaster Map 4: Sandstone Fortress
 * Desert mesa castle with 4 corner towers, connecting battlements, and roofed inner keep.
 */
function buildDisasterFortress(w: WorldState): void {
  const flD = BF_SOLID | BF_DESTRUCTIBLE;
  // Desert sandstone mesa + ocean
  addBox(w, 0, -1.5, 0, 68, 3, 68, BRICK_COLOR.NOUGAT, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, 0.1, 0, 60, 1.2, 60, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, BF_SOLID);
  addBox(w, 0, -6.5, 0, 240, 1.0, 240, BRICK_COLOR.WATER_BLUE, MAT_SMOOTH, BF_KILL, 0.85);

  // 4 Corner Watchtowers at (±20, ±20)
  for (const cx of [-20, 20]) {
    for (const cz of [-20, 20]) {
      addBox(w, cx, 5.5, cz, 10, 9.6, 10, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
      addBox(w, cx, 11.0, cz, 11.2, 1.4, 11.2, BRICK_COLOR.NOUGAT, MAT_STUDDED, BF_SOLID);
      // Battlement merlons
      addBox(w, cx - 4.5, 12.6, cz - 4.5, 2.0, 1.8, 2.0, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
      addBox(w, cx + 4.5, 12.6, cz + 4.5, 2.0, 1.8, 2.0, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
    }
  }
  // Truss ladders flush OUTSIDE tower cap slabs (cap edge X = ±14.4 -> truss at ±13.7, topY = 12.2)
  addBox(w, -13.45, 6.4, -20, 1.2, 11.6, 2.4, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);
  addBox(w, 13.45, 6.4, 20, 1.2, 11.6, 2.4, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  // Connecting curtain walls (with gate openings)
  addBox(w, 0, 4.6, -20, 28, 7.8, 2.4, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, -20, 4.6, 0, 2.4, 7.8, 28, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, 20, 4.6, 0, 2.4, 7.8, 28, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  // South wall split around main gate
  addBox(w, -9.5, 4.6, 20, 10, 7.8, 2.4, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, 9.5, 4.6, 20, 10, 7.8, 2.4, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);

  // Elevated Roofed Inner Keep at (0, 0, -2) reaching y=16
  addBox(w, 0, 1.2, -2, 16, 1.4, 16, BRICK_COLOR.NOUGAT, MAT_STUDDED, BF_SOLID);
  for (const kx of [-6.5, 6.5]) {
    for (const kz of [-8.5, 4.5]) {
      addBox(w, kx, 8.2, kz, 2.2, 12.8, 2.2, BRICK_COLOR.NOUGAT, MAT_STUDDED, BF_SOLID);
    }
  }
  addBox(w, -6.5, 5.2, -2, 1.4, 6.5, 11.0, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, 6.5, 5.2, -2, 1.4, 6.5, 11.0, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, 0, 5.2, -8.5, 11.0, 6.5, 1.4, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  // Mid floor & top keep roof (y=15.2)
  addBox(w, 0, 8.8, -2, 16.5, 1.1, 16.5, BRICK_COLOR.NOUGAT, MAT_STUDDED, flD);
  addBox(w, 0, 15.2, -2, 17.5, 1.4, 17.5, BRICK_COLOR.BRIGHT_ORANGE, MAT_STUDDED, BF_SOLID);
  // Keep truss flush OUTSIDE roof overhang (roof Z edge = 6.75 -> truss at 7.45, topY = 16.4)
  addBox(w, 0, 8.6, 7.75, 2.4, 15.6, 1.2, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  const fortressSpawns: Array<[number, number]> = [
    [-12, 12], [-6, 12], [6, 12], [12, 12],
    [-12, 4], [12, 4], [-12, -12], [12, -12],
  ];
  for (let i = 0; i < fortressSpawns.length; i++) {
    w.addSpawn(fortressSpawns[i][0], 1.2, fortressSpawns[i][1], i % 4);
  }
}

/**
 * 5. Spleef (Falling Tiles)
 * 3 stacked layers of 9x9 bright studded tiles suspended over a void.
 * Stepping on a tile or hitting it with a Snowball Blaster causes it to flash & fall!
 */
function buildSpleef(w: WorldState): void {
  const grid = 8; // 8x8 = 64 tiles per layer * 3 layers = 192 tiles (well within MAX_BRICKS)
  const tileSize = 4.6;
  const gap = 0.25;
  const step = tileSize + gap;
  const halfSpan = ((grid - 1) * step) * 0.5;

  const layerColors: Array<[RGB, RGB]> = [
    [BRICK_COLOR.BRIGHT_BLUE, BRICK_COLOR.TEAL],
    [BRICK_COLOR.BRIGHT_YELLOW, BRICK_COLOR.BRIGHT_ORANGE],
    [BRICK_COLOR.BRIGHT_RED, BRICK_COLOR.NEON_MAGENTA],
  ];

  for (let layer = 0; layer < 3; layer++) {
    const ly = 16.0 - layer * 9.5;
    const [cA, cB] = layerColors[layer];
    for (let gx = 0; gx < grid; gx++) {
      for (let gz = 0; gz < grid; gz++) {
        const x = gx * step - halfSpan;
        const z = gz * step - halfSpan;
        const col = (gx + gz) % 2 === 0 ? cA : cB;
        addBox(w, x, ly, z, tileSize, 0.9, tileSize, col, MAT_STUDDED, BF_SOLID | BF_SPLEEF);
      }
    }
    // Corner neon pillars framing the Spleef cage (spaced outside grid sightlines)
    const rim = halfSpan + tileSize * 1.25;
    for (const rx of [-rim, rim]) {
      for (const rz of [-rim, rim]) {
        addBox(w, rx, ly + 1.5, rz, 1.8, 3.6, 1.8, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, BF_SOLID);
      }
    }
  }

  // Spawn players evenly across the top layer
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    w.addSpawn(Math.cos(a) * 12, 17.8, Math.sin(a) * 12, i % 4);
  }
}

/**
 * Loads a Studio-built Community Place from serialized bricks cleanly into WorldState.
 */
export function loadCustomPlace(
  world: WorldState,
  bricks: readonly SerializedBrick[],
  tools?: readonly number[],
  killPlaneY = -28,
  joints?: readonly Omit<JointRecord, 'id'>[],
  customToolDefs?: readonly CustomToolDef[],
  teams?: readonly PlaceTeamDef[],
  skybox?: string
): void {
  world.resetPools();
  world.skyboxPreset = (typeof skybox === 'string' && skybox.trim()) ? skybox.trim() : 'classic';
  if (Array.isArray(teams) && teams.length > 0) {
    world.teamDefs = teams.slice(0, 16).map((t, idx) => ({
      id: typeof t.id === 'number' && Number.isFinite(t.id) ? Math.max(0, Math.min(15, Math.floor(t.id))) : idx,
      name: String(t.name || `Team ${idx + 1}`).slice(0, 24),
      colorIdx: typeof t.colorIdx === 'number' && Number.isFinite(t.colorIdx) ? Math.max(0, Math.min(23, Math.floor(t.colorIdx))) : (idx % 4),
      hex: typeof t.hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(t.hex) ? t.hex : undefined,
      autoAssign: t.autoAssign !== false,
    }));
  }
  world.mode = MODE_HUB;
  world.standalonePlace = true;
  const baseTools = tools !== undefined ? [...tools] : [1];
  world.customToolDefs = Array.isArray(customToolDefs) ? customToolDefs.slice(0, 16) : [];
  for (let i = 0; i < world.customToolDefs.length && baseTools.length < 6; i++) {
    if (world.customToolDefs[i].giveByDefault !== false) {
      baseTools.push(100 + i);
    }
  }
  world.customTools = baseTools.slice(0, 6);
  world.killPlaneY = Number.isFinite(killPlaneY) ? Math.max(-4096, Math.min(4096, killPlaneY)) : -28;
  world.winnerSlot = -1;
  world.winnerText = '';
  world.roundPhase = 'active';
  world.roundTimer = 120;

  const autoTeams = world.teamDefs.filter((t) => t.autoAssign !== false);
  const assignPool = autoTeams.length > 0 ? autoTeams : world.teamDefs;
  for (let i = 0; i < MAX_PLAYERS; i++) {
    world.pCheckpoint[i] = -1;
    world.pRoundKos[i] = 0;
    world.pEliminated[i] = 0;
    world.pTeam[i] = assignPool.length > 0 ? assignPool[i % assignPool.length].id : (i % 4);
    world.pToolSlot[i] = world.customTools.length > 0 ? 1 : 0;
  }

  let hasSpawn = false;
  const maxLoad = Math.min(bricks.length, MAX_STUDIO_BRICKS);
  const worldIdx = joints && joints.length > 0 ? new Int32Array(maxLoad).fill(-1) : null;
  for (let i = 0; i < maxLoad; i++) {
    const b = bricks[i];
    if (
      !b ||
      !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.z) ||
      !Number.isFinite(b.sx) || !Number.isFinite(b.sy) || !Number.isFinite(b.sz)
    ) {
      continue;
    }
    const bx = Math.max(-4096, Math.min(4096, b.x));
    const by = Math.max(-4096, Math.min(4096, b.y));
    const bz = Math.max(-4096, Math.min(4096, b.z));
    const bsx = Math.max(0.25, Math.min(1024, b.sx));
    const bsy = Math.max(0.1, Math.min(1024, b.sy));
    const bsz = Math.max(0.25, Math.min(1024, b.sz));
    if ((b.flags ?? 0) & BF_NPC_SPAWN) {
      // Spawner markers are editor-only: spawn a humanoid with its feet at the marker base instead of building a brick.
      world.spawnNpc(bx, by - bsy * 0.5, bz, b.param ?? NPC_DEFAULT_PARAM, b.colorIdx || 0);
      continue;
    }
    const rgb = getBrickRGB(b.colorIdx || 0);
    const baseFlags = (b.flags ?? BF_SOLID) | (b.anchored === false ? (BF_DYNAMIC | BF_SOLID) : 0);
    const alpha = typeof b.alpha === 'number' && Number.isFinite(b.alpha) ? Math.max(0, Math.min(1, b.alpha)) : 1.0;
    const idx = world.addBrick(
      bx, by, bz,
      bsx, bsy, bsz,
      rgb[0], rgb[1], rgb[2],
      b.mat ?? MAT_STUDDED,
      baseFlags,
      alpha,
      b.param ?? 0
    );
    if (worldIdx) worldIdx[i] = idx;
    if (idx >= 0) {
      if (baseFlags & BF_START_HIDDEN) {
        world.setBrickActive(idx, 0, true);
      }
      if (b.shape === SHAPE_WEDGE || b.shape === SHAPE_CYLINDER || b.shape === SHAPE_SPHERE || b.shape === SHAPE_CORNER_WEDGE) {
        world.bShape[idx] = b.shape;
        world.markRenderStaticDirty();
      }
      if (b.rotY) world.setBrickRotation(idx, b.rotY);
      if (
        Array.isArray(b.quat) && b.quat.length === 4 &&
        Number.isFinite(b.quat[0]) && Number.isFinite(b.quat[1]) &&
        Number.isFinite(b.quat[2]) && Number.isFinite(b.quat[3])
      ) {
        world.setBrickQuat(idx, b.quat[0], b.quat[1], b.quat[2], b.quat[3]);
      }
      if (typeof b.density === 'number' && Number.isFinite(b.density)) world.bDensity[idx] = Math.max(0.1, b.density);
      if (typeof b.friction === 'number' && Number.isFinite(b.friction)) world.bFriction[idx] = Math.max(0.02, b.friction);
      if (typeof b.restitution === 'number' && Number.isFinite(b.restitution)) world.bRestitution[idx] = Math.max(0, Math.min(0.95, b.restitution));
      if (b.tag) world.setBrickTag(idx, b.tag);
      if (b.prompt) world.setBrickPrompt(idx, b.prompt);
      if (typeof b.clickDist === 'number' && Number.isFinite(b.clickDist)) {
        world.bClickDist[idx] = Math.max(2, Math.min(256, b.clickDist));
      }
      if (b.moveAxis && b.moveAxis > 0) {
        const amp = typeof b.moveAmp === 'number' && Number.isFinite(b.moveAmp) ? b.moveAmp : 6;
        const freq = typeof b.moveFreq === 'number' && Number.isFinite(b.moveFreq) ? b.moveFreq : 1.5;
        const phase = typeof b.movePhase === 'number' && Number.isFinite(b.movePhase) ? b.movePhase : 0;
        world.setBrickMotion(idx, b.moveAxis, amp, freq, phase);
      }
    }
    if ((b.mat === MAT_SPAWN || (b.flags & BF_TEAM_SPAWN)) && !(b.flags & BF_CHECKPOINT)) {
      world.addSpawn(bx, by + bsy * 0.5 + 1.0, bz, (b.flags & BF_TEAM_SPAWN) ? (b.param ?? 0) : -1);
      hasSpawn = true;
    }
    if (b.flags & BF_CHECKPOINT) {
      world.setCheckpointAt(
        typeof b.param === 'number' && b.param >= 0 ? b.param : world.cpCount,
        bx, by + bsy * 0.5 + 1.0, bz
      );
    }
  }

  if (!hasSpawn) {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      world.addSpawn(Math.cos(a) * 6, 3.0, Math.sin(a) * 6, -1);
    }
  }

  if (Array.isArray(joints)) {
    for (let j = 0; j < joints.length; j++) {
      const jd = joints[j];
      const a = worldIdx && jd.brickA < maxLoad ? worldIdx[jd.brickA] : -1;
      const b = worldIdx && jd.brickB < maxLoad ? worldIdx[jd.brickB] : -1;
      if (!(a >= 0) || !(b >= 0)) continue; // joint touched an NPC spawner or an unloaded brick
      world.addJoint({
        ...jd,
        brickA: a,
        brickB: b,
        motorMaxTorque: jd.motorMaxTorque,
        driveRole: jd.driveRole,
        invertDrive: jd.invertDrive,
        maxSteerAngle: jd.maxSteerAngle,
      });
    }
  }

  world.rebuildSpatialGrid();
  for (let i = 0; i < MAX_PLAYERS; i++) {
    if (world.pConnected[i]) {
      world.spawnPlayerAtMapSpawn(i);
    }
  }
}
