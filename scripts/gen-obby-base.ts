// Rebuilds the official Mega Fun Obby base (Start Lobby Hall + Golden Trophy Finish Amphitheater)
// inside src/platform/officialPlaces/obby.json, preserving scripts, customSfx, and customGui
// with updated skipper teleport, initial HUD text/bar, and camera poses.
//
// Run: npx tsx scripts/gen-obby-base.ts

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packBricks, unpackBricks, type OfficialPlaceJson, type SerializedBrick } from '../server/types';
import {
  BF_FINISH,
  BF_SOLID,
  MAT_NEON,
  MAT_SMOOTH,
  MAT_SPAWN,
  MAT_STUDDED,
  SHAPE_BOX,
  SHAPE_CORNER_WEDGE,
  SHAPE_CYLINDER,
  SHAPE_SPHERE,
  SHAPE_WEDGE,
} from '../src/engine/physics';

const C_YELLOW = 0;
const C_BLUE = 1;
const C_ORANGE = 4;
const C_TEAL = 6;
const C_DARK_GREEN = 7;
const C_WHITE = 8;
const C_LIGHT_GREY = 9;
const C_DARK_GREY = 11;
const C_BLACK = 12;
const C_SAND = 17;
const C_LIME = 21;
const C_GOLD = 22;
const C_CRIMSON = 23;

const r2 = (v: number) => Math.round(v * 100) / 100;

function box(
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  colorIdx: number,
  mat = MAT_SMOOTH,
  flags = BF_SOLID,
  opts: Partial<SerializedBrick> = {}
): SerializedBrick {
  return {
    x: r2(x),
    y: r2(y),
    z: r2(z),
    sx: r2(sx),
    sy: r2(sy),
    sz: r2(sz),
    colorIdx,
    mat,
    flags,
    alpha: opts.alpha ?? 1,
    ...(opts.shape ? { shape: opts.shape } : {}),
    ...(opts.rotY ? { rotY: opts.rotY } : {}),
    ...(opts.tag ? { tag: opts.tag } : {}),
    ...(opts.param !== undefined ? { param: opts.param } : {}),
  };
}

