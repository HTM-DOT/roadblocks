// Generates src/platform/obbyCorridorBank.ts: 36 rich themed Corridor of Hell sessions
// across 6 visual themes x 6 distinct obstacle archetypes.
// Every session is verified for shape bounds, 3D non-overlap, solo completability,
// all 1,260 ordered pairwise links, and all 256 deterministic rounds BEFORE writing.
//
// Run: npx tsx scripts/gen-obby-corridor-bank.ts

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CORRIDOR_HALF_WIDTH,
  CORRIDOR_SESSIONS_PER_ROUND,
  CORRIDOR_SESSION_LENGTH as L,
  KIND_BOUNCE,
  KIND_DECO,
  KIND_KILLBAR,
  KIND_LAVA,
  KIND_MOVING,
  KIND_SOLID,
  KIND_TRUSS,
  KIND_WALL,
  KIND_VANISHING,
  chainCompletable,
  mulberry32,
  pickDistinct,
  sessionShapeErrors,
  sessionsLinkable,
  type CorridorBox,
  type CorridorSession,
} from '../src/platform/obbyCorridorCore';

// Brick palette indices (matching src/engine/avatar.ts BRICK_PALETTE)
const C_YELLOW = 0;
const C_BLUE = 1;
const C_RED = 3;
const C_ORANGE = 4;
const C_VIOLET = 5;
const C_TEAL = 6;
const C_DARK_GREEN = 7;
const C_WHITE = 8;
const C_LIGHT_GREY = 9;
const C_DARK_GREY = 11;
const C_BLACK = 12;
const C_SAND = 17;
const C_DEEP_BLUE = 19;
const C_HOT_PINK = 20;
const C_LIME = 21;
const C_GOLD = 22;
const C_CRIMSON = 23;

// Materials (matching src/engine/physics.ts)
const MAT_STUDDED = 0;
const MAT_SMOOTH = 1;
const MAT_NEON = 2;
const MAT_TRUSS = 4;

// Shapes (matching src/engine/physics.ts)
const SHAPE_BOX = 0;
const SHAPE_WEDGE = 1;
const SHAPE_CYLINDER = 2;
const SHAPE_SPHERE = 3;
const SHAPE_CORNER_WEDGE = 4;

const r2 = (v: number) => Math.round(v * 100) / 100;

interface ThemeSpec {
  id: string;
  primary: number;
  secondary: number;
  accent: number;
  trim: number;
  wallColor: number;
  wallAlpha: number;
  pillarShape: number;
  archStyle: 'industrial' | 'cyber' | 'crystal' | 'citadel' | 'reactor' | 'gothic';
}

const THEMES: readonly ThemeSpec[] = [
  {
    id: 'magma-foundry',
    primary: C_DARK_GREY,
    secondary: C_CRIMSON,
    accent: C_ORANGE,
    trim: C_RED,
    wallColor: C_CRIMSON,
    wallAlpha: 0.22,
    pillarShape: SHAPE_BOX,
    archStyle: 'industrial',
  },
  {
    id: 'cyber-neon',
    primary: C_BLACK,
    secondary: C_DEEP_BLUE,
    accent: C_TEAL,
    trim: C_HOT_PINK,
    wallColor: C_DEEP_BLUE,
    wallAlpha: 0.22,
    pillarShape: SHAPE_BOX,
    archStyle: 'cyber',
  },
  {
    id: 'crystal-cavern',
    primary: C_VIOLET,
    secondary: C_WHITE,
    accent: C_TEAL,
    trim: C_HOT_PINK,
    wallColor: C_VIOLET,
    wallAlpha: 0.22,
    pillarShape: SHAPE_CORNER_WEDGE,
    archStyle: 'crystal',
  },
  {
    id: 'sky-citadel',
    primary: C_WHITE,
    secondary: C_SAND,
    accent: C_GOLD,
    trim: C_BLUE,
    wallColor: C_BLUE,
    wallAlpha: 0.22,
    pillarShape: SHAPE_CYLINDER,
    archStyle: 'citadel',
  },
  {
    id: 'toxic-reactor',
    primary: C_BLACK,
    secondary: C_DARK_GREEN,
    accent: C_LIME,
    trim: C_YELLOW,
    wallColor: C_DARK_GREEN,
    wallAlpha: 0.22,
    pillarShape: SHAPE_CYLINDER,
    archStyle: 'reactor',
  },
  {
    id: 'obsidian-gauntlet',
    primary: C_BLACK,
    secondary: C_LIGHT_GREY,
    accent: C_GOLD,
    trim: C_CRIMSON,
    wallColor: C_BLACK,
    wallAlpha: 0.26,
    pillarShape: SHAPE_BOX,
    archStyle: 'gothic',
  },
];

function solid(
  x: number,
  top: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  color: number,
  mat = MAT_STUDDED,
  shape = SHAPE_BOX,
  rotY = 0
): CorridorBox {
  const y = r2(top - sy / 2);
  if (rotY !== 0) return [r2(x), y, r2(z), r2(sx), r2(sy), r2(sz), KIND_SOLID, color, mat, shape, rotY];
  if (shape !== SHAPE_BOX) return [r2(x), y, r2(z), r2(sx), r2(sy), r2(sz), KIND_SOLID, color, mat, shape];
  if (mat !== MAT_STUDDED) return [r2(x), y, r2(z), r2(sx), r2(sy), r2(sz), KIND_SOLID, color, mat];
  return [r2(x), y, r2(z), r2(sx), r2(sy), r2(sz), KIND_SOLID, color];
}

function killbar(
  x: number,
  yCenter: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  color: number
): CorridorBox {
  return [r2(x), r2(yCenter), r2(z), r2(sx), r2(sy), r2(sz), KIND_KILLBAR, color, MAT_NEON];
}

function moving(
  x: number,
  top: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  color: number,
  axis: number,
  amp: number,
  freq: number,
  phase: number,
  mat = MAT_STUDDED
): CorridorBox {
  return [
    r2(x), r2(top - sy / 2), r2(z), r2(sx), r2(sy), r2(sz),
    KIND_MOVING, color, mat, SHAPE_BOX, 0, axis, r2(amp), r2(freq), r2(phase),
  ];
}

function vanishing(
  x: number,
  top: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  color: number
): CorridorBox {
  return [r2(x), r2(top - sy / 2), r2(z), r2(sx), r2(sy), r2(sz), KIND_VANISHING, color, MAT_NEON];
}

function bounce(
  x: number,
  top: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  color: number
): CorridorBox {
  return [r2(x), r2(top - sy / 2), r2(z), r2(sx), r2(sy), r2(sz), KIND_BOUNCE, color, MAT_NEON];
}

function truss(
  x: number,
  bottom: number,
  z: number,
  sx: number,
  height: number,
  sz: number,
  color: number
): CorridorBox {
  return [r2(x), r2(bottom + height / 2), r2(z), r2(sx), r2(height), r2(sz), KIND_TRUSS, color, MAT_TRUSS];
}

function deco(
  x: number,
  yCenter: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  color: number,
  mat = MAT_SMOOTH,
  shape = SHAPE_BOX,
  rotY = 0
): CorridorBox {
  if (rotY !== 0) return [r2(x), r2(yCenter), r2(z), r2(sx), r2(sy), r2(sz), KIND_DECO, color, mat, shape, rotY];
  if (shape !== SHAPE_BOX) return [r2(x), r2(yCenter), r2(z), r2(sx), r2(sy), r2(sz), KIND_DECO, color, mat, shape];
  return [r2(x), r2(yCenter), r2(z), r2(sx), r2(sy), r2(sz), KIND_DECO, color, mat];
}

