// Roadblocks Studio — In-Browser 3D Game Creator built directly on the custom WebGL2/WebGPU engine.
// Supports up to 12,000 bricks, 100-step delta undo/redo, [-512,+512] build bounds, multi-select,
// box-fill / wall extrude, brick naming/tagging, solid/transparency toggles, camera focus (F),
// and integrated Scratch-style visual block scripts.

import { WebGL2FallbackRenderer } from '../engine/rendererWebGL2';
import { RenderBatches, PROP_CYL, PROP_CONE, PROP_SPHERE, PROP_TORUS, PROP_CORNER_WEDGE } from '../engine/instanceBuilder';
import {
  WorldState,
  MAT_STUDDED,
  MAT_SMOOTH,
  MAT_NEON,
  MAT_TRUSS,
  MAT_SPAWN,
  MAT_INLET,
  MAT_WELD,
  MAT_GLUE,
  MAT_UNIVERSAL,
  MAT_WATER,
  MAT_MAX,
  BF_SOLID,
  BF_KILL,
  BF_BOUNCE,
  BF_TRUSS,
  BF_DESTRUCTIBLE,
  BF_MOVING,
  BF_VANISHING,
  BF_CHECKPOINT,
  BF_FINISH,
  BF_DYNAMIC,
  BF_WATER,
  BF_SEAT,
  BF_CLICKABLE,
  BF_NPC_SPAWN,
  BF_TEAM_SPAWN,
  NPC_DEFAULT_PARAM,
  SHAPE_BOX,
  SHAPE_WEDGE,
  SHAPE_CYLINDER,
  SHAPE_SPHERE,
  SHAPE_CORNER_WEDGE,
  type JointType,
} from '../engine/physics';
import { ATMOSPHERE_PRESETS, SKYBOX_PRESETS, type SkyboxPresetName } from '../engine/atmosphere';
import { mat4Perspective, mat4LookAt, mat4Ortho, mat4Multiply, mat4Invert, clamp } from '../engine/math';
import { getBrickRGB } from '../engine/avatar';
import { renderCustomPlaceThumb } from '../engine/thumbnails';
import { MAX_STUDIO_BRICKS, type SerializedBrick, type StudioCameraPose, type BlockScriptDoc, type JointDef, type PlaceTeamDef } from '../../server/types';

export { MAX_STUDIO_BRICKS };
export const STUDIO_MIN_XZ = -512;
export const STUDIO_MAX_XZ = 512;
export const STUDIO_MIN_Y = -64;
export const STUDIO_MAX_Y = 512;

export type StudioTool = 'select' | 'move' | 'resize' | 'rotate' | 'place' | 'paint' | 'delete' | 'boxfill';

/** Number-key order for tool shortcuts (1..7). */
export const STUDIO_TOOL_KEYS: readonly StudioTool[] = ['select', 'move', 'resize', 'rotate', 'place', 'paint', 'boxfill', 'delete'];
const SEL_EDGE_COL: [number, number, number] = [0.10, 0.92, 1.0];
const DEL_EDGE_COL: [number, number, number] = [1.0, 0.25, 0.2];
const HOV_EDGE_COL: [number, number, number] = [0.95, 0.97, 1.0];

interface GizmoHandle { axis: 0 | 1 | 2; sign: 1 | -1 }
interface StudioRay { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }
interface DragState {
  mode: 'move' | 'resize' | 'rotate' | 'plane';
  handle: GizmoHandle | null;
  startS: number;
  startX: number;
  startZ: number;
  planeY: number;
  before: Map<number, SerializedBrick>;
}

const AXIS_RGB: ReadonlyArray<readonly [number, number, number]> = [[0.95, 0.26, 0.2], [0.3, 0.86, 0.32], [0.25, 0.52, 1.0]];
const HOVER_RGB = [1.0, 0.86, 0.18] as const;
export type StudioPartKind =
  | 'brick' | 'wedge' | 'smooth' | 'neon' | 'cylinder' | 'sphere' | 'corner_wedge'
  | 'spawn' | 'kill' | 'bounce' | 'vanish' | 'truss' | 'destructible' | 'moving'
  | 'water' | 'seat' | 'button' | 'clicker' | 'checkpoint' | 'finish' | 'npc'
  | 'prefab_tree' | 'prefab_tower';
export type StudioTemplate = 'baseplate' | 'island' | 'obby' | 'arena' | 'car_demo';

export type StudioPartCategory = 'basic' | 'gameplay' | 'interactive' | 'prefabs';

export interface StudioPartDef {
  id: StudioPartKind;
  category: StudioPartCategory;
  label: string;
  size: [number, number, number];
  defaultColor: number;
  mat: number;
  flags: number;
  moveAxis?: number;
  shape?: number;
  alpha?: number;
  defaultTag?: string;
  defaultPrompt?: string;
  clickDist?: number;
  param?: number;
}

export const STUDIO_PARTS: readonly StudioPartDef[] = [
  { id: 'brick',        category: 'basic',       label: 'Plastic Brick',   size: [4, 2, 4],    defaultColor: 3,  mat: MAT_STUDDED, flags: BF_SOLID },
  { id: 'wedge',        category: 'basic',       label: 'Wedge Ramp',      size: [4, 4, 6],    defaultColor: 10, mat: MAT_STUDDED, flags: BF_SOLID, shape: SHAPE_WEDGE },
  { id: 'corner_wedge', category: 'basic',       label: 'Corner Wedge',    size: [4, 4, 4],    defaultColor: 10, mat: MAT_STUDDED, flags: BF_SOLID, shape: SHAPE_CORNER_WEDGE },
  { id: 'cylinder',     category: 'basic',       label: 'Cylinder',        size: [4, 4, 4],    defaultColor: 3,  mat: MAT_SMOOTH,  flags: BF_SOLID, shape: SHAPE_CYLINDER },
  { id: 'sphere',       category: 'basic',       label: 'Sphere',          size: [4, 4, 4],    defaultColor: 3,  mat: MAT_SMOOTH,  flags: BF_SOLID, shape: SHAPE_SPHERE },
  { id: 'smooth',       category: 'basic',       label: 'Smooth Block',    size: [4, 2, 4],    defaultColor: 10, mat: MAT_SMOOTH,  flags: BF_SOLID },
  { id: 'neon',         category: 'basic',       label: 'Neon Brick',      size: [4, 1, 4],    defaultColor: 6,  mat: MAT_NEON,    flags: BF_SOLID },
  { id: 'spawn',        category: 'gameplay',    label: 'Spawn Pad',       size: [6, 1, 6],    defaultColor: 9,  mat: MAT_SPAWN,   flags: BF_SOLID },
  { id: 'kill',         category: 'gameplay',    label: 'Kill-Brick',      size: [4, 1, 4],    defaultColor: 3,  mat: MAT_NEON,    flags: BF_KILL },
  { id: 'bounce',       category: 'gameplay',    label: 'Bounce Pad',      size: [5, 1, 5],    defaultColor: 6,  mat: MAT_NEON,    flags: BF_SOLID | BF_BOUNCE },
  { id: 'vanish',       category: 'gameplay',    label: 'Vanish Pad',      size: [5, 1, 5],    defaultColor: 14, mat: MAT_NEON,    flags: BF_SOLID | BF_VANISHING },
  { id: 'truss',        category: 'interactive', label: 'Truss Ladder',    size: [2, 10, 2],   defaultColor: 12, mat: MAT_TRUSS,   flags: BF_SOLID | BF_TRUSS },
  { id: 'destructible', category: 'gameplay',    label: 'Destructible',    size: [4, 4, 2],    defaultColor: 4,  mat: MAT_STUDDED, flags: BF_SOLID | BF_DESTRUCTIBLE },
  { id: 'moving',       category: 'gameplay',    label: 'Moving Platform', size: [6, 1, 6],    defaultColor: 6,  mat: MAT_STUDDED, flags: BF_SOLID | BF_MOVING, moveAxis: 1 },
  { id: 'water',        category: 'interactive', label: 'Water Volume',    size: [12, 6, 12],  defaultColor: 1,  mat: MAT_WATER,   flags: BF_WATER, alpha: 0.62 },
  { id: 'seat',         category: 'interactive', label: 'Vehicle Seat',    size: [3, 1.5, 3],  defaultColor: 12, mat: MAT_SMOOTH,  flags: BF_SOLID | BF_SEAT | BF_DYNAMIC },
  { id: 'button',       category: 'interactive', label: 'Prompt Button',   size: [3, 1.5, 3],  defaultColor: 2,  mat: MAT_NEON,    flags: BF_SOLID, defaultTag: 'button', defaultPrompt: 'Press' },
  { id: 'clicker',      category: 'interactive', label: 'ClickDetector',   size: [3, 1.5, 3],  defaultColor: 6,  mat: MAT_NEON,    flags: BF_SOLID | BF_CLICKABLE, defaultTag: 'clicker', clickDist: 32 },
  { id: 'checkpoint',   category: 'gameplay',    label: 'Checkpoint',      size: [5, 1, 5],    defaultColor: 21, mat: MAT_SPAWN,   flags: BF_SOLID | BF_CHECKPOINT },
  { id: 'npc',          category: 'interactive', label: 'NPC Spawner',     size: [2, 5, 2],    defaultColor: 3,  mat: MAT_NEON,    flags: BF_NPC_SPAWN, alpha: 0.6, param: NPC_DEFAULT_PARAM },
  { id: 'finish',       category: 'gameplay',    label: 'Finish Trophy',   size: [8, 1, 8],    defaultColor: 22, mat: MAT_NEON,    flags: BF_SOLID | BF_FINISH },
  { id: 'prefab_tree',  category: 'prefabs',     label: 'Blocky Tree',     size: [7, 12, 7],   defaultColor: 7,  mat: MAT_STUDDED, flags: BF_SOLID },
  { id: 'prefab_tower', category: 'prefabs',     label: 'Brick Tower',     size: [11, 12, 11], defaultColor: 1,  mat: MAT_STUDDED, flags: BF_SOLID | BF_DESTRUCTIBLE },
];