function buildObbyBaseBricks(): SerializedBrick[] {
  const b: SerializedBrick[] = [];

  // =========================================================================
  // PART A: START LOBBY HALL (z = -28..-2, y = 0)
  // =========================================================================

  // Solid subfloor slab (no gaps beneath floor tiles or spawns)
  b.push(box(0, -1.25, -15, 24, 1.5, 26, C_DARK_GREY, MAT_SMOOTH, BF_SOLID));

  // 6x6 tiled marble & emerald floor (x = -10..10 step 4, z = -26..-6 step 4, top = 0.0)
  const lobbyXs = [-10, -6, -2, 2, 6, 10];
  const lobbyZs = [-26, -22, -18, -14, -10, -6];
  lobbyZs.forEach((lz, zi) => {
    lobbyXs.forEach((lx, xi) => {
      const isBorder = xi === 0 || xi === 5 || zi === 0;
      const isRunner = xi === 2 || xi === 3;
      let col = (xi + zi) % 2 === 0 ? C_WHITE : C_LIGHT_GREY;
      if (isBorder) col = (xi + zi) % 2 === 0 ? C_DARK_GREEN : C_DARK_GREY;
      else if (isRunner) col = zi % 2 === 0 ? C_DARK_GREEN : C_SAND;
      b.push(box(lx, -0.25, lz, 4, 0.5, 4, col, MAT_SMOOTH, BF_SOLID));
    });
  });

  // Seamless entry walkway (z = -4..-2) connecting lobby into cp_0 at (0, 0, 0)
  b.push(box(0, -0.75, -3, 6, 1.5, 2, C_WHITE, MAT_SMOOTH, BF_SOLID));
  b.push(box(-3.15, 0.1, -3, 0.35, 0.35, 2, C_LIME, MAT_NEON, 0));
  b.push(box(3.15, 0.1, -3, 0.35, 0.35, 2, C_LIME, MAT_NEON, 0));

  // 4 Flush Spawn Pads resting cleanly on top of the floor (y = 0.0..0.6)
  const spawnCoords: Array<[number, number]> = [
    [6, -8],
    [-6, -8],
    [6, -14],
    [-6, -14],
  ];
  for (const [sx, sz] of spawnCoords) {
    b.push(box(sx, 0.3, sz, 4, 0.6, 4, C_LIME, MAT_SPAWN, BF_SOLID));
    // Neon gold border framing each spawn pad (non-collidable trim)
    b.push(box(sx, 0.12, sz - 2.15, 4.4, 0.24, 0.25, C_GOLD, MAT_NEON, 0));
    b.push(box(sx, 0.12, sz + 2.15, 4.4, 0.24, 0.25, C_GOLD, MAT_NEON, 0));
    b.push(box(sx - 2.15, 0.12, sz, 0.25, 0.24, 4.0, C_GOLD, MAT_NEON, 0));
    b.push(box(sx + 2.15, 0.12, sz, 0.25, 0.24, 4.0, C_GOLD, MAT_NEON, 0));
  }

  // Enclosed anti-exploit walls (x = ±12.5, z = -28.5, plus front wing walls at z = -2.5)
  b.push(box(-12.5, 11, -14.25, 1, 30, 28.5, C_TEAL, MAT_SMOOTH, BF_SOLID, { alpha: 0.24 }));
  b.push(box(12.5, 11, -14.25, 1, 30, 28.5, C_TEAL, MAT_SMOOTH, BF_SOLID, { alpha: 0.24 }));
  b.push(box(0, 6.5, -28.5, 26, 16, 1, C_DARK_GREY, MAT_SMOOTH, BF_SOLID));
  b.push(box(-8.5, 6.5, -2.5, 8, 16, 1, C_TEAL, MAT_SMOOTH, BF_SOLID, { alpha: 0.24 }));
  b.push(box(8.5, 6.5, -2.5, 8, 16, 1, C_TEAL, MAT_SMOOTH, BF_SOLID, { alpha: 0.24 }));

  // Lobby wall baseboards & neon rails (deco)
  b.push(box(-11.8, 0.6, -15, 0.6, 1.2, 26, C_DARK_GREY, MAT_SMOOTH, 0));
  b.push(box(11.8, 0.6, -15, 0.6, 1.2, 26, C_DARK_GREY, MAT_SMOOTH, 0));
  b.push(box(0, 0.6, -27.8, 24, 1.2, 0.6, C_DARK_GREY, MAT_SMOOTH, 0));
  b.push(box(-11.7, 1.35, -15, 0.3, 0.3, 25.5, C_LIME, MAT_NEON, 0));
  b.push(box(11.7, 1.35, -15, 0.3, 0.3, 25.5, C_LIME, MAT_NEON, 0));
  b.push(box(-11.7, 10.5, -15, 0.3, 0.3, 25.5, C_GOLD, MAT_NEON, 0));
  b.push(box(11.7, 10.5, -15, 0.3, 0.3, 25.5, C_GOLD, MAT_NEON, 0));

  // Grand Entrance Archway ("CORRIDOR OF HELL" Portal Gate) at z = -4
  for (const ax of [-4.6, 4.6]) {
    b.push(box(ax, 0.6, -4, 2.2, 1.2, 2.2, C_DARK_GREY, MAT_SMOOTH, 0));
    b.push(box(ax, 5.2, -4, 1.5, 8.0, 1.5, C_WHITE, MAT_SMOOTH, 0, { shape: SHAPE_CYLINDER }));
    b.push(box(ax, 9.5, -4, 2.1, 0.8, 2.1, C_GOLD, MAT_SMOOTH, 0));
    b.push(box(ax, 5.2, -4, 1.75, 0.35, 1.75, C_LIME, MAT_NEON, 0, { shape: SHAPE_CYLINDER }));
    b.push(box(ax, 12.1, -4, 1.4, 1.4, 1.4, C_GOLD, MAT_NEON, 0, { shape: SHAPE_SPHERE }));
  }
  // Arch entablature, wedge cornice, and neon crest
  b.push(box(0, 10.5, -4, 11.4, 1.4, 2.0, C_DARK_GREY, MAT_SMOOTH, 0));
  b.push(box(0, 10.5, -4.95, 8.6, 0.6, 0.25, C_GOLD, MAT_NEON, 0));
  b.push(box(0, 11.6, -4, 9.6, 0.8, 1.6, C_DARK_GREEN, MAT_SMOOTH, 0));
  b.push(box(-3.6, 12.6, -4, 3.2, 1.4, 1.4, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_WEDGE, rotY: 1 }));
  b.push(box(3.6, 12.6, -4, 3.2, 1.4, 1.4, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_WEDGE, rotY: 3 }));
  b.push(box(0, 12.8, -4, 2.8, 1.6, 1.4, C_WHITE, MAT_SMOOTH, 0));
  b.push(box(0, 12.8, -4.75, 2.0, 0.8, 0.25, C_LIME, MAT_NEON, 0));

  // Lobby Colonnade Pillars (5 pairs along x = ±10.4)
  for (const pz of [-24, -20, -16, -12, -8]) {
    for (const side of [-1, 1]) {
      const px = side * 10.4;
      b.push(box(px, 0.5, pz, 1.8, 1.0, 1.8, C_DARK_GREY, MAT_SMOOTH, 0));
      b.push(box(px, 6.2, pz, 1.2, 10.4, 1.2, C_WHITE, MAT_SMOOTH, 0, { shape: SHAPE_CYLINDER }));
      b.push(box(px, 11.7, pz, 1.8, 0.6, 1.8, C_GOLD, MAT_SMOOTH, 0));
      b.push(box(px, 12.6, pz, 1.0, 1.0, 1.0, side < 0 ? C_TEAL : C_LIME, MAT_NEON, 0, { shape: SHAPE_SPHERE }));
    }
  }

  // Lobby Overhead Skylight Ceiling Ribs & Neon Strip Lights
  for (const rz of [-24, -18, -12, -6]) {
    b.push(box(0, 14.2, rz, 24.4, 0.9, 1.0, C_DARK_GREY, MAT_SMOOTH, 0));
    b.push(box(0, 13.65, rz, 18.0, 0.25, 0.35, C_TEAL, MAT_NEON, 0));
  }
  b.push(box(-6, 14.6, -15, 0.7, 0.7, 24, C_WHITE, MAT_SMOOTH, 0));
  b.push(box(6, 14.6, -15, 0.7, 0.7, 24, C_WHITE, MAT_SMOOTH, 0));

  // Lobby Rear Wall Emblem & Flanking Crystal Pedestals (deco)
  b.push(box(0, 5.5, -27.5, 9.0, 6.0, 0.6, C_BLACK, MAT_SMOOTH, 0));
  b.push(box(0, 8.7, -27.3, 9.4, 0.4, 0.4, C_GOLD, MAT_NEON, 0));
  b.push(box(0, 2.3, -27.3, 9.4, 0.4, 0.4, C_GOLD, MAT_NEON, 0));
  b.push(box(0, 5.5, -27.1, 2.4, 2.4, 0.4, C_LIME, MAT_NEON, 0, { shape: SHAPE_SPHERE }));
  for (const cx of [-8.0, 8.0]) {
    b.push(box(cx, 1.0, -25.5, 2.4, 2.0, 2.4, C_DARK_GREY, MAT_SMOOTH, 0));
    b.push(box(cx, 2.2, -25.5, 2.6, 0.3, 2.6, C_GOLD, MAT_NEON, 0));
    b.push(box(cx, 4.0, -25.5, 1.8, 3.2, 1.8, C_TEAL, MAT_NEON, 0, { shape: SHAPE_CORNER_WEDGE, rotY: cx < 0 ? 0 : 2 }));
  }

  // Lobby Side Decorative Benches & Balustrades
  for (const bz of [-18, -10]) {
    for (const side of [-1, 1]) {
      b.push(box(side * 10.6, 0.8, bz, 1.2, 0.4, 3.0, C_SAND, MAT_SMOOTH, 0));
      b.push(box(side * 10.6, 0.3, bz - 1.1, 1.0, 0.6, 0.4, C_DARK_GREY, MAT_SMOOTH, 0));
      b.push(box(side * 10.6, 0.3, bz + 1.1, 1.0, 0.6, 0.4, C_DARK_GREY, MAT_SMOOTH, 0));
    }
  }

  // =========================================================================
  // PART B: GOLDEN TROPHY FINISH AMPHITHEATER (z = 358..392, y = 0)
  // =========================================================================

  // Solid under-slab for Finish Amphitheater
  b.push(box(0, -1.25, 375, 28, 1.5, 34, C_DARK_GREY, MAT_SMOOTH, BF_SOLID));

  // 7x8 Tiled Marble & Gold Victory Floor (x = -12..12 step 4, z = 360..388 step 4, top = 0.0)
  const finXs = [-12, -8, -4, 0, 4, 8, 12];
  const finZs = [360, 364, 368, 372, 376, 380, 384, 388];
  finZs.forEach((fz, zi) => {
    finXs.forEach((fx, xi) => {
      const isCenter = xi === 3;
      const isEdge = xi === 0 || xi === 6 || zi === 7;
      let col = (xi + zi) % 2 === 0 ? C_WHITE : C_SAND;
      if (isCenter && zi <= 5) col = zi % 2 === 0 ? C_CRIMSON : C_GOLD;
      else if (isEdge) col = (xi + zi) % 2 === 0 ? C_GOLD : C_LIGHT_GREY;
      b.push(box(fx, -0.25, fz, 4, 0.5, 4, col, MAT_SMOOTH, BF_SOLID));
    });
  });

  // Golden Finish Dais + obby_finish Pad (z = 364, top y = 0.6)
  b.push(box(0, 0.3, 364, 8, 0.6, 4, C_YELLOW, MAT_NEON, BF_SOLID | BF_FINISH, { tag: 'obby_finish' }));
  // Glowing gold border around finish pad (deco)
  b.push(box(0, 0.15, 361.75, 8.8, 0.3, 0.4, C_GOLD, MAT_NEON, 0));
  b.push(box(0, 0.15, 366.25, 8.8, 0.3, 0.4, C_GOLD, MAT_NEON, 0));
  b.push(box(-4.25, 0.15, 364, 0.4, 0.3, 4.4, C_GOLD, MAT_NEON, 0));
  b.push(box(4.25, 0.15, 364, 0.4, 0.3, 4.4, C_GOLD, MAT_NEON, 0));

  // Twin Victory Braziers flanking the finish dais
  for (const bx of [-6.5, 6.5]) {
    b.push(box(bx, 0.6, 364, 2.2, 1.2, 2.2, C_WHITE, MAT_SMOOTH, 0));
    b.push(box(bx, 2.0, 364, 1.4, 1.6, 1.4, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_CYLINDER }));
    b.push(box(bx, 3.2, 364, 2.0, 0.6, 2.0, C_BLACK, MAT_SMOOTH, 0, { shape: SHAPE_CYLINDER }));
    b.push(box(bx, 4.1, 364, 1.4, 1.6, 1.4, C_ORANGE, MAT_NEON, 0, { shape: SHAPE_SPHERE }));
  }

  // Monumental Sculpted Golden Trophy (14 studs tall: y = 0..14) at (0, 0, 378)
  const tz = 378;
  // 3-tier pedestal base (y = 0..3.6)
  b.push(box(0, 0.6, tz, 9.0, 1.2, 9.0, C_WHITE, MAT_SMOOTH, BF_SOLID));
  b.push(box(0, 1.3, tz, 9.2, 0.25, 9.2, C_GOLD, MAT_NEON, 0));
  b.push(box(0, 2.0, tz, 6.8, 1.4, 6.8, C_BLACK, MAT_SMOOTH, BF_SOLID));
  b.push(box(0, 2.8, tz, 7.0, 0.25, 7.0, C_GOLD, MAT_NEON, 0));
  b.push(box(0, 3.25, tz, 4.8, 0.7, 4.8, C_GOLD, MAT_SMOOTH, BF_SOLID, { shape: SHAPE_CYLINDER }));

  // Sculpted trophy stem & collars (y = 3.6..6.8)
  b.push(box(0, 4.0, tz, 3.4, 0.8, 3.4, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_CYLINDER }));
  b.push(box(0, 5.2, tz, 1.9, 1.8, 1.9, C_YELLOW, MAT_SMOOTH, 0, { shape: SHAPE_CYLINDER }));
  b.push(box(0, 5.2, tz, 2.6, 0.4, 2.6, C_GOLD, MAT_NEON, 0, { shape: SHAPE_CYLINDER }));
  b.push(box(0, 6.4, tz, 3.0, 0.8, 3.0, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_CYLINDER }));

  // Grand golden trophy cup bowl (y = 6.8..11.2)
  b.push(box(0, 7.6, tz, 4.2, 1.6, 4.2, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_CYLINDER }));
  b.push(box(0, 9.2, tz, 5.2, 1.8, 5.2, C_YELLOW, MAT_SMOOTH, 0, { shape: SHAPE_CYLINDER }));
  b.push(box(0, 10.6, tz, 6.0, 1.2, 6.0, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_CYLINDER }));
  b.push(box(0, 11.15, tz, 6.3, 0.35, 6.3, C_YELLOW, MAT_NEON, 0, { shape: SHAPE_CYLINDER }));
  // Decorative wedge facets around cup base
  b.push(box(-2.6, 7.8, tz, 1.2, 1.6, 2.2, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_WEDGE, rotY: 1 }));
  b.push(box(2.6, 7.8, tz, 1.2, 1.6, 2.2, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_WEDGE, rotY: 3 }));
  b.push(box(0, 7.8, tz - 2.6, 2.2, 1.6, 1.2, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_WEDGE, rotY: 0 }));
  b.push(box(0, 7.8, tz + 2.6, 2.2, 1.6, 1.2, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_WEDGE, rotY: 2 }));

  // Twin sculpted trophy handles (left & right)
  for (const side of [-1, 1]) {
    b.push(box(side * 3.4, 10.2, tz, 1.6, 0.55, 0.7, C_GOLD, MAT_SMOOTH, 0));
    b.push(box(side * 4.1, 8.9, tz, 0.6, 2.6, 0.7, C_YELLOW, MAT_SMOOTH, 0));
    b.push(box(side * 3.2, 7.6, tz, 1.8, 0.55, 0.7, C_GOLD, MAT_SMOOTH, 0));
    b.push(box(side * 4.25, 8.9, tz, 0.85, 0.85, 0.85, C_YELLOW, MAT_NEON, 0, { shape: SHAPE_SPHERE }));
  }

  // Apex Crown & Glowing Star Orb (y = 11.2..14.0 -> 14 studs tall!)
  b.push(box(0, 11.7, tz, 2.4, 0.8, 2.4, C_GOLD, MAT_NEON, 0, { shape: SHAPE_CYLINDER }));
  b.push(box(0, 13.0, tz, 2.0, 2.0, 2.0, C_YELLOW, MAT_NEON, 0, { shape: SHAPE_SPHERE }));
  b.push(box(-1.3, 12.2, tz, 0.9, 1.1, 0.9, C_GOLD, MAT_NEON, 0, { shape: SHAPE_WEDGE, rotY: 1 }));
  b.push(box(1.3, 12.2, tz, 0.9, 1.1, 0.9, C_GOLD, MAT_NEON, 0, { shape: SHAPE_WEDGE, rotY: 3 }));
  b.push(box(0, 12.2, tz - 1.3, 0.9, 1.1, 0.9, C_GOLD, MAT_NEON, 0, { shape: SHAPE_WEDGE, rotY: 0 }));
  b.push(box(0, 12.2, tz + 1.3, 0.9, 1.1, 0.9, C_GOLD, MAT_NEON, 0, { shape: SHAPE_WEDGE, rotY: 2 }));

  // Triumphal Side Colonnade (6 pairs along x = ±11.6, flags = 0)
  for (const cz of [361, 367, 373, 379, 385, 390]) {
    for (const side of [-1, 1]) {
      const cx = side * 11.6;
      b.push(box(cx, 0.6, cz, 2.2, 1.2, 2.2, C_SAND, MAT_SMOOTH, 0));
      b.push(box(cx, 6.8, cz, 1.4, 11.2, 1.4, C_WHITE, MAT_SMOOTH, 0, { shape: SHAPE_CYLINDER }));
      b.push(box(cx, 12.8, cz, 2.2, 0.8, 2.2, C_GOLD, MAT_SMOOTH, 0));
      b.push(box(cx, 13.9, cz, 1.2, 1.2, 1.2, cz % 2 === 0 ? C_TEAL : C_GOLD, MAT_NEON, 0, { shape: SHAPE_SPHERE }));
    }
  }
  // Colonnade longitudinal entablature beams
  b.push(box(-11.6, 13.3, 375.5, 1.8, 0.8, 31, C_WHITE, MAT_SMOOTH, 0));
  b.push(box(11.6, 13.3, 375.5, 1.8, 0.8, 31, C_WHITE, MAT_SMOOTH, 0));
  b.push(box(-10.8, 13.3, 375.5, 0.3, 0.35, 30, C_GOLD, MAT_NEON, 0));
  b.push(box(10.8, 13.3, 375.5, 0.3, 0.35, 30, C_GOLD, MAT_NEON, 0));

  // Rear Triumphal Colonnade & Golden Arch behind the Trophy (z = 389)
  for (const rx of [-8, -4, 4, 8]) {
    b.push(box(rx, 0.6, 389, 2.0, 1.2, 2.0, C_SAND, MAT_SMOOTH, 0));
    b.push(box(rx, 6.8, 389, 1.3, 11.2, 1.3, C_WHITE, MAT_SMOOTH, 0, { shape: SHAPE_CYLINDER }));
    b.push(box(rx, 12.8, 389, 2.0, 0.8, 2.0, C_GOLD, MAT_SMOOTH, 0));
    b.push(box(rx, 13.8, 389, 1.1, 1.1, 1.1, C_TEAL, MAT_NEON, 0, { shape: SHAPE_SPHERE }));
  }
  b.push(box(0, 13.4, 389, 18.0, 1.0, 1.8, C_GOLD, MAT_SMOOTH, 0));
  b.push(box(0, 14.5, 389, 12.0, 1.0, 1.4, C_WHITE, MAT_SMOOTH, 0));
  b.push(box(-7.5, 14.5, 389, 3.0, 1.2, 1.4, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_WEDGE, rotY: 1 }));
  b.push(box(7.5, 14.5, 389, 3.0, 1.2, 1.4, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_WEDGE, rotY: 3 }));
  b.push(box(0, 15.6, 389, 2.2, 2.2, 2.2, C_GOLD, MAT_NEON, 0, { shape: SHAPE_SPHERE }));

  // Overhead Triumphal Sky-Arches (z = 362, 372, 382)
  for (const az of [362, 372, 382]) {
    b.push(box(0, 16.2, az, 26.0, 1.0, 1.2, C_WHITE, MAT_SMOOTH, 0));
    b.push(box(0, 15.55, az, 20.0, 0.35, 0.45, C_GOLD, MAT_NEON, 0));
    b.push(box(-9.0, 15.0, az, 2.4, 1.8, 1.0, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_WEDGE, rotY: 1 }));
    b.push(box(9.0, 15.0, az, 2.4, 1.8, 1.0, C_GOLD, MAT_SMOOTH, 0, { shape: SHAPE_WEDGE, rotY: 3 }));
  }

  // Enclosed Rear & Side Victory Walls (BF_SOLID)
  b.push(box(-14.5, 7.5, 375, 1, 18, 35, C_GOLD, MAT_SMOOTH, BF_SOLID, { alpha: 0.22 }));
  b.push(box(14.5, 7.5, 375, 1, 18, 35, C_GOLD, MAT_SMOOTH, BF_SOLID, { alpha: 0.22 }));
  b.push(box(0, 7.5, 392.5, 30, 18, 1, C_WHITE, MAT_SMOOTH, BF_SOLID));
  // Front entrance wing walls framing the 13-stud entrance from Session 9
  b.push(box(-10.5, 7.5, 358, 8, 18, 1, C_GOLD, MAT_SMOOTH, BF_SOLID, { alpha: 0.22 }));
  b.push(box(10.5, 7.5, 358, 8, 18, 1, C_GOLD, MAT_SMOOTH, BF_SOLID, { alpha: 0.22 }));

  // Victory hall perimeter wainscoting & neon trim
  b.push(box(-13.8, 0.6, 375, 0.6, 1.2, 34, C_SAND, MAT_SMOOTH, 0));
  b.push(box(13.8, 0.6, 375, 0.6, 1.2, 34, C_SAND, MAT_SMOOTH, 0));
  b.push(box(0, 0.6, 391.8, 28, 1.2, 0.6, C_SAND, MAT_SMOOTH, 0));
  b.push(box(-13.6, 1.35, 375, 0.3, 0.3, 33, C_GOLD, MAT_NEON, 0));
  b.push(box(13.6, 1.35, 375, 0.3, 0.3, 33, C_GOLD, MAT_NEON, 0));

  // Decorative amphitheater side viewing ledges along x = ±9.4
  for (const lz of [368, 376, 384]) {
    for (const side of [-1, 1]) {
      b.push(box(side * 9.4, 0.6, lz, 2.0, 1.2, 4.4, C_LIGHT_GREY, MAT_STUDDED, 0));
      b.push(box(side * 9.4, 1.3, lz, 2.1, 0.2, 4.5, C_BLUE, MAT_NEON, 0));
    }
  }

  return b;
}