/** Shared architectural shell: entry pad, lava floor, translucent containment walls, checkpoint arch, and corridor ribs. */
function makeEnvelope(t: ThemeSpec): CorridorBox[] {
  const b: CorridorBox[] = [];
  // 0: Entry pad (cp_i at runtime)
  b.push([0, -0.75, 0, 4, 1.5, 4, KIND_SOLID, C_LIME]);
  // 1: Lava floor
  b.push([0, -5, L / 2, CORRIDOR_HALF_WIDTH * 2, 2, L, KIND_LAVA, C_RED]);

  // 2-3: Enclosed corridor side containment walls (|x| = 12.5 >= 12, translucent glass)
  b.push([-12.5, 11, L / 2, 1, 30, L, KIND_WALL, t.wallColor, MAT_SMOOTH, SHAPE_BOX, 0, 0, 0, 0, 0, t.wallAlpha]);
  b.push([12.5, 11, L / 2, 1, 30, L, KIND_WALL, t.wallColor, MAT_SMOOTH, SHAPE_BOX, 0, 0, 0, 0, 0, t.wallAlpha]);

  // 4-7: Glowing checkpoint entrance arch at z = 1.2 (headroom = 8.8 studs >= 8)
  b.push(deco(-3.2, 4.4, 1.2, 0.9, 8.8, 0.9, t.primary, MAT_SMOOTH, t.pillarShape === SHAPE_CYLINDER ? SHAPE_CYLINDER : SHAPE_BOX));
  b.push(deco(3.2, 4.4, 1.2, 0.9, 8.8, 0.9, t.primary, MAT_SMOOTH, t.pillarShape === SHAPE_CYLINDER ? SHAPE_CYLINDER : SHAPE_BOX));
  b.push(deco(0, 9.2, 1.2, 7.6, 0.8, 0.9, t.secondary, MAT_SMOOTH));
  b.push(deco(0, 9.75, 1.2, 5.4, 0.35, 0.5, t.accent, MAT_NEON));

  // 8-13: Side framing pilasters along walls at z = 10, 20, 30
  for (const pz of [10, 20, 30]) {
    if (t.archStyle === 'crystal') {
      b.push(deco(-11.4, 3.5, pz, 1.4, 15, 1.4, t.primary, MAT_SMOOTH, SHAPE_CORNER_WEDGE, 0));
      b.push(deco(11.4, 3.5, pz, 1.4, 15, 1.4, t.primary, MAT_SMOOTH, SHAPE_CORNER_WEDGE, 2));
    } else if (t.archStyle === 'citadel' || t.archStyle === 'reactor') {
      b.push(deco(-11.6, 6, pz, 1.3, 20, 1.3, t.primary, MAT_SMOOTH, SHAPE_CYLINDER));
      b.push(deco(11.6, 6, pz, 1.3, 20, 1.3, t.primary, MAT_SMOOTH, SHAPE_CYLINDER));
    } else {
      b.push(deco(-11.7, 6, pz, 1.1, 20, 1.2, t.primary, MAT_SMOOTH));
      b.push(deco(11.7, 6, pz, 1.1, 20, 1.2, t.primary, MAT_SMOOTH));
    }
  }

  // 14-15: Checkpoint arch beacon finials
  b.push(deco(-3.2, 9.75, 1.2, 0.9, 0.9, 0.9, t.trim, MAT_NEON, SHAPE_SPHERE));
  b.push(deco(3.2, 9.75, 1.2, 0.9, 0.9, 0.9, t.trim, MAT_NEON, SHAPE_SPHERE));

  // 16-21: Lower baseboards, mid neon rails, and upper neon rails along corridor walls
  b.push(deco(-11.8, -3.2, L / 2, 0.6, 1.2, 39, t.primary, MAT_SMOOTH));
  b.push(deco(11.8, -3.2, L / 2, 0.6, 1.2, 39, t.primary, MAT_SMOOTH));
  b.push(deco(-11.8, 1.5, L / 2, 0.35, 0.4, 38, t.accent, MAT_NEON));
  b.push(deco(11.8, 1.5, L / 2, 0.35, 0.4, 38, t.accent, MAT_NEON));
  b.push(deco(-11.8, 11.5, L / 2, 0.35, 0.4, 38, t.trim, MAT_NEON));
  b.push(deco(11.8, 11.5, L / 2, 0.35, 0.4, 38, t.trim, MAT_NEON));

  // 16-21: Two high overhead themed corridor arches at z = 14 and z = 28 (bottom >= 16.0 => >= 7 studs headroom)
  for (const az of [14, 28]) {
    b.push(deco(0, 16.6, az, 24.4, 1.0, 1.2, t.primary, MAT_SMOOTH));
    b.push(deco(0, 15.95, az, 18.0, 0.35, 0.5, t.trim, MAT_NEON));
    if (t.archStyle === 'gothic' || t.archStyle === 'industrial') {
      b.push(deco(-9.8, 15.0, az, 2.6, 2.2, 1.0, t.secondary, MAT_SMOOTH, SHAPE_WEDGE, 1));
      b.push(deco(9.8, 15.0, az, 2.6, 2.2, 1.0, t.secondary, MAT_SMOOTH, SHAPE_WEDGE, 3));
    } else if (t.archStyle === 'crystal') {
      b.push(deco(-8.5, 15.2, az, 1.6, 1.6, 1.6, t.accent, MAT_NEON, SHAPE_CORNER_WEDGE, 0));
      b.push(deco(8.5, 15.2, az, 1.6, 1.6, 1.6, t.trim, MAT_NEON, SHAPE_CORNER_WEDGE, 2));
    } else {
      b.push(deco(-9.5, 15.6, az, 1.4, 1.4, 1.4, t.accent, MAT_NEON, SHAPE_SPHERE));
      b.push(deco(9.5, 15.6, az, 1.4, 1.4, 1.4, t.accent, MAT_NEON, SHAPE_SPHERE));
    }
  }

  return b;
}

/** Standard exit connector pad at z = 34 (2.25 studs from virtual exit pad at z = 40). */
function addExitConnector(b: CorridorBox[], color: number, mat = MAT_STUDDED, x = 0, top = 0): void {
  b.push(solid(x, top, 34, 3.6, 1.5, 3.6, color, mat));
}

interface BuiltSession {
  label: string;
  boxes: CorridorSession;
}