export function buildPrefabBricks(
  id: string,
  cx: number,
  baseY: number,
  cz: number,
  rotY: number,
  colorIdx: number
): SerializedBrick[] | null {
  const r = ((Math.round(rotY) % 4) + 4) & 3;
  const place = (
    ox: number,
    oy: number,
    oz: number,
    sx: number,
    sy: number,
    sz: number,
    col: number,
    mat: number,
    flags: number,
    shape: number = SHAPE_BOX,
    localRot = 0
  ): SerializedBrick => {
    let rx = ox;
    let rz = oz;
    if (r === 1) { rx = oz; rz = -ox; }
    else if (r === 2) { rx = -ox; rz = -oz; }
    else if (r === 3) { rx = -oz; rz = ox; }
    return {
      x: clamp(cx + rx, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
      y: clamp(baseY + oy, STUDIO_MIN_Y, STUDIO_MAX_Y),
      z: clamp(cz + rz, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
      sx,
      sy,
      sz,
      colorIdx: col,
      mat,
      flags,
      shape,
      rotY: (localRot + r) & 3,
    };
  };

  if (id === 'prefab_tree') {
    return [
      place(0, 0.4, 0, 3, 0.8, 3, 16, MAT_STUDDED, BF_SOLID, SHAPE_CYLINDER),
      place(0, 3.0, 0, 2, 6.0, 2, 16, MAT_STUDDED, BF_SOLID, SHAPE_CYLINDER),
      place(0, 7.0, 0, 7, 2.6, 7, 7, MAT_STUDDED, BF_SOLID, SHAPE_BOX),
      place(0, 9.2, 0, 5.5, 2.4, 5.5, 2, MAT_STUDDED, BF_SOLID, SHAPE_SPHERE),
      place(0, 11.0, 0, 3.5, 2.0, 3.5, 7, MAT_STUDDED, BF_SOLID, SHAPE_SPHERE),
    ];
  }

  if (id === 'prefab_tower') {
    const out: SerializedBrick[] = [
      place(0, 0.5, 0, 10, 1, 10, 10, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE),
    ];
    for (const ox of [-4, 4]) {
      for (const oz of [-4, 4]) {
        out.push(place(ox, 5, oz, 2, 8, 2, colorIdx, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE));
      }
    }
    out.push(place(0, 9.5, 0, 11, 1, 11, colorIdx, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE));
    for (const ox of [-4.5, 4.5]) {
      for (const oz of [-4.5, 4.5]) {
        out.push(place(ox, 11, oz, 2, 2, 2, colorIdx, MAT_STUDDED, BF_SOLID | BF_DESTRUCTIBLE));
      }
    }
    out.push(place(0, 5, 5.2, 2, 9, 1, 12, MAT_TRUSS, BF_SOLID | BF_TRUSS | BF_DESTRUCTIBLE));
    return out;
  }

  return null;
}

export function makeCarDemoTemplate(): { bricks: SerializedBrick[]; joints: JointDef[]; skybox: SkyboxPresetName } {
  const bricks: SerializedBrick[] = [];
  const joints: JointDef[] = [];
  const add = (b: SerializedBrick): number => {
    const idx = bricks.length;
    bricks.push(b);
    return idx;
  };

  // Flat test track baseplate (top at y = 0) + lane stripes + spawn pad
  add({ x: 0, y: -1, z: 0, sx: 180, sy: 2, sz: 180, colorIdx: 11, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'track' });
  add({ x: 0, y: 0.05, z: -24, sx: 18, sy: 0.1, sz: 120, colorIdx: 12, mat: MAT_SMOOTH, flags: BF_SOLID, tag: 'road' });
  add({ x: -12, y: 0.5, z: 4, sx: 6, sy: 1, sz: 6, colorIdx: 9, mat: MAT_SPAWN, flags: BF_SOLID, tag: 'spawn' });

  // Gentle test ramp + landing deck
  add({ x: 0, y: 2, z: -42, sx: 16, sy: 4, sz: 18, colorIdx: 4, mat: MAT_STUDDED, flags: BF_SOLID, shape: SHAPE_WEDGE, rotY: 2, tag: 'ramp' });
  add({ x: 0, y: 2, z: -57, sx: 16, sy: 4, sz: 12, colorIdx: 10, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'ramp_deck' });
  add({ x: 0, y: 2, z: -72, sx: 16, sy: 4, sz: 18, colorIdx: 4, mat: MAT_STUDDED, flags: BF_SOLID, shape: SHAPE_WEDGE, rotY: 0, tag: 'ramp_down' });

  // Buoyancy & swimming water pool (solid floor + low walls + BF_WATER & MAT_WATER volume)
  add({ x: 34, y: 0.25, z: -10, sx: 28, sy: 0.5, sz: 28, colorIdx: 17, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'pool_floor' });
  add({ x: 34, y: 2.5, z: -24.5, sx: 30, sy: 5, sz: 1, colorIdx: 10, mat: MAT_SMOOTH, flags: BF_SOLID, tag: 'pool_wall' });
  add({ x: 34, y: 2.5, z: 4.5, sx: 30, sy: 5, sz: 1, colorIdx: 10, mat: MAT_SMOOTH, flags: BF_SOLID, tag: 'pool_wall' });
  add({ x: 48.5, y: 2.5, z: -10, sx: 1, sy: 5, sz: 28, colorIdx: 10, mat: MAT_SMOOTH, flags: BF_SOLID, tag: 'pool_wall' });
  add({ x: 19.5, y: 2.5, z: -10, sx: 1, sy: 5, sz: 28, colorIdx: 10, mat: MAT_SMOOTH, flags: BF_SOLID, tag: 'pool_wall' });
  add({ x: 14, y: 2.5, z: -10, sx: 10, sy: 5, sz: 10, colorIdx: 10, mat: MAT_STUDDED, flags: BF_SOLID, shape: SHAPE_WEDGE, rotY: 1, tag: 'pool_ramp' });
  add({ x: 34, y: 2.75, z: -10, sx: 28, sy: 4.5, sz: 28, colorIdx: 1, mat: MAT_WATER, flags: BF_WATER, alpha: 0.62, tag: 'water_pool' });

  // Dynamic Constraint Car (100% BF_DYNAMIC parts welded to chassis + 4 cylindrical motor wheels)
  const chassis = add({
    x: 0, y: 2.2, z: 0, sx: 4.0, sy: 0.8, sz: 6.4,
    colorIdx: 3, mat: MAT_SMOOTH, flags: BF_SOLID | BF_DYNAMIC, anchored: false, density: 1.0, friction: 0.5, tag: 'car_chassis',
  });
  const frontBumper = add({
    x: 0, y: 2.0, z: -3.5, sx: 4.2, sy: 0.6, sz: 0.6,
    colorIdx: 10, mat: MAT_SMOOTH, flags: BF_SOLID | BF_DYNAMIC, anchored: false, density: 0.5, tag: 'car_bumper_f',
  });
  const rearBumper = add({
    x: 0, y: 2.0, z: 3.5, sx: 4.2, sy: 0.6, sz: 0.6,
    colorIdx: 10, mat: MAT_SMOOTH, flags: BF_SOLID | BF_DYNAMIC, anchored: false, density: 0.5, tag: 'car_bumper_r',
  });
  const hood = add({
    x: 0, y: 2.85, z: -1.8, sx: 3.6, sy: 0.5, sz: 2.4,
    colorIdx: 3, mat: MAT_SMOOTH, flags: BF_SOLID | BF_DYNAMIC, anchored: false, density: 0.5, tag: 'car_hood',
  });
  const windshield = add({
    x: 0, y: 3.65, z: -0.5, sx: 3.4, sy: 1.1, sz: 0.3,
    colorIdx: 6, mat: MAT_SMOOTH, flags: BF_SOLID | BF_DYNAMIC, anchored: false, alpha: 0.45, density: 0.25, tag: 'car_windshield',
  });
  const headlightL = add({
    x: -1.4, y: 2.45, z: -3.3, sx: 0.7, sy: 0.4, sz: 0.3,
    colorIdx: 0, mat: MAT_NEON, flags: BF_SOLID | BF_DYNAMIC, anchored: false, density: 0.2, tag: 'car_headlight',
  });
  const headlightR = add({
    x: 1.4, y: 2.45, z: -3.3, sx: 0.7, sy: 0.4, sz: 0.3,
    colorIdx: 0, mat: MAT_NEON, flags: BF_SOLID | BF_DYNAMIC, anchored: false, density: 0.2, tag: 'car_headlight',
  });
  const taillightL = add({
    x: -1.4, y: 2.45, z: 3.3, sx: 0.7, sy: 0.4, sz: 0.3,
    colorIdx: 3, mat: MAT_NEON, flags: BF_SOLID | BF_DYNAMIC, anchored: false, density: 0.2, tag: 'car_taillight',
  });
  const taillightR = add({
    x: 1.4, y: 2.45, z: 3.3, sx: 0.7, sy: 0.4, sz: 0.3,
    colorIdx: 3, mat: MAT_NEON, flags: BF_SOLID | BF_DYNAMIC, anchored: false, density: 0.2, tag: 'car_taillight',
  });
  const seat = add({
    x: 0, y: 2.9, z: 0.6, sx: 2.0, sy: 0.6, sz: 2.0,
    colorIdx: 12, mat: MAT_SMOOTH, flags: BF_SOLID | BF_DYNAMIC | BF_SEAT, anchored: false, density: 0.5, tag: 'car_seat',
  });

  const weldedParts = [frontBumper, rearBumper, hood, windshield, headlightL, headlightR, taillightL, taillightR, seat];
  for (let i = 0; i < weldedParts.length; i++) {
    joints.push({ id: `car-weld-${i + 1}`, type: 'weld', brickA: chassis, brickB: weldedParts[i], breakForce: 0 });
  }

  // 4 Cylindrical wheels rotated 90 deg around Z so cylinder axis aligns with X
  const halfZ = Math.PI * 0.25;
  const wheelQuat: [number, number, number, number] = [0, 0, Math.sin(halfZ), Math.cos(halfZ)];
  const wheelSpecs: Array<{ x: number; y: number; z: number; role: 'drive_steer' | 'drive'; tag: string }> = [
    { x: -2.5, y: 1.5, z: -2.0, role: 'drive_steer', tag: 'wheel_fl' },
    { x: 2.5, y: 1.5, z: -2.0, role: 'drive_steer', tag: 'wheel_fr' },
    { x: -2.5, y: 1.5, z: 2.0, role: 'drive', tag: 'wheel_rl' },
    { x: 2.5, y: 1.5, z: 2.0, role: 'drive', tag: 'wheel_rr' },
  ];
  for (let i = 0; i < wheelSpecs.length; i++) {
    const ws = wheelSpecs[i];
    const wIdx = add({
      x: ws.x, y: ws.y, z: ws.z, sx: 2.0, sy: 0.8, sz: 2.0,
      colorIdx: 12, mat: MAT_SMOOTH, flags: BF_SOLID | BF_DYNAMIC, anchored: false,
      shape: SHAPE_CYLINDER, quat: [...wheelQuat], density: 1.0, friction: 1.15, restitution: 0.05, tag: ws.tag,
    });
    joints.push({
      id: `car-motor-${i + 1}`,
      type: 'motor',
      brickA: chassis,
      brickB: wIdx,
      axis: [1, 0, 0],
      motorSpeed: 22,
      motorMaxTorque: 36,
      driveRole: ws.role,
      invertDrive: false,
      maxSteerAngle: ws.role === 'drive_steer' ? 0.45 : undefined,
    });
  }

  return { bricks, joints, skybox: 'classic' };
}

export function makeTemplateBricks(tpl: StudioTemplate): SerializedBrick[] {
  if (tpl === 'car_demo') return makeCarDemoTemplate().bricks;
  if (tpl === 'island') {
    return [
      { x: 0, y: -1, z: 0, sx: 54, sy: 2, sz: 54, colorIdx: 17, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'beach' },
      { x: 0, y: 0.5, z: 0, sx: 44, sy: 1, sz: 44, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'grass' },
      { x: 0, y: 1.5, z: 12, sx: 6, sy: 1, sz: 6, colorIdx: 9, mat: MAT_SPAWN, flags: BF_SOLID, tag: 'spawn' },
      { x: -12, y: 4, z: -10, sx: 2, sy: 6, sz: 2, colorIdx: 16, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: -12, y: 8, z: -10, sx: 6, sy: 3, sz: 6, colorIdx: 7, mat: MAT_STUDDED, flags: BF_SOLID },
    ];
  }
  if (tpl === 'obby') {
    return [
      { x: 0, y: 0, z: 0, sx: 14, sy: 2, sz: 14, colorIdx: 9, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 0, y: 1.5, z: 0, sx: 6, sy: 1, sz: 6, colorIdx: 1, mat: MAT_SPAWN, flags: BF_SOLID, tag: 'spawn' },
      { x: 0, y: 1, z: -12, sx: 6, sy: 1, sz: 6, colorIdx: 3, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 0, y: 2, z: -12, sx: 6, sy: 0.8, sz: 1, colorIdx: 3, mat: MAT_NEON, flags: BF_KILL },
      { x: 0, y: 2, z: -22, sx: 6, sy: 1, sz: 6, colorIdx: 0, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 0, y: 3, z: -34, sx: 6, sy: 1, sz: 6, colorIdx: 6, mat: MAT_STUDDED, flags: BF_SOLID, moveAxis: 1, moveAmp: 6, moveFreq: 1.6 },
      { x: 0, y: 4, z: -46, sx: 10, sy: 1.5, sz: 10, colorIdx: 8, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 0, y: 5.2, z: -46, sx: 6, sy: 1, sz: 6, colorIdx: 22, mat: MAT_NEON, flags: BF_SOLID | BF_FINISH, tag: 'finish' },
    ];
  }
  if (tpl === 'arena') {
    return [
      { x: 0, y: 0, z: 0, sx: 36, sy: 2, sz: 36, colorIdx: 10, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 0, y: 1.2, z: 0, sx: 14, sy: 0.4, sz: 14, colorIdx: 11, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'hill' },
      { x: -12, y: 1.5, z: 12, sx: 6, sy: 1, sz: 6, colorIdx: 1, mat: MAT_SPAWN, flags: BF_SOLID },
      { x: 12, y: 1.5, z: -12, sx: 6, sy: 1, sz: 6, colorIdx: 3, mat: MAT_SPAWN, flags: BF_SOLID },
      { x: -12, y: 1.5, z: -12, sx: 5, sy: 1, sz: 5, colorIdx: 6, mat: MAT_NEON, flags: BF_SOLID | BF_BOUNCE },
      { x: 12, y: 1.5, z: 12, sx: 5, sy: 1, sz: 5, colorIdx: 6, mat: MAT_NEON, flags: BF_SOLID | BF_BOUNCE },
    ];
  }
  return [
    { x: 0, y: -1, z: 0, sx: 80, sy: 2, sz: 80, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'baseplate' },
    { x: 0, y: 0.5, z: 8, sx: 6, sy: 1, sz: 6, colorIdx: 9, mat: MAT_SPAWN, flags: BF_SOLID, tag: 'spawn' },
  ];
}

function cloneJoint(j: JointDef): JointDef {
  return {
    ...j,
    anchorA: j.anchorA ? [j.anchorA[0], j.anchorA[1], j.anchorA[2]] : undefined,
    anchorB: j.anchorB ? [j.anchorB[0], j.anchorB[1], j.anchorB[2]] : undefined,
    axis: j.axis ? [j.axis[0], j.axis[1], j.axis[2]] : undefined,
  };
}

function cloneJoints(list: readonly JointDef[]): JointDef[] {
  return list.map(cloneJoint);
}

function cloneBrick(b: SerializedBrick): SerializedBrick {
  return {
    ...b,
    quat: b.quat && b.quat.length === 4 ? [b.quat[0], b.quat[1], b.quat[2], b.quat[3]] : undefined,
  };
}

function sanitizeBrick(b: SerializedBrick): SerializedBrick {
  const validQuat = b.quat && b.quat.length === 4 && b.quat.every(Number.isFinite)
    ? ([b.quat[0], b.quat[1], b.quat[2], b.quat[3]] as [number, number, number, number])
    : undefined;
  return {
    ...b,
    x: clamp(Number.isFinite(b.x) ? b.x : 0, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
    y: clamp(Number.isFinite(b.y) ? b.y : 0, STUDIO_MIN_Y, STUDIO_MAX_Y),
    z: clamp(Number.isFinite(b.z) ? b.z : 0, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
    sx: clamp(Number.isFinite(b.sx) ? b.sx : 4, 0.2, 1024),
    sy: clamp(Number.isFinite(b.sy) ? b.sy : 2, 0.2, 1024),
    sz: clamp(Number.isFinite(b.sz) ? b.sz : 4, 0.2, 1024),
    quat: validQuat,
  };
}

function quatChanged(a?: readonly number[], b?: readonly number[]): boolean {
  if (!a && !b) return false;
  if (!a || !b || a.length !== b.length) return true;
  return a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2] || a[3] !== b[3];
}

function brickWorldHalfExtents(b: SerializedBrick): [number, number, number] {
  if (b.quat && b.quat.length === 4) {
    let [qx, qy, qz, qw] = b.quat;
    const len = Math.hypot(qx, qy, qz, qw) || 1;
    qx /= len; qy /= len; qz /= len; qw /= len;
    const r00 = 1 - 2 * (qy * qy + qz * qz);
    const r01 = 2 * (qx * qy - qz * qw);
    const r02 = 2 * (qx * qz + qy * qw);
    const r10 = 2 * (qx * qy + qz * qw);
    const r11 = 1 - 2 * (qx * qx + qz * qz);
    const r12 = 2 * (qy * qz - qx * qw);
    const r20 = 2 * (qx * qz - qy * qw);
    const r21 = 2 * (qy * qz + qx * qw);
    const r22 = 1 - 2 * (qx * qx + qy * qy);
    const lx = b.sx * 0.5;
    const ly = b.sy * 0.5;
    const lz = b.sz * 0.5;
    return [
      Math.abs(r00) * lx + Math.abs(r01) * ly + Math.abs(r02) * lz,
      Math.abs(r10) * lx + Math.abs(r11) * ly + Math.abs(r12) * lz,
      Math.abs(r20) * lx + Math.abs(r21) * ly + Math.abs(r22) * lz,
    ];
  }
  const rotOdd = ((b.rotY || 0) & 1) !== 0;
  return [(rotOdd ? b.sz : b.sx) * 0.5, b.sy * 0.5, (rotOdd ? b.sx : b.sz) * 0.5];
}

type UndoDelta = (
  | { kind: 'add'; startIdx: number; bricks: SerializedBrick[] }
  | { kind: 'remove'; entries: Array<{ idx: number; brick: SerializedBrick }> }
  | { kind: 'modify'; entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> }
  | { kind: 'replace'; before: SerializedBrick[]; after: SerializedBrick[] }
) & { jointsBefore?: JointDef[]; jointsAfter?: JointDef[]; skyboxBefore?: SkyboxPresetName; skyboxAfter?: SkyboxPresetName };

const MAX_UNDO_STEPS = 100;

export class RoadblocksStudioEngine {
  private canvas: HTMLCanvasElement;
  private renderer: WebGL2FallbackRenderer | null = null;
  private readonly world = new WorldState();
  private readonly batches = new RenderBatches();

  public bricks: SerializedBrick[] = [];
  public scripts: BlockScriptDoc[] = [];
  public teams: PlaceTeamDef[] = [];
  public killPlaneY = -28;
  public skybox: SkyboxPresetName = 'classic';
  public viewportActive = true;
  public selectedIndices = new Set<number>();
  public tool: StudioTool = 'place';
  public partKind: StudioPartKind = 'brick';
  public colorIdx = 3;
  public snapGrid = 1;
  public placeRotY = 0;

  // Free-fly camera
  public camX = 24;
  public camY = 18;
  public camZ = 28;
  public camYaw = 0.68;
  public camPitch = -0.45;
  public flySpeed = 26;
  public thumbCamera: StudioCameraPose = { eye: [24, 18, 28], target: [0, 3, 0] };

  // 100-step compact delta Undo/Redo stack + Clipboard + Command History
  private undoStack: UndoDelta[] = [];
  private redoStack: UndoDelta[] = [];
  private clipboard: SerializedBrick[] = [];
  private clipboardJoints: JointDef[] = [];
  private jointSeq = 0;
  public commandHistory: string[] = [];
  private worldDirty = true;
  public mutationVersion = 0;

  // Input state
  private keys = new Set<string>();
  private rightDrag = false;
  private lastX = 0;
  private lastY = 0;
  private ghostPos: [number, number, number] | null = null;

  // Drag gizmo (Move arrows / Resize face handles) and free planar drag of the selection
  private hoverHandle: GizmoHandle | null = null;
  private hoverIdx = -1;
  private drag: DragState | null = null;
  private dragAxisOrigin: readonly number[] = [0, 0, 0];
  /** Live readout of the active drag (e.g. "Move X +4"), shown by the UI. */
  public dragInfo = '';
  /** Orbit pivot set by Focus (F): right-drag orbits and the wheel zooms around it until the user flies (WASD/QE). */
  public orbitTarget: [number, number, number] | null = null;

  private readonly projMat = new Float32Array(16);
  private readonly viewMat = new Float32Array(16);
  private readonly viewProjMat = new Float32Array(16);
  private readonly invViewProjMat = new Float32Array(16);
  private readonly lightViewMat = new Float32Array(16);
  private readonly lightProjMat = new Float32Array(16);
  private readonly lightViewProjMat = new Float32Array(16);

  private rafId = 0;
  private lastMs = typeof performance !== 'undefined' ? performance.now() : 0;
  private disposed = false;
  private onChange: () => void;

  constructor(
    canvas: HTMLCanvasElement,
    initialBricks: SerializedBrick[],
    onChange: () => void,
    initialScripts: BlockScriptDoc[] = [],
    initialTeams: PlaceTeamDef[] = []
  ) {
    this.canvas = canvas;
    this.onChange = onChange;
    this.bricks = initialBricks.length > 0 ? initialBricks.slice(0, MAX_STUDIO_BRICKS).map(sanitizeBrick) : makeTemplateBricks('baseplate');
    this.scripts = initialScripts.map((s) => JSON.parse(JSON.stringify(s)) as BlockScriptDoc);
    this.teams = initialTeams.map((t) => ({ ...t }));
    this.initRenderer();
    this.bindEvents();
    if (this.canvas && typeof requestAnimationFrame !== 'undefined') {
      this.rafId = requestAnimationFrame(this.loop);
    }
  }

  public get selectedIdx(): number {
    for (const idx of this.selectedIndices) return idx;
    return -1;
  }

  public set selectedIdx(val: number) {
    this.selectedIndices.clear();
    if (val >= 0 && val < this.bricks.length) this.selectedIndices.add(val);
  }

  public get clipboardCount(): number {
    return this.clipboard.length;
  }

  public setViewportActive(v: boolean): void {
    this.viewportActive = v;
    if (!v) this.keys.clear();
  }

  public setSkybox(preset: SkyboxPresetName | string): void {
    const valid: SkyboxPresetName = (preset && preset in SKYBOX_PRESETS) ? (preset as SkyboxPresetName) : 'classic';
    if (valid !== this.skybox) {
      this.mutationVersion += 1;
    }
    this.skybox = valid;
    this.world.skyboxPreset = valid;
    this.onChange();
  }

  private nextJointId(): string {
    this.jointSeq += 1;
    return `jnt-${Date.now()}-${this.jointSeq}`;
  }

  public getNamedTags(): string[] {
    const tags = new Set<string>();
    for (let i = 0; i < this.bricks.length; i++) {
      const t = this.bricks[i].tag?.trim();
      if (t) tags.add(t);
    }
    return Array.from(tags).sort();
  }

  public getTagCounts(): Array<{ tag: string; count: number }> {
    const map = new Map<string, number>();
    for (let i = 0; i < this.bricks.length; i++) {
      const t = this.bricks[i].tag?.trim();
      if (t) map.set(t, (map.get(t) || 0) + 1);
    }
    return Array.from(map.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  private initRenderer(): void {
    if (!this.canvas || typeof window === 'undefined') return;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, Math.round((rect.width || 900) * dpr));
    const h = Math.max(240, Math.round((rect.height || 540) * dpr));
    this.canvas.width = w;
    this.canvas.height = h;
    this.renderer = WebGL2FallbackRenderer.create(this.canvas, false);
    this.renderer?.resize(w, h);
  }

  private markDirty(patchedIndices?: Iterable<number>): void {
    this.mutationVersion += 1;
    if (patchedIndices) this.patchWorldBricks(patchedIndices);
    else this.worldDirty = true;
    this.onChange();
  }

  private commitModify(entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }>): void {
    this.pushDelta({ kind: 'modify', entries });
    this.markDirty(entries.map((e) => e.idx));
  }

  private pushDelta(delta: UndoDelta): void {
    this.undoStack.push(delta);
    if (this.undoStack.length > MAX_UNDO_STEPS) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  public undo(): void {
    const d = this.undoStack.pop();
    if (!d) return;
    this.redoStack.push(d);
    if (d.kind === 'add') {
      this.bricks.splice(d.startIdx, d.bricks.length);
    } else if (d.kind === 'remove') {
      for (const e of d.entries) {
        this.bricks.splice(e.idx, 0, cloneBrick(e.brick));
      }
    } else if (d.kind === 'modify') {
      for (const e of d.entries) {
        if (e.idx >= 0 && e.idx < this.bricks.length) this.bricks[e.idx] = cloneBrick(e.before);
      }
    } else if (d.kind === 'replace') {
      this.bricks = d.before.map(cloneBrick);
    }
    if (d.jointsBefore !== undefined) {
      this.joints = cloneJoints(d.jointsBefore);
    }
    if (d.skyboxBefore !== undefined) {
      this.skybox = d.skyboxBefore;
      this.world.skyboxPreset = d.skyboxBefore;
    }
    this.selectedIndices.clear();
    this.markDirty();
  }

  public redo(): void {
    const d = this.redoStack.pop();
    if (!d) return;
    this.undoStack.push(d);
    if (d.kind === 'add') {
      this.bricks.splice(d.startIdx, 0, ...d.bricks.map(cloneBrick));
    } else if (d.kind === 'remove') {
      for (let i = d.entries.length - 1; i >= 0; i--) {
        this.bricks.splice(d.entries[i].idx, 1);
      }
    } else if (d.kind === 'modify') {
      for (const e of d.entries) {
        if (e.idx >= 0 && e.idx < this.bricks.length) this.bricks[e.idx] = cloneBrick(e.after);
      }
    } else if (d.kind === 'replace') {
      this.bricks = d.after.map(cloneBrick);
    }
    if (d.jointsAfter !== undefined) {
      this.joints = cloneJoints(d.jointsAfter);
    }
    if (d.skyboxAfter !== undefined) {
      this.skybox = d.skyboxAfter;
      this.world.skyboxPreset = d.skyboxAfter;
    }
    this.selectedIndices.clear();
    this.markDirty();
  }

  public loadTemplate(tpl: StudioTemplate, joints?: JointDef[]): void {
    const before = this.bricks.map(cloneBrick);
    const jointsBefore = cloneJoints(this.joints);
    const skyboxBefore = this.skybox;
    let skyboxAfter = this.skybox;
    let after: SerializedBrick[];
    let nextJoints: JointDef[];
    if (tpl === 'car_demo') {
      const demo = makeCarDemoTemplate();
      after = demo.bricks;
      nextJoints = joints ? cloneJoints(joints) : cloneJoints(demo.joints);
      skyboxAfter = demo.skybox;
      this.skybox = demo.skybox;
      this.world.skyboxPreset = demo.skybox;
    } else {
      after = makeTemplateBricks(tpl);
      nextJoints = joints ? cloneJoints(joints) : [];
    }
    this.pushDelta({
      kind: 'replace',
      before,
      after: after.map(cloneBrick),
      jointsBefore,
      jointsAfter: cloneJoints(nextJoints),
      skyboxBefore,
      skyboxAfter,
    });
    this.bricks = after.map(cloneBrick);
    this.joints = nextJoints;
    this.selectedIndices.clear();
    this.markDirty();
  }

  public replaceAllBricks(newBricks: SerializedBrick[], joints?: JointDef[]): void {
    const clamped = newBricks.slice(0, MAX_STUDIO_BRICKS).map(sanitizeBrick);
    const jointsBefore = cloneJoints(this.joints);
    const nextJoints = joints ? cloneJoints(joints) : [];
    this.pushDelta({
      kind: 'replace',
      before: this.bricks.map(cloneBrick),
      after: clamped.map(cloneBrick),
      jointsBefore,
      jointsAfter: cloneJoints(nextJoints),
    });
    this.bricks = clamped.map(cloneBrick);
    this.joints = nextJoints;
    this.selectedIndices.clear();
    this.markDirty();
  }

  public addBrickDirect(b: SerializedBrick): number {
    if (this.bricks.length >= MAX_STUDIO_BRICKS) return -1;
    const clamped: SerializedBrick = {
      ...b,
      x: clamp(b.x, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
      y: clamp(b.y, STUDIO_MIN_Y, STUDIO_MAX_Y),
      z: clamp(b.z, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
    };
    const startIdx = this.bricks.length;
    this.bricks.push(clamped);
    this.pushDelta({ kind: 'add', startIdx, bricks: [{ ...clamped }] });
    this.selectedIdx = startIdx;
    this.markDirty();
    return startIdx;
  }

  public boxFillGrid(nx: number, ny: number, nz: number, gap = 0): number {
    const cx = Math.max(1, Math.min(40, Math.round(nx)));
    const cy = Math.max(1, Math.min(40, Math.round(ny)));
    const cz = Math.max(1, Math.min(40, Math.round(nz)));
    const total = cx * cy * cz;
    const avail = MAX_STUDIO_BRICKS - this.bricks.length;
    if (avail <= 0) return 0;

    const base = this.selectedIdx >= 0 ? this.bricks[this.selectedIdx] : null;
    const def = STUDIO_PARTS.find((p) => p.id === this.partKind) || STUDIO_PARTS[0];
    if (def.id.startsWith('prefab_')) {
      const px = base ? base.x : 0;
      const py = base ? base.y + base.sy * 0.5 : 0;
      const pz = base ? base.z : 0;
      const prefab = buildPrefabBricks(def.id, px, py, pz, this.placeRotY, this.colorIdx);
      if (!prefab || prefab.length === 0 || prefab.length > avail) return 0;
      const startIdx = this.bricks.length;
      const added: SerializedBrick[] = [];
      for (const b of prefab) {
        this.bricks.push(b);
        added.push({ ...b });
      }
      this.pushDelta({ kind: 'add', startIdx, bricks: added });
      this.selectedIndices.clear();
      for (let i = startIdx; i < startIdx + added.length; i++) this.selectedIndices.add(i);
      this.markDirty();
      return added.length;
    }
    const sx = base ? base.sx : def.size[0];
    const sy = base ? base.sy : def.size[1];
    const sz = base ? base.sz : def.size[2];
    const ox = base ? base.x : 0;
    const oy = base ? base.y : sy * 0.5;
    const oz = base ? base.z : 0;
    const col = base ? base.colorIdx : this.colorIdx;
    const mat = base ? base.mat : def.mat;
    const flags = base ? base.flags : def.flags;
    const shape = base ? (base.shape ?? SHAPE_BOX) : (def.shape ?? SHAPE_BOX);
    const rotY = base ? ((base.rotY ?? 0) & 3) : this.placeRotY;
    const rotOdd = (rotY & 1) !== 0;
    const stepX = (rotOdd ? sz : sx) + gap;
    const stepZ = (rotOdd ? sx : sz) + gap;

    const added: SerializedBrick[] = [];
    const startIdx = this.bricks.length;
    for (let ix = 0; ix < cx && added.length < avail && added.length < total; ix++) {
      for (let iy = 0; iy < cy && added.length < avail; iy++) {
        for (let iz = 0; iz < cz && added.length < avail; iz++) {
          if (base && ix === 0 && iy === 0 && iz === 0) continue;
          const nb: SerializedBrick = {
            x: clamp(ox + ix * stepX, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
            y: clamp(oy + iy * (sy + gap), STUDIO_MIN_Y, STUDIO_MAX_Y),
            z: clamp(oz + iz * stepZ, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
            sx, sy, sz,
            colorIdx: col,
            mat,
            flags,
            shape,
            rotY,
            alpha: base?.alpha,
            tag: base?.tag,
            prompt: base?.prompt,
          };
          this.bricks.push(nb);
          added.push({ ...nb });
        }
      }
    }
    if (added.length > 0) {
      this.pushDelta({ kind: 'add', startIdx, bricks: added });
      this.selectedIndices.clear();
      for (let i = startIdx; i < startIdx + added.length; i++) this.selectedIndices.add(i);
      this.markDirty();
    }
    return added.length;
  }

  public nudgeSelected(dx: number, dy: number, dz: number): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      const b = this.bricks[idx];
      b.x = clamp(this.snap(b.x + dx * this.snapGrid), STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      b.y = clamp(this.snap(b.y + dy * this.snapGrid), STUDIO_MIN_Y, STUDIO_MAX_Y);
      b.z = clamp(this.snap(b.z + dz * this.snapGrid), STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      entries.push({ idx, before, after: { ...b } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public resizeSelected(dsx: number, dsy: number, dsz: number): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      const b = this.bricks[idx];
      const rotOdd = ((b.rotY || 0) & 1) !== 0;
      const effX = rotOdd ? dsz : dsx;
      const effZ = rotOdd ? dsx : dsz;
      b.sx = Math.max(0.5, this.snap(b.sx + effX * this.snapGrid));
      b.sy = Math.max(0.5, this.snap(b.sy + dsy * this.snapGrid));
      b.sz = Math.max(0.5, this.snap(b.sz + effZ * this.snapGrid));
      entries.push({ idx, before, after: { ...b } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public paintSelected(colorIdx: number): void {
    this.colorIdx = colorIdx;
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      this.bricks[idx].colorIdx = colorIdx;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedPrompt(prompt: string): void {
    if (this.selectedIndices.size === 0) return;
    const clean = prompt.trim().slice(0, 48);
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (clean) this.bricks[idx].prompt = clean;
      else delete this.bricks[idx].prompt;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedClickable(enabled: boolean, maxDist = 32): void {
    if (this.selectedIndices.size === 0) return;
    const dist = clamp(Number.isFinite(maxDist) ? maxDist : 32, 2, 256);
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (enabled) {
        this.bricks[idx].flags |= BF_CLICKABLE;
        this.bricks[idx].clickDist = dist;
      } else {
        this.bricks[idx].flags &= ~BF_CLICKABLE;
        delete this.bricks[idx].clickDist;
      }
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedParam(param: number): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length || !(this.bricks[idx].flags & BF_NPC_SPAWN)) continue;
      const before = { ...this.bricks[idx] };
      this.bricks[idx].param = param | 0;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedTag(tag: string): void {
    if (this.selectedIndices.size === 0) return;
    const clean = tag.trim().slice(0, 32);
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (clean) this.bricks[idx].tag = clean;
      else delete this.bricks[idx].tag;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedSolid(solid: boolean): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (solid) this.bricks[idx].flags |= BF_SOLID;
      else this.bricks[idx].flags &= ~BF_SOLID;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedAlpha(alpha: number): void {
    if (this.selectedIndices.size === 0) return;
    const a = clamp(alpha, 0.1, 1.0);
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      this.bricks[idx].alpha = a;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedAnchored(anchored: boolean): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      this.bricks[idx].anchored = anchored;
      if (anchored) this.bricks[idx].flags &= ~BF_DYNAMIC;
      else this.bricks[idx].flags |= BF_DYNAMIC | BF_SOLID;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedWater(isWater: boolean): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (isWater) {
        this.bricks[idx].flags = (this.bricks[idx].flags | BF_WATER) & ~BF_SOLID;
        this.bricks[idx].mat = MAT_WATER;
        this.bricks[idx].alpha = 0.62;
      } else {
        this.bricks[idx].flags &= ~BF_WATER;
      }
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedSeat(isSeat: boolean): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (isSeat) this.bricks[idx].flags |= BF_SEAT | BF_SOLID | BF_DYNAMIC;
      else this.bricks[idx].flags &= ~BF_SEAT;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedTruss(on: boolean): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (on) this.bricks[idx].flags |= BF_TRUSS | BF_SOLID;
      else this.bricks[idx].flags &= ~BF_TRUSS;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedTeamSpawn(on: boolean, teamId?: number): void {
    if (this.selectedIndices.size === 0) return;
    const tid = Math.max(0, Math.min(15, Math.floor(teamId ?? 0)));
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (on) {
        this.bricks[idx].flags |= BF_TEAM_SPAWN | BF_SOLID;
        this.bricks[idx].mat = MAT_SPAWN;
        this.bricks[idx].param = tid;
      } else {
        this.bricks[idx].flags &= ~BF_TEAM_SPAWN;
      }
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedShape(shape: number): void {
    if (this.selectedIndices.size === 0) return;
    const clamped = Math.max(0, Math.min(4, Math.floor(shape)));
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      this.bricks[idx].shape = clamped;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public joints: JointDef[] = [];

  public addJointBetweenSelected(type: JointType, param = 250): number {
    const sel = Array.from(this.selectedIndices).filter((i) => i >= 0 && i < this.bricks.length);
    if (sel.length < 2) return 0;
    const jointsBefore = cloneJoints(this.joints);
    let created = 0;
    const base = sel[0];
    for (let k = 1; k < sel.length; k++) {
      const id = this.nextJointId();
      if (type === 'motor') {
        this.joints.push({
          id,
          type: 'motor',
          brickA: base,
          brickB: sel[k],
          axis: [1, 0, 0],
          motorSpeed: param,
          motorMaxTorque: 36,
          driveRole: 'drive',
          invertDrive: false,
        });
      } else if (type === 'hinge') {
        this.joints.push({
          id,
          type: 'hinge',
          brickA: base,
          brickB: sel[k],
          axis: [1, 0, 0],
          motorSpeed: param,
          motorMaxTorque: 36,
          driveRole: 'drive',
        });
      } else if (type === 'spring') {
        this.joints.push({ id, type: 'spring', brickA: base, brickB: sel[k], stiffness: param, damping: 4 });
      } else if (type === 'rope') {
        const a = this.bricks[base];
        const b = this.bricks[sel[k]];
        const autoLen = Math.max(1, Math.round(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) * 10) / 10);
        this.joints.push({ id, type: 'rope', brickA: base, brickB: sel[k], restLength: param > 0 ? param : autoLen });
      } else {
        this.joints.push({ id, type: 'weld', brickA: base, brickB: sel[k], breakForce: param });
      }
      created++;
    }
    this.pushDelta({ kind: 'modify', entries: [], jointsBefore, jointsAfter: cloneJoints(this.joints) });
    this.markDirty();
    return created;
  }

  public removeJointsForSelected(): number {
    if (this.selectedIndices.size === 0 || this.joints.length === 0) return 0;
    const jointsBefore = cloneJoints(this.joints);
    const beforeLen = this.joints.length;
    this.joints = this.joints.filter((j) => !this.selectedIndices.has(j.brickA) && !this.selectedIndices.has(j.brickB));
    const removed = beforeLen - this.joints.length;
    if (removed > 0) {
      this.pushDelta({ kind: 'modify', entries: [], jointsBefore, jointsAfter: cloneJoints(this.joints) });
      this.markDirty();
    }
    return removed;
  }

  public removeJointAt(index: number): boolean {
    if (index < 0 || index >= this.joints.length) return false;
    const jointsBefore = cloneJoints(this.joints);
    this.joints.splice(index, 1);
    this.pushDelta({ kind: 'modify', entries: [], jointsBefore, jointsAfter: cloneJoints(this.joints) });
    this.markDirty();
    return true;
  }

  public updateJointAt(index: number, patch: Partial<JointDef>): boolean {
    if (index < 0 || index >= this.joints.length) return false;
    const jointsBefore = cloneJoints(this.joints);
    this.joints[index] = { ...this.joints[index], ...patch };
    this.pushDelta({ kind: 'modify', entries: [], jointsBefore, jointsAfter: cloneJoints(this.joints) });
    this.markDirty();
    return true;
  }

  public setSelectedMaterial(mat: number): void {
    if (this.selectedIndices.size === 0) return;
    const clamped = Math.max(0, Math.min(MAT_MAX, Math.floor(mat)));
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      this.bricks[idx].mat = clamped;
      if (clamped === MAT_TRUSS) this.bricks[idx].flags |= BF_TRUSS | BF_SOLID;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedFlag(flagBit: number, enabled: boolean): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (enabled) this.bricks[idx].flags |= flagBit;
      else this.bricks[idx].flags &= ~flagBit;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedMotion(axis: number, amp = 6, freq = 1.6): void {
    if (this.selectedIndices.size === 0) return;
    const cleanAxis = Math.max(0, Math.min(3, Math.floor(axis)));
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      const b = this.bricks[idx];
      if (cleanAxis > 0) {
        b.flags |= BF_MOVING;
        b.moveAxis = cleanAxis;
        b.moveAmp = clamp(Number.isFinite(amp) ? amp : 6, 0.5, 256);
        b.moveFreq = clamp(Number.isFinite(freq) ? freq : 1.6, 0.1, 20);
      } else {
        b.flags &= ~BF_MOVING;
        delete b.moveAxis;
        delete b.moveAmp;
        delete b.moveFreq;
      }
      entries.push({ idx, before, after: { ...b } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public setSelectedPhysics(patch: { density?: number; friction?: number; restitution?: number }): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      const b = this.bricks[idx];
      if (patch.density !== undefined && Number.isFinite(patch.density)) b.density = clamp(patch.density, 0.1, 100);
      if (patch.friction !== undefined && Number.isFinite(patch.friction)) b.friction = clamp(patch.friction, 0.02, 2.0);
      if (patch.restitution !== undefined && Number.isFinite(patch.restitution)) b.restitution = clamp(patch.restitution, 0, 0.95);
      entries.push({ idx, before, after: { ...b } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public copySelected(): number {
    if (this.selectedIndices.size === 0) return 0;
    const copied: SerializedBrick[] = [];
    const sorted = Array.from(this.selectedIndices).filter((i) => i >= 0 && i < this.bricks.length).sort((a, b) => a - b);
    const origToClip = new Map<number, number>();
    for (let i = 0; i < sorted.length; i++) {
      const idx = sorted[i];
      origToClip.set(idx, i);
      copied.push({ ...this.bricks[idx] });
    }
    this.clipboard = copied;
    this.clipboardJoints = [];
    for (const j of this.joints) {
      const a = origToClip.get(j.brickA);
      const b = origToClip.get(j.brickB);
      if (a !== undefined && b !== undefined) {
        this.clipboardJoints.push({ ...cloneJoint(j), brickA: a, brickB: b });
      }
    }
    this.onChange();
    return copied.length;
  }

  public pasteClipboard(offsetX = this.snapGrid * 2, offsetY = 0, offsetZ = this.snapGrid * 2): number {
    if (this.clipboard.length === 0) return 0;
    const avail = MAX_STUDIO_BRICKS - this.bricks.length;
    if (avail <= 0) return 0;
    const startIdx = this.bricks.length;
    const jointsBefore = cloneJoints(this.joints);
    const added: SerializedBrick[] = [];
    const nextSel = new Set<number>();
    for (let i = 0; i < this.clipboard.length && added.length < avail; i++) {
      const orig = this.clipboard[i];
      const copy: SerializedBrick = {
        ...orig,
        x: clamp(orig.x + offsetX, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
        y: clamp(orig.y + offsetY, STUDIO_MIN_Y, STUDIO_MAX_Y),
        z: clamp(orig.z + offsetZ, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
      };
      const ni = this.bricks.length;
      this.bricks.push(copy);
      added.push({ ...copy });
      nextSel.add(ni);
    }
    if (added.length > 0) {
      for (const cj of this.clipboardJoints) {
        if (cj.brickA < added.length && cj.brickB < added.length) {
          this.joints.push({
            ...cloneJoint(cj),
            id: this.nextJointId(),
            brickA: startIdx + cj.brickA,
            brickB: startIdx + cj.brickB,
          });
        }
      }
      this.pushDelta({
        kind: 'add',
        startIdx,
        bricks: added,
        jointsBefore,
        jointsAfter: cloneJoints(this.joints),
      });
      this.selectedIndices = nextSel;
      this.markDirty();
    }
    return added.length;
  }

  public selectAll(): number {
    this.selectedIndices.clear();
    for (let i = 0; i < this.bricks.length; i++) this.selectedIndices.add(i);
    this.onChange();
    return this.selectedIndices.size;
  }

  public invertSelection(): number {
    const next = new Set<number>();
    for (let i = 0; i < this.bricks.length; i++) {
      if (!this.selectedIndices.has(i)) next.add(i);
    }
    this.selectedIndices = next;
    this.onChange();
    return this.selectedIndices.size;
  }

  public selectByTag(tag: string, additive = false): number {
    const clean = tag.trim();
    if (!additive) this.selectedIndices.clear();
    for (let i = 0; i < this.bricks.length; i++) {
      if ((this.bricks[i].tag || '').trim() === clean) this.selectedIndices.add(i);
    }
    this.onChange();
    return this.selectedIndices.size;
  }

  public selectByColor(colorIdx: number, additive = false): number {
    if (!additive) this.selectedIndices.clear();
    for (let i = 0; i < this.bricks.length; i++) {
      if (this.bricks[i].colorIdx === colorIdx) this.selectedIndices.add(i);
    }
    this.onChange();
    return this.selectedIndices.size;
  }

  public selectByMaterial(mat: number, additive = false): number {
    if (!additive) this.selectedIndices.clear();
    for (let i = 0; i < this.bricks.length; i++) {
      if (this.bricks[i].mat === mat) this.selectedIndices.add(i);
    }
    this.onChange();
    return this.selectedIndices.size;
  }

  public selectByShape(shape: number, additive = false): number {
    if (!additive) this.selectedIndices.clear();
    for (let i = 0; i < this.bricks.length; i++) {
      if ((this.bricks[i].shape || 0) === shape) this.selectedIndices.add(i);
    }
    this.onChange();
    return this.selectedIndices.size;
  }

  public mirrorSelected(axis: 'x' | 'z'): number {
    const bb = this.selectionBounds();
    if (!bb) return 0;
    const pivot = axis === 'x' ? bb.c[0] : bb.c[2];
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      const b = this.bricks[idx];
      if (axis === 'x') {
        b.x = clamp(2 * pivot - b.x, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      } else {
        b.z = clamp(2 * pivot - b.z, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      }
      if (b.shape === SHAPE_WEDGE || b.shape === SHAPE_CORNER_WEDGE) {
        const r = (b.rotY || 0) & 3;
        if (axis === 'x') b.rotY = r === 1 ? 3 : r === 3 ? 1 : r;
        else b.rotY = r === 0 ? 2 : r === 2 ? 0 : r;
      }
      entries.push({ idx, before, after: { ...b } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
    return entries.length;
  }

  public dropSelectedToGround(): number {
    const bb = this.selectionBounds();
    if (!bb) return 0;
    const selBottom = bb.c[1] - bb.h[1];
    const selMinX = bb.c[0] - bb.h[0];
    const selMaxX = bb.c[0] + bb.h[0];
    const selMinZ = bb.c[2] - bb.h[2];
    const selMaxZ = bb.c[2] + bb.h[2];

    let targetY = -Infinity;
    for (let i = 0; i < this.bricks.length; i++) {
      if (this.selectedIndices.has(i)) continue;
      const b = this.bricks[i];
      if (!(b.flags & BF_SOLID)) continue;
      const rotOdd = ((b.rotY || 0) & 1) !== 0;
      const hx = (rotOdd ? b.sz : b.sx) * 0.5;
      const hz = (rotOdd ? b.sx : b.sz) * 0.5;
      if (b.x + hx <= selMinX + 0.01 || b.x - hx >= selMaxX - 0.01) continue;
      if (b.z + hz <= selMinZ + 0.01 || b.z - hz >= selMaxZ - 0.01) continue;
      const top = b.y + b.sy * 0.5;
      if (top <= selBottom + 0.05 && top > targetY) targetY = top;
    }
    if (targetY === -Infinity) targetY = 0;
    const dy = targetY - selBottom;
    if (Math.abs(dy) < 1e-4) return 0;

    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      this.bricks[idx].y = clamp(this.bricks[idx].y + dy, STUDIO_MIN_Y, STUDIO_MAX_Y);
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
    return entries.length;
  }

  public alignSelected(
    mode: 'minX' | 'centerX' | 'maxX' | 'minY' | 'centerY' | 'maxY' | 'minZ' | 'centerZ' | 'maxZ'
  ): number {
    if (this.selectedIndices.size < 2) return 0;
    const bb = this.selectionBounds();
    if (!bb) return 0;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      const b = this.bricks[idx];
      const rotOdd = ((b.rotY || 0) & 1) !== 0;
      const hx = (rotOdd ? b.sz : b.sx) * 0.5;
      const hy = b.sy * 0.5;
      const hz = (rotOdd ? b.sx : b.sz) * 0.5;
      if (mode === 'minX') b.x = clamp(bb.c[0] - bb.h[0] + hx, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      else if (mode === 'centerX') b.x = clamp(bb.c[0], STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      else if (mode === 'maxX') b.x = clamp(bb.c[0] + bb.h[0] - hx, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      else if (mode === 'minY') b.y = clamp(bb.c[1] - bb.h[1] + hy, STUDIO_MIN_Y, STUDIO_MAX_Y);
      else if (mode === 'centerY') b.y = clamp(bb.c[1], STUDIO_MIN_Y, STUDIO_MAX_Y);
      else if (mode === 'maxY') b.y = clamp(bb.c[1] + bb.h[1] - hy, STUDIO_MIN_Y, STUDIO_MAX_Y);
      else if (mode === 'minZ') b.z = clamp(bb.c[2] - bb.h[2] + hz, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      else if (mode === 'centerZ') b.z = clamp(bb.c[2], STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      else if (mode === 'maxZ') b.z = clamp(bb.c[2] + bb.h[2] - hz, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      entries.push({ idx, before, after: { ...b } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
    return entries.length;
  }

  public distributeSelected(axis: 'x' | 'y' | 'z'): number {
    const sel = Array.from(this.selectedIndices).filter((i) => i >= 0 && i < this.bricks.length);
    if (sel.length < 3) return 0;
    sel.sort((a, b) => this.bricks[a][axis] - this.bricks[b][axis]);
    const first = this.bricks[sel[0]][axis];
    const last = this.bricks[sel[sel.length - 1]][axis];
    const span = last - first;
    if (Math.abs(span) < 1e-4) return 0;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (let k = 1; k < sel.length - 1; k++) {
      const idx = sel[k];
      const before = { ...this.bricks[idx] };
      const val = first + (span * k) / (sel.length - 1);
      this.bricks[idx][axis] = axis === 'y'
        ? clamp(val, STUDIO_MIN_Y, STUDIO_MAX_Y)
        : clamp(val, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
    return entries.length;
  }

  public stackSelected(count: number, axis: 'x' | 'y' | 'z' = 'y', gap = 0): number {
    const bb = this.selectionBounds();
    if (!bb) return 0;
    const n = clamp(Math.round(count), 1, 30);
    const avail = MAX_STUDIO_BRICKS - this.bricks.length;
    if (avail <= 0) return 0;
    const stepSpan = (axis === 'x' ? bb.h[0] * 2 : axis === 'y' ? bb.h[1] * 2 : bb.h[2] * 2) + gap;
    const sel = Array.from(this.selectedIndices).filter((i) => i >= 0 && i < this.bricks.length);
    const startIdx = this.bricks.length;
    const added: SerializedBrick[] = [];
    const nextSel = new Set<number>();

    for (let s = 1; s <= n && added.length < avail; s++) {
      for (const idx of sel) {
        if (added.length >= avail) break;
        const orig = this.bricks[idx];
        const copy: SerializedBrick = { ...orig };
        if (axis === 'x') copy.x = clamp(orig.x + stepSpan * s, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
        else if (axis === 'y') copy.y = clamp(orig.y + stepSpan * s, STUDIO_MIN_Y, STUDIO_MAX_Y);
        else copy.z = clamp(orig.z + stepSpan * s, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
        const ni = this.bricks.length;
        this.bricks.push(copy);
        added.push({ ...copy });
        nextSel.add(ni);
      }
    }
    if (added.length > 0) {
      this.pushDelta({ kind: 'add', startIdx, bricks: added });
      this.selectedIndices = nextSel;
      this.markDirty();
    }
    return added.length;
  }

  public replaceColor(fromIdx: number, toIdx: number): number {
    const f = Math.max(0, Math.min(23, Math.floor(fromIdx)));
    const t = Math.max(0, Math.min(23, Math.floor(toIdx)));
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (let i = 0; i < this.bricks.length; i++) {
      if (this.bricks[i].colorIdx === f) {
        const before = { ...this.bricks[i] };
        this.bricks[i].colorIdx = t;
        entries.push({ idx: i, before, after: { ...this.bricks[i] } });
      }
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
    return entries.length;
  }

  public setCameraPreset(preset: 'iso' | 'top' | 'front' | 'side' | 'origin'): void {
    if (preset === 'origin') {
      this.orbitTarget = null;
      this.camX = 24;
      this.camY = 18;
      this.camZ = 28;
      this.camYaw = 0.68;
      this.camPitch = -0.45;
      this.onChange();
      return;
    }
    const bb = this.selectionBounds();
    const target: [number, number, number] = bb ? bb.c : [0, 2, 0];
    const dist = bb ? clamp(Math.max(bb.h[0], bb.h[1], bb.h[2]) * 3.4, 18, 360) : 44;
    this.orbitTarget = target;
    if (preset === 'top') {
      this.camYaw = 0;
      this.camPitch = -1.38;
    } else if (preset === 'front') {
      this.camYaw = 0;
      this.camPitch = -0.14;
    } else if (preset === 'side') {
      this.camYaw = Math.PI * 0.5;
      this.camPitch = -0.14;
    } else {
      this.camYaw = 0.68;
      this.camPitch = -0.45;
    }
    this.placeCameraOnOrbit(dist);
    this.onChange();
  }

  public runCommand(rawCmd: string): { ok: boolean; message: string } {
    const trimmed = rawCmd.trim();
    if (!trimmed) return { ok: false, message: 'Enter a command (type "help" for list).' };
    if (this.commandHistory[this.commandHistory.length - 1] !== trimmed) {
      this.commandHistory.push(trimmed);
      if (this.commandHistory.length > 50) this.commandHistory.shift();
    }
    const tokens: string[] = [];
    const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(trimmed)) !== null) tokens.push(m[1] ?? m[2] ?? m[3]);
    if (tokens.length === 0) return { ok: false, message: 'Empty command.' };

    const cmd = tokens[0].toLowerCase().replace(/^\/+/, '');
    const args = tokens.slice(1);
    const num = (idx: number, fallback = 0) => {
      const v = Number(args[idx]);
      return Number.isFinite(v) ? v : fallback;
    };
    const needSel = () => this.selectedIndices.size > 0;
    const matNames: Record<string, number> = { studded: MAT_STUDDED, smooth: MAT_SMOOTH, neon: MAT_NEON, truss: MAT_TRUSS, spawn: MAT_SPAWN, inlet: MAT_INLET, weld: MAT_WELD, glue: MAT_GLUE, universal: MAT_UNIVERSAL };
    const shapeNames: Record<string, number> = { box: SHAPE_BOX, wedge: SHAPE_WEDGE, cylinder: SHAPE_CYLINDER, cyl: SHAPE_CYLINDER, sphere: SHAPE_SPHERE, corner: SHAPE_CORNER_WEDGE };

    switch (cmd) {
      case 'help':
      case '?':
        return {
          ok: true,
          message: 'Commands: select (all|none|invert|tag|color|mat|shape), move dx dy dz, scale sx sy sz, rotate, mirror x|z, drop, align minx|cx|maxx|miny|cy|maxy|minz|cz|maxz, distribute x|y|z, copy, paste, dup, stack n [axis] [gap], array nx ny nz [gap], color id, recolor from to, mat name, shape name, tag name|clear, prompt text|clear, alpha 0..1, solid|anchor|kill|bounce|vanish|destruct|water|seat|truss on|off, motion off|x|y|z [amp] [freq], joint weld|hinge|spring|rope [param], unjoint, tp x y z, cam iso|top|front|side|origin, focus, snap v, killplane y, delete, stats, undo, redo',
        };
      case 'stats': {
        const tags = this.getTagCounts().length;
        const dyn = this.bricks.filter((b) => b.anchored === false || !!(b.flags & BF_DYNAMIC)).length;
        return { ok: true, message: `${this.bricks.length} bricks (${this.selectedIndices.size} selected) · ${tags} tags · ${dyn} unanchored · ${this.joints.length} joints · ${this.scripts.length} scripts` };
      }
      case 'undo':
        this.undo();
        return { ok: true, message: 'Undid last action.' };
      case 'redo':
        this.redo();
        return { ok: true, message: 'Redid action.' };
      case 'select':
      case 'sel': {
        const sub = (args[0] || '').toLowerCase();
        if (sub === 'all') return { ok: true, message: `Selected all ${this.selectAll()} bricks.` };
        if (sub === 'none' || sub === 'clear') {
          this.selectedIndices.clear();
          this.onChange();
          return { ok: true, message: 'Cleared selection.' };
        }
        if (sub === 'invert') return { ok: true, message: `Inverted selection (${this.invertSelection()} bricks).` };
        if (sub === 'tag' && args[1]) return { ok: true, message: `Selected ${this.selectByTag(args[1])} bricks with tag "${args[1]}".` };
        if (sub === 'color') {
          const cid = args[1] !== undefined ? Math.max(0, Math.min(23, Math.floor(num(1, this.colorIdx)))) : (this.bricks[this.selectedIdx]?.colorIdx ?? this.colorIdx);
          return { ok: true, message: `Selected ${this.selectByColor(cid)} bricks of color #${cid}.` };
        }
        if (sub === 'mat' && args[1] && matNames[args[1].toLowerCase()] !== undefined) {
          return { ok: true, message: `Selected ${this.selectByMaterial(matNames[args[1].toLowerCase()])} bricks.` };
        }
        if (sub === 'shape' && args[1] && shapeNames[args[1].toLowerCase()] !== undefined) {
          return { ok: true, message: `Selected ${this.selectByShape(shapeNames[args[1].toLowerCase()])} bricks.` };
        }
        return { ok: false, message: 'Usage: select all|none|invert|tag <t>|color [0..23]|mat <name>|shape <name>' };
      }
      case 'move':
      case 'offset': {
        if (!needSel()) return { ok: false, message: 'No bricks selected.' };
        const dx = num(0, 0), dy = num(1, 0), dz = num(2, 0);
        const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
        for (const idx of this.selectedIndices) {
          const b = this.bricks[idx];
          if (!b) continue;
          const before = { ...b };
          b.x = clamp(b.x + dx, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
          b.y = clamp(b.y + dy, STUDIO_MIN_Y, STUDIO_MAX_Y);
          b.z = clamp(b.z + dz, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
          entries.push({ idx, before, after: { ...b } });
        }
        if (entries.length > 0) this.commitModify(entries);
        return { ok: true, message: `Moved ${entries.length} part(s) by (${dx}, ${dy}, ${dz}).` };
      }
      case 'scale':
      case 'size': {
        if (!needSel()) return { ok: false, message: 'No bricks selected.' };
        const sx = clamp(num(0, 4), 0.2, 1024);
        const sy = args[1] !== undefined ? clamp(num(1, 4), 0.2, 1024) : sx;
        const sz = args[2] !== undefined ? clamp(num(2, 4), 0.2, 1024) : sx;
        const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
        for (const idx of this.selectedIndices) {
          const b = this.bricks[idx];
          if (!b) continue;
          const before = { ...b };
          b.sx = sx; b.sy = sy; b.sz = sz;
          entries.push({ idx, before, after: { ...b } });
        }
        if (entries.length > 0) this.commitModify(entries);
        return { ok: true, message: `Scaled ${entries.length} part(s) to ${sx}×${sy}×${sz}.` };
      }
      case 'rotate':
      case 'rot': {
        const turns = Math.max(1, Math.min(3, Math.round(num(0, 1))));
        for (let k = 0; k < turns; k++) this.rotateSelected();
        return { ok: true, message: `Rotated ${turns * 90}°.` };
      }
      case 'mirror':
      case 'flip': {
        const ax = (args[0] || 'x').toLowerCase() === 'z' ? 'z' : 'x';
        const n = this.mirrorSelected(ax);
        return n > 0 ? { ok: true, message: `Mirrored ${n} part(s) across ${ax.toUpperCase()}.` } : { ok: false, message: 'No parts selected.' };
      }
      case 'drop':
      case 'ground': {
        if (!needSel()) return { ok: false, message: 'No parts selected.' };
        const n = this.dropSelectedToGround();
        return { ok: true, message: n > 0 ? `Dropped ${n} part(s) to surface below.` : 'Already resting on surface.' };
      }
      case 'align': {
        const map: Record<string, Parameters<RoadblocksStudioEngine['alignSelected']>[0]> = {
          minx: 'minX', cx: 'centerX', centerx: 'centerX', maxx: 'maxX',
          miny: 'minY', cy: 'centerY', centery: 'centerY', maxy: 'maxY', floor: 'minY',
          minz: 'minZ', cz: 'centerZ', centerz: 'centerZ', maxz: 'maxZ',
        };
        const mode = map[(args[0] || 'miny').toLowerCase()];
        if (!mode) return { ok: false, message: 'Usage: align minx|cx|maxx|miny|cy|maxy|minz|cz|maxz' };
        const n = this.alignSelected(mode);
        return n > 0 ? { ok: true, message: `Aligned ${n} part(s) to ${mode}.` } : { ok: false, message: 'Select 2+ parts to align.' };
      }
      case 'distribute':
      case 'space': {
        const ax = (args[0] || 'x').toLowerCase();
        if (ax !== 'x' && ax !== 'y' && ax !== 'z') return { ok: false, message: 'Usage: distribute x|y|z' };
        const n = this.distributeSelected(ax);
        return n > 0 ? { ok: true, message: `Distributed ${n} interior parts along ${ax.toUpperCase()}.` } : { ok: false, message: 'Select 3+ parts with span > 0.' };
      }
      case 'copy':
        return { ok: true, message: `Copied ${this.copySelected()} part(s) to clipboard.` };
      case 'paste':
        return { ok: true, message: `Pasted ${this.pasteClipboard()} part(s).` };
      case 'dup':
      case 'clone':
        this.duplicateSelected();
        return { ok: true, message: `Cloned ${this.selectedIndices.size} part(s).` };
      case 'stack': {
        const cnt = Math.max(1, Math.min(30, Math.round(num(0, 1))));
        const rawAx = (args[1] || 'y').toLowerCase();
        const ax: 'x' | 'y' | 'z' = rawAx === 'x' || rawAx === 'z' ? rawAx : 'y';
        const gap = num(2, 0);
        const n = this.stackSelected(cnt, ax, gap);
        return n > 0 ? { ok: true, message: `Stacked ${n} brick(s) along ${ax.toUpperCase()}.` } : { ok: false, message: 'Select brick(s) to stack.' };
      }
      case 'array':
      case 'fill': {
        const nx = num(0, 2), ny = num(1, 1), nz = num(2, 1), gap = num(3, 0);
        const n = this.boxFillGrid(nx, ny, nz, gap);
        return { ok: true, message: `Generated ${n} array brick(s).` };
      }
      case 'color': {
        const cid = Math.max(0, Math.min(23, Math.floor(num(0, this.colorIdx))));
        this.paintSelected(cid);
        return { ok: true, message: `Set color #${cid}.` };
      }
      case 'recolor': {
        if (args.length < 2) return { ok: false, message: 'Usage: recolor <fromIdx> <toIdx>' };
        const n = this.replaceColor(num(0, 0), num(1, 0));
        return { ok: true, message: `Recolored ${n} brick(s).` };
      }
      case 'mat':
      case 'material': {
        const mIdx = args[0] && matNames[args[0].toLowerCase()] !== undefined ? matNames[args[0].toLowerCase()] : -1;
        if (mIdx < 0) return { ok: false, message: 'Materials: studded, smooth, neon, truss, spawn, inlet, weld, glue, universal' };
        this.setSelectedMaterial(mIdx);
        return { ok: true, message: `Applied material "${args[0]}".` };
      }
      case 'shape': {
        const sIdx = args[0] && shapeNames[args[0].toLowerCase()] !== undefined ? shapeNames[args[0].toLowerCase()] : -1;
        if (sIdx < 0) return { ok: false, message: 'Shapes: box, wedge, cylinder, sphere, corner' };
        this.setSelectedShape(sIdx);
        return { ok: true, message: `Set shape "${args[0]}".` };
      }
      case 'tag': {
        if (!needSel()) return { ok: false, message: 'No parts selected.' };
        const t = !args[0] || args[0].toLowerCase() === 'clear' ? '' : args[0];
        this.setSelectedTag(t);
        return { ok: true, message: t ? `Tagged selection "${t}".` : 'Cleared tag on selection.' };
      }
      case 'prompt': {
        if (!needSel()) return { ok: false, message: 'No parts selected.' };
        const p = !args[0] || args[0].toLowerCase() === 'clear' ? '' : args.join(' ');
        this.setSelectedPrompt(p);
        return { ok: true, message: p ? `Set prompt "${p}".` : 'Cleared prompt.' };
      }
      case 'alpha':
        if (!needSel()) return { ok: false, message: 'No parts selected.' };
        this.setSelectedAlpha(num(0, 1));
        return { ok: true, message: `Set alpha to ${clamp(num(0, 1), 0.1, 1).toFixed(2)}.` };
      case 'solid':
      case 'anchor':
      case 'unanchor':
      case 'kill':
      case 'bounce':
      case 'vanish':
      case 'destruct':
      case 'water':
      case 'seat':
      case 'truss': {
        if (!needSel()) return { ok: false, message: 'No parts selected.' };
        const toggle = cmd === 'unanchor' ? false : (args[0] ? !['off', 'false', '0'].includes(args[0].toLowerCase()) : true);
        if (cmd === 'solid') this.setSelectedSolid(toggle);
        else if (cmd === 'anchor' || cmd === 'unanchor') this.setSelectedAnchored(toggle);
        else if (cmd === 'water') this.setSelectedWater(toggle);
        else if (cmd === 'seat') this.setSelectedSeat(toggle);
        else if (cmd === 'truss') this.setSelectedTruss(toggle);
        else if (cmd === 'kill') this.setSelectedFlag(BF_KILL, toggle);
        else if (cmd === 'bounce') this.setSelectedFlag(BF_BOUNCE, toggle);
        else if (cmd === 'vanish') this.setSelectedFlag(BF_VANISHING, toggle);
        else if (cmd === 'destruct') this.setSelectedFlag(BF_DESTRUCTIBLE, toggle);
        return { ok: true, message: `Set ${cmd} = ${toggle} on ${this.selectedIndices.size} part(s).` };
      }
      case 'clickable':
      case 'clickdetector': {
        if (!needSel()) return { ok: false, message: 'No parts selected.' };
        const on = args[0] ? !['off', 'false', '0'].includes(args[0].toLowerCase()) : true;
        const dist = num(1, 32);
        this.setSelectedClickable(on, dist);
        return { ok: true, message: on ? `Enabled ClickDetector (maxDist=${clamp(dist, 2, 256)}) on selection.` : 'Disabled ClickDetector on selection.' };
      }
      case 'motion': {
        if (!needSel()) return { ok: false, message: 'No parts selected.' };
        const axMap: Record<string, number> = { off: 0, none: 0, x: 1, y: 2, z: 3 };
        const ax = axMap[(args[0] || 'off').toLowerCase()];
        if (ax === undefined) return { ok: false, message: 'Usage: motion off|x|y|z [amp] [freq]' };
        this.setSelectedMotion(ax, num(1, 6), num(2, 1.6));
        return { ok: true, message: ax === 0 ? 'Cleared moving platform motion.' : `Set motion along ${args[0].toUpperCase()}.` };
      }
      case 'joint': {
        const jt = (args[0] || 'weld').toLowerCase() as JointType;
        if (!['weld', 'hinge', 'motor', 'spring', 'rope'].includes(jt)) return { ok: false, message: 'Joints: weld, hinge, motor, spring, rope' };
        const defaultParam = jt === 'motor' ? 22 : jt === 'hinge' ? 6 : jt === 'rope' ? 0 : jt === 'spring' ? 120 : 250;
        const n = this.addJointBetweenSelected(jt, num(1, defaultParam));
        return n > 0 ? { ok: true, message: `Created ${n} ${jt} joint(s).` } : { ok: false, message: 'Select 2+ parts to joint.' };
      }
      case 'unjoint':
        return { ok: true, message: `Removed ${this.removeJointsForSelected()} joint(s).` };
      case 'tp': {
        this.orbitTarget = null;
        this.camX = clamp(num(0, 0), STUDIO_MIN_XZ - 200, STUDIO_MAX_XZ + 200);
        this.camY = clamp(num(1, 18), STUDIO_MIN_Y - 100, STUDIO_MAX_Y + 200);
        this.camZ = clamp(num(2, 24), STUDIO_MIN_XZ - 200, STUDIO_MAX_XZ + 200);
        this.onChange();
        return { ok: true, message: `Moved camera to (${this.camX}, ${this.camY}, ${this.camZ}).` };
      }
      case 'cam': {
        const preset = (args[0] || 'iso').toLowerCase() as 'iso' | 'top' | 'front' | 'side' | 'origin';
        if (!['iso', 'top', 'front', 'side', 'origin'].includes(preset)) return { ok: false, message: 'Usage: cam iso|top|front|side|origin' };
        this.setCameraPreset(preset);
        return { ok: true, message: `Camera preset: ${preset}.` };
      }
      case 'focus':
        this.focusSelected();
        return { ok: true, message: 'Focused selection.' };
      case 'snap':
        this.snapGrid = clamp(num(0, 1), 0.25, 16);
        this.onChange();
        return { ok: true, message: `Snap set to ${this.snapGrid}.` };
      case 'killplane':
        this.killPlaneY = clamp(num(0, -28), -256, 256);
        this.onChange();
        return { ok: true, message: `KillPlane Y set to ${this.killPlaneY}.` };
      case 'delete':
      case 'del': {
        const count = this.selectedIndices.size;
        this.deleteSelected();
        return { ok: true, message: `Deleted ${count} brick(s).` };
      }
      default:
        return { ok: false, message: `Unknown command "${cmd}". Type "help" for commands.` };
    }
  }

  /** Inspector numeric edit: sets one position/size field on every selected part (undoable). */
  public setSelectedField(field: 'x' | 'y' | 'z' | 'sx' | 'sy' | 'sz', value: number): void {
    if (this.selectedIndices.size === 0 || !Number.isFinite(value)) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      const b = this.bricks[idx];
      if (field === 'x' || field === 'z') b[field] = clamp(value, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      else if (field === 'y') b.y = clamp(value, STUDIO_MIN_Y, STUDIO_MAX_Y);
      else b[field] = clamp(value, 0.2, 1024);
      entries.push({ idx, before, after: { ...b } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public duplicateSelected(): void {
    if (this.selectedIndices.size === 0) return;
    const avail = MAX_STUDIO_BRICKS - this.bricks.length;
    if (avail <= 0) return;
    const startIdx = this.bricks.length;
    const jointsBefore = cloneJoints(this.joints);
    const added: SerializedBrick[] = [];
    const nextSel = new Set<number>();
    const origToCopy = new Map<number, number>();
    for (const idx of this.selectedIndices) {
      if (added.length >= avail || idx < 0 || idx >= this.bricks.length) continue;
      const orig = this.bricks[idx];
      const copy: SerializedBrick = { ...orig, x: clamp(orig.x + this.snapGrid * 2, STUDIO_MIN_XZ, STUDIO_MAX_XZ) };
      const ni = this.bricks.length;
      this.bricks.push(copy);
      added.push({ ...copy });
      nextSel.add(ni);
      origToCopy.set(idx, ni);
    }
    if (added.length > 0) {
      for (const j of jointsBefore) {
        const na = origToCopy.get(j.brickA);
        const nb = origToCopy.get(j.brickB);
        if (na !== undefined && nb !== undefined) {
          this.joints.push({
            ...cloneJoint(j),
            id: this.nextJointId(),
            brickA: na,
            brickB: nb,
          });
        }
      }
      this.pushDelta({
        kind: 'add',
        startIdx,
        bricks: added,
        jointsBefore,
        jointsAfter: cloneJoints(this.joints),
      });
      this.selectedIndices = nextSel;
      this.markDirty();
    }
  }

  public rotateSelected(): void {
    if (this.selectedIndices.size === 0) {
      if (this.tool === 'place') {
        this.placeRotY = (this.placeRotY + 1) & 3;
        this.onChange();
      }
      return;
    }
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    const dqY = Math.SQRT1_2;
    const dqW = Math.SQRT1_2;
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = cloneBrick(this.bricks[idx]);
      const nextRot = ((before.rotY || 0) + 1) & 3;
      if (before.quat && before.quat.length === 4) {
        const [qx, qy, qz, qw] = before.quat;
        let nx = dqW * qx + dqY * qz;
        let ny = dqW * qy + dqY * qw;
        let nz = dqW * qz - dqY * qx;
        let nw = dqW * qw - dqY * qy;
        const len = Math.hypot(nx, ny, nz, nw) || 1;
        nx /= len; ny /= len; nz /= len; nw /= len;
        this.bricks[idx] = {
          ...before,
          rotY: nextRot,
          quat: [Number(nx.toFixed(5)), Number(ny.toFixed(5)), Number(nz.toFixed(5)), Number(nw.toFixed(5))],
        };
      } else {
        this.bricks[idx] = { ...before, rotY: nextRot };
      }
      entries.push({ idx, before, after: cloneBrick(this.bricks[idx]) });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public deleteSelected(): void {
    if (this.selectedIndices.size === 0) return;
    const sorted = Array.from(this.selectedIndices).filter((i) => i >= 0 && i < this.bricks.length).sort((a, b) => a - b);
    if (sorted.length === 0) return;
    const entries = sorted.map((idx) => ({ idx, brick: { ...this.bricks[idx] } }));
    const jointsBefore = cloneJoints(this.joints);
    const deletedSet = new Set(sorted);
    const oldToNew = new Map<number, number>();
    let newIdx = 0;
    for (let i = 0; i < this.bricks.length; i++) {
      if (!deletedSet.has(i)) {
        oldToNew.set(i, newIdx++);
      }
    }
    for (let i = sorted.length - 1; i >= 0; i--) {
      this.bricks.splice(sorted[i], 1);
    }
    const remappedJoints: JointDef[] = [];
    for (const j of this.joints) {
      const na = oldToNew.get(j.brickA);
      const nb = oldToNew.get(j.brickB);
      if (na !== undefined && nb !== undefined) {
        remappedJoints.push({ ...cloneJoint(j), brickA: na, brickB: nb });
      }
    }
    this.joints = remappedJoints;
    this.pushDelta({ kind: 'remove', entries, jointsBefore, jointsAfter: cloneJoints(this.joints) });
    this.selectedIndices.clear();
    this.markDirty();
  }

  /** Frames the selection (keeping the current view angle) and makes it the camera's orbit pivot. */
  public selectBrickByIndex(idx: number, additive = false): void {
    if (idx < 0 || idx >= this.bricks.length) return;
    if (!additive) this.selectedIndices.clear();
    this.selectedIndices.add(idx);
    this.onChange();
  }

  public rotateSelectedAxis(axis: 0 | 1 | 2, deg: number): void {
    if (this.selectedIndices.size === 0 || !Number.isFinite(deg) || deg === 0) return;
    const rad = (deg * Math.PI) / 180;
    const half = rad * 0.5;
    const sh = Math.sin(half);
    const ch = Math.cos(half);
    const dqX = axis === 0 ? sh : 0;
    const dqY = axis === 1 ? sh : 0;
    const dqZ = axis === 2 ? sh : 0;
    const dqW = ch;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      const b = this.bricks[idx];
      if (!b) continue;
      const before = { ...b, quat: b.quat ? ([...b.quat] as [number, number, number, number]) : undefined };
      let qx = 0, qy = 0, qz = 0, qw = 1;
      if (b.quat && b.quat.length === 4) {
        [qx, qy, qz, qw] = b.quat;
      } else if (b.rotY) {
        const ry = (b.rotY * Math.PI) * 0.25;
        qy = Math.sin(ry);
        qw = Math.cos(ry);
      }
      // qNew = dq * q
      let nx = dqW * qx + dqX * qw + dqY * qz - dqZ * qy;
      let ny = dqW * qy - dqX * qz + dqY * qw + dqZ * qx;
      let nz = dqW * qz + dqX * qy - dqY * qx + dqZ * qw;
      let nw = dqW * qw - dqX * qx - dqY * qy - dqZ * qz;
      const len = Math.hypot(nx, ny, nz, nw) || 1;
      nx /= len; ny /= len; nz /= len; nw /= len;
      b.quat = [Number(nx.toFixed(5)), Number(ny.toFixed(5)), Number(nz.toFixed(5)), Number(nw.toFixed(5))];
      entries.push({ idx, before, after: { ...b, quat: [...b.quat] as [number, number, number, number] } });
    }
    if (entries.length > 0) {
      this.commitModify(entries);
    }
  }

  public focusSelected(): void {
    const bb = this.selectionBounds();
    if (!bb) return;
    this.orbitTarget = bb.c;
    if (this.camPitch > -0.15) this.camPitch = -0.45; // look down at the part rather than skimming the ground
    this.placeCameraOnOrbit(clamp(Math.max(bb.h[0], bb.h[1], bb.h[2]) * 3.2, 12, 300));
    this.onChange();
  }

  /** Puts the camera `dist` units behind its view direction from the orbit pivot (so it keeps looking at it). */
  private placeCameraOnOrbit(dist: number): void {
    const t = this.orbitTarget;
    if (!t) return;
    const fX = -Math.sin(this.camYaw) * Math.cos(this.camPitch);
    const fY = Math.sin(this.camPitch);
    const fZ = -Math.cos(this.camYaw) * Math.cos(this.camPitch);
    this.camX = t[0] - fX * dist;
    this.camY = t[1] - fY * dist;
    this.camZ = t[2] - fZ * dist;
  }

  private orbitDistance(): number {
    const t = this.orbitTarget;
    return t ? Math.hypot(this.camX - t[0], this.camY - t[1], this.camZ - t[2]) : 0;
  }

  public captureThumbnail(): { camera: StudioCameraPose; dataUrl: string } {
    const dirX = -Math.sin(this.camYaw) * Math.cos(this.camPitch);
    const dirY = Math.sin(this.camPitch);
    const dirZ = -Math.cos(this.camYaw) * Math.cos(this.camPitch);
    const cam: StudioCameraPose = {
      eye: [+this.camX.toFixed(2), +this.camY.toFixed(2), +this.camZ.toFixed(2)],
      target: [+(this.camX + dirX * 20).toFixed(2), +(this.camY + dirY * 20).toFixed(2), +(this.camZ + dirZ * 20).toFixed(2)],
    };
    this.thumbCamera = cam;
    const dataUrl = renderCustomPlaceThumb(this.bricks, cam.eye, cam.target);
    return { camera: cam, dataUrl };
  }

  private snap(v: number): number {
    return Math.round(v / this.snapGrid) * this.snapGrid;
  }

  private screenRay(clientX: number, clientY: number): { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number } {
    const rect = this.canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = 1 - ((clientY - rect.top) / Math.max(1, rect.height)) * 2;
    const inv = this.invViewProjMat;
    const tx = inv[0] * nx + inv[4] * ny + inv[8] * 1 + inv[12];
    const ty = inv[1] * nx + inv[5] * ny + inv[9] * 1 + inv[13];
    const tz = inv[2] * nx + inv[6] * ny + inv[10] * 1 + inv[14];
    const tw = inv[3] * nx + inv[7] * ny + inv[11] * 1 + inv[15] || 1;
    const fx = tx / tw - this.camX;
    const fy = ty / tw - this.camY;
    const fz = tz / tw - this.camZ;
    const len = Math.hypot(fx, fy, fz) || 1;
    return { ox: this.camX, oy: this.camY, oz: this.camZ, dx: fx / len, dy: fy / len, dz: fz / len };
  }

  private raycastBricks(ray: { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }): { idx: number; t: number; nx: number; ny: number; nz: number } | null {
    let bestT = 1e9;
    let bestIdx = -1;
    let bnx = 0, bny = 1, bnz = 0;

    for (let i = 0; i < this.bricks.length; i++) {
      const b = this.bricks[i];
      if (b.quat && b.quat.length === 4) {
        let [qx, qy, qz, qw] = b.quat;
        const qlen = Math.hypot(qx, qy, qz, qw) || 1;
        qx /= qlen; qy /= qlen; qz /= qlen; qw /= qlen;
        const r00 = 1 - 2 * (qy * qy + qz * qz);
        const r01 = 2 * (qx * qy - qz * qw);
        const r02 = 2 * (qx * qz + qy * qw);
        const r10 = 2 * (qx * qy + qz * qw);
        const r11 = 1 - 2 * (qx * qx + qz * qz);
        const r12 = 2 * (qy * qz - qx * qw);
        const r20 = 2 * (qx * qz - qy * qw);
        const r21 = 2 * (qy * qz + qx * qw);
        const r22 = 1 - 2 * (qx * qx + qy * qy);
        const relOx = ray.ox - b.x, relOy = ray.oy - b.y, relOz = ray.oz - b.z;
        const lox = r00 * relOx + r10 * relOy + r20 * relOz;
        const loy = r01 * relOx + r11 * relOy + r21 * relOz;
        const loz = r02 * relOx + r12 * relOy + r22 * relOz;
        const ldx = r00 * ray.dx + r10 * ray.dy + r20 * ray.dz;
        const ldy = r01 * ray.dx + r11 * ray.dy + r21 * ray.dz;
        const ldz = r02 * ray.dx + r12 * ray.dy + r22 * ray.dz;
        const lx = b.sx * 0.5, ly = b.sy * 0.5, lz = b.sz * 0.5;
        const invX = ldx !== 0 ? 1 / ldx : 1e9;
        const invY = ldy !== 0 ? 1 / ldy : 1e9;
        const invZ = ldz !== 0 ? 1 / ldz : 1e9;
        const t1 = (-lx - lox) * invX, t2 = (lx - lox) * invX;
        const t3 = (-ly - loy) * invY, t4 = (ly - loy) * invY;
        const t5 = (-lz - loz) * invZ, t6 = (lz - loz) * invZ;
        const tmin = Math.max(Math.min(t1, t2), Math.min(t3, t4), Math.min(t5, t6));
        const tmax = Math.min(Math.max(t1, t2), Math.max(t3, t4), Math.max(t5, t6));
        if (tmax >= 0 && tmin <= tmax && tmin > 0 && tmin < bestT) {
          bestT = tmin;
          bestIdx = i;
          const px = lox + ldx * tmin;
          const py = loy + ldy * tmin;
          const pz = loz + ldz * tmin;
          const ex = Math.abs(px / Math.max(0.01, lx));
          const ey = Math.abs(py / Math.max(0.01, ly));
          const ez = Math.abs(pz / Math.max(0.01, lz));
          let lnx = 0, lny = 0, lnz = 0;
          if (ey >= ex && ey >= ez) lny = py > 0 ? 1 : -1;
          else if (ex >= ez) lnx = px > 0 ? 1 : -1;
          else lnz = pz > 0 ? 1 : -1;
          bnx = r00 * lnx + r01 * lny + r02 * lnz;
          bny = r10 * lnx + r11 * lny + r12 * lnz;
          bnz = r20 * lnx + r21 * lny + r22 * lnz;
        }
        continue;
      }

      const rotOdd = ((b.rotY || 0) & 1) !== 0;
      const hx = (rotOdd ? b.sz : b.sx) * 0.5;
      const hy = b.sy * 0.5;
      const hz = (rotOdd ? b.sx : b.sz) * 0.5;
      const minX = b.x - hx, maxX = b.x + hx;
      const minY = b.y - hy, maxY = b.y + hy;
      const minZ = b.z - hz, maxZ = b.z + hz;

      const invX = ray.dx !== 0 ? 1 / ray.dx : 1e9;
      const invY = ray.dy !== 0 ? 1 / ray.dy : 1e9;
      const invZ = ray.dz !== 0 ? 1 / ray.dz : 1e9;

      const t1 = (minX - ray.ox) * invX, t2 = (maxX - ray.ox) * invX;
      const t3 = (minY - ray.oy) * invY, t4 = (maxY - ray.oy) * invY;
      const t5 = (minZ - ray.oz) * invZ, t6 = (maxZ - ray.oz) * invZ;

      const tmin = Math.max(Math.min(t1, t2), Math.min(t3, t4), Math.min(t5, t6));
      const tmax = Math.min(Math.max(t1, t2), Math.max(t3, t4), Math.max(t5, t6));

      if (tmax >= 0 && tmin <= tmax && tmin > 0 && tmin < bestT) {
        bestT = tmin;
        bestIdx = i;
        const hpx = ray.ox + ray.dx * tmin;
        const hpy = ray.oy + ray.dy * tmin;
        const hpz = ray.oz + ray.dz * tmin;
        const ex = Math.abs((hpx - b.x) / Math.max(0.01, hx));
        const ey = Math.abs((hpy - b.y) / Math.max(0.01, hy));
        const ez = Math.abs((hpz - b.z) / Math.max(0.01, hz));
        if (ey >= ex && ey >= ez) { bnx = 0; bny = hpy > b.y ? 1 : -1; bnz = 0; }
        else if (ex >= ez) { bnx = hpx > b.x ? 1 : -1; bny = 0; bnz = 0; }
        else { bnx = 0; bny = 0; bnz = hpz > b.z ? 1 : -1; }
      }
    }
    return bestIdx >= 0 ? { idx: bestIdx, t: bestT, nx: bnx, ny: bny, nz: bnz } : null;
  }

  // ---------- Drag gizmo ----------

  private selectionBounds(): { c: [number, number, number]; h: [number, number, number] } | null {
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const idx of this.selectedIndices) {
      const b = this.bricks[idx];
      if (!b) continue;
      const [hx, hy, hz] = brickWorldHalfExtents(b);
      minX = Math.min(minX, b.x - hx); maxX = Math.max(maxX, b.x + hx);
      minY = Math.min(minY, b.y - hy); maxY = Math.max(maxY, b.y + hy);
      minZ = Math.min(minZ, b.z - hz); maxZ = Math.max(maxZ, b.z + hz);
    }
    if (minX === Infinity) return null;
    return {
      c: [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5],
      h: [(maxX - minX) * 0.5, (maxY - minY) * 0.5, (maxZ - minZ) * 0.5],
    };
  }

  /** Handle size in world units, kept roughly constant on screen. */
  private gizmoScale(c: readonly number[]): number {
    return clamp(Math.hypot(this.camX - c[0], this.camY - c[1], this.camZ - c[2]) * 0.045, 0.5, 6);
  }

  private gizmoActive(): boolean {
    return (this.tool === 'move' || this.tool === 'resize' || this.tool === 'rotate') && this.selectedIndices.size > 0;
  }

  /** Move: arrow segment [p0,p1]; Resize: handle center p0. */
  private handleGeom(hd: GizmoHandle, c: readonly number[], h: readonly number[], s: number): { p0: [number, number, number]; p1: [number, number, number] } {
    const dir: [number, number, number] = [0, 0, 0];
    dir[hd.axis] = hd.sign;
    const start = h[hd.axis] + (this.tool === 'move' ? 0.4 : 0.55) * s;
    const end = start + 2.3 * s;
    return {
      p0: [c[0] + dir[0] * start, c[1] + dir[1] * start, c[2] + dir[2] * start],
      p1: [c[0] + dir[0] * end, c[1] + dir[1] * end, c[2] + dir[2] * end],
    };
  }

  private raySegDist(ray: StudioRay, p0: readonly number[], p1: readonly number[]): number {
    const ux0 = p1[0] - p0[0], uy0 = p1[1] - p0[1], uz0 = p1[2] - p0[2];
    const len = Math.hypot(ux0, uy0, uz0);
    const ux = len > 0 ? ux0 / len : 0, uy = len > 0 ? uy0 / len : 0, uz = len > 0 ? uz0 / len : 0;
    const wx = p0[0] - ray.ox, wy = p0[1] - ray.oy, wz = p0[2] - ray.oz;
    const b = ux * ray.dx + uy * ray.dy + uz * ray.dz;
    const d = ux * wx + uy * wy + uz * wz;
    const e = ray.dx * wx + ray.dy * wy + ray.dz * wz;
    const den = 1 - b * b;
    const sc = clamp(den > 1e-6 ? (b * e - d) / den : 0, 0, len);
    const px = p0[0] + ux * sc, py = p0[1] + uy * sc, pz = p0[2] + uz * sc;
    const t = Math.max(0, (px - ray.ox) * ray.dx + (py - ray.oy) * ray.dy + (pz - ray.oz) * ray.dz);
    return Math.hypot(px - (ray.ox + ray.dx * t), py - (ray.oy + ray.dy * t), pz - (ray.oz + ray.dz * t));
  }

  private pickHandle(ray: StudioRay): GizmoHandle | null {
    if (!this.gizmoActive()) return null;
    const bb = this.selectionBounds();
    if (!bb) return null;
    const s = this.gizmoScale(bb.c);
    let best: GizmoHandle | null = null;
    let bestD = Infinity;
    for (const axis of [0, 1, 2] as const) {
      for (const sign of [1, -1] as const) {
        const hd: GizmoHandle = { axis, sign };
        const g = this.handleGeom(hd, bb.c, bb.h, s);
        const d = this.raySegDist(ray, g.p0, this.tool === 'move' ? g.p1 : g.p0);
        if (d < 0.42 * s && d < bestD) { bestD = d; best = hd; }
      }
    }
    return best;
  }

  /** Parameter along the world axis line through c closest to the mouse ray (null when looking straight down the axis). */
  private axisParam(ray: StudioRay, c: readonly number[], axis: number): number | null {
    const rd = [ray.dx, ray.dy, ray.dz];
    const w = [c[0] - ray.ox, c[1] - ray.oy, c[2] - ray.oz];
    const b = rd[axis];
    const e = rd[0] * w[0] + rd[1] * w[1] + rd[2] * w[2];
    const den = 1 - b * b;
    if (den < 1e-3) return null;
    return (b * e - w[axis]) / den;
  }

  private beginDrag(mode: DragState['mode'], handle: GizmoHandle | null, ray: StudioRay, hitPoint?: [number, number, number]): boolean {
    const before = new Map<number, SerializedBrick>();
    for (const idx of this.selectedIndices) if (this.bricks[idx]) before.set(idx, cloneBrick(this.bricks[idx]));
    if (before.size === 0) return false;
    let startS = 0;
    if (handle) {
      const bb = this.selectionBounds();
      const sp = bb ? this.axisParam(ray, bb.c, handle.axis) : null;
      if (sp === null || !bb) return false;
      startS = sp;
      this.dragAxisOrigin = bb.c;
    }
    this.drag = {
      mode, handle, startS,
      startX: hitPoint ? hitPoint[0] : 0,
      startZ: hitPoint ? hitPoint[2] : 0,
      planeY: hitPoint ? hitPoint[1] : 0,
      before,
    };
    this.canvas.style.cursor = 'grabbing';
    return true;
  }

  private applyDrag(ray: StudioRay): void {
    const dr = this.drag;
    if (!dr) return;
    let info = '';
    if (dr.mode === 'plane') {
      if (Math.abs(ray.dy) < 1e-4) return;
      const t = (dr.planeY - ray.oy) / ray.dy;
      if (t <= 0) return;
      const dx = this.snap(ray.ox + ray.dx * t - dr.startX);
      const dz = this.snap(ray.oz + ray.dz * t - dr.startZ);
      for (const [idx, b0] of dr.before) {
        const b = this.bricks[idx];
        if (!b) continue;
        b.x = clamp(b0.x + dx, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
        b.z = clamp(b0.z + dz, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      }
      info = 'Move X ' + (dx >= 0 ? '+' : '') + dx + ' · Z ' + (dz >= 0 ? '+' : '') + dz;
    } else if (dr.handle) {
      const sNow = this.axisParam(ray, this.dragAxisOrigin, dr.handle.axis);
      if (sNow === null) return;
      const axis = dr.handle.axis;
      const key = (['x', 'y', 'z'] as const)[axis];
      const label = 'XYZ'[axis];
      if (dr.mode === 'move') {
        const delta = this.snap(sNow - dr.startS);
        const lo = axis === 1 ? STUDIO_MIN_Y : STUDIO_MIN_XZ;
        const hi = axis === 1 ? STUDIO_MAX_Y : STUDIO_MAX_XZ;
        for (const [idx, b0] of dr.before) {
          const b = this.bricks[idx];
          if (b) b[key] = clamp(b0[key] + delta, lo, hi);
        }
        info = 'Move ' + label + ' ' + (delta >= 0 ? '+' : '') + delta;
      } else if (dr.mode === 'rotate') {
        const deg = Math.round(((sNow - dr.startS) * 18) / 15) * 15;
        const rad = (deg * Math.PI) / 180;
        const half = rad * 0.5;
        const sh = Math.sin(half);
        const ch = Math.cos(half);
        const dqX = axis === 0 ? sh : 0;
        const dqY = axis === 1 ? sh : 0;
        const dqZ = axis === 2 ? sh : 0;
        const dqW = ch;
        for (const [idx, b0] of dr.before) {
          const b = this.bricks[idx];
          if (!b) continue;
          let qx = 0, qy = 0, qz = 0, qw = 1;
          if (b0.quat && b0.quat.length === 4) {
            [qx, qy, qz, qw] = b0.quat;
          } else if (b0.rotY) {
            const ry = (b0.rotY * Math.PI) * 0.25;
            qy = Math.sin(ry);
            qw = Math.cos(ry);
          }
          let nx = dqW * qx + dqX * qw + dqY * qz - dqZ * qy;
          let ny = dqW * qy - dqX * qz + dqY * qw + dqZ * qx;
          let nz = dqW * qz + dqX * qy - dqY * qx + dqZ * qw;
          let nw = dqW * qw - dqX * qx - dqY * qy - dqZ * qz;
          const len = Math.hypot(nx, ny, nz, nw) || 1;
          b.quat = [Number((nx / len).toFixed(5)), Number((ny / len).toFixed(5)), Number((nz / len).toFixed(5)), Number((nw / len).toFixed(5))];
        }
        info = 'Rotate ' + label + ' ' + (deg >= 0 ? '+' : '') + deg + '°';
      } else {
        const raw = (sNow - dr.startS) * dr.handle.sign;
        const lo = axis === 1 ? STUDIO_MIN_Y : STUDIO_MIN_XZ;
        const hi = axis === 1 ? STUDIO_MAX_Y : STUDIO_MAX_XZ;
        let shown = 0;
        for (const [idx, b0] of dr.before) {
          const b = this.bricks[idx];
          if (!b) continue;
          const rotOdd = ((b0.rotY || 0) & 1) !== 0;
          const sKey = axis === 1 ? 'sy' : (axis === 0) !== rotOdd ? 'sx' : 'sz';
          const size = clamp(this.snap(b0[sKey] + raw), Math.min(this.snapGrid, 1), 1024);
          const grown = size - b0[sKey];
          b[sKey] = size;
          b[key] = clamp(b0[key] + dr.handle.sign * grown * 0.5, lo, hi); // grow only the dragged face
          shown = size;
        }
        info = 'Resize ' + label + ' → ' + shown;
      }
    }
    if (info !== this.dragInfo) {
      this.dragInfo = info;
      this.patchWorldBricks(dr.before.keys());
      this.onChange();
    }
  }

  private endDrag(): void {
    const dr = this.drag;
    this.drag = null;
    this.canvas.style.cursor = '';
    if (!dr) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const [idx, b0] of dr.before) {
      const b = this.bricks[idx];
      if (
        b &&
        (b.x !== b0.x || b.y !== b0.y || b.z !== b0.z ||
          b.sx !== b0.sx || b.sy !== b0.sy || b.sz !== b0.sz ||
          b.rotY !== b0.rotY || quatChanged(b.quat, b0.quat))
      ) {
        entries.push({ idx, before: cloneBrick(b0), after: cloneBrick(b) });
      }
    }
    this.dragInfo = '';
    if (entries.length > 0) {
      this.commitModify(entries);
    } else {
      this.onChange();
    }
  }

  private drawBoxEdges(s: SerializedBrick, rgb: readonly number[], t: number, pad: number): void {
    const [ehx, ehy, ehz] = brickWorldHalfExtents(s);
    const hx = ehx + pad;
    const hy = ehy + pad;
    const hz = ehz + pad;
    const r = rgb[0], g = rgb[1], b = rgb[2];
    for (const a of [-1, 1]) for (const c of [-1, 1]) {
      this.batches.pushBrick(true, s.x + a * hx, s.y, s.z + c * hz, 0, 0, 0, t, hy * 2 + t, t, r, g, b, 1.0, MAT_NEON);
      this.batches.pushBrick(true, s.x, s.y + a * hy, s.z + c * hz, 0, 0, 0, hx * 2 + t, t, t, r, g, b, 1.0, MAT_NEON);
      this.batches.pushBrick(true, s.x + c * hx, s.y + a * hy, s.z, 0, 0, 0, t, t, hz * 2 + t, r, g, b, 1.0, MAT_NEON);
    }
  }

  private drawGizmo(): void {
    if (!this.gizmoActive()) return;
    const bb = this.selectionBounds();
    if (!bb) return;
    const s = this.gizmoScale(bb.c);
    const HP = Math.PI * 0.5;
    const active = this.drag?.handle ?? this.hoverHandle;
    for (const axis of [0, 1, 2] as const) {
      for (const sign of [1, -1] as const) {
        const lit = !!active && active.axis === axis && active.sign === sign;
        const rgb = lit ? HOVER_RGB : AXIS_RGB[axis];
        const geo = this.handleGeom({ axis, sign }, bb.c, bb.h, s);
        if (this.tool === 'resize') {
          const d = (lit ? 0.62 : 0.52) * s;
          this.batches.pushProp(PROP_SPHERE, geo.p0[0], geo.p0[1], geo.p0[2], 0, 0, 0, d, d, d, rgb[0], rgb[1], rgb[2], MAT_NEON);
          continue;
        }
        if (this.tool === 'rotate') {
          const d = (lit ? 0.68 : 0.56) * s;
          this.batches.pushProp(PROP_SPHERE, geo.p0[0], geo.p0[1], geo.p0[2], 0, 0, 0, d, d, d, rgb[0], rgb[1], rgb[2], MAT_NEON);
          if (sign === 1) {
            const rad = Math.max(bb.h[0], bb.h[1], bb.h[2]) + 1.3 * s;
            const ringRx = axis === 2 ? HP : 0;
            const ringRz = axis === 0 ? HP : 0;
            this.batches.pushProp(PROP_TORUS, bb.c[0], bb.c[1], bb.c[2], ringRx, 0, ringRz, rad, (lit ? 0.14 : 0.09) * s, rad, rgb[0], rgb[1], rgb[2], MAT_NEON);
          }
          continue;
        }
        // orient the meshes' +Y along the arrow direction
        const rx = axis === 2 ? sign * HP : axis === 1 && sign < 0 ? Math.PI : 0;
        const rz = axis === 0 ? -sign * HP : 0;
        const dirv = [0, 0, 0];
        dirv[axis] = sign;
        const shaftLen = 1.6 * s;
        const w = (lit ? 0.2 : 0.15) * s;
        const mid = shaftLen * 0.5;
        this.batches.pushProp(PROP_CYL, geo.p0[0] + dirv[0] * mid, geo.p0[1] + dirv[1] * mid, geo.p0[2] + dirv[2] * mid, rx, 0, rz, w, shaftLen, w, rgb[0], rgb[1], rgb[2], MAT_NEON);
        const coneH = 0.7 * s;
        const kd = shaftLen + coneH * 0.5;
        const kw = (lit ? 0.62 : 0.52) * s;
        this.batches.pushProp(PROP_CONE, geo.p0[0] + dirv[0] * kd, geo.p0[1] + dirv[1] * kd, geo.p0[2] + dirv[2] * kd, rx, 0, rz, kw, coneH, kw, rgb[0], rgb[1], rgb[2], MAT_NEON);
      }
    }
  }
  private drawJoints(): void {
    for (let i = 0; i < this.joints.length; i++) {
      const j = this.joints[i];
      const a = this.bricks[j.brickA];
      const b = this.bricks[j.brickB];
      if (!a || !b) continue;
      let r = 0.22, g = 0.58, bCol = 1.0; // weld = blue
      if (j.type === 'hinge' || j.type === 'motor') {
        r = 1.0; g = 0.56; bCol = 0.12; // hinge/motor = orange
      } else if (j.type === 'spring') {
        r = 0.18; g = 0.90; bCol = 0.36; // spring = green
      } else if (j.type === 'rope') {
        r = 1.0; g = 0.88; bCol = 0.18; // rope = yellow
      }
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dy, dz);
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      const mz = (a.z + b.z) * 0.5;
      if (len > 1e-4) {
        const ux = dx / len;
        const uy = dy / len;
        const uz = dz / len;
        const rx = -Math.asin(clamp(uy, -1, 1));
        const ry = Math.atan2(ux, uz);
        this.batches.pushBrick(true, mx, my, mz, rx, ry, 0, 0.14, 0.14, len, r, g, bCol, 1.0, MAT_NEON);
      }
      this.batches.pushProp(PROP_SPHERE, mx, my, mz, 0, 0, 0, 0.28, 0.28, 0.28, r, g, bCol, MAT_NEON);
    }
  }


  private placePartAt(x: number, y: number, z: number): void {
    const def = STUDIO_PARTS.find((p) => p.id === this.partKind) || STUDIO_PARTS[0];
    if (this.bricks.length >= MAX_STUDIO_BRICKS - 8) return;
    const cx = clamp(x, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
    const cy = clamp(y, STUDIO_MIN_Y, STUDIO_MAX_Y);
    const cz = clamp(z, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
    const startIdx = this.bricks.length;
    const added: SerializedBrick[] = [];
    const push = (b: SerializedBrick) => { this.bricks.push(b); added.push({ ...b }); };

    const prefab = buildPrefabBricks(def.id, cx, cy, cz, this.placeRotY, this.colorIdx);
    if (prefab) {
      if (this.bricks.length + prefab.length > MAX_STUDIO_BRICKS) return;
      for (const pb of prefab) push(pb);
      this.pushDelta({ kind: 'add', startIdx, bricks: added });
      this.selectedIndices.clear();
      for (let i = startIdx; i < startIdx + added.length; i++) this.selectedIndices.add(i);
      this.markDirty();
      return;
    }

    const col = (
      def.id === 'brick' || def.id === 'wedge' || def.id === 'corner_wedge' ||
      def.id === 'cylinder' || def.id === 'sphere' || def.id === 'smooth' ||
      def.id === 'neon' || def.id === 'destructible'
    ) ? this.colorIdx : def.defaultColor;
    push({
      x: cx, y: cy + def.size[1] * 0.5, z: cz,
      sx: def.size[0], sy: def.size[1], sz: def.size[2],
      colorIdx: col,
      mat: def.mat,
      flags: def.flags,
      shape: def.shape ?? SHAPE_BOX,
      alpha: def.alpha,
      tag: def.defaultTag,
      prompt: def.defaultPrompt,
      clickDist: def.clickDist,
      param: def.param,
      rotY: this.placeRotY,
      moveAxis: def.moveAxis,
      moveAmp: def.moveAxis ? 6 : undefined,
      moveFreq: def.moveAxis ? 1.6 : undefined,
    });
    this.pushDelta({ kind: 'add', startIdx, bricks: added });
    this.selectedIdx = this.bricks.length - 1;
    this.markDirty();
  }

  private bindEvents(): void {
    if (!this.canvas || typeof window === 'undefined') return;
    this.canvas.addEventListener('mousedown', this.onDown);
    this.canvas.addEventListener('contextmenu', this.onCtx);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('mousemove', this.onMove);
    window.addEventListener('mouseup', this.onUp);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('resize', this.onResize);
  }

  private onCtx = (e: MouseEvent) => e.preventDefault();
  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (e.shiftKey) {
      this.flySpeed = clamp(this.flySpeed - e.deltaY * 0.02, 6, 90);
      this.onChange();
      return;
    }
    // dolly the camera along its view direction (Roblox Studio style zoom); Shift+wheel changes fly speed
    const step = -e.deltaY * 0.025 * Math.max(1, this.flySpeed / 22);
    if (this.orbitTarget) {
      this.placeCameraOnOrbit(clamp(this.orbitDistance() - step, 2, 600));
      return;
    }
    this.camX += -Math.sin(this.camYaw) * Math.cos(this.camPitch) * step;
    this.camY += Math.sin(this.camPitch) * step;
    this.camZ += -Math.cos(this.camYaw) * Math.cos(this.camPitch) * step;
  };

  private onDown = (e: MouseEvent) => {
    if (e.button === 2) {
      this.rightDrag = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      return;
    }
    if (e.button !== 0) return;
    const ray = this.screenRay(e.clientX, e.clientY);
    const handle = this.pickHandle(ray);
    if (handle && this.beginDrag(this.tool === 'resize' ? 'resize' : this.tool === 'rotate' ? 'rotate' : 'move', handle, ray)) return;
    const hit = this.raycastBricks(ray);
    // grab an already-selected part and slide it across its ground plane
    if (hit && !e.shiftKey && (this.tool === 'select' || this.tool === 'move') && this.selectedIndices.has(hit.idx)) {
      const hp: [number, number, number] = [ray.ox + ray.dx * hit.t, ray.oy + ray.dy * hit.t, ray.oz + ray.dz * hit.t];
      if (this.beginDrag('plane', null, ray, hp)) return;
    }

    if (this.tool === 'place') {
      if (hit) {
        const hx = ray.ox + ray.dx * hit.t;
        const hy = ray.oy + ray.dy * hit.t;
        const hz = ray.oz + ray.dz * hit.t;
        this.placePartAt(this.snap(hx), this.snap(hy), this.snap(hz));
      } else if (ray.dy < -0.02) {
        const t = -ray.oy / ray.dy;
        if (t > 0) {
          this.placePartAt(this.snap(ray.ox + ray.dx * t), 0, this.snap(ray.oz + ray.dz * t));
        }
      }
    } else if (this.tool === 'select' || this.tool === 'move' || this.tool === 'resize' || this.tool === 'rotate' || this.tool === 'boxfill') {
      if (hit) {
        if (e.shiftKey) {
          if (this.selectedIndices.has(hit.idx)) this.selectedIndices.delete(hit.idx);
          else this.selectedIndices.add(hit.idx);
        } else {
          this.selectedIdx = hit.idx;
        }
      } else if (!e.shiftKey) {
        this.selectedIndices.clear();
      }
      this.onChange();
    } else if (this.tool === 'paint' && hit) {
      this.selectedIdx = hit.idx;
      this.paintSelected(this.colorIdx);
    } else if (this.tool === 'delete' && hit) {
      this.selectedIdx = hit.idx;
      this.deleteSelected();
    }
  };

  private onMove = (e: MouseEvent) => {
    if (this.rightDrag) {
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      const dist = this.orbitDistance();
      this.camYaw -= dx * 0.0055;
      this.camPitch = clamp(this.camPitch - dy * 0.0045, -1.4, 1.4);
      if (this.orbitTarget) this.placeCameraOnOrbit(dist); // orbit around the focused part
      return;
    }
    if (this.drag) {
      this.applyDrag(this.screenRay(e.clientX, e.clientY));
      return;
    }
    const rectH = this.canvas.getBoundingClientRect();
    const inside = e.clientX >= rectH.left && e.clientX <= rectH.right && e.clientY >= rectH.top && e.clientY <= rectH.bottom;
    if (inside && this.tool !== 'place') {
      const ray = this.screenRay(e.clientX, e.clientY);
      this.hoverHandle = this.pickHandle(ray);
      this.hoverIdx = this.hoverHandle ? -1 : (this.raycastBricks(ray)?.idx ?? -1);
      this.canvas.style.cursor = this.hoverHandle ? 'grab'
        : (this.hoverIdx >= 0 && this.selectedIndices.has(this.hoverIdx) && (this.tool === 'select' || this.tool === 'move')) ? 'move' : '';
    } else {
      this.hoverHandle = null;
      this.hoverIdx = -1;
    }
    if (this.tool === 'place') {
      const rect = this.canvas.getBoundingClientRect();
      if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
        const ray = this.screenRay(e.clientX, e.clientY);
        const hit = this.raycastBricks(ray);
        if (hit) {
          this.ghostPos = [this.snap(ray.ox + ray.dx * hit.t), this.snap(ray.oy + ray.dy * hit.t), this.snap(ray.oz + ray.dz * hit.t)];
        } else {
          this.ghostPos = null;
        }
      } else {
        this.ghostPos = null;
      }
    } else {
      this.ghostPos = null;
    }
  };

  private onUp = (e: MouseEvent) => {
    if (e.button === 2) this.rightDrag = false;
    if (e.button === 0 && this.drag) this.endDrag();
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.viewportActive) return;
    const target = e.target as HTMLElement | null;
    const active = (typeof document !== 'undefined' ? document.activeElement : null) as HTMLElement | null;
    const isEditing = (el: HTMLElement | null) =>
      !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
    if (isEditing(target) || isEditing(active)) return;
    const inScriptsPane = !!(
      target?.closest?.('#st-scripts-pane, #st-pane-scripts') ||
      active?.closest?.('#st-scripts-pane, #st-pane-scripts')
    );
    if (inScriptsPane) return;
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') { e.preventDefault(); this.redo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyC') { e.preventDefault(); this.copySelected(); return; }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyV') { e.preventDefault(); this.pasteClipboard(); return; }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyA') { e.preventDefault(); this.selectAll(); return; }
    if (e.code === 'KeyF' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); this.focusSelected(); return; }
    if (e.code === 'KeyR' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); this.rotateSelected(); return; }
    if (e.code === 'KeyG' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); this.dropSelectedToGround(); return; }
    if (e.code === 'KeyM' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); this.mirrorSelected(e.shiftKey ? 'z' : 'x'); return; }
    if (e.code === 'Delete' || e.code === 'Backspace') { this.deleteSelected(); return; }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyD') { e.preventDefault(); this.duplicateSelected(); return; }
    if (e.code === 'Escape') { this.selectedIndices.clear(); this.onChange(); return; }
    if (!e.ctrlKey && !e.metaKey && /^Digit[1-8]$/.test(e.code)) {
      this.tool = STUDIO_TOOL_KEYS[Number(e.code.slice(5)) - 1];
      this.hoverHandle = null;
      this.onChange();
      return;
    }
    if (e.code.startsWith('Arrow') && this.selectedIndices.size > 0) {
      e.preventDefault();
      // camera-relative nudge: Up/Down = away from / toward the camera (Shift: vertical), Left/Right = sideways
      const fX = -Math.sin(this.camYaw), fZ = -Math.cos(this.camYaw);
      const fwd: [number, number] = Math.abs(fX) > Math.abs(fZ) ? [Math.sign(fX), 0] : [0, Math.sign(fZ)];
      const right: [number, number] = [-fwd[1], fwd[0]];
      if (e.shiftKey && (e.code === 'ArrowUp' || e.code === 'ArrowDown')) this.nudgeSelected(0, e.code === 'ArrowUp' ? 1 : -1, 0);
      else if (e.code === 'ArrowUp') this.nudgeSelected(fwd[0], 0, fwd[1]);
      else if (e.code === 'ArrowDown') this.nudgeSelected(-fwd[0], 0, -fwd[1]);
      else if (e.code === 'ArrowRight') this.nudgeSelected(right[0], 0, right[1]);
      else if (e.code === 'ArrowLeft') this.nudgeSelected(-right[0], 0, -right[1]);
      return;
    }
    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent) => this.keys.delete(e.code);

  private onBlur = () => {
    this.keys.clear();
    this.rightDrag = false;
    if (this.drag) this.endDrag();
  };

  private onResize = () => {
    if (this.disposed || !this.renderer) return;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, Math.round((rect.width || 900) * dpr));
    const h = Math.max(240, Math.round((rect.height || 540) * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.renderer.resize(w, h);
    }
  };

  private applyBrickToWorld(idx: number, b: SerializedBrick): void {
    const w = this.world;
    const rgb = getBrickRGB(b.colorIdx);
    const flags = (b.moveAxis && b.moveAxis > 0) ? (b.flags | BF_MOVING) : b.flags;
    w.bPosX[idx] = b.x; w.bPosY[idx] = b.y; w.bPosZ[idx] = b.z;
    w.bInitX[idx] = b.x; w.bInitY[idx] = b.y; w.bInitZ[idx] = b.z;
    w.bHalfX[idx] = b.sx * 0.5; w.bHalfY[idx] = b.sy * 0.5; w.bHalfZ[idx] = b.sz * 0.5;
    w.bColR[idx] = rgb[0]; w.bColG[idx] = rgb[1]; w.bColB[idx] = rgb[2];
    w.bMat[idx] = b.mat;
    w.bFlags[idx] = flags;
    w.bAlpha[idx] = b.alpha ?? 1;
    w.bParam[idx] = b.param ?? 0;
    w.bShape[idx] = b.shape ?? 0;
    if (b.quat) w.setBrickQuat(idx, b.quat[0], b.quat[1], b.quat[2], b.quat[3]);
    else w.setBrickRotation(idx, b.rotY ?? 0);
    w.bMoveAxis[idx] = b.moveAxis ?? 0;
    w.bMoveAmp[idx] = b.moveAxis ? (b.moveAmp ?? 6) : 0;
    w.bMoveFreq[idx] = b.moveAxis ? (b.moveFreq ?? 1.6) : 0;
    w.bMovePhase[idx] = b.moveAxis ? (b.movePhase ?? 0) : 0;
    w.markRenderStaticDirty();
  }

  private patchWorldBricks(indices: Iterable<number>): void {
    if (this.worldDirty || this.world.brickCount !== this.bricks.length) {
      this.worldDirty = true;
      return;
    }
    for (const idx of indices) {
      const b = this.bricks[idx];
      if (b && idx >= 0 && idx < this.world.brickCount) {
        this.applyBrickToWorld(idx, b);
      }
    }
  }

  private syncWorldFromBricks(): void {
    this.world.resetPools();
    this.world.skyboxPreset = this.skybox;
    for (let i = 0; i < this.bricks.length; i++) {
      const b = this.bricks[i];
      const rgb = getBrickRGB(b.colorIdx);
      const flags = (b.moveAxis && b.moveAxis > 0) ? (b.flags | BF_MOVING) : b.flags;
      const idx = this.world.addBrick(b.x, b.y, b.z, b.sx, b.sy, b.sz, rgb[0], rgb[1], rgb[2], b.mat, flags, b.alpha ?? 1, b.param ?? 0);
      if (idx >= 0) {
        if (b.shape) this.world.bShape[idx] = b.shape;
        if (b.rotY) this.world.setBrickRotation(idx, b.rotY);
        if (b.quat) this.world.setBrickQuat(idx, b.quat[0], b.quat[1], b.quat[2], b.quat[3]);
        if (b.moveAxis) {
          this.world.bMoveAxis[idx] = b.moveAxis;
          this.world.bMoveAmp[idx] = b.moveAmp ?? 6;
          this.world.bMoveFreq[idx] = b.moveFreq ?? 1.6;
          this.world.bMovePhase[idx] = b.movePhase ?? 0;
        }
      }
    }
    this.world.markRenderStaticDirty();
    this.worldDirty = false;
  }

  private loop = (nowMs: number) => {
    if (this.disposed) return;
    const dt = Math.min((nowMs - this.lastMs) / 1000, 0.05);
    this.lastMs = nowMs;

    const fX = -Math.sin(this.camYaw) * Math.cos(this.camPitch);
    const fY = Math.sin(this.camPitch);
    const fZ = -Math.cos(this.camYaw) * Math.cos(this.camPitch);
    const rX = Math.cos(this.camYaw);
    const rZ = -Math.sin(this.camYaw);

    let fwd = 0, right = 0, up = 0;
    if (this.keys.has('KeyW')) fwd += 1;
    if (this.keys.has('KeyS')) fwd -= 1;
    if (this.keys.has('KeyD')) right += 1;
    if (this.keys.has('KeyA')) right -= 1;
    if (this.keys.has('KeyE')) up += 1;
    if (this.keys.has('KeyQ')) up -= 1;

    if (this.orbitTarget && (fwd !== 0 || right !== 0 || up !== 0)) {
      this.orbitTarget = null; // flying hands the camera back to free-look
      this.onChange();
    }
    const spd = this.flySpeed * dt;
    this.camX += (fX * fwd + rX * right) * spd;
    this.camY += (fY * fwd + up) * spd;
    this.camZ += (fZ * fwd + rZ * right) * spd;

    if (this.renderer) {
      if (this.worldDirty) this.syncWorldFromBricks();
      this.world.simTime = nowMs / 1000;

      const aspect = (this.canvas.width || 900) / Math.max(1, this.canvas.height || 540);
      mat4Perspective(this.projMat, (60 * Math.PI) / 180, aspect, 0.4, 1800, this.renderer.zeroToOneDepth);
      mat4LookAt(this.viewMat, this.camX, this.camY, this.camZ, this.camX + fX * 10, this.camY + fY * 10, this.camZ + fZ * 10, 0, 1, 0);
      mat4Multiply(this.viewProjMat, this.projMat, this.viewMat);
      mat4Invert(this.invViewProjMat, this.viewProjMat);

      // Anchor & texel-snap Studio shadow frustum around camera focus BEFORE buildFromWorld so
      // roofs/walls behind the camera stay in Segment C and never flicker shadows in enclosed rooms.
      const sFx = this.orbitTarget ? this.orbitTarget[0] : (this.camX + fX * 20);
      const sFy = Math.max(-500, Math.min(1000, this.orbitTarget ? this.orbitTarget[1] : (this.camY + fY * 20)));
      const sFz = this.orbitTarget ? this.orbitTarget[2] : (this.camZ + fZ * 20);
      const sunLen = Math.hypot(55, 95, 50);
      const sunDist = 180;
      mat4LookAt(
        this.lightViewMat,
        sFx + (55 / sunLen) * sunDist,
        sFy + (95 / sunLen) * sunDist,
        sFz + (50 / sunLen) * sunDist,
        sFx,
        sFy,
        sFz,
        0,
        1,
        0
      );
      const studioShadowOrtho = 90;
      const studioShadowRes = Math.max(512, this.renderer.shadowRes || 2048);
      const studioTexel = (2 * studioShadowOrtho) / studioShadowRes;
      this.lightViewMat[12] = Math.floor((this.lightViewMat[12] + 0.5 * studioTexel) / studioTexel) * studioTexel;
      this.lightViewMat[13] = Math.floor((this.lightViewMat[13] + 0.5 * studioTexel) / studioTexel) * studioTexel;
      mat4Ortho(this.lightProjMat, -studioShadowOrtho, studioShadowOrtho, -studioShadowOrtho, studioShadowOrtho, 5, 360, this.renderer.zeroToOneDepth);
      mat4Multiply(this.lightViewProjMat, this.lightProjMat, this.lightViewMat);

      const lightRefX = this.orbitTarget ? this.orbitTarget[0] : this.camX;
      const lightRefY = this.orbitTarget ? this.orbitTarget[1] : this.camY;
      const lightRefZ = this.orbitTarget ? this.orbitTarget[2] : this.camZ;
      this.batches.buildFromWorld(
        this.world,
        -1,
        this.viewProjMat,
        this.camX,
        this.camY,
        this.camZ,
        this.lightViewProjMat,
        this.renderer.zeroToOneDepth,
        lightRefX,
        lightRefY,
        lightRefZ
      );

      // SelectionBox wireframe around selected brick(s) (cap wireframe overlays at 24 for speed)
      let shownSel = 0;
      for (const idx of this.selectedIndices) {
        if (shownSel >= 24) break;
        const sb = this.bricks[idx];
        if (!sb) continue;
        shownSel++;
        this.drawBoxEdges(sb, SEL_EDGE_COL, 0.2, 0.14);
      }
      // hover highlight: tool-tinted outline of the part under the cursor
      const hb = this.hoverIdx >= 0 && !this.drag && !this.selectedIndices.has(this.hoverIdx) ? this.bricks[this.hoverIdx] : undefined;
      if (hb) {
        const tint = this.tool === 'delete' ? DEL_EDGE_COL : this.tool === 'paint' ? getBrickRGB(this.colorIdx) : HOV_EDGE_COL;
        this.drawBoxEdges(hb, tint, 0.1, 0.08);
      }
      this.drawGizmo();
      this.drawJoints();

      if (this.ghostPos && this.tool === 'place') {
        const def = STUDIO_PARTS.find((p) => p.id === this.partKind) || STUDIO_PARTS[0];
        const prefabGhost = buildPrefabBricks(def.id, this.ghostPos[0], this.ghostPos[1], this.ghostPos[2], this.placeRotY, this.colorIdx);
        if (prefabGhost && prefabGhost.length > 0) {
          let minX = Infinity, minY = Infinity, minZ = Infinity;
          let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
          for (let i = 0; i < prefabGhost.length; i++) {
            const pb = prefabGhost[i];
            const rotOdd = ((pb.rotY || 0) & 1) !== 0;
            const hx = (rotOdd ? pb.sz : pb.sx) * 0.5;
            const hy = pb.sy * 0.5;
            const hz = (rotOdd ? pb.sx : pb.sz) * 0.5;
            if (pb.x - hx < minX) minX = pb.x - hx;
            if (pb.x + hx > maxX) maxX = pb.x + hx;
            if (pb.y - hy < minY) minY = pb.y - hy;
            if (pb.y + hy > maxY) maxY = pb.y + hy;
            if (pb.z - hz < minZ) minZ = pb.z - hz;
            if (pb.z + hz > maxZ) maxZ = pb.z + hz;
          }
          this.batches.pushBrick(
            false,
            (minX + maxX) * 0.5,
            (minY + maxY) * 0.5,
            (minZ + maxZ) * 0.5,
            0,
            0,
            0,
            maxX - minX,
            maxY - minY,
            maxZ - minZ,
            0.25,
            0.95,
            0.45,
            0.42,
            MAT_NEON
          );
        } else {
          const ghostRy = this.placeRotY * (Math.PI * 0.5);
          const gy = this.ghostPos[1] + def.size[1] * 0.5;
          if (def.shape === SHAPE_WEDGE) {
            this.batches.pushWedge(false, this.ghostPos[0], gy, this.ghostPos[2], ghostRy, def.size[0], def.size[1], def.size[2], 0.25, 0.95, 0.45, 0.42, MAT_NEON);
          } else if (def.shape === SHAPE_CYLINDER) {
            this.batches.pushProp(PROP_CYL, this.ghostPos[0], gy, this.ghostPos[2], 0, ghostRy, 0, def.size[0], def.size[1], def.size[2], 0.25, 0.95, 0.45, MAT_NEON);
          } else if (def.shape === SHAPE_SPHERE) {
            this.batches.pushProp(PROP_SPHERE, this.ghostPos[0], gy, this.ghostPos[2], 0, 0, 0, def.size[0], def.size[1], def.size[2], 0.25, 0.95, 0.45, MAT_NEON);
          } else if (def.shape === SHAPE_CORNER_WEDGE) {
            this.batches.pushProp(PROP_CORNER_WEDGE, this.ghostPos[0], gy, this.ghostPos[2], 0, ghostRy, 0, def.size[0], def.size[1], def.size[2], 0.25, 0.95, 0.45, MAT_NEON);
          } else {
            this.batches.pushBrick(false, this.ghostPos[0], gy, this.ghostPos[2], 0, ghostRy, 0, def.size[0], def.size[1], def.size[2], 0.25, 0.95, 0.45, 0.42, MAT_NEON);
          }
        }
      }

      const skyMeta = SKYBOX_PRESETS[this.skybox] || SKYBOX_PRESETS.classic;
      const atmo = ATMOSPHERE_PRESETS[skyMeta.atmosphere] || ATMOSPHERE_PRESETS.day;
      this.world.skyboxPreset = skyMeta.name;
      this.renderer.render(this.viewProjMat, this.invViewProjMat, this.lightViewProjMat, this.camX, this.camY, this.camZ, this.world.simTime, this.batches, atmo);
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  public dispose(): void {
    this.disposed = true;
    if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this.rafId);
    if (this.canvas) {
      this.canvas.removeEventListener('mousedown', this.onDown);
      this.canvas.removeEventListener('contextmenu', this.onCtx);
      this.canvas.removeEventListener('wheel', this.onWheel);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('mousemove', this.onMove);
      window.removeEventListener('mouseup', this.onUp);
      window.removeEventListener('keydown', this.onKeyDown);
      window.removeEventListener('keyup', this.onKeyUp);
      window.removeEventListener('blur', this.onBlur);
      window.removeEventListener('resize', this.onResize);
    }
    this.renderer?.dispose();
    this.renderer = null;
  }
}

export const BloxStudioEngine = RoadblocksStudioEngine;