function main(): void {
  const obbyPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/platform/officialPlaces/obby.json');
  const raw = JSON.parse(readFileSync(obbyPath, 'utf8')) as OfficialPlaceJson;

  const baseBricks = buildObbyBaseBricks();
  raw.packedBricks = packBricks(baseBricks);

  // Verify unpack round-trip
  const unpacked = unpackBricks(raw.packedBricks);
  if (unpacked.length !== baseBricks.length) {
    throw new Error(`pack/unpack mismatch: ${unpacked.length} !== ${baseBricks.length}`);
  }

  // Fix ob_83 skipper teleport to safe Start Lobby position (0, 2, -10)
  let fixedTeleport = false;
  for (const script of raw.scripts) {
    for (const stack of script.stacks) {
      for (const blk of stack) {
        const visit = (node: any) => {
          if (!node || typeof node !== 'object') return;
          if (node.id === 'ob_83' && node.op === 'p_tp_pos') {
            node.fields = { x: 0, y: 2, z: -10 };
            fixedTeleport = true;
          }
          if (Array.isArray(node.body)) node.body.forEach(visit);
          if (Array.isArray(node.elseBody)) node.elseBody.forEach(visit);
        };
        visit(blk);
      }
    }
  }
  if (!fixedTeleport) throw new Error('failed to locate ob_83 skipper teleport block');

  // Fix initial customGui text & progress bar
  let fixedStage = false;
  let fixedBar = false;
  for (const el of raw.customGui) {
    if (el.id === 'ob-stage') {
      el.text = 'Session 1 / 9';
      fixedStage = true;
    }
    if (el.id === 'ob-bar') {
      el.barValue = 0;
      fixedBar = true;
    }
  }
  if (!fixedStage || !fixedBar) throw new Error('failed to locate ob-stage or ob-bar in customGui');

  // Update cameras to showcase Start Lobby + Corridor entrance, mid-corridor, and Golden Trophy Finish Hall
  raw.thumbCamera = { eye: [11, 10, -22], target: [0, 4, 24] };
  raw.cameraPoses = [
    { eye: [10, 9, -22], target: [0, 4, 20] },
    { eye: [-9, 10, 165], target: [0, 3, 200] },
    { eye: [11, 11, 356], target: [0, 6, 378] },
  ];

  writeFileSync(obbyPath, `${JSON.stringify(raw)}\n`, 'utf8');
  console.log(`wrote ${obbyPath} with ${baseBricks.length} base bricks (packed rows: ${raw.packedBricks.rows.length})`);
}

main();
