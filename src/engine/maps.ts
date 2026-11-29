// Procedural builders for Crossroads Hub Lobby + all 5 official Roadblocks places.
// Populates WorldState's preallocated brick pool cleanly with zero memory leaks.

import { BRICK_COLOR, type RGB } from './colors';
import { getBrickRGB } from './avatar';
import type { SerializedBrick } from '../../server/types';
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
  DISASTER_METEOR,
  DISASTER_ACID,
  DISASTER_TORNADO,
  DISASTER_EARTHQUAKE,
  MAX_PLAYERS,
} from './physics';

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

function addBlockyTree(w: WorldState, x: number, baseY: number, z: number, destructible = false): void {
  const fl = destructible ? BF_SOLID | BF_DESTRUCTIBLE : BF_SOLID;
  addBox(w, x, baseY + 3.0, z, 2.0, 6.0, 2.0, BRICK_COLOR.REDDISH_BROWN, MAT_STUDDED, fl);
  addBox(w, x, baseY + 7.5, z, 7.0, 3.0, 7.0, BRICK_COLOR.DARK_GREEN, MAT_STUDDED, fl);
  addBox(w, x, baseY + 10.2, z, 4.6, 2.6, 4.6, BRICK_COLOR.BRIGHT_GREEN, MAT_STUDDED, fl);
}