function buildAll36Sessions(): BuiltSession[] {
  const out: BuiltSession[] = [];

  // =========================================================================
  // THEME 0: MAGMA FOUNDRY (6 archetypes)
  // =========================================================================
  {
    const t = THEMES[0];

    // 0: foundry-hurdles — Forged catwalk beams with elevated neon laser hurdles + lava pipes
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 10, 4.4, 1.5, 10, C_DARK_GREY, MAT_STUDDED));
      b.push(killbar(0, 0.85, 8, 4.6, 0.5, 0.55, C_ORANGE));
      b.push(killbar(0, 0.85, 12.5, 4.6, 0.5, 0.55, C_RED));
      b.push(solid(0, 0.6, 23, 4.4, 1.5, 10, C_DARK_GREY, MAT_STUDDED));
      b.push(killbar(0, 1.45, 20.5, 4.6, 0.5, 0.55, C_ORANGE));
      b.push(killbar(0, 1.45, 25.5, 4.6, 0.5, 0.55, C_RED));
      addExitConnector(b, C_CRIMSON);
      // Magma conduit pipes
      for (const pz of [8, 18, 28]) {
        b.push(deco(-9.2, -1.5, pz, 1.6, 6, 1.6, C_DARK_GREY, MAT_SMOOTH, SHAPE_CYLINDER));
        b.push(deco(-9.2, 1.8, pz, 1.8, 0.5, 1.8, C_ORANGE, MAT_NEON, SHAPE_CYLINDER));
        b.push(deco(9.2, -1.5, pz, 1.6, 6, 1.6, C_DARK_GREY, MAT_SMOOTH, SHAPE_CYLINDER));
        b.push(deco(9.2, 1.8, pz, 1.8, 0.5, 1.8, C_ORANGE, MAT_NEON, SHAPE_CYLINDER));
      }
      out.push({ label: 'magma-foundry/hurdles', boxes: b });
    }

    // 1: foundry-split-beams — Twin narrow steel beams with staggered cross-lasers
    {
      const b = makeEnvelope(t);
      b.push(solid(-3.2, 0, 10, 2.2, 1.5, 11, C_DARK_GREY));
      b.push(solid(3.2, 0, 10, 2.2, 1.5, 11, C_CRIMSON));
      b.push(killbar(-3.2, 0.9, 10, 2.4, 0.6, 0.6, C_ORANGE));
      b.push(killbar(3.2, 0.9, 7.5, 2.4, 0.6, 0.6, C_RED));
      b.push(killbar(3.2, 0.9, 13, 2.4, 0.6, 0.6, C_RED));
      b.push(solid(0, 0.4, 19.5, 4.2, 1.5, 3.6, C_DARK_GREY));
      b.push(solid(-3.2, 0.4, 27, 2.2, 1.5, 8, C_CRIMSON));
      b.push(solid(3.2, 0.4, 27, 2.2, 1.5, 8, C_DARK_GREY));
      b.push(killbar(-3.2, 1.3, 27, 2.4, 0.6, 0.6, C_ORANGE));
      b.push(killbar(3.2, 1.3, 25, 2.4, 0.6, 0.6, C_RED));
      addExitConnector(b, C_DARK_GREY);
      // Forge glowing grates below
      b.push(deco(-7.5, -2.5, 15, 2.4, 0.6, 14, C_ORANGE, MAT_NEON));
      b.push(deco(7.5, -2.5, 24, 2.4, 0.6, 14, C_ORANGE, MAT_NEON));
      out.push({ label: 'magma-foundry/split-beams', boxes: b });
    }

    // 2: foundry-anvil-steps — Ascending & descending stepped slag anvils with laser guardrails
    {
      const b = makeEnvelope(t);
      const steps: Array<[number, number, number, number]> = [
        [0, 1.2, 7.5, 4.2],
        [-3.0, 2.8, 13.0, 3.8],
        [0, 4.4, 18.5, 4.4],
        [3.0, 3.2, 24.0, 3.8],
        [0, 1.6, 29.0, 3.6],
      ];
      steps.forEach(([sx, top, sz, w], idx) => {
        b.push(solid(sx, top, sz, w, 1.6, 3.4, idx % 2 === 0 ? C_DARK_GREY : C_CRIMSON));
        if (idx === 2) {
          b.push(killbar(sx, top + 0.85, sz, w + 0.2, 0.5, 0.5, C_ORANGE));
        }
        b.push(deco(sx, top - 3.6, sz, 1.2, 5.6, 1.2, C_DARK_GREY, MAT_SMOOTH, SHAPE_CYLINDER));
      });
      addExitConnector(b, C_CRIMSON);
      out.push({ label: 'magma-foundry/anvil-steps', boxes: b });
    }

    // 3: foundry-smelter-zigzag — Zigzag foundry grates with elevated laser dividers
    {
      const b = makeEnvelope(t);
      const pts: Array<[number, number, number]> = [
        [-4.2, 0.3, 7.0],
        [4.2, 0.8, 12.2],
        [-4.2, 1.3, 17.4],
        [4.2, 0.8, 22.6],
        [-3.2, 0.3, 28.0],
      ];
      pts.forEach(([x, top, z], i) => {
        b.push(solid(x, top, z, 3.6, 1.5, 3.4, i % 2 === 0 ? C_DARK_GREY : C_CRIMSON));
        b.push(deco(x, top - 2.6, z, 1.0, 3.6, 1.0, C_ORANGE, MAT_NEON));
      });
      b.push(killbar(0, 1.5, 9.6, 1.2, 0.6, 2.2, C_RED));
      b.push(killbar(0, 2.0, 14.8, 1.2, 0.6, 2.2, C_ORANGE));
      b.push(killbar(0, 1.8, 20.0, 1.2, 0.6, 2.2, C_RED));
      b.push(killbar(0, 1.3, 25.3, 1.2, 0.6, 2.2, C_ORANGE));
      addExitConnector(b, C_DARK_GREY);
      out.push({ label: 'magma-foundry/smelter-zigzag', boxes: b });
    }

    // 4: foundry-piston-bridge — Solid forge decks + lateral moving steel shuttles
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 7.2, 4.2, 1.5, 3.4, C_DARK_GREY));
      b.push(moving(0, 0.4, 13.0, 3.8, 1.5, 3.4, C_CRIMSON, 1, 4.2, 1.4, 0));
      b.push(solid(0, 0.8, 19.0, 4.4, 1.5, 3.6, C_DARK_GREY));
      b.push(killbar(0, 1.65, 19.0, 4.6, 0.5, 0.5, C_ORANGE));
      b.push(moving(0, 0.4, 25.0, 3.8, 1.5, 3.4, C_CRIMSON, 1, 4.2, 1.4, Math.PI));
      b.push(solid(0, 0, 29.8, 3.6, 1.5, 2.6, C_DARK_GREY));
      addExitConnector(b, C_CRIMSON);
      // Piston guide rails
      for (const rz of [13.0, 25.0]) {
        b.push(deco(0, -0.7, rz, 14.0, 0.4, 0.6, C_ORANGE, MAT_NEON));
        b.push(deco(-7.5, -0.4, rz, 1.2, 1.6, 1.4, C_DARK_GREY, MAT_SMOOTH));
        b.push(deco(7.5, -0.4, rz, 1.2, 1.6, 1.4, C_DARK_GREY, MAT_SMOOTH));
      }
      out.push({ label: 'magma-foundry/piston-bridge', boxes: b });
    }

    // 5: foundry-furnace-gauntlet — Narrow central furnace beam with double hurdles + side refuges
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 17.5, 2.2, 1.5, 25, C_DARK_GREY));
      b.push(killbar(0, 0.85, 8.5, 2.6, 0.5, 0.55, C_ORANGE));
      b.push(killbar(0, 0.85, 14.5, 2.6, 0.5, 0.55, C_RED));
      b.push(killbar(0, 0.85, 20.5, 2.6, 0.5, 0.55, C_ORANGE));
      b.push(killbar(0, 0.85, 26.5, 2.6, 0.5, 0.55, C_RED));
      b.push(solid(-4.6, 0.5, 11.5, 2.8, 1.5, 3.2, C_CRIMSON));
      b.push(solid(4.6, 0.5, 23.5, 2.8, 1.5, 3.2, C_CRIMSON));
      addExitConnector(b, C_DARK_GREY);
      // Furnace core glow columns
      for (const fz of [11.5, 23.5]) {
        b.push(deco(-9.5, 2.0, fz, 2.0, 10, 2.0, C_CRIMSON, MAT_SMOOTH, SHAPE_CYLINDER));
        b.push(deco(9.5, 2.0, fz, 2.0, 10, 2.0, C_CRIMSON, MAT_SMOOTH, SHAPE_CYLINDER));
      }
      out.push({ label: 'magma-foundry/furnace-gauntlet', boxes: b });
    }
  }

  // =========================================================================
  // THEME 1: CYBER NEON (6 archetypes)
  // =========================================================================
  {
    const t = THEMES[1];

    // 6: cyber-sync-bridges — Synced lateral moving neon bridges with glowing tunnel ribs
    {
      const b = makeEnvelope(t);
      const zs = [7.5, 13.5, 19.5, 25.5];
      zs.forEach((z, idx) => {
        const col = idx % 2 === 0 ? C_TEAL : C_HOT_PINK;
        b.push(moving(0, 0.2 * idx, z, 4.0, 1.4, 3.2, col, 1, 4.0, 1.5, idx * Math.PI * 0.75, MAT_NEON));
        b.push(deco(0, -1.0, z, 15.0, 0.3, 0.4, C_DEEP_BLUE, MAT_NEON));
      });
      addExitConnector(b, C_BLACK, MAT_SMOOTH);
      // Extra neon tunnel rings
      for (const rz of [10.5, 22.5]) {
        b.push(deco(-9.6, 6, rz, 0.6, 12, 0.6, C_TEAL, MAT_NEON));
        b.push(deco(9.6, 6, rz, 0.6, 12, 0.6, C_HOT_PINK, MAT_NEON));
      }
      out.push({ label: 'cyber-neon/sync-bridges', boxes: b });
    }

    // 7: cyber-laser-tunnel — Sleek black cyber decks with pink/teal laser gates
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 11.5, 4.8, 1.4, 13, C_BLACK, MAT_SMOOTH));
      b.push(killbar(0, 0.8, 7.5, 5.0, 0.45, 0.45, C_HOT_PINK));
      b.push(killbar(0, 0.8, 11.5, 5.0, 0.45, 0.45, C_HOT_PINK));
      b.push(killbar(0, 0.8, 15.5, 5.0, 0.45, 0.45, C_HOT_PINK));
      b.push(solid(0, 0.5, 25.0, 4.8, 1.4, 10, C_DEEP_BLUE, MAT_SMOOTH));
      b.push(killbar(0, 1.3, 22.5, 5.0, 0.45, 0.45, C_HOT_PINK));
      b.push(killbar(0, 1.3, 27.5, 5.0, 0.45, 0.45, C_HOT_PINK));
      addExitConnector(b, C_BLACK, MAT_SMOOTH);
      for (const tz of [8, 16, 24]) {
        b.push(deco(-5.5, 3.2, tz, 0.5, 6.4, 0.5, C_TEAL, MAT_NEON));
        b.push(deco(5.5, 3.2, tz, 0.5, 6.4, 0.5, C_TEAL, MAT_NEON));
        b.push(deco(0, 6.6, tz, 11.5, 0.5, 0.5, C_HOT_PINK, MAT_NEON));
      }
      out.push({ label: 'cyber-neon/laser-tunnel', boxes: b });
    }

    // 8: cyber-elevators — Vertically oscillating cyber lifts between tiered neon balconies
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 7.0, 4.0, 1.4, 3.2, C_BLACK, MAT_SMOOTH));
      b.push(moving(-2.6, 2.2, 12.8, 3.6, 1.4, 3.4, C_TEAL, 2, 1.6, 1.4, 0, MAT_NEON));
      b.push(solid(0, 4.2, 18.8, 4.8, 1.4, 4.0, C_DEEP_BLUE, MAT_SMOOTH));
      b.push(killbar(0, 5.0, 18.8, 5.0, 0.45, 0.45, C_HOT_PINK));
      b.push(moving(2.6, 2.2, 24.8, 3.6, 1.4, 3.4, C_HOT_PINK, 2, 1.6, 1.4, Math.PI, MAT_NEON));
      b.push(solid(0, 0.4, 29.5, 3.6, 1.4, 2.8, C_BLACK, MAT_SMOOTH));
      addExitConnector(b, C_DEEP_BLUE, MAT_SMOOTH);
      // Elevator vertical guide columns
      b.push(deco(-5.2, 3.0, 12.8, 0.5, 10, 0.5, C_TEAL, MAT_NEON));
      b.push(deco(5.2, 3.0, 24.8, 0.5, 10, 0.5, C_HOT_PINK, MAT_NEON));
      out.push({ label: 'cyber-neon/elevators', boxes: b });
    }

    // 9: cyber-pulse-run — Longitudinal Z-axis moving sliders alternating with static neon islands
    {
      const b = makeEnvelope(t);
      b.push(moving(-2.2, 0.2, 9.0, 3.6, 1.4, 3.4, C_TEAL, 3, 2.0, 1.6, 0, MAT_NEON));
      b.push(solid(2.2, 0.6, 15.2, 3.8, 1.4, 3.4, C_BLACK, MAT_SMOOTH));
      b.push(moving(-2.2, 1.0, 21.4, 3.6, 1.4, 3.4, C_HOT_PINK, 3, 2.0, 1.6, Math.PI, MAT_NEON));
      b.push(solid(2.2, 0.5, 27.6, 3.8, 1.4, 3.4, C_DEEP_BLUE, MAT_SMOOTH));
      addExitConnector(b, C_BLACK, MAT_SMOOTH);
      // Neon lane rails
      b.push(deco(-2.2, -0.9, 15.2, 0.4, 0.3, 18, C_TEAL, MAT_NEON));
      b.push(deco(2.2, -0.9, 21.4, 0.4, 0.3, 18, C_HOT_PINK, MAT_NEON));
      out.push({ label: 'cyber-neon/pulse-run', boxes: b });
    }

    // 10: cyber-split-track — Dual-lane neon grid with vanishing center shortcut + moving side ferries
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 6.8, 4.4, 1.4, 3.2, C_BLACK, MAT_SMOOTH));
      // Center vanishing express lane
      b.push(vanishing(0, 0.4, 12.6, 3.0, 1.2, 3.0, C_TEAL));
      b.push(vanishing(0, 0.4, 18.4, 3.0, 1.2, 3.0, C_HOT_PINK));
      b.push(vanishing(0, 0.4, 24.2, 3.0, 1.2, 3.0, C_TEAL));
      // Side moving ferries
      b.push(moving(-5.8, 0.4, 15.5, 3.2, 1.4, 4.0, C_DEEP_BLUE, 3, 3.2, 1.3, 0, MAT_SMOOTH));
      b.push(moving(5.8, 0.4, 21.5, 3.2, 1.4, 4.0, C_DEEP_BLUE, 3, 3.2, 1.3, Math.PI, MAT_SMOOTH));
      b.push(solid(0, 0, 29.4, 4.4, 1.4, 3.0, C_BLACK, MAT_SMOOTH));
      addExitConnector(b, C_DEEP_BLUE, MAT_SMOOTH);
      out.push({ label: 'cyber-neon/split-track', boxes: b });
    }

    // 11: cyber-matrix-hops — Staggered neon floating pads with elevated laser hurdles and glowing rings
    {
      const b = makeEnvelope(t);
      const pads: Array<[number, number, number, number]> = [
        [-3.5, 0.5, 7.2, C_BLACK],
        [3.5, 1.2, 12.0, C_DEEP_BLUE],
        [0, 1.8, 17.5, C_BLACK],
        [-3.8, 1.2, 23.0, C_DEEP_BLUE],
        [3.5, 0.6, 28.4, C_BLACK],
      ];
      pads.forEach(([x, top, z, col]) => {
        b.push(solid(x, top, z, 3.6, 1.4, 3.4, col, MAT_SMOOTH));
        b.push(deco(x, top - 0.85, z, 3.9, 0.25, 3.7, C_TEAL, MAT_NEON));
      });
      b.push(killbar(0, 2.65, 17.5, 3.8, 0.45, 0.45, C_HOT_PINK));
      addExitConnector(b, C_BLACK, MAT_SMOOTH);
      out.push({ label: 'cyber-neon/matrix-hops', boxes: b });
    }
  }

  // =========================================================================
  // THEME 2: CRYSTAL CAVERN (6 archetypes)
  // =========================================================================
  {
    const t = THEMES[2];

    // 12: crystal-checker-grid — 2x5 staggered vanishing crystal grid with solid rest ledges
    {
      const b = makeEnvelope(t);
      const rows = [7.5, 12.5, 17.5, 22.5, 27.5];
      rows.forEach((z, idx) => {
        b.push(vanishing(-2.6, 0.2, z, 3.0, 1.2, 3.0, idx % 2 === 0 ? C_TEAL : C_HOT_PINK));
        b.push(vanishing(2.6, 0.2, z, 3.0, 1.2, 3.0, idx % 2 === 0 ? C_HOT_PINK : C_TEAL));
      });
      b.push(solid(0, 0.4, 17.5, 1.8, 1.4, 2.0, C_VIOLET, MAT_SMOOTH));
      addExitConnector(b, C_VIOLET, MAT_SMOOTH);
      // Faceted crystal spires
      for (const cz of [9, 20, 31]) {
        b.push(deco(-9.5, 0.5, cz, 2.4, 7, 2.4, C_TEAL, MAT_NEON, SHAPE_CORNER_WEDGE, 0));
        b.push(deco(9.5, 0.5, cz, 2.4, 7, 2.4, C_HOT_PINK, MAT_NEON, SHAPE_CORNER_WEDGE, 2));
      }
      out.push({ label: 'crystal-cavern/checker-grid', boxes: b });
    }

    // 13: crystal-shard-islands — Staggered crystalline islands mixing solid & vanishing stones
    {
      const b = makeEnvelope(t);
      b.push(solid(-3.0, 0.4, 7.2, 3.6, 1.5, 3.4, C_VIOLET, MAT_SMOOTH));
      b.push(vanishing(2.6, 1.0, 12.6, 3.4, 1.2, 3.2, C_TEAL));
      b.push(solid(-2.8, 1.6, 18.0, 3.6, 1.5, 3.4, C_WHITE, MAT_SMOOTH));
      b.push(vanishing(2.8, 1.0, 23.4, 3.4, 1.2, 3.2, C_HOT_PINK));
      b.push(solid(-2.4, 0.4, 28.8, 3.6, 1.5, 3.4, C_VIOLET, MAT_SMOOTH));
      addExitConnector(b, C_WHITE, MAT_SMOOTH);
      for (const cz of [7.2, 18.0, 28.8]) {
        b.push(deco(-8.6, 1.0, cz, 2.2, 8.5, 2.2, C_VIOLET, MAT_SMOOTH, SHAPE_CORNER_WEDGE, 1));
        b.push(deco(8.6, 1.0, cz, 2.2, 8.5, 2.2, C_TEAL, MAT_NEON, SHAPE_CORNER_WEDGE, 3));
      }
      out.push({ label: 'crystal-cavern/shard-islands', boxes: b });
    }

    // 14: crystal-prism-sprint — Fast linear chain of vanishing crystal pads
    {
      const b = makeEnvelope(t);
      const zs = [7.2, 12.4, 17.6, 22.8, 28.0];
      zs.forEach((z, i) => {
        const x = i % 2 === 0 ? -1.4 : 1.4;
        b.push(vanishing(x, 0.2 * (i <= 2 ? i : 4 - i), z, 3.4, 1.2, 3.2, i % 2 === 0 ? C_TEAL : C_HOT_PINK));
      });
      addExitConnector(b, C_VIOLET, MAT_SMOOTH);
      for (const gz of [10, 18, 26]) {
        b.push(deco(-8.5, 2.5, gz, 2.0, 2.0, 2.0, C_HOT_PINK, MAT_NEON, SHAPE_SPHERE));
        b.push(deco(8.5, 2.5, gz, 2.0, 2.0, 2.0, C_TEAL, MAT_NEON, SHAPE_SPHERE));
      }
      out.push({ label: 'crystal-cavern/prism-sprint', boxes: b });
    }

    // 15: crystal-twin-path — Forked left/right vanishing paths meeting at a central prism dais
    {
      const b = makeEnvelope(t);
      b.push(vanishing(-4.0, 0.4, 8.0, 3.2, 1.2, 3.4, C_TEAL));
      b.push(vanishing(4.0, 0.4, 8.0, 3.2, 1.2, 3.4, C_HOT_PINK));
      b.push(vanishing(-4.0, 0.8, 13.4, 3.2, 1.2, 3.4, C_HOT_PINK));
      b.push(vanishing(4.0, 0.8, 13.4, 3.2, 1.2, 3.4, C_TEAL));
      b.push(solid(0, 1.2, 19.0, 5.2, 1.6, 4.2, C_WHITE, MAT_SMOOTH));
      b.push(vanishing(-3.8, 0.6, 24.8, 3.2, 1.2, 3.4, C_TEAL));
      b.push(vanishing(3.8, 0.6, 24.8, 3.2, 1.2, 3.4, C_HOT_PINK));
      b.push(solid(0, 0.2, 29.8, 4.0, 1.4, 2.8, C_VIOLET, MAT_SMOOTH));
      addExitConnector(b, C_VIOLET, MAT_SMOOTH);
      out.push({ label: 'crystal-cavern/twin-path', boxes: b });
    }

    // 16: crystal-cascade — Ascending then descending crystal ledges with glowing geodes
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 1.4, 7.2, 3.8, 1.4, 3.2, C_VIOLET, MAT_SMOOTH));
      b.push(vanishing(-2.8, 3.0, 12.6, 3.4, 1.2, 3.2, C_TEAL));
      b.push(solid(0, 4.6, 18.0, 4.2, 1.5, 3.6, C_WHITE, MAT_SMOOTH));
      b.push(vanishing(2.8, 3.0, 23.4, 3.4, 1.2, 3.2, C_HOT_PINK));
      b.push(solid(0, 1.4, 28.8, 3.8, 1.4, 3.2, C_VIOLET, MAT_SMOOTH));
      addExitConnector(b, C_WHITE, MAT_SMOOTH);
      for (const cz of [12.6, 23.4]) {
        b.push(deco(-9.2, 3.0, cz, 2.6, 9, 2.6, C_VIOLET, MAT_SMOOTH, SHAPE_CORNER_WEDGE, 0));
        b.push(deco(9.2, 3.0, cz, 2.6, 9, 2.6, C_VIOLET, MAT_SMOOTH, SHAPE_CORNER_WEDGE, 2));
      }
      out.push({ label: 'crystal-cavern/cascade', boxes: b });
    }

    // 17: crystal-vault-leap — Bounce pad up to elevated vanishing crystal sky-bridge
    {
      const b = makeEnvelope(t);
      b.push(bounce(0, 0.2, 7.5, 4.0, 1.4, 4.0, C_HOT_PINK));
      b.push(solid(0, 7.5, 14.8, 4.6, 1.5, 4.0, C_WHITE, MAT_SMOOTH));
      b.push(vanishing(0, 7.5, 20.6, 3.6, 1.2, 3.6, C_TEAL));
      b.push(solid(0, 4.0, 26.8, 4.4, 1.5, 3.8, C_VIOLET, MAT_SMOOTH));
      addExitConnector(b, C_VIOLET, MAT_SMOOTH);
      b.push(deco(-7.5, 4.0, 14.8, 2.0, 12, 2.0, C_TEAL, MAT_NEON, SHAPE_CORNER_WEDGE, 0));
      b.push(deco(7.5, 4.0, 14.8, 2.0, 12, 2.0, C_HOT_PINK, MAT_NEON, SHAPE_CORNER_WEDGE, 2));
      out.push({ label: 'crystal-cavern/vault-leap', boxes: b });
    }
  }

  // =========================================================================
  // THEME 3: SKY CITADEL (6 archetypes)
  // =========================================================================
  {
    const t = THEMES[3];

    // 18: citadel-bounce-ascent — Twin bounce pads launching onto elevated marble sky deck
    {
      const b = makeEnvelope(t);
      b.push(bounce(0, 0.2, 7.5, 4.2, 1.4, 4.2, C_GOLD));
      b.push(solid(0, 8.0, 15.5, 5.4, 1.6, 5.2, C_WHITE, MAT_SMOOTH));
      b.push(solid(-3.2, 5.0, 22.8, 3.8, 1.5, 3.6, C_SAND, MAT_SMOOTH));
      b.push(solid(2.8, 2.2, 28.6, 3.8, 1.5, 3.6, C_WHITE, MAT_SMOOTH));
      addExitConnector(b, C_GOLD, MAT_SMOOTH);
      // Marble colonnade supporting sky deck
      for (const sx of [-2.2, 2.2]) {
        b.push(deco(sx, 2.2, 15.5, 1.2, 10, 1.2, C_WHITE, MAT_SMOOTH, SHAPE_CYLINDER));
        b.push(deco(sx, 7.0, 15.5, 1.6, 0.6, 1.6, C_GOLD, MAT_NEON, SHAPE_CYLINDER));
      }
      out.push({ label: 'sky-citadel/bounce-ascent', boxes: b });
    }

    // 19: citadel-truss-tower — Climbable truss tower to upper gold sky-bridge
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 7.5, 4.2, 1.5, 4.0, C_WHITE, MAT_SMOOTH));
      b.push(truss(0, 0, 10.6, 2.4, 8.0, 1.4, C_GOLD));
      b.push(solid(0, 8.0, 14.2, 5.0, 1.6, 4.6, C_WHITE, MAT_SMOOTH));
      b.push(solid(0, 8.0, 21.6, 3.4, 1.4, 5.4, C_GOLD, MAT_SMOOTH));
      b.push(solid(0, 3.8, 28.4, 4.4, 1.5, 4.0, C_SAND, MAT_SMOOTH));
      addExitConnector(b, C_WHITE, MAT_SMOOTH);
      // Tower core support deco
      b.push(deco(0, 2.5, 14.2, 3.6, 9.4, 3.4, C_SAND, MAT_SMOOTH));
      b.push(deco(-2.6, 8.9, 14.2, 0.9, 1.8, 0.9, C_GOLD, MAT_NEON, SHAPE_CYLINDER));
      b.push(deco(2.6, 8.9, 14.2, 0.9, 1.8, 0.9, C_GOLD, MAT_NEON, SHAPE_CYLINDER));
      out.push({ label: 'sky-citadel/truss-tower', boxes: b });
    }

    // 20: citadel-colonnade-hops — Circular marble cylinder column tops in sweeping S-curve
    {
      const b = makeEnvelope(t);
      const cols: Array<[number, number, number]> = [
        [-3.4, 0.6, 7.4],
        [-5.2, 1.6, 13.0],
        [0, 2.4, 18.6],
        [5.2, 1.6, 24.2],
        [3.0, 0.6, 29.4],
      ];
      cols.forEach(([x, top, z], i) => {
        b.push(solid(x, top, z, 3.6, 1.6, 3.6, i % 2 === 0 ? C_WHITE : C_SAND, MAT_SMOOTH, SHAPE_CYLINDER));
        b.push(deco(x, top - 3.6, z, 2.2, 5.6, 2.2, C_WHITE, MAT_SMOOTH, SHAPE_CYLINDER));
        b.push(deco(x, top - 0.95, z, 3.9, 0.35, 3.9, C_GOLD, MAT_NEON, SHAPE_CYLINDER));
      });
      addExitConnector(b, C_WHITE, MAT_SMOOTH);
      out.push({ label: 'sky-citadel/colonnade-hops', boxes: b });
    }

    // 21: citadel-twin-towers — Two truss climb towers linked by elevated skywalk
    {
      const b = makeEnvelope(t);
      b.push(solid(-3.2, 0, 7.2, 3.8, 1.5, 3.6, C_WHITE, MAT_SMOOTH));
      b.push(truss(-3.2, 0, 10.0, 2.2, 6.5, 1.4, C_GOLD));
      b.push(solid(-3.2, 6.5, 13.2, 4.2, 1.5, 4.0, C_WHITE, MAT_SMOOTH));
      b.push(solid(0, 6.5, 18.8, 3.2, 1.4, 3.6, C_GOLD, MAT_SMOOTH));
      b.push(solid(3.2, 6.5, 24.4, 4.2, 1.5, 4.0, C_WHITE, MAT_SMOOTH));
      b.push(solid(3.2, 2.6, 29.6, 3.8, 1.5, 3.2, C_SAND, MAT_SMOOTH));
      addExitConnector(b, C_WHITE, MAT_SMOOTH);
      b.push(deco(-3.2, 1.8, 13.2, 2.8, 8.0, 2.8, C_SAND, MAT_SMOOTH, SHAPE_CYLINDER));
      b.push(deco(3.2, 1.8, 24.4, 2.8, 8.0, 2.8, C_SAND, MAT_SMOOTH, SHAPE_CYLINDER));
      out.push({ label: 'sky-citadel/twin-towers', boxes: b });
    }

    // 22: citadel-sky-trampolines — Chain of 3 bounce pads vaulting across golden arches
    {
      const b = makeEnvelope(t);
      b.push(bounce(0, 0.2, 7.2, 4.0, 1.4, 4.0, C_GOLD));
      b.push(bounce(-3.2, 6.0, 14.5, 4.2, 1.4, 4.2, C_BLUE));
      b.push(solid(3.2, 9.0, 22.0, 4.8, 1.6, 4.4, C_WHITE, MAT_SMOOTH));
      b.push(solid(0, 4.0, 28.6, 4.4, 1.5, 3.8, C_SAND, MAT_SMOOTH));
      addExitConnector(b, C_GOLD, MAT_SMOOTH);
      b.push(deco(3.2, 3.2, 22.0, 2.0, 10.0, 2.0, C_WHITE, MAT_SMOOTH, SHAPE_CYLINDER));
      b.push(deco(-3.2, 1.2, 14.5, 2.0, 8.0, 2.0, C_WHITE, MAT_SMOOTH, SHAPE_CYLINDER));
      out.push({ label: 'sky-citadel/sky-trampolines', boxes: b });
    }

    // 23: citadel-sanctum-climb — Bounce launch onto high sanctum terrace + golden bridge
    {
      const b = makeEnvelope(t);
      b.push(bounce(-2.5, 0.2, 7.6, 4.0, 1.4, 4.0, C_GOLD));
      b.push(solid(0, 7.0, 15.0, 5.6, 1.6, 4.4, C_WHITE, MAT_SMOOTH));
      b.push(solid(0, 7.0, 22.4, 2.4, 1.4, 6.8, C_GOLD, MAT_SMOOTH));
      b.push(solid(0, 3.2, 29.0, 4.2, 1.5, 3.6, C_WHITE, MAT_SMOOTH));
      addExitConnector(b, C_SAND, MAT_SMOOTH);
      for (const sx of [-3.4, 3.4]) {
        b.push(deco(sx, 2.5, 15.0, 1.3, 9.5, 1.3, C_WHITE, MAT_SMOOTH, SHAPE_CYLINDER));
        b.push(deco(sx, 7.6, 15.0, 1.5, 1.5, 1.5, C_GOLD, MAT_NEON, SHAPE_SPHERE));
      }
      out.push({ label: 'sky-citadel/sanctum-climb', boxes: b });
    }
  }

  // =========================================================================
  // THEME 4: TOXIC REACTOR (6 archetypes)
  // =========================================================================
  {
    const t = THEMES[4];

    // 24: reactor-drums — Cylindrical reactor drums with glowing lime hazard rings
    {
      const b = makeEnvelope(t);
      const drums: Array<[number, number, number]> = [
        [-3.2, 0.4, 7.4],
        [3.2, 1.0, 12.8],
        [-2.8, 1.6, 18.2],
        [3.0, 1.0, 23.6],
        [-2.4, 0.4, 29.0],
      ];
      drums.forEach(([x, top, z], i) => {
        b.push(solid(x, top, z, 3.8, 1.8, 3.8, i % 2 === 0 ? C_DARK_GREEN : C_BLACK, MAT_SMOOTH, SHAPE_CYLINDER));
        b.push(deco(x, top - 2.8, z, 3.4, 3.8, 3.4, C_BLACK, MAT_SMOOTH, SHAPE_CYLINDER));
        b.push(deco(x, top - 1.0, z, 4.1, 0.35, 4.1, C_LIME, MAT_NEON, SHAPE_CYLINDER));
      });
      addExitConnector(b, C_DARK_GREEN, MAT_SMOOTH);
      out.push({ label: 'toxic-reactor/drums', boxes: b });
    }

    // 25: reactor-catwalk-lasers — Industrial dark steel catwalks crossed by toxic lime laser barriers
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 10.5, 4.2, 1.4, 11, C_BLACK, MAT_STUDDED));
      b.push(killbar(0, 0.85, 8.0, 4.4, 0.5, 0.5, C_LIME));
      b.push(killbar(0, 0.85, 13.0, 4.4, 0.5, 0.5, C_LIME));
      b.push(solid(0, 0.5, 24.0, 4.2, 1.4, 11, C_DARK_GREEN, MAT_STUDDED));
      b.push(killbar(0, 1.35, 21.5, 4.4, 0.5, 0.5, C_LIME));
      b.push(killbar(0, 1.35, 26.5, 4.4, 0.5, 0.5, C_LIME));
      addExitConnector(b, C_BLACK, MAT_STUDDED);
      for (const rz of [8.0, 13.0, 21.5, 26.5]) {
        b.push(deco(-2.6, 1.0, rz, 0.6, 2.2, 0.6, C_YELLOW, MAT_SMOOTH));
        b.push(deco(2.6, 1.0, rz, 0.6, 2.2, 0.6, C_YELLOW, MAT_SMOOTH));
      }
      out.push({ label: 'toxic-reactor/catwalk-lasers', boxes: b });
    }

    // 26: reactor-coolant-shuttles — Moving coolant rafts between cylindrical containment pads
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 7.2, 4.0, 1.6, 4.0, C_BLACK, MAT_SMOOTH, SHAPE_CYLINDER));
      b.push(moving(0, 0.4, 13.2, 3.8, 1.4, 3.4, C_LIME, 1, 4.2, 1.5, 0, MAT_NEON));
      b.push(solid(0, 0.8, 19.2, 4.2, 1.6, 4.2, C_DARK_GREEN, MAT_SMOOTH, SHAPE_CYLINDER));
      b.push(moving(0, 0.4, 25.2, 3.8, 1.4, 3.4, C_YELLOW, 1, 4.2, 1.5, Math.PI, MAT_NEON));
      b.push(solid(0, 0, 29.8, 3.4, 1.4, 2.4, C_BLACK, MAT_SMOOTH));
      addExitConnector(b, C_DARK_GREEN, MAT_SMOOTH);
      b.push(deco(0, -0.9, 13.2, 14, 0.35, 0.5, C_LIME, MAT_NEON));
      b.push(deco(0, -0.9, 25.2, 14, 0.35, 0.5, C_YELLOW, MAT_NEON));
      out.push({ label: 'toxic-reactor/coolant-shuttles', boxes: b });
    }

    // 27: reactor-decay-cells — Vanishing unstable isotope cells alternating with heavy lead drums
    {
      const b = makeEnvelope(t);
      b.push(vanishing(0, 0.3, 7.4, 3.4, 1.2, 3.2, C_LIME));
      b.push(solid(-3.0, 0.6, 12.8, 3.8, 1.6, 3.8, C_BLACK, MAT_SMOOTH, SHAPE_CYLINDER));
      b.push(vanishing(0, 0.9, 18.2, 3.4, 1.2, 3.2, C_LIME));
      b.push(solid(3.0, 0.6, 23.6, 3.8, 1.6, 3.8, C_DARK_GREEN, MAT_SMOOTH, SHAPE_CYLINDER));
      b.push(vanishing(0, 0.3, 29.0, 3.4, 1.2, 3.2, C_LIME));
      addExitConnector(b, C_BLACK, MAT_SMOOTH);
      for (const vz of [7.4, 18.2, 29.0]) {
        b.push(deco(-8.6, 1.5, vz, 1.6, 7, 1.6, C_LIME, MAT_NEON, SHAPE_CYLINDER));
        b.push(deco(8.6, 1.5, vz, 1.6, 7, 1.6, C_LIME, MAT_NEON, SHAPE_CYLINDER));
      }
      out.push({ label: 'toxic-reactor/decay-cells', boxes: b });
    }

    // 28: reactor-cooling-tower — Climb a truss cooling stack to upper gantry over toxic coils
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 7.2, 4.0, 1.5, 3.8, C_BLACK, MAT_SMOOTH));
      b.push(truss(0, 0, 10.1, 2.2, 7.5, 1.4, C_YELLOW));
      b.push(solid(0, 7.5, 14.0, 4.8, 1.5, 4.4, C_DARK_GREEN, MAT_SMOOTH));
      b.push(solid(0, 7.5, 22.0, 3.2, 1.4, 6.4, C_BLACK, MAT_STUDDED));
      b.push(killbar(0, 8.35, 22.0, 3.6, 0.5, 0.5, C_LIME));
      b.push(solid(0, 3.5, 28.6, 4.2, 1.5, 3.8, C_DARK_GREEN, MAT_SMOOTH));
      addExitConnector(b, C_BLACK, MAT_SMOOTH);
      b.push(deco(0, 2.2, 14.0, 3.6, 9.0, 3.6, C_BLACK, MAT_SMOOTH, SHAPE_CYLINDER));
      b.push(deco(0, 6.2, 14.0, 4.0, 0.4, 4.0, C_LIME, MAT_NEON, SHAPE_CYLINDER));
      out.push({ label: 'toxic-reactor/cooling-tower', boxes: b });
    }

    // 29: reactor-hazmat-zigzag — Tight yellow/black hazard-striped zigzag with laser dividers
    {
      const b = makeEnvelope(t);
      const pts: Array<[number, number, number, number]> = [
        [4.0, 0.4, 7.2, C_YELLOW],
        [-4.0, 1.0, 12.6, C_BLACK],
        [4.0, 1.4, 18.0, C_YELLOW],
        [-4.0, 0.8, 23.4, C_BLACK],
        [2.6, 0.3, 28.8, C_YELLOW],
      ];
      pts.forEach(([x, top, z, col]) => {
        b.push(solid(x, top, z, 3.4, 1.4, 3.4, col, MAT_STUDDED));
      });
      b.push(killbar(0, 1.5, 9.9, 1.4, 0.5, 2.0, C_LIME));
      b.push(killbar(0, 2.1, 15.3, 1.4, 0.5, 2.0, C_LIME));
      b.push(killbar(0, 1.9, 20.7, 1.4, 0.5, 2.0, C_LIME));
      b.push(killbar(0, 1.3, 26.1, 1.4, 0.5, 2.0, C_LIME));
      addExitConnector(b, C_DARK_GREEN, MAT_STUDDED);
      out.push({ label: 'toxic-reactor/hazmat-zigzag', boxes: b });
    }
  }

  // =========================================================================
  // THEME 5: OBSIDIAN GAUNTLET (6 archetypes)
  // =========================================================================
  {
    const t = THEMES[5];

    // 30: obsidian-razor-beams — Precision narrow beams with elevated crimson laser hurdles
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 10.5, 1.8, 1.5, 11.5, C_BLACK, MAT_SMOOTH));
      b.push(killbar(0, 0.85, 8.0, 2.6, 0.5, 0.5, C_CRIMSON));
      b.push(killbar(0, 0.85, 13.5, 2.6, 0.5, 0.5, C_CRIMSON));
      b.push(solid(0, 0.4, 24.0, 1.8, 1.5, 11.5, C_BLACK, MAT_SMOOTH));
      b.push(killbar(0, 1.25, 21.0, 2.6, 0.5, 0.5, C_CRIMSON));
      b.push(killbar(0, 1.25, 27.0, 2.6, 0.5, 0.5, C_CRIMSON));
      addExitConnector(b, C_GOLD, MAT_SMOOTH);
      // Gothic side monoliths
      for (const gz of [9, 19, 29]) {
        b.push(deco(-7.5, 2.5, gz, 1.4, 11, 1.4, C_BLACK, MAT_SMOOTH));
        b.push(deco(-7.5, 8.2, gz, 1.6, 0.6, 1.6, C_GOLD, MAT_NEON));
        b.push(deco(7.5, 2.5, gz, 1.4, 11, 1.4, C_BLACK, MAT_SMOOTH));
        b.push(deco(7.5, 8.2, gz, 1.6, 0.6, 1.6, C_GOLD, MAT_NEON));
      }
      out.push({ label: 'obsidian-gauntlet/razor-beams', boxes: b });
    }

    // 31: obsidian-phantom-steps — Narrow obsidian landings + vanishing crimson runes
    {
      const b = makeEnvelope(t);
      b.push(solid(-2.2, 0.3, 7.2, 2.4, 1.5, 3.0, C_BLACK, MAT_SMOOTH));
      b.push(vanishing(2.2, 0.8, 12.4, 2.8, 1.2, 2.8, C_CRIMSON));
      b.push(solid(0, 1.2, 17.8, 2.4, 1.5, 3.2, C_LIGHT_GREY, MAT_SMOOTH));
      b.push(vanishing(-2.4, 0.8, 23.2, 2.8, 1.2, 2.8, C_CRIMSON));
      b.push(solid(2.2, 0.3, 28.6, 2.4, 1.5, 3.0, C_BLACK, MAT_SMOOTH));
      addExitConnector(b, C_GOLD, MAT_SMOOTH);
      b.push(deco(0, 0.3, 17.8, 2.8, 0.3, 3.6, C_GOLD, MAT_NEON));
      out.push({ label: 'obsidian-gauntlet/phantom-steps', boxes: b });
    }

    // 32: obsidian-citadel-vault — Precision beam into bounce pad finale over crimson laser wall
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 9.5, 2.0, 1.5, 9.0, C_BLACK, MAT_SMOOTH));
      b.push(killbar(0, 0.85, 9.5, 2.6, 0.5, 0.5, C_CRIMSON));
      b.push(bounce(0, 0.2, 17.5, 3.8, 1.4, 3.8, C_GOLD));
      b.push(killbar(0, 3.5, 21.5, 10.0, 4.0, 0.6, C_CRIMSON));
      b.push(solid(0, 7.2, 26.2, 4.8, 1.6, 4.4, C_GOLD, MAT_SMOOTH));
      addExitConnector(b, C_BLACK, MAT_SMOOTH);
      b.push(deco(-5.5, 3.5, 21.5, 1.0, 8.5, 1.0, C_BLACK, MAT_SMOOTH));
      b.push(deco(5.5, 3.5, 21.5, 1.0, 8.5, 1.0, C_BLACK, MAT_SMOOTH));
      out.push({ label: 'obsidian-gauntlet/citadel-vault', boxes: b });
    }

    // 33: obsidian-truss-spire — Narrow bridge to obsidian truss spire + high razor beam
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 7.2, 2.2, 1.5, 4.0, C_BLACK, MAT_SMOOTH));
      b.push(truss(0, 0, 10.2, 2.0, 7.8, 1.4, C_CRIMSON));
      b.push(solid(0, 7.8, 14.0, 4.2, 1.5, 4.0, C_BLACK, MAT_SMOOTH));
      b.push(solid(0, 7.8, 22.0, 2.0, 1.5, 7.5, C_LIGHT_GREY, MAT_SMOOTH));
      b.push(killbar(0, 8.65, 22.0, 2.6, 0.5, 0.5, C_CRIMSON));
      b.push(solid(0, 3.4, 29.0, 3.8, 1.5, 3.4, C_BLACK, MAT_SMOOTH));
      addExitConnector(b, C_GOLD, MAT_SMOOTH);
      b.push(deco(0, 2.4, 14.0, 3.0, 9.2, 3.0, C_BLACK, MAT_SMOOTH));
      b.push(deco(0, 6.9, 14.0, 4.6, 0.35, 4.4, C_GOLD, MAT_NEON));
      out.push({ label: 'obsidian-gauntlet/truss-spire', boxes: b });
    }

    // 34: obsidian-pendulum-run — Moving obsidian slabs paired with vanishing crimson tiles
    {
      const b = makeEnvelope(t);
      b.push(moving(0, 0.3, 8.2, 3.4, 1.4, 3.2, C_BLACK, 1, 3.8, 1.5, 0, MAT_SMOOTH));
      b.push(vanishing(0, 0.6, 14.2, 3.0, 1.2, 3.0, C_CRIMSON));
      b.push(moving(0, 0.9, 20.2, 3.4, 1.4, 3.2, C_LIGHT_GREY, 1, 3.8, 1.5, Math.PI, MAT_SMOOTH));
      b.push(vanishing(0, 0.5, 26.2, 3.0, 1.2, 3.0, C_CRIMSON));
      addExitConnector(b, C_GOLD, MAT_SMOOTH);
      b.push(deco(0, -0.8, 8.2, 13, 0.3, 0.4, C_GOLD, MAT_NEON));
      b.push(deco(0, -0.2, 20.2, 13, 0.3, 0.4, C_CRIMSON, MAT_NEON));
      out.push({ label: 'obsidian-gauntlet/pendulum-run', boxes: b });
    }

    // 35: obsidian-final-trial — Combo gauntlet: narrow beam + killbar -> vanishing -> bounce -> gold dais
    {
      const b = makeEnvelope(t);
      b.push(solid(0, 0, 8.2, 2.0, 1.5, 6.8, C_BLACK, MAT_SMOOTH));
      b.push(killbar(0, 0.85, 8.2, 2.6, 0.5, 0.5, C_CRIMSON));
      b.push(vanishing(-2.4, 0.4, 14.2, 2.8, 1.2, 2.8, C_CRIMSON));
      b.push(vanishing(2.4, 0.4, 14.2, 2.8, 1.2, 2.8, C_CRIMSON));
      b.push(bounce(0, 0.2, 19.6, 3.6, 1.4, 3.6, C_GOLD));
      b.push(solid(0, 7.6, 27.0, 4.8, 1.6, 4.4, C_GOLD, MAT_SMOOTH));
      addExitConnector(b, C_BLACK, MAT_SMOOTH);
      b.push(deco(0, 2.6, 27.0, 2.2, 8.4, 2.2, C_BLACK, MAT_SMOOTH, SHAPE_CYLINDER));
      b.push(deco(-2.6, 8.6, 27.0, 0.8, 2.0, 0.8, C_CRIMSON, MAT_NEON));
      b.push(deco(2.6, 8.6, 27.0, 0.8, 2.0, 0.8, C_CRIMSON, MAT_NEON));
      out.push({ label: 'obsidian-gauntlet/final-trial', boxes: b });
    }
  }

  return out;
}