export function loadMap(world: WorldState, mode: number, disasterOverride?: number): void {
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
    case MODE_DISASTER:
      buildNaturalDisasterIsland(world);
      world.roundPhase = 'active';
      world.roundTimer = 50;
      if (disasterOverride && disasterOverride >= 1 && disasterOverride <= 4) {
        world.disasterType = disasterOverride;
      } else {
        const pick = 1 + (Math.floor(world.simTime * 7 + world.tick) % 4);
        world.disasterType = pick;
      }
      world.acidLevel = world.disasterType === DISASTER_ACID ? -3.0 : -18.0;
      break;
    case MODE_SPLEEF:
      buildSpleef(world);
      world.roundPhase = 'active';
      world.roundTimer = 65;
      break;
  }

  world.rebuildSpatialGrid();
  for (let i = 0; i < MAX_PLAYERS; i++) {
    if (world.pConnected[i]) {
      world.spawnPlayerAtMapSpawn(i);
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
 * Every wall, floor, pillar, and bridge brick detaches into rigid-body debris on blast!
 */
function buildDoomspire(w: WorldState): void {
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

  // Elevated grassy hill on West side (high ground escape for Acid Flood)
  addBox(w, -18, 2.5, -14, 18, 4.0, 18, BRICK_COLOR.DARK_GREEN, MAT_STUDDED, BF_SOLID);
  addBox(w, -19, 6.0, -15, 11, 3.2, 11, BRICK_COLOR.BRIGHT_GREEN, MAT_STUDDED, BF_SOLID);

  const flD = BF_SOLID | BF_DESTRUCTIBLE;

  // Yellow Brick House (Destructible multi-brick house!)
  const hx = -4, hz = 8;
  // Base foundation
  addBox(w, hx, 0.9, hz, 18, 0.8, 16, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, BF_SOLID);
  // House walls (yellow classic walls with doorway gap)
  addBox(w, hx - 8.2, 4.5, hz, 1.5, 6.4, 15.0, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, hx + 8.2, 4.5, hz, 1.5, 6.4, 15.0, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, hx, 4.5, hz + 7.2, 15.0, 6.4, 1.5, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  // Front wall split around doorway
  addBox(w, hx - 5.4, 4.5, hz - 7.2, 5.2, 6.4, 1.5, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, hx + 5.4, 4.5, hz - 7.2, 5.2, 6.4, 1.5, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  addBox(w, hx, 6.8, hz - 7.2, 5.6, 1.8, 1.5, BRICK_COLOR.SAND_YELLOW, MAT_STUDDED, flD);
  // Second floor & stepped Bright Red roof
  addBox(w, hx, 8.2, hz, 19.2, 1.0, 17.2, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, flD);
  addBox(w, hx, 9.8, hz, 14.4, 2.2, 13.0, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, flD);
  addBox(w, hx, 11.8, hz, 9.0, 2.0, 8.4, BRICK_COLOR.BRIGHT_RED, MAT_STUDDED, flD);
  // Truss ladder onto house roof
  addBox(w, hx + 9.4, 4.6, hz, 1.0, 8.2, 2.4, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  // Destructible 3-Story Watchtower on East side (x=18, z=-6)
  const tx = 18, tz = -6;
  for (let lv = 0; lv < 3; lv++) {
    const ly = 1.0 + lv * 5.8;
    addBox(w, tx, ly, tz, 10, 1.0, 10, BRICK_COLOR.MED_STONE_GREY, MAT_STUDDED, flD);
    for (const cx of [-4.2, 4.2]) {
      for (const cz of [-4.2, 4.2]) {
        addBox(w, tx + cx, ly + 2.9, tz + cz, 1.6, 4.8, 1.6, BRICK_COLOR.DARK_STONE_GREY, MAT_STUDDED, flD);
      }
    }
  }
  addBox(w, tx, 18.4, tz, 11.2, 1.1, 11.2, BRICK_COLOR.BRIGHT_BLUE, MAT_STUDDED, flD);
  addBox(w, tx - 5.5, 9.8, tz, 1.0, 17.5, 2.4, BRICK_COLOR.BLACK, MAT_TRUSS, BF_TRUSS);

  // Trees around island
  addBlockyTree(w, -22, 0.7, 16, true);
  addBlockyTree(w, 20, 0.7, 16, true);
  addBlockyTree(w, 2, 0.7, -20, true);

  // Spawns around central clearing
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    w.addSpawn(Math.cos(a) * 10, 2.0, -4 + Math.sin(a) * 10, i % 4);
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
  tools: readonly number[] = [1],
  killPlaneY = -28
): void {
  world.resetPools();
  world.mode = MODE_HUB;
  world.standalonePlace = true;
  world.customTools = tools.length > 0 ? [...tools] : [1];
  world.killPlaneY = killPlaneY;
  world.winnerSlot = -1;
  world.winnerText = '';
  world.roundPhase = 'active';
  world.roundTimer = 120;

  for (let i = 0; i < MAX_PLAYERS; i++) {
    world.pCheckpoint[i] = -1;
    world.pRoundKos[i] = 0;
    world.pEliminated[i] = 0;
    world.pTeam[i] = i % 4;
    world.pToolSlot[i] = world.customTools.length > 0 ? 1 : 0;
  }

  let hasSpawn = false;
  const maxLoad = Math.min(bricks.length, 12000);
  for (let i = 0; i < maxLoad; i++) {
    const b = bricks[i];
    const rgb = getBrickRGB(b.colorIdx || 0);
    const idx = world.addBrick(
      b.x, b.y, b.z,
      Math.max(0.5, b.sx), Math.max(0.2, b.sy), Math.max(0.5, b.sz),
      rgb[0], rgb[1], rgb[2],
      b.mat ?? MAT_STUDDED,
      b.flags ?? BF_SOLID,
      b.alpha ?? 1.0,
      b.param ?? 0
    );
    if (idx >= 0) {
      if (b.tag) world.setBrickTag(idx, b.tag);
      if (b.moveAxis && b.moveAxis > 0) {
        world.setBrickMotion(idx, b.moveAxis, b.moveAmp || 6, b.moveFreq || 1.5, i * 0.7);
      }
    }
    if (b.mat === MAT_SPAWN || (b.flags & BF_TEAM_SPAWN)) {
      world.addSpawn(b.x, b.y + b.sy * 0.5 + 1.0, b.z, 0);
      hasSpawn = true;
    }
    if (b.flags & BF_CHECKPOINT) {
      world.addCheckpoint(b.x, b.y + b.sy * 0.5 + 1.0, b.z);
    }
  }

  if (!hasSpawn) {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      world.addSpawn(Math.cos(a) * 6, 3.0, Math.sin(a) * 6, i % 4);
    }
  }

  world.rebuildSpatialGrid();
  for (let i = 0; i < MAX_PLAYERS; i++) {
    if (world.pConnected[i]) {
      world.spawnPlayerAtMapSpawn(i);
    }
  }
}