function corridorSeedForRound(roundId: number): number {
  return (Math.imul((roundId >>> 0) + 1, 0x9e3779b1) ^ 0x5bd1e995) >>> 0;
}

function main(): void {
  const built = buildAll36Sessions();
  if (built.length !== 36) {
    throw new Error(`expected 36 sessions, got ${built.length}`);
  }

  const seen = new Set<string>();
  const brickCounts: number[] = [];

  // 1. Validate every session's shape and solo completability
  for (let i = 0; i < built.length; i++) {
    const { label, boxes } = built[i];
    const errs = sessionShapeErrors(boxes);
    if (errs.length > 0) {
      throw new Error(`session ${i} (${label}) failed shape validation: ${errs.join('; ')}`);
    }
    if (!chainCompletable([boxes])) {
      throw new Error(`session ${i} (${label}) is NOT solo completable`);
    }
    const key = JSON.stringify(boxes);
    if (seen.has(key)) {
      throw new Error(`session ${i} (${label}) is a duplicate`);
    }
    seen.add(key);
    brickCounts.push(boxes.length);
  }

  // 2. Full ordered pairwise linkage: 36 * 35 = 1,260 pairs
  let pairs = 0;
  for (let i = 0; i < built.length; i++) {
    for (let j = 0; j < built.length; j++) {
      if (i === j) continue;
      pairs++;
      if (!sessionsLinkable(built[i].boxes, built[j].boxes)) {
        throw new Error(`session ${i} (${built[i].label}) does not link to session ${j} (${built[j].label})`);
      }
    }
  }

  // 3. Verify all 256 deterministic rounds
  for (let round = 0; round < 256; round++) {
    const rng = mulberry32(corridorSeedForRound(round));
    const picked = pickDistinct(built.length, CORRIDOR_SESSIONS_PER_ROUND, rng).map((idx) => built[idx].boxes);
    if (!chainCompletable(picked)) {
      throw new Error(`round ${round} is NOT completable`);
    }
  }

  const header = `// GENERATED by scripts/gen-obby-corridor-bank.ts. Do not edit by hand.
// ${built.length} themed sessions (6 themes x 6 archetypes), each completable solo,
// all ${pairs} ordered pairs linkable, and all 256 rounds verified.
import type { CorridorSession } from './obbyCorridorCore';

export const CORRIDOR_BANK: readonly CorridorSession[] = [`;

  const body = built
    .map(({ label, boxes }, i) => {
      const rows = boxes.map((b) => `    [${b.join(', ')}],`).join('\n');
      return `  // ${i} ${label} (${boxes.length} bricks)\n  [\n${rows}\n  ],`;
    })
    .join('\n');

  const out = `${header}\n${body}\n];\n`;
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/platform/obbyCorridorBank.ts');
  writeFileSync(file, out, 'utf8');

  const minB = Math.min(...brickCounts);
  const maxB = Math.max(...brickCounts);
  const avgB = (brickCounts.reduce((a, c) => a + c, 0) / brickCounts.length).toFixed(1);
  console.log(`wrote ${built.length} sessions to ${file}`);
  console.log(`bricks/session: min=${minB}, max=${maxB}, avg=${avgB}, total=${brickCounts.reduce((a, c) => a + c, 0)}`);
  console.log(`verified: ${built.length} solo, ${pairs} ordered pairs, 256 rounds`);
}

main();
