// Zero-allocation per-frame instance buffer builder for WebGPU and WebGL2 renderers.
// Supports 15 procedural blocky hats, 10 faces, 11 official T-shirts, and RLE 16x16 custom pixel-art T-shirts.
// Instance layout: 24 floats (96 bytes):
//   [0..15]  column-major 4x4 model matrix
//   [16..19] r, g, b, alpha
//   [20..23] materialType, paramX (scaleX or faceStyle/tshirtId), paramY (scaleY or flash), paramZ (scaleZ)

import { mat4FromPosEulerScale, mat4FromPosQuatScale, clamp } from './math';
import { BRICK_COLOR } from './colors';
import { AVATAR_BYTES, getBrickRGB } from './avatar';
import type { CustomToolDef } from '../../server/types';
import {
  WorldState,
  MAX_PLAYERS,
  NPC_ENEMY,
  MAX_DEBRIS,
  MAX_PROJECTILES,
  MAX_PARTICLES,
  MAT_SMOOTH,
  MAT_NEON,
  MAT_HEAD,
  MAT_TSHIRT,
  BF_VANISHING,
  BF_SPLEEF,
  BF_BURNING,
  BF_DYNAMIC,
  SHAPE_WEDGE,
  SHAPE_CYLINDER,
  SHAPE_SPHERE,
  SHAPE_CORNER_WEDGE,
  MODE_DISASTER,
  DISASTER_NONE,
  DISASTER_ACID,
  DISASTER_TSUNAMI,
  DISASTER_VOLCANO,
  DISASTER_PHASE_INTERMISSION,
  DISASTER_PHASE_GRACE,
  DISASTER_PHASE_ACTIVE,
  PROJ_ROCKET,
  PROJ_PELLET,
  PROJ_BOMB,
  PROJ_SNOWBALL,
  PROJ_METEOR,
  PROJ_LAVA,
  TOOL_SWORD,
  TOOL_ROCKET,
  TOOL_SLINGSHOT,
  TOOL_BOMB,
  TOOL_SNOWBALL,
  TOOL_CUSTOM_BASE,
} from './physics';

export const INSTANCE_FLOATS = 24;
export const INSTANCE_BYTES = INSTANCE_FLOATS * 4;

export const MAX_BRICK_INST = 70000;
export const MAX_TRANSP_INST = 16384;
export const MAX_HEAD_INST = 48; // 8 players + 32 NPCs (MAX_NPCS) + margin
export const MAX_SPHERE_INST = 2048;
export const MAX_SWORD_INST = 16;
export const MAX_WEDGE_INST = 8192;
export const MAX_WEDGE_TRANSP_INST = 2048;

// Smooth accessory & shape meshes (index = props[] slot; renderers build them in this order). PROP_SPHERE routes to the sphere batch.
export const PROP_CYL = 0;
export const PROP_CONE = 1;
export const PROP_FRUSTUM = 2;
export const PROP_TORUS = 3;
export const PROP_CORNER_WEDGE = 4;
export const PROP_SPHERE = 5;
export const PROP_MESH_COUNT = 5;
export const MAX_PROP_INST = 4096;
export const MAX_POINT_LIGHTS = 16;

// Klautthe accessory palette (RGB 0..1), module-level so hats allocate no color arrays per frame.
type RGB = readonly [number, number, number];
const C_WHITE: RGB = [0.96, 0.96, 0.97];
const C_INK: RGB = [0.08, 0.09, 0.11];
const C_RED: RGB = [0.80, 0.16, 0.12];
const C_RED_D: RGB = [0.62, 0.10, 0.08];
const C_SILVER: RGB = [0.80, 0.83, 0.87];
const C_LAMP: RGB = [1.0, 0.95, 0.72];
const C_BLACK: RGB = [0.07, 0.08, 0.10];
const C_BLACK_HI: RGB = [0.20, 0.21, 0.25];
const C_CRIMSON: RGB = [0.66, 0.08, 0.12];
const C_GOLD: RGB = [0.96, 0.76, 0.20];
const C_GOLD_L: RGB = [1.0, 0.86, 0.36];
const C_GOLD_D: RGB = [0.78, 0.56, 0.12];
const C_LENS: RGB = [0.06, 0.08, 0.12];
const C_LENS_TINT: RGB = [0.14, 0.30, 0.38];
const C_STEEL: RGB = [0.56, 0.59, 0.64];
const C_STEEL_L: RGB = [0.72, 0.75, 0.80];
const C_BRONZE: RGB = [0.64, 0.42, 0.20];
const C_IVORY: RGB = [0.95, 0.91, 0.80];
const C_IVORY_L: RGB = [0.99, 0.97, 0.90];
const C_IVORY_D: RGB = [0.86, 0.80, 0.66];
const C_VELVET: RGB = [0.52, 0.06, 0.14];
const C_PEARL: RGB = [0.97, 0.95, 0.92];
const C_RUBY: RGB = [0.95, 0.10, 0.22];
const C_SAPPHIRE: RGB = [0.16, 0.36, 0.98];
const C_EMERALD: RGB = [0.10, 0.82, 0.42];
const C_OBSIDIAN: RGB = [0.06, 0.07, 0.10];
const C_OBSIDIAN_L: RGB = [0.10, 0.11, 0.15];
const C_MIDNIGHT: RGB = [0.13, 0.25, 0.58];
const C_MIDNIGHT_L: RGB = [0.17, 0.32, 0.70];
const C_MIDNIGHT_D: RGB = [0.10, 0.20, 0.48];
const C_STAR: RGB = [1.0, 0.90, 0.40];
const C_CYAN: RGB = [0.10, 0.90, 1.0];
const C_MAGENTA: RGB = [1.0, 0.22, 0.78];
const C_FRAME: RGB = [0.16, 0.20, 0.26];
const C_LEATHER: RGB = [0.36, 0.22, 0.13];
const C_LEATHER_D: RGB = [0.26, 0.16, 0.10];
const C_BONE: RGB = [0.94, 0.92, 0.86];
const C_TEAL: RGB = [0.10, 0.62, 0.62];
const C_CUSHION: RGB = [0.14, 0.15, 0.18];
const C_ORANGE: RGB = [0.98, 0.50, 0.10];
const C_ORANGE_L: RGB = [1.0, 0.62, 0.20];
const C_ORANGE_D: RGB = [0.86, 0.40, 0.06];
const C_GUNMETAL: RGB = [0.30, 0.32, 0.36];
const C_VIOLET: RGB = [0.36, 0.16, 0.62];
const C_TOPHAT: RGB = [0.15, 0.16, 0.20];
const C_FEDORA: RGB = [0.42, 0.44, 0.48];
// Held tool palette
const C_TOOL_GLOW: RGB = [0.55, 0.85, 1.0];
const C_OLIVE: RGB = [0.36, 0.45, 0.20];
const C_WARN: RGB = [0.98, 0.80, 0.15];
const C_WOOD: RGB = [0.66, 0.43, 0.22];
const C_WOOD_D: RGB = [0.48, 0.29, 0.13];
const C_FUSE: RGB = [0.78, 0.62, 0.36];
const C_SNOW: RGB = [0.92, 0.96, 1.0];
const C_SNOW_L: RGB = [0.98, 0.99, 1.0];
const C_FEDORA_D: RGB = [0.30, 0.32, 0.36];
const C_ICE: RGB = [0.62, 0.85, 1.0];
const C_ICE_L: RGB = [0.88, 0.96, 1.0];
const C_ICE_D: RGB = [0.34, 0.60, 0.92];
const C_ICE_GLOW: RGB = [0.50, 0.88, 1.0];
const C_SHOGUN_RED: RGB = [0.62, 0.08, 0.09];
const C_SHOGUN_BRIGHT: RGB = [0.84, 0.14, 0.14];
const C_BURGUNDY: RGB = [0.38, 0.08, 0.14];
const C_BURGUNDY_D: RGB = [0.24, 0.05, 0.09];
const C_CREAM_FELT: RGB = [0.90, 0.84, 0.71];
const C_CREAM_D: RGB = [0.76, 0.69, 0.56];
const C_AMBER_GLOW: RGB = [1.0, 0.80, 0.28];
const C_CERAMIC: RGB = [0.93, 0.95, 0.98];
const C_CERAMIC_D: RGB = [0.78, 0.82, 0.88];
const C_VISOR_SAPPHIRE: RGB = [0.10, 0.14, 0.24];
const C_PLASMA_CYAN: RGB = [0.18, 0.94, 1.0];
const C_EMERALD_D: RGB = [0.07, 0.46, 0.22];
const C_VIOLET_L: RGB = [0.56, 0.28, 0.84];
const C_PLATINUM: RGB = [0.89, 0.92, 0.96];
const C_PLATINUM_L: RGB = [0.97, 0.98, 1.00];
const C_PLATINUM_D: RGB = [0.68, 0.73, 0.80];
const BEANIE_COLORS: readonly RGB[] = [C_RED, [0.12, 0.48, 0.86], C_ORANGE, [0.26, 0.72, 0.30]];

/** Approximate top (head-local y, head top = 0.59) of each hat id, used to frame catalog portraits. */
export const HAT_TOP: readonly number[] = [0, 0.91, 0.98, 1.48, 0.30, 1.36, 1.48, 1.62, 2.17, 1.66, 1.64, 1.19, 1.12, 0.71, 0.34, 1.75, 1.62, 1.52, 1.18, 1.16, 1.12, 1.04, 1.16, 1.38, 0.86, 1.28, 0.15, 0.15, 0.26, 0.30];

export class RenderBatches {
  public readonly brickOpaque = new Float32Array(MAX_BRICK_INST * INSTANCE_FLOATS);
  public brickOpaqueCount = 0;

  public readonly brickTransp = new Float32Array(MAX_TRANSP_INST * INSTANCE_FLOATS);
  public brickTranspCount = 0;

  public readonly wedgeOpaque = new Float32Array(MAX_WEDGE_INST * INSTANCE_FLOATS);
  public wedgeOpaqueCount = 0;

  public readonly wedgeTransp = new Float32Array(MAX_WEDGE_TRANSP_INST * INSTANCE_FLOATS);
  public wedgeTranspCount = 0;

  public readonly heads = new Float32Array(MAX_HEAD_INST * INSTANCE_FLOATS);
  public headCount = 0;

  public readonly spheres = new Float32Array(MAX_SPHERE_INST * INSTANCE_FLOATS);
  public sphereCount = 0;

  // Preallocated scratch buffers for zero-allocation back-to-front transparent sorting
  private readonly sortOrder = new Int32Array(MAX_TRANSP_INST);
  private readonly sortDistSq = new Float32Array(MAX_TRANSP_INST);
  private readonly sortScratch = new Float32Array(MAX_TRANSP_INST * INSTANCE_FLOATS);

  public readonly swords = new Float32Array(MAX_SWORD_INST * INSTANCE_FLOATS);
  public swordCount = 0;

  public readonly props: readonly Float32Array[] = Array.from({ length: PROP_MESH_COUNT }, () => new Float32Array(MAX_PROP_INST * INSTANCE_FLOATS));
  public readonly propCount = new Int32Array(PROP_MESH_COUNT);

  // Dynamic MAT_NEON point lights (up to 16 nearest to camera, zero allocations per frame)
  public readonly pointLightPos = new Float32Array(MAX_POINT_LIGHTS * 4); // [x, y, z, radius]
  public readonly pointLightCol = new Float32Array(MAX_POINT_LIGHTS * 4); // [r, g, b, intensity]
  public pointLightCount = 0;
  private readonly pointLightDistSq = new Float32Array(MAX_POINT_LIGHTS);

  // 6 frustum planes (a, b, c, d) extracted from viewProj & lightViewProj (zero allocations)
  private readonly frustumPlanes = new Float32Array(24);
  private readonly shadowFrustumPlanes = new Float32Array(24);
  public lastCulledCount = 0;

  private extractFrustumPlanes(vp: Float32Array, p: Float32Array = this.frustumPlanes): void {
    p[0] = vp[3] + vp[0];  p[1] = vp[7] + vp[4];  p[2] = vp[11] + vp[8];  p[3] = vp[15] + vp[12];
    p[4] = vp[3] - vp[0];  p[5] = vp[7] - vp[4];  p[6] = vp[11] - vp[8];  p[7] = vp[15] - vp[12];
    p[8] = vp[3] + vp[1];  p[9] = vp[7] + vp[5];  p[10] = vp[11] + vp[9]; p[11] = vp[15] + vp[13];
    p[12] = vp[3] - vp[1]; p[13] = vp[7] - vp[5]; p[14] = vp[11] - vp[9]; p[15] = vp[15] - vp[13];
    p[16] = vp[3] + vp[2]; p[17] = vp[7] + vp[6]; p[18] = vp[11] + vp[10]; p[19] = vp[15] + vp[14];
    p[20] = vp[3] - vp[2]; p[21] = vp[7] - vp[6]; p[22] = vp[11] - vp[10]; p[23] = vp[15] - vp[14];
  }

  private aabbInFrustum(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, p: Float32Array = this.frustumPlanes): boolean {
    for (let i = 0; i < 24; i += 4) {
      const a = p[i], b = p[i + 1], c = p[i + 2], d = p[i + 3];
      const r = hx * Math.abs(a) + hy * Math.abs(b) + hz * Math.abs(c);
      if (a * cx + b * cy + c * cz + d < -r) return false;
    }
    return true;
  }

  private pushBrickAABB(
    opaque: boolean,
    px: number, py: number, pz: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number, a: number,
    mat: number
  ): void {
    const buf = opaque ? this.brickOpaque : this.brickTransp;
    const max = opaque ? MAX_BRICK_INST : MAX_TRANSP_INST;
    const count = opaque ? this.brickOpaqueCount : this.brickTranspCount;
    if (count >= max) return;
    const o = count * INSTANCE_FLOATS;
    buf[o] = sx; buf[o + 1] = 0;  buf[o + 2] = 0;  buf[o + 3] = 0;
    buf[o + 4] = 0;  buf[o + 5] = sy; buf[o + 6] = 0;  buf[o + 7] = 0;
    buf[o + 8] = 0;  buf[o + 9] = 0;  buf[o + 10] = sz; buf[o + 11] = 0;
    buf[o + 12] = px; buf[o + 13] = py; buf[o + 14] = pz; buf[o + 15] = 1;
    buf[o + 16] = r; buf[o + 17] = g; buf[o + 18] = b; buf[o + 19] = a;
    buf[o + 20] = mat; buf[o + 21] = sx; buf[o + 22] = sy; buf[o + 23] = sz;
    if (opaque) this.brickOpaqueCount = count + 1;
    else this.brickTranspCount = count + 1;
  }

  public pushWedge(
    opaque: boolean,
    px: number, py: number, pz: number,
    ry: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number, a: number,
    mat: number
  ): void {
    const buf = opaque ? this.wedgeOpaque : this.wedgeTransp;
    const max = opaque ? MAX_WEDGE_INST : MAX_WEDGE_TRANSP_INST;
    const count = opaque ? this.wedgeOpaqueCount : this.wedgeTranspCount;
    if (count >= max) return;
    const o = count * INSTANCE_FLOATS;
    mat4FromPosEulerScale(buf, o, px, py, pz, 0, ry, 0, sx, sy, sz);
    buf[o + 16] = r;
    buf[o + 17] = g;
    buf[o + 18] = b;
    buf[o + 19] = a;
    buf[o + 20] = mat;
    buf[o + 21] = sx;
    buf[o + 22] = sy;
    buf[o + 23] = sz;
    if (opaque) this.wedgeOpaqueCount = count + 1;
    else this.wedgeTranspCount = count + 1;
  }

  public pushBrick(
    opaque: boolean,
    px: number, py: number, pz: number,
    rx: number, ry: number, rz: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number, a: number,
    mat: number,
    paramX?: number
  ): void {
    const buf = opaque ? this.brickOpaque : this.brickTransp;
    const max = opaque ? MAX_BRICK_INST : MAX_TRANSP_INST;
    const count = opaque ? this.brickOpaqueCount : this.brickTranspCount;
    if (count >= max) return;
    const o = count * INSTANCE_FLOATS;
    mat4FromPosEulerScale(buf, o, px, py, pz, rx, ry, rz, sx, sy, sz);
    buf[o + 16] = r;
    buf[o + 17] = g;
    buf[o + 18] = b;
    buf[o + 19] = a;
    buf[o + 20] = mat;
    buf[o + 21] = paramX !== undefined ? paramX : sx;
    buf[o + 22] = sy;
    buf[o + 23] = sz;
    if (opaque) this.brickOpaqueCount = count + 1;
    else this.brickTranspCount = count + 1;
  }

  private pushBrickQuat(
    px: number, py: number, pz: number,
    qx: number, qy: number, qz: number, qw: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number, a: number,
    mat: number,
    opaque = true
  ): void {
    const buf = opaque ? this.brickOpaque : this.brickTransp;
    const max = opaque ? MAX_BRICK_INST : MAX_TRANSP_INST;
    const count = opaque ? this.brickOpaqueCount : this.brickTranspCount;
    if (count >= max) return;
    const o = count * INSTANCE_FLOATS;
    mat4FromPosQuatScale(buf, o, px, py, pz, qx, qy, qz, qw, sx, sy, sz);
    buf[o + 16] = r;
    buf[o + 17] = g;
    buf[o + 18] = b;
    buf[o + 19] = a;
    buf[o + 20] = mat;
    buf[o + 21] = sx;
    buf[o + 22] = sy;
    buf[o + 23] = sz;
    if (opaque) this.brickOpaqueCount = count + 1;
    else this.brickTranspCount = count + 1;
  }

  private pushHead(
    px: number, py: number, pz: number,
    rx: number, ry: number, rz: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number,
    faceStyle: number, flash: number
  ): void {
    if (this.headCount >= MAX_HEAD_INST) return;
    const o = this.headCount * INSTANCE_FLOATS;
    mat4FromPosEulerScale(this.heads, o, px, py, pz, rx, ry, rz, sx, sy, sz);
    this.heads[o + 16] = r;
    this.heads[o + 17] = g;
    this.heads[o + 18] = b;
    this.heads[o + 19] = 1.0;
    this.heads[o + 20] = MAT_HEAD;
    this.heads[o + 21] = faceStyle;
    this.heads[o + 22] = flash;
    this.heads[o + 23] = 1.0;
    this.headCount++;
  }

  private pushSphere(
    px: number, py: number, pz: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number, a: number,
    mat: number
  ): void {
    if (this.sphereCount >= MAX_SPHERE_INST) return;
    const o = this.sphereCount * INSTANCE_FLOATS;
    mat4FromPosEulerScale(this.spheres, o, px, py, pz, 0, 0, 0, sx, sy, sz);
    this.spheres[o + 16] = r;
    this.spheres[o + 17] = g;
    this.spheres[o + 18] = b;
    this.spheres[o + 19] = a;
    this.spheres[o + 20] = mat;
    this.spheres[o + 21] = sx;
    this.spheres[o + 22] = sy;
    this.spheres[o + 23] = sz;
    this.sphereCount++;
  }

  /** Rotated, non-uniformly scaled smooth mesh instance (cylinder / cone / frustum / torus / ellipsoid). */
  public pushProp(
    kind: number,
    px: number, py: number, pz: number,
    rx: number, ry: number, rz: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number,
    mat: number
  ): void {
    let buf: Float32Array;
    let idx: number;
    if (kind === PROP_SPHERE) {
      if (this.sphereCount >= MAX_SPHERE_INST) return;
      buf = this.spheres; idx = this.sphereCount++;
    } else {
      if (this.propCount[kind] >= MAX_PROP_INST) return;
      buf = this.props[kind]; idx = this.propCount[kind]++;
    }
    const o = idx * INSTANCE_FLOATS;
    mat4FromPosEulerScale(buf, o, px, py, pz, rx, ry, rz, sx, sy, sz);
    buf[o + 16] = r; buf[o + 17] = g; buf[o + 18] = b; buf[o + 19] = 1.0;
    buf[o + 20] = mat; buf[o + 21] = sx; buf[o + 22] = sy; buf[o + 23] = sz;
  }

  private pushPropQuat(
    kind: number,
    px: number, py: number, pz: number,
    qx: number, qy: number, qz: number, qw: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number,
    mat: number
  ): void {
    let buf: Float32Array;
    let idx: number;
    if (kind === PROP_SPHERE) {
      if (this.sphereCount >= MAX_SPHERE_INST) return;
      buf = this.spheres; idx = this.sphereCount++;
    } else {
      if (this.propCount[kind] >= MAX_PROP_INST) return;
      buf = this.props[kind]; idx = this.propCount[kind]++;
    }
    const o = idx * INSTANCE_FLOATS;
    mat4FromPosQuatScale(buf, o, px, py, pz, qx, qy, qz, qw, sx, sy, sz);
    buf[o + 16] = r; buf[o + 17] = g; buf[o + 18] = b; buf[o + 19] = 1.0;
    buf[o + 20] = mat; buf[o + 21] = sx; buf[o + 22] = sy; buf[o + 23] = sz;
  }

  private pushWedgeQuat(
    opaque: boolean,
    px: number, py: number, pz: number,
    qx: number, qy: number, qz: number, qw: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number, a: number,
    mat: number
  ): void {
    const buf = opaque ? this.wedgeOpaque : this.wedgeTransp;
    const max = opaque ? MAX_WEDGE_INST : MAX_WEDGE_TRANSP_INST;
    const count = opaque ? this.wedgeOpaqueCount : this.wedgeTranspCount;
    if (count >= max) return;
    const o = count * INSTANCE_FLOATS;
    mat4FromPosQuatScale(buf, o, px, py, pz, qx, qy, qz, qw, sx, sy, sz);
    buf[o + 16] = r; buf[o + 17] = g; buf[o + 18] = b; buf[o + 19] = a;
    buf[o + 20] = mat; buf[o + 21] = sx; buf[o + 22] = sy; buf[o + 23] = sz;
    if (opaque) this.wedgeOpaqueCount = count + 1;
    else this.wedgeTranspCount = count + 1;
  }

  private pushSword(
    px: number, py: number, pz: number,
    rx: number, ry: number, rz: number,
    r: number, g: number, b: number,
    mat: number
  ): void {
    if (this.swordCount >= MAX_SWORD_INST) return;
    const o = this.swordCount * INSTANCE_FLOATS;
    mat4FromPosEulerScale(this.swords, o, px, py, pz, rx, ry, rz, 1.0, 1.0, 1.0);
    this.swords[o + 16] = r;
    this.swords[o + 17] = g;
    this.swords[o + 18] = b;
    this.swords[o + 19] = 1.0;
    this.swords[o + 20] = mat;
    this.swords[o + 21] = 1.0;
    this.swords[o + 22] = 1.0;
    this.swords[o + 23] = 1.0;
    this.swordCount++;
  }

  // ---- Held tools: multi-part models built in the fist's frame (no per-frame allocation) ----
  private tfX = 0; private tfY = 0; private tfZ = 0;
  private tfT = 0; private tfCt = 1; private tfSt = 0;
  private tfYaw = 0; private tfCy = 1; private tfSy = 0;

  /** Sets the tool frame: origin at the fist, R = Ry(yaw)·Rx(t). */
  /** One R6 limb hinged at pivotY (shared by NPCs; flash whitens the color). */
  private pushR6Limb(
    px: number, py: number, pz: number, yaw: number, cy: number, sn: number,
    lx: number, pivotY: number, half: number, len: number, a: number,
    c: readonly [number, number, number], fl: number
  ): void {
    const offY = -half * Math.cos(a);
    const offZ = -half * Math.sin(a);
    this.pushBrick(
      true, px + lx * cy + offZ * sn, py + pivotY + offY, pz - lx * sn + offZ * cy, a, yaw, 0, 0.98, len, 0.98,
      c[0] + (1 - c[0]) * fl, c[1] + (1 - c[1]) * fl, c[2] + (1 - c[2]) * fl, 1.0, MAT_SMOOTH
    );
  }

  private beginTool(x: number, y: number, z: number, t: number, yaw: number): void {
    this.tfX = x; this.tfY = y; this.tfZ = z;
    this.tfT = t; this.tfCt = Math.cos(t); this.tfSt = Math.sin(t);
    this.tfYaw = yaw; this.tfCy = Math.cos(yaw); this.tfSy = Math.sin(yaw);
  }

  /** One part in the tool frame. kind < 0 = brick, else a PROP_* mesh. Local rotation is Rx(prx)·Rz(prz). */
  private tp(kind: number, lx: number, ly: number, lz: number, w: number, h: number, d: number, c: RGB, mat = MAT_SMOOTH, prx = 0, prz = 0): void {
    const y1 = ly * this.tfCt - lz * this.tfSt;
    const z1 = ly * this.tfSt + lz * this.tfCt;
    const px = this.tfX + lx * this.tfCy + z1 * this.tfSy;
    const pz = this.tfZ - lx * this.tfSy + z1 * this.tfCy;
    const py = this.tfY + y1;
    if (kind < 0) this.pushBrick(true, px, py, pz, this.tfT + prx, this.tfYaw, prz, w, h, d, c[0], c[1], c[2], 1, mat);
    else this.pushProp(kind, px, py, pz, this.tfT + prx, this.tfYaw, prz, w, h, d, c[0], c[1], c[2], mat);
  }

  /** Cylinder/cone segment whose local +y runs from point 0 to point 1 (tool frame). */
  private tseg(kind: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, dia: number, c: RGB, mat = MAT_SMOOTH): void {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const L = Math.hypot(dx, dy, dz) || 1;
    this.tp(kind, (x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5, dia, L, dia, c, mat, Math.atan2(dz, dy), Math.asin(-dx / L));
  }

  /** Linked Sword: steel blade with a darker fuller and bright edge, gunmetal crossguard with gold caps and a ruby, leather grip. */
  private pushToolSword(lunging: boolean): void {
    const HP = Math.PI * 0.5;
    const blade = lunging ? C_TOOL_GLOW : C_SILVER;
    const mat = lunging ? MAT_NEON : MAT_SMOOTH;
    this.tp(-1, 0, 0, 3.25, 0.18, 0.7, 3.8, blade, mat); // blade first: physics.test reads it as the brick after the arm
    this.tp(-1, 0, 0, 3.05, 0.2, 0.2, 3.2, C_STEEL, mat);
    this.tp(-1, 0, 0.33, 3.25, 0.19, 0.06, 3.8, C_WHITE, mat);
    this.tp(-1, 0, -0.33, 3.25, 0.19, 0.06, 3.8, C_STEEL_L, mat);
    this.tp(PROP_CONE, 0, 0, 5.5, 0.18, 0.7, 0.7, blade, mat, HP);
    this.tp(-1, 0, 0, 1.22, 1.8, 0.44, 0.44, C_GUNMETAL); // dark guard reads against the default yellow arm
    this.tp(PROP_SPHERE, -0.92, 0, 1.22, 0.46, 0.46, 0.46, C_GOLD_L);
    this.tp(PROP_SPHERE, 0.92, 0, 1.22, 0.46, 0.46, 0.46, C_GOLD_L);
    this.tp(PROP_SPHERE, 0, 0, 1.22, 0.5, 0.42, 0.5, C_RUBY);
    this.tp(PROP_CYL, 0, 0, 0.6, 0.34, 1.0, 0.34, C_LEATHER, MAT_SMOOTH, HP);
    this.tp(PROP_CYL, 0, 0, 0.9, 0.38, 0.08, 0.38, C_GOLD_D, MAT_SMOOTH, HP);
  }

  /** Rocket launcher: olive tube with gunmetal muzzle and flare, yellow warning band, red warhead, scope. */
  private pushToolRocket(): void {
    const HP = Math.PI * 0.5;
    const ty = 0.8;
    this.tp(PROP_CYL, 0, ty, 0.7, 0.72, 3.4, 0.72, C_OLIVE, MAT_SMOOTH, HP);
    this.tp(PROP_CYL, 0, ty, 2.35, 0.86, 0.24, 0.86, C_GUNMETAL, MAT_SMOOTH, HP);
    this.tp(PROP_CYL, 0, ty, -0.95, 0.88, 0.32, 0.88, C_GUNMETAL, MAT_SMOOTH, HP);
    this.tp(PROP_CYL, 0, ty, 1.75, 0.76, 0.18, 0.76, C_WARN, MAT_SMOOTH, HP);
    this.tp(PROP_CYL, 0, ty, 2.52, 0.48, 0.16, 0.48, C_RED, MAT_SMOOTH, HP);
    this.tp(PROP_CONE, 0, ty, 2.85, 0.48, 0.52, 0.48, C_RED, MAT_SMOOTH, HP);
    this.tp(-1, 0, 0.3, 0.05, 0.26, 0.7, 0.34, C_GUNMETAL, MAT_SMOOTH, -0.25);
    this.tp(-1, 0, ty + 0.42, 0.75, 0.12, 0.16, 0.28, C_INK);
    this.tp(PROP_CYL, 0, ty + 0.56, 0.75, 0.22, 0.8, 0.22, C_INK, MAT_SMOOTH, HP);
    this.tp(PROP_SPHERE, 0, ty + 0.56, 1.16, 0.18, 0.18, 0.06, C_CYAN, MAT_NEON);
  }

  /** Slingshot: wooden Y fork with a leather grip wrap, red band and a stone in the pouch. */
  private pushToolSlingshot(): void {
    const z = 0.15;
    this.tp(PROP_CYL, 0, 0.5, z, 0.38, 1.4, 0.38, C_WOOD);
    this.tp(PROP_CYL, 0, 0.8, z, 0.44, 0.4, 0.44, C_LEATHER);
    this.tseg(PROP_CYL, 0, 1.1, z, -0.6, 2.05, z, 0.32, C_WOOD);
    this.tseg(PROP_CYL, 0, 1.1, z, 0.6, 2.05, z, 0.32, C_WOOD);
    this.tp(PROP_SPHERE, 0, 1.14, z, 0.4, 0.4, 0.4, C_WOOD);
    this.tp(PROP_SPHERE, -0.6, 2.05, z, 0.4, 0.4, 0.4, C_WOOD_D);
    this.tp(PROP_SPHERE, 0.6, 2.05, z, 0.4, 0.4, 0.4, C_WOOD_D);
    this.tseg(PROP_CYL, -0.6, 2.05, z, 0, 1.8, -0.42, 0.11, C_RED);
    this.tseg(PROP_CYL, 0.6, 2.05, z, 0, 1.8, -0.42, 0.11, C_RED);
    this.tp(PROP_SPHERE, 0, 1.8, -0.44, 0.44, 0.3, 0.24, C_LEATHER_D);
    this.tp(PROP_SPHERE, 0, 1.82, -0.5, 0.26, 0.26, 0.26, C_STEEL_L);
  }

  /** Bomb: glossy black ball, steel cap, curved fuse with a flickering spark and a blinking arm light. */
  private pushToolBomb(simTime: number): void {
    const blink = Math.sin(simTime * 16) > 0;
    const flick = 0.85 + 0.3 * Math.abs(Math.sin(simTime * 23));
    this.tp(PROP_SPHERE, 0, 0.35, 0.55, 1.15, 1.15, 1.15, C_BLACK_HI);
    this.tp(PROP_CYL, 0, 0.95, 0.46, 0.42, 0.22, 0.42, C_STEEL, MAT_SMOOTH, -0.3);
    this.tseg(PROP_CYL, 0, 1.04, 0.43, 0.08, 1.34, 0.28, 0.08, C_FUSE);
    this.tseg(PROP_CYL, 0.08, 1.34, 0.28, 0.2, 1.5, 0.36, 0.08, C_FUSE);
    this.tp(PROP_SPHERE, 0.2, 1.53, 0.37, 0.26 * flick, 0.26 * flick, 0.26 * flick, C_ORANGE, MAT_NEON);
    this.tp(PROP_SPHERE, 0.2, 1.53, 0.37, 0.12, 0.12, 0.12, C_LAMP, MAT_NEON);
    this.tp(PROP_SPHERE, 0, 0.5, 1.12, 0.2, 0.2, 0.08, blink ? C_RUBY : C_RED_D, blink ? MAT_NEON : MAT_SMOOTH);
  }

  /** Snowball: packed white ball with a few lumps. */
  private pushToolSnowball(): void {
    this.tp(PROP_SPHERE, 0, 0.3, 0.7, 1.2, 1.15, 1.2, C_SNOW);
    this.tp(PROP_SPHERE, 0.3, 0.6, 0.85, 0.46, 0.4, 0.46, C_SNOW_L);
    this.tp(PROP_SPHERE, -0.34, 0.2, 1.05, 0.44, 0.38, 0.44, C_SNOW_L);
    this.tp(PROP_SPHERE, 0.16, 0.0, 0.5, 0.42, 0.36, 0.42, C_SNOW_L);
  }

  /** Studio Custom Tool: procedural 3D weapon/item from creator's shape & BrickColors. */
  private pushCustomTool(def: CustomToolDef, lunging: boolean, simTime: number): void {
    const HP = Math.PI * 0.5;
    const c1 = getBrickRGB(def.colorIdx);
    const c2 = getBrickRGB(def.accentColorIdx);
    const bladeMat = lunging ? MAT_NEON : MAT_SMOOTH;
    if (def.shape === 'blaster') {
      this.tp(-1, 0, 0.25, 0.05, 0.28, 0.72, 0.36, C_GUNMETAL);
      this.tp(-1, 0, 0.72, 0.85, 0.38, 0.46, 2.2, c1, MAT_SMOOTH);
      this.tp(PROP_CYL, 0, 0.72, 2.1, 0.24, 0.65, 0.24, c2, MAT_NEON, HP);
      this.tp(PROP_SPHERE, 0, 1.02, 0.75, 0.22, 0.22, 0.45, c2, MAT_NEON);
    } else if (def.shape === 'launcher') {
      this.tp(PROP_CYL, 0, 0.8, 0.75, 0.76, 3.2, 0.76, c1, MAT_SMOOTH, HP);
      this.tp(PROP_CYL, 0, 0.8, 2.35, 0.88, 0.26, 0.88, C_GUNMETAL, MAT_SMOOTH, HP);
      this.tp(PROP_CYL, 0, 0.8, 1.75, 0.8, 0.2, 0.8, c2, MAT_NEON, HP);
      this.tp(-1, 0, 0.3, 0.05, 0.26, 0.7, 0.34, C_GUNMETAL, MAT_SMOOTH, -0.25);
    } else if (def.shape === 'staff') {
      this.tp(PROP_CYL, 0, 0, 1.9, 0.24, 4.2, 0.24, c1, MAT_SMOOTH, HP);
      const pulse = 0.85 + 0.15 * Math.sin(simTime * 10);
      this.tp(PROP_SPHERE, 0, 0, 4.2, 0.72 * pulse, 0.72 * pulse, 0.72 * pulse, c2, MAT_NEON);
      this.tp(PROP_TORUS, 0, 0, 3.9, 0.9, 0.9, 0.9, c1, MAT_SMOOTH, HP);
    } else if (def.shape === 'wand') {
      this.tp(PROP_CYL, 0, 0, 1.1, 0.18, 2.2, 0.18, c1, MAT_SMOOTH, HP);
      this.tp(PROP_SPHERE, 0, 0, 2.35, 0.45, 0.45, 0.45, c2, MAT_NEON);
    } else if (def.shape === 'hammer') {
      this.tp(PROP_CYL, 0, 0, 1.8, 0.24, 3.6, 0.24, C_WOOD, MAT_SMOOTH, HP);
      this.tp(-1, 0, 0, 3.55, 1.9, 1.0, 1.0, c1, MAT_SMOOTH);
      this.tp(-1, 0, 0, 3.55, 1.96, 0.72, 0.72, c2, MAT_NEON);
    } else {
      // sword
      this.tp(-1, 0, 0, 3.15, 0.2, 0.68, 3.7, c1, bladeMat);
      this.tp(PROP_CONE, 0, 0, 5.3, 0.2, 0.68, 0.68, c2, MAT_NEON, HP);
      this.tp(-1, 0, 0, 1.2, 1.7, 0.4, 0.4, c2, MAT_SMOOTH);
      this.tp(PROP_CYL, 0, 0, 0.6, 0.32, 1.0, 0.32, C_LEATHER, MAT_SMOOTH, HP);
    }
  }

  /**
   * Klautthe premium accessory line: 14 smooth multi-part R6 accessories anchored to the head socket,
   * built from ellipsoids, soft cylinders, cones, frustum chains and tori (no voxel look).
   * Design rules (art-direction pass): bold oversized silhouettes, no head-yellow as a main color,
   * brims/straps >= 0.10 thick, every face item visible from behind, shell seams covered by bands.
   * Local frame: +x = avatar's right, +y = up from head center, +z = face direction. Head is a
   * 1.18 cylinder (radius 0.59, top at +0.59). R = Ry(yaw+ry)·Rx(rx)·Rz(rz): +rx tilts up toward +z,
   * +rz tilts +x toward +y. Keep HAT_TOP in sync when changing heights.
   */
  private pushHat(
    hatId: number,
    px: number, headY: number, pz: number,
    yaw: number, cy: number, siny: number,
    sxz: number, sy: number,
    simTime: number,
    headRGB: RGB = [0.96, 0.80, 0.19]
  ): void {
    if (hatId <= 0) return;
    const HP = Math.PI * 0.5;
    const E = PROP_SPHERE, C = PROP_CYL, K = PROP_CONE, F = PROP_FRUSTUM, T = PROP_TORUS;
    const wx = (lx: number, lz: number) => px + (lx * cy + lz * siny) * sxz;
    const wz = (lx: number, lz: number) => pz + (-lx * siny + lz * cy) * sxz;
    const P = (lx: number, ly: number, lz: number, w: number, h: number, d: number, c: RGB, mat = MAT_SMOOTH, rx = 0, rz = 0, ry = 0) =>
      this.pushBrick(true, wx(lx, lz), headY + ly * sy, wz(lx, lz), rx, yaw + ry, rz, w * sxz, h * sy, d * sxz, c[0], c[1], c[2], 1, mat);
    const Q = (k: number, lx: number, ly: number, lz: number, w: number, h: number, d: number, c: RGB, mat = MAT_SMOOTH, rx = 0, rz = 0, ry = 0) =>
      this.pushProp(k, wx(lx, lz), headY + ly * sy, wz(lx, lz), rx, yaw + ry, rz, w * sxz, h * sy, d * sxz, c[0], c[1], c[2], mat);
    // Mesh whose local +Y runs from point 0 to point 1 (cylinder/frustum/cone segments of horns, spires, straps).
    const seg = (k: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, dia: number, c: RGB, mat = MAT_SMOOTH, depth = dia) => {
      const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
      const L = Math.hypot(dx, dy, dz) || 1;
      Q(k, (x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5, dia, L, depth, c, mat, Math.atan2(dz, dy), Math.asin(-dx / L));
    };
    // Four-point sparkle: two crossed flat ellipsoids facing +z.
    const star = (lx: number, ly: number, lz: number, size: number) => {
      Q(E, lx, ly, lz, size, size * 0.28, 0.04, C_STAR, MAT_NEON);
      Q(E, lx, ly, lz, size * 0.28, size, 0.04, C_STAR, MAT_NEON);
    };

    if (hatId === 1) {
      // Red Cap: tall rounded crown, deep sweatband hiding the seam, thick curved bill, crest, back adjuster
      Q(E, 0, 0.40, -0.02, 1.28, 1.02, 1.28, C_RED);
      Q(C, 0, 0.27, -0.02, 1.28, 0.16, 1.28, C_RED_D);
      Q(E, 0, 0.91, -0.02, 0.18, 0.10, 0.18, C_RED_D);
      Q(C, 0, 0.30, 0.70, 1.12, 0.11, 1.05, C_RED_D, MAT_SMOOTH, 0.30);
      Q(C, 0, 0.56, 0.595, 0.32, 0.04, 0.28, C_WHITE, MAT_SMOOTH, HP);
      Q(T, 0, 0.56, 0.617, 0.20, 0.7, 0.18, C_RED, MAT_SMOOTH, HP);
      Q(C, 0, 0.36, -0.64, 0.34, 0.05, 0.16, C_INK, MAT_SMOOTH, HP);
      Q(E, 0, 0.36, -0.665, 0.14, 0.07, 0.04, C_SILVER);
    } else if (hatId === 2) {
      // Builder's Hard Hat: safety-orange shell + ridge, thick oval brim, reflective stripe, glowing headlamp
      Q(C, 0, 0.30, 0.06, 1.62, 0.10, 1.80, C_ORANGE_D);
      Q(E, 0, 0.46, 0, 1.34, 1.00, 1.42, C_ORANGE);
      Q(E, 0, 0.66, 0, 0.28, 0.64, 1.46, C_ORANGE_L);
      Q(C, 0, 0.55, 0, 1.34, 0.08, 1.42, C_SILVER, MAT_NEON);
      Q(C, 0, 0.62, 0.69, 0.28, 0.12, 0.28, C_INK, MAT_SMOOTH, HP);
      Q(E, 0, 0.62, 0.76, 0.20, 0.20, 0.08, C_LAMP, MAT_NEON);
    } else if (hatId === 3) {
      // Top Hat: wide thick brim, tall silk crown (lifted off pure black), sheen lip, crimson band, gold ring buckle
      Q(C, 0, 0.52, 0, 1.90, 0.10, 1.78, C_BLACK);
      Q(C, 0, 1.00, 0, 1.08, 0.95, 1.08, C_TOPHAT);
      Q(C, 0, 1.44, 0, 1.14, 0.08, 1.14, C_BLACK_HI);
      Q(C, 0, 0.68, 0, 1.12, 0.20, 1.12, C_CRIMSON);
      Q(T, 0, 0.68, 0.565, 0.26, 0.6, 0.24, C_GOLD, MAT_NEON, HP);
    } else if (hatId === 4) {
      // Aviators: large teardrop gradient lenses in gunmetal rims, bridge + brow bar, temples with ear hooks
      for (let s = -1; s <= 1; s += 2) {
        Q(C, s * 0.28, 0.08, 0.63, 0.48, 0.04, 0.38, C_LENS, MAT_SMOOTH, HP);
        Q(E, s * 0.24, -0.04, 0.635, 0.36, 0.26, 0.03, C_LENS);
        Q(E, s * 0.26, -0.01, 0.655, 0.30, 0.12, 0.02, C_LENS_TINT);
        Q(T, s * 0.28, 0.08, 0.645, 0.52, 0.7, 0.42, C_GUNMETAL, MAT_SMOOTH, HP);
        seg(C, s * 0.52, 0.16, 0.64, s * 0.62, 0.18, 0.42, 0.06, C_GUNMETAL);
        seg(C, s * 0.62, 0.18, 0.42, s * 0.62, 0.18, -0.20, 0.06, C_GUNMETAL);
        seg(C, s * 0.62, 0.18, -0.20, s * 0.60, 0.02, -0.36, 0.07, C_INK);
      }
      seg(C, -0.08, 0.18, 0.645, 0.08, 0.18, 0.645, 0.05, C_GUNMETAL);
      seg(C, -0.14, 0.27, 0.645, 0.14, 0.27, 0.645, 0.05, C_GUNMETAL);
      Q(E, -0.38, 0.16, 0.66, 0.10, 0.035, 0.02, C_WHITE, MAT_NEON);
    } else if (hatId === 5) {
      // Viking Helm: taller steel dome, deep bronze band + crest, rivets, nose guard, thick curved ivory horns
      Q(E, 0, 0.44, 0, 1.34, 1.18, 1.34, C_STEEL);
      Q(C, 0, 0.30, 0, 1.38, 0.20, 1.38, C_BRONZE);
      Q(E, 0, 0.66, 0, 0.16, 0.76, 1.40, C_BRONZE);
      Q(E, 0, 0.10, 0.66, 0.14, 0.46, 0.07, C_STEEL);
      for (let k = 0; k < 8; k++) {
        const a = (k + 0.5) * Math.PI * 0.25;
        Q(E, Math.sin(a) * 0.69, 0.30, Math.cos(a) * 0.69, 0.09, 0.09, 0.09, C_STEEL_L);
      }
      for (let s = -1; s <= 1; s += 2) {
        seg(C, s * 0.58, 0.47, 0, s * 0.70, 0.51, 0, 0.42, C_BRONZE);
        seg(C, s * 0.62, 0.50, 0, s * 0.92, 0.62, 0, 0.36, C_IVORY_D);
        Q(E, s * 0.92, 0.62, 0, 0.36, 0.36, 0.36, C_IVORY_D);
        seg(C, s * 0.92, 0.62, 0, s * 1.12, 0.84, 0, 0.30, C_IVORY);
        Q(E, s * 1.12, 0.84, 0, 0.30, 0.30, 0.30, C_IVORY);
        seg(C, s * 1.12, 0.84, 0, s * 1.20, 1.08, 0, 0.23, C_IVORY);
        Q(E, s * 1.20, 1.08, 0, 0.23, 0.23, 0.23, C_IVORY);
        seg(K, s * 1.20, 1.08, 0, s * 1.16, 1.36, 0, 0.23, C_IVORY_L);
      }
    } else if (hatId === 6) {
      // Golden Crown: raised gold band framed by bronze/gold rims, velvet fill + dome, tall cone points with pearls, big jewels, orb & cross
      Q(C, 0, 0.62, 0, 1.30, 0.28, 1.30, C_VELVET);
      Q(E, 0, 0.74, 0, 1.06, 0.80, 1.06, C_VELVET);
      Q(C, 0, 0.62, 0, 1.34, 0.28, 1.34, C_GOLD);
      Q(T, 0, 0.48, 0, 1.40, 1.0, 1.40, C_BRONZE);
      Q(T, 0, 0.76, 0, 1.40, 0.9, 1.40, C_GOLD_L);
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI * 0.25;
        const x = Math.sin(a) * 0.62, z = Math.cos(a) * 0.62;
        const tall = (k & 1) === 0;
        Q(K, x, tall ? 1.05 : 0.97, z, 0.26, tall ? 0.58 : 0.42, 0.26, C_GOLD);
        if (tall) Q(E, x, 1.36, z, 0.17, 0.17, 0.17, C_PEARL);
        else Q(E, Math.sin(a) * 0.68, 0.62, Math.cos(a) * 0.68, 0.09, 0.09, 0.09, C_WHITE, MAT_NEON);
      }
      Q(E, 0, 0.62, 0.68, 0.22, 0.24, 0.09, C_RUBY, MAT_NEON);
      Q(E, 0.68, 0.62, 0, 0.08, 0.20, 0.17, C_SAPPHIRE, MAT_NEON);
      Q(E, -0.68, 0.62, 0, 0.08, 0.20, 0.17, C_SAPPHIRE, MAT_NEON);
      Q(E, 0, 0.62, -0.68, 0.17, 0.20, 0.08, C_EMERALD, MAT_NEON);
      Q(E, 0, 1.16, 0, 0.22, 0.22, 0.22, C_GOLD);
      seg(C, 0, 1.24, 0, 0, 1.48, 0, 0.06, C_GOLD_L, MAT_NEON);
      seg(C, -0.08, 1.38, 0, 0.08, 1.38, 0, 0.06, C_GOLD_L, MAT_NEON);
    } else if (hatId === 7) {
      // Domino Crown: obsidian band with gold rims + dome, four big out-tilted domino tiles with gold outline and glowing pips
      Q(C, 0, 0.56, 0, 1.36, 0.26, 1.36, C_OBSIDIAN);
      Q(T, 0, 0.43, 0, 1.42, 0.9, 1.42, C_GOLD_D);
      Q(T, 0, 0.69, 0, 1.42, 0.9, 1.42, C_GOLD);
      Q(E, 0, 0.68, 0, 1.00, 0.60, 1.00, C_OBSIDIAN);
      Q(E, 0, 1.00, 0, 0.26, 0.26, 0.26, C_WHITE, MAT_NEON);
      const tilt = 0.10, st = Math.sin(tilt), ct = Math.cos(tilt);
      for (let k = 0; k < 4; k++) {
        const ry = (k + 0.5) * HP; // diagonal: front view shows two angled faces, not edge-on prongs
        const nx = Math.sin(ry), nz = Math.cos(ry);
        const tx = nx * 0.64, tz = nz * 0.64, ty = 1.08;
        P(tx - nx * 0.03, ty, tz - nz * 0.03, 0.62, 0.91, 0.10, C_GOLD, MAT_SMOOTH, tilt, 0, ry);
        P(tx, ty, tz, 0.56, 0.85, 0.14, C_OBSIDIAN_L, MAT_SMOOTH, tilt, 0, ry);
        // point on the tilted outer face at height h (rel. center) and sideways offset u
        const face = (h: number, u: number, size: number, c: RGB) => {
          const out = 0.08 + h * st;
          Q(E, tx + nx * out + nz * u, ty + h * ct, tz + nz * out - nx * u, size, size, size, c, MAT_NEON);
        };
        P(tx + nx * 0.075, ty, tz + nz * 0.075, 0.44, 0.03, 0.02, C_GOLD, MAT_SMOOTH, tilt, 0, ry);
        face(0.26, 0.13, 0.12, C_WHITE);
        face(0.12, -0.13, 0.12, C_WHITE);
        face(-0.20, 0, 0.12, C_WHITE);
      }
    } else if (hatId === 8) {
      // Wizard Hat: wide thick brim, violet band with gold trim, tall tapering spire bending into a star-lit tip
      Q(C, 0, 0.50, 0, 2.20, 0.10, 2.20, C_MIDNIGHT_D);
      Q(C, 0, 0.64, 0, 1.32, 0.18, 1.32, C_VIOLET);
      Q(T, 0, 0.73, 0, 1.34, 0.8, 1.34, C_GOLD_D);
      seg(F, 0, 0.58, 0, 0.02, 1.35, 0, 1.30, C_MIDNIGHT);
      Q(E, 0.02, 1.35, 0, 0.65, 0.65, 0.65, C_MIDNIGHT);
      seg(F, 0.02, 1.35, 0, 0.14, 1.85, 0, 0.65, C_MIDNIGHT_L);
      Q(E, 0.14, 1.85, 0, 0.325, 0.325, 0.325, C_MIDNIGHT_L);
      seg(F, 0.14, 1.85, 0, 0.40, 2.10, 0, 0.325, C_MIDNIGHT_L);
      Q(E, 0.40, 2.10, 0, 0.16, 0.16, 0.16, C_MIDNIGHT_L);
      seg(K, 0.40, 2.10, 0, 0.68, 2.08, 0, 0.16, C_MIDNIGHT_L);
      Q(E, 0.72, 2.08, 0, 0.18, 0.18, 0.18, C_STAR, MAT_NEON);
      star(-0.25, 0.92, 0.46, 0.26);
      star(0.32, 0.80, 0.48, 0.20);
      star(0.10, 1.60, 0.25, 0.18);
    } else if (hatId === 9) {
      // Valkyrie Helm: steel dome with gold band + crest, cyan brow + gem, flat dark-gold cheek guards, large fanned wings
      Q(E, 0, 0.44, 0, 1.34, 1.18, 1.34, C_STEEL_L);
      Q(C, 0, 0.30, 0, 1.38, 0.20, 1.38, C_GOLD_D);
      Q(E, 0, 0.66, 0, 0.14, 0.76, 1.40, C_GOLD);
      Q(E, 0, 0.46, 0.67, 0.86, 0.12, 0.12, C_CYAN, MAT_NEON);
      Q(E, 0, 0.62, 0.64, 0.18, 0.22, 0.10, C_CYAN, MAT_NEON);
      for (let s = -1; s <= 1; s += 2) {
        Q(E, s * 0.61, 0.08, 0.26, 0.06, 0.46, 0.44, C_GOLD_D);
        for (let f = 0; f < 5; f++) {
          const a = 0.10 + 0.30 * f;
          const len = 1.00 - 0.10 * f;
          const c = f < 2 ? C_WHITE : f < 4 ? C_PEARL : C_GOLD_L;
          Q(E, s * (0.74 + Math.sin(a) * len * 0.5), 0.66 + Math.cos(a) * len * 0.5, -0.12 - 0.02 * f, 0.20, len, 0.09, c, MAT_SMOOTH, 0, -s * a);
        }
        Q(E, s * 0.72, 0.64, -0.08, 0.18, 0.30, 0.30, C_GOLD);
        Q(E, s * 0.81, 0.66, -0.06, 0.10, 0.10, 0.10, C_CYAN, MAT_NEON);
      }
    } else if (hatId === 10) {
      // Pirate Tricorne: three wide leather walls forming a triangle seen from above (point at the front),
      // tapering ends cross into sharp corners; gold braid peeks over each wall; skull & crossbones above the point
      const crownZ = (y: number) => 0.62 * Math.sqrt(Math.max(0, 1 - ((y - 0.70) / 0.55) ** 2));
      Q(C, 0, 0.57, 0, 1.28, 0.08, 1.28, C_LEATHER_D);
      Q(E, 0, 0.70, 0, 1.24, 1.10, 1.24, C_LEATHER);
      for (let k = 0; k < 3; k++) {
        const phi = k === 0 ? Math.PI : k === 1 ? Math.PI / 3 : -Math.PI / 3;
        const nx = Math.sin(phi), nz = Math.cos(phi);
        // flat-bottomed wall: straight strip below + half-ellipse above (its lower half hides inside the strip)
        Q(E, nx * 0.615, 0.80, nz * 0.615, 2.30, 0.58, 0.05, C_GOLD, MAT_SMOOTH, 0, 0, phi);
        Q(E, nx * 0.64, 0.80, nz * 0.64, 2.22, 0.50, 0.10, C_LEATHER_D, MAT_SMOOTH, 0, 0, phi);
        P(nx * 0.64, 0.675, nz * 0.64, 2.22, 0.25, 0.11, C_LEATHER_D, MAT_SMOOTH, 0, 0, phi);
      }
      seg(C, -0.18, 0.98, crownZ(0.98) + 0.01, 0.18, 1.18, crownZ(1.18) + 0.01, 0.06, C_BONE);
      seg(C, 0.18, 0.98, crownZ(0.98) + 0.01, -0.18, 1.18, crownZ(1.18) + 0.01, 0.06, C_BONE);
      Q(E, 0, 1.08, crownZ(1.08) + 0.03, 0.30, 0.28, 0.10, C_BONE);
      Q(E, 0, 0.97, crownZ(0.97) + 0.02, 0.17, 0.08, 0.07, C_BONE);
      Q(E, -0.065, 1.10, crownZ(1.10) + 0.075, 0.07, 0.07, 0.03, C_INK);
      Q(E, 0.065, 1.10, crownZ(1.10) + 0.075, 0.07, 0.07, 0.03, C_INK);
      Q(E, -0.64, 1.12, -0.30, 0.16, 0.95, 0.26, C_RED, MAT_SMOOTH, -0.55, 0.20);
      Q(E, -0.70, 1.48, -0.58, 0.09, 0.32, 0.18, C_WHITE, MAT_SMOOTH, -0.75, 0.20);
    } else if (hatId === 11) {
      // Propeller Beanie: smooth four-color paneled dome, thick white cuff, raised gold hub, long two-tone propeller
      for (let q = 0; q < 4; q++) {
        const qx = q & 1 ? 1 : -1, qz = q & 2 ? -1 : 1;
        Q(E, qx * 0.03, 0.48, qz * 0.03, 1.24, 1.04, 1.24, BEANIE_COLORS[q]);
      }
      Q(T, 0, 0.32, 0, 1.30, 1.6, 1.30, C_WHITE);
      Q(C, 0, 1.05, 0, 0.09, 0.14, 0.09, C_SILVER);
      Q(E, 0, 1.12, 0, 0.20, 0.14, 0.20, C_GOLD);
      const spin = yaw + simTime * 7.5;
      const hy = headY + 1.16 * sy;
      const hx = wx(0, 0), hz = wz(0, 0);
      const ux = Math.cos(spin) * sxz, uz = -Math.sin(spin) * sxz;
      for (let b = -1; b <= 1; b += 2) {
        const c = b > 0 ? C_RED : BEANIE_COLORS[1];
        this.pushProp(E, hx + ux * 0.45 * b, hy, hz + uz * 0.45 * b, 0, spin, 0, 0.90 * sxz, 0.05 * sy, 0.24 * sxz, c[0], c[1], c[2], MAT_SMOOTH);
        this.pushProp(E, hx + ux * 0.88 * b, hy, hz + uz * 0.88 * b, 0, spin, 0, 0.10 * sxz, 0.07 * sy, 0.10 * sxz, C_STAR[0], C_STAR[1], C_STAR[2], MAT_NEON);
      }
    } else if (hatId === 12) {
      // Charcoal Fedora: mid-grey tapered crown with center dent + front pinches, black band, snap-brim, long teal feather
      Q(C, 0, 0.50, 0.02, 1.90, 0.10, 1.84, C_FEDORA_D, MAT_SMOOTH, 0.08);
      Q(C, 0, 0.69, 0, 1.14, 0.48, 1.18, C_FEDORA);
      Q(E, 0, 0.93, 0, 1.06, 0.30, 1.10, C_FEDORA);
      Q(E, 0, 1.04, -0.02, 0.24, 0.10, 0.84, C_FEDORA_D);
      Q(E, -0.24, 0.96, 0.42, 0.14, 0.20, 0.10, C_FEDORA_D);
      Q(E, 0.24, 0.96, 0.42, 0.14, 0.20, 0.10, C_FEDORA_D);
      Q(C, 0, 0.58, 0, 1.18, 0.14, 1.22, C_INK);
      Q(E, 0.58, 0.58, -0.10, 0.07, 0.14, 0.20, C_INK);
      Q(E, 0.56, 0.84, 0.28, 0.07, 0.55, 0.12, C_TEAL, MAT_SMOOTH, 0, -0.45);
      Q(E, 0.60, 0.76, 0.22, 0.06, 0.34, 0.09, C_LEATHER, MAT_SMOOTH, 0, -0.75);
    } else if (hatId === 13) {
      // Studio Headphones: flat padded strap arching just over the head, silver sliders, round red cups, cushion rings, glowing logo
      let ox = -0.70, oy = 0.34;
      for (let i = 1; i <= 6; i++) {
        const th = -HP + (i / 6) * Math.PI;
        const x = Math.sin(th) * 0.70, y = 0.34 + 0.32 * Math.cos(th);
        seg(C, ox, oy, 0, x, y, 0, 0.10, C_INK, MAT_SMOOTH, 0.26);
        if (i < 6) Q(E, x, y, 0, 0.10, 0.10, 0.26, C_INK);
        ox = x; oy = y;
      }
      for (let s = -1; s <= 1; s += 2) {
        seg(C, s * 0.70, 0.34, 0, s * 0.72, 0.22, 0, 0.07, C_SILVER);
        Q(C, s * 0.74, 0.02, 0, 0.62, 0.18, 0.62, C_RED, MAT_SMOOTH, 0, HP);
        Q(T, s * 0.64, 0.02, 0, 0.60, 1.2, 0.60, C_CUSHION, MAT_SMOOTH, 0, HP);
        Q(C, s * 0.64, 0.02, 0, 0.48, 0.06, 0.48, C_CUSHION, MAT_SMOOTH, 0, HP);
        Q(C, s * 0.84, 0.02, 0, 0.48, 0.04, 0.48, C_RED_D, MAT_SMOOTH, 0, HP);
        Q(T, s * 0.865, 0.02, 0, 0.24, 0.6, 0.24, C_WHITE, MAT_NEON, 0, HP);
      }
    } else if (hatId === 14) {
      // Neon Visor: tall curved wraparound lens in a dark frame, head strap for the back view, big magenta emitters, scanline
      Q(T, 0, 0.14, 0, 1.24, 1.2, 1.24, C_FRAME);
      Q(E, 0, 0.12, 0.40, 1.38, 0.44, 0.66, C_FRAME);
      Q(E, 0, 0.12, 0.43, 1.34, 0.34, 0.62, C_CYAN, MAT_NEON);
      for (let s = -1; s <= 1; s += 2) {
        Q(E, s * 0.68, 0.14, 0.40, 0.12, 0.14, 0.14, C_MAGENTA, MAT_NEON);
      }
      const scan = Math.sin(simTime * 3) * 0.36;
      Q(E, scan, 0.12, 0.43 + 0.31 * Math.sqrt(1 - (scan / 0.67) ** 2) + 0.012, 0.06, 0.30, 0.02, C_WHITE, MAT_NEON);
    } else if (hatId === 15) {
      // Ice Crown (special, R$ only): frosted ice tiara, ring of jagged out-leaning crystal shards (some glowing),
      // taller center cluster, and a continuous stateless drift of frost particles rising off the crown.
      Q(C, 0, 0.42, 0, 1.30, 0.22, 1.30, C_ICE_D);
      Q(T, 0, 0.31, 0, 1.36, 1.0, 1.36, C_ICE_L);
      Q(T, 0, 0.53, 0, 1.36, 0.9, 1.36, C_ICE_L);
      Q(E, 0, 0.56, 0, 1.14, 0.40, 1.14, C_ICE);
      const SHARDS = 11;
      for (let i = 0; i < SHARDS; i++) {
        const a = (i / SHARDS) * Math.PI * 2;
        const sa = Math.sin(a), ca = Math.cos(a);
        const h = 0.55 + 0.38 * Math.abs(Math.sin(i * 2.7 + 0.6)) + (Math.abs(a - Math.PI) > 2.4 ? 0.22 : 0); // tallest at front
        const glow = i % 3 === 0;
        seg(K, sa * 0.56, 0.50, ca * 0.56, sa * (0.56 + h * 0.28), 0.50 + h, ca * (0.56 + h * 0.28), 0.30, glow ? C_ICE_GLOW : (i & 1 ? C_ICE_L : C_ICE), glow ? MAT_NEON : MAT_SMOOTH);
        Q(E, sa * 0.66, 0.42, ca * 0.66, 0.12, 0.14, 0.12, C_ICE_L, MAT_NEON);
      }
      seg(K, 0, 0.62, 0, 0.04, 1.62, 0.06, 0.34, C_ICE_GLOW, MAT_NEON);
      seg(K, -0.16, 0.62, -0.04, -0.30, 1.30, 0.02, 0.28, C_ICE_L);
      seg(K, 0.16, 0.62, -0.04, 0.32, 1.38, -0.06, 0.28, C_ICE);
      // frost particles: each loops every ~2.9s, rising and spiralling outward while shrinking and fading
      const PARTS = 22;
      for (let i = 0; i < PARTS; i++) {
        const ph = (simTime * 0.35 + i * 0.6180339) % 1;
        const ang = i * 2.39996 + simTime * 0.5 + ph * 1.6;
        const rad = 0.35 + 0.55 * ph;
        const lx = Math.sin(ang) * rad, lz = Math.cos(ang) * rad;
        const size = (0.20 * (1 - ph) + 0.05) * sxz;
        const c = i % 3 === 0 ? C_ICE_L : C_ICE_D;
        this.pushBrick(false, wx(lx, lz), headY + (0.70 + ph * 1.55) * sy, wz(lx, lz),
          simTime * 2.1 + i, simTime * 1.7 + i * 0.7, 0.785, size, size, size, c[0], c[1], c[2], 0.35 + 0.6 * (1 - ph), MAT_NEON);
      }
      // twinkles on shard tips
      for (let i = 0; i < 4; i++) {
        const tw = Math.max(0, Math.sin(simTime * 3.1 + i * 1.9));
        if (tw <= 0.05) continue;
        const a = (i * 3 / SHARDS) * Math.PI * 2;
        Q(E, Math.sin(a) * 0.80, 1.20 + 0.06 * i, Math.cos(a) * 0.80, 0.10 * tw, 0.10 * tw, 0.10 * tw, C_WHITE, MAT_NEON);
      }
    } else if (hatId === 16) {
      // Crimson Kabuto: black lacquer hachi dome with radial suji ribs & gold tehen, crimson band + angled mabizashi visor,
      // 3-tier flared shikoro neck/side guard, fukigaeshi ear-flaps, glowing solar maedate, and sweeping golden kuwagata horns.
      // 1. Hachi (dome) + radial crimson/gold ribs + tehen top ornament
      Q(E, 0, 0.50, -0.02, 1.38, 0.96, 1.42, C_OBSIDIAN);
      Q(E, 0, 0.54, -0.02, 0.10, 0.94, 1.45, C_GOLD);
      Q(E, 0, 0.53, -0.02, 1.41, 0.93, 0.12, C_SHOGUN_RED);
      Q(E, 0, 0.52, -0.02, 1.40, 0.93, 0.10, C_SHOGUN_RED, MAT_SMOOTH, 0, 0, Math.PI * 0.25);
      Q(E, 0, 0.52, -0.02, 1.40, 0.93, 0.10, C_SHOGUN_RED, MAT_SMOOTH, 0, 0, -Math.PI * 0.25);
      Q(C, 0, 0.98, -0.02, 0.24, 0.10, 0.24, C_GOLD);
      Q(E, 0, 1.03, -0.02, 0.14, 0.07, 0.14, C_GOLD_L);

      // 2. Crimson band hiding head seam + angled black lacquer mabizashi visor with gold front rim
      Q(C, 0, 0.30, -0.02, 1.42, 0.14, 1.46, C_SHOGUN_RED);
      P(0, 0.30, 0.68, 1.06, 0.11, 0.38, C_OBSIDIAN_L, MAT_SMOOTH, 0.32);
      P(0, 0.25, 0.85, 1.08, 0.06, 0.08, C_GOLD, MAT_SMOOTH, 0.32);

      // 3. Shikoro (3-tier stepped neck & side guard wrapping -z and ±x, clear of +z face)
      for (let tier = 0; tier < 3; tier++) {
        const ly = 0.14 - tier * 0.14;
        const flare = tier * 0.07;
        const col = tier === 1 ? C_OBSIDIAN : C_SHOGUN_RED;
        P(0, ly, -0.74 - flare, 1.24 + flare * 1.4, 0.13, 0.13, col, MAT_SMOOTH, 0.18);
        for (let s = -1; s <= 1; s += 2) {
          P(s * (0.64 + flare * 0.85), ly, -(0.52 + flare * 0.85), 0.62 + flare * 0.4, 0.13, 0.13, col, MAT_SMOOTH, 0.18, 0, -s * 0.72);
          P(s * (0.76 + flare), ly, -0.08, 0.13, 0.13, 0.64 + flare * 0.3, col, MAT_SMOOTH, 0, s * 0.18);
        }
      }
      // Gold lower trim along bottom shikoro tier
      P(0, -0.21, -0.90, 1.54, 0.05, 0.12, C_GOLD, MAT_SMOOTH, 0.18);
      for (let s = -1; s <= 1; s += 2) {
        P(s * 0.79, -0.21, -0.67, 0.70, 0.05, 0.12, C_GOLD, MAT_SMOOTH, 0.18, 0, -s * 0.72);
        P(s * 0.92, -0.21, -0.08, 0.12, 0.05, 0.72, C_GOLD, MAT_SMOOTH, 0, s * 0.18);
      }

      // 4. Fukigaeshi (angled crimson side ear-flaps with gold border & rivet)
      for (let s = -1; s <= 1; s += 2) {
        P(s * 0.73, 0.22, 0.23, 0.08, 0.34, 0.30, C_GOLD, MAT_SMOOTH, 0, s * 0.25, s * 0.35);
        P(s * 0.75, 0.22, 0.24, 0.10, 0.28, 0.24, C_SHOGUN_RED, MAT_SMOOTH, 0, s * 0.25, s * 0.35);
        Q(E, s * 0.80, 0.22, 0.26, 0.10, 0.10, 0.10, C_GOLD_L);
      }

      // 5. Maedate (solar crest) + Kuwagata (sweeping golden crescent horns, tips <= 1.58)
      P(0, 0.56, 0.68, 0.28, 0.24, 0.14, C_GOLD);
      Q(C, 0, 0.72, 0.72, 0.30, 0.08, 0.30, C_SHOGUN_BRIGHT, MAT_NEON, HP);
      Q(T, 0, 0.72, 0.72, 0.34, 0.65, 0.34, C_GOLD_L, MAT_SMOOTH, HP);
      for (let s = -1; s <= 1; s += 2) {
        seg(F, s * 0.12, 0.58, 0.70, s * 0.48, 0.78, 0.73, 0.30, C_GOLD, MAT_SMOOTH, 0.13);
        Q(E, s * 0.48, 0.78, 0.73, 0.22, 0.22, 0.12, C_GOLD);
        seg(F, s * 0.48, 0.78, 0.73, s * 0.78, 1.08, 0.72, 0.24, C_GOLD, MAT_SMOOTH, 0.12);
        Q(E, s * 0.78, 1.08, 0.72, 0.20, 0.20, 0.11, C_GOLD);
        seg(F, s * 0.78, 1.08, 0.72, s * 0.84, 1.38, 0.68, 0.20, C_GOLD_L, MAT_SMOOTH, 0.11);
        Q(E, s * 0.84, 1.38, 0.68, 0.15, 0.15, 0.10, C_GOLD_L);
        seg(K, s * 0.84, 1.38, 0.68, s * 0.70, 1.57, 0.64, 0.15, C_GOLD_L, MAT_SMOOTH, 0.10);
      }
    } else if (hatId === 17) {
      // Gambler's Stovepipe: thick curved brim, stepped burgundy cylinder crown (no frustum), crimson band with gold trim & buckle, tucked Ace card.
      Q(C, 0, 0.34, 0, 1.76, 0.11, 1.88, C_OBSIDIAN);
      for (let s = -1; s <= 1; s += 2) {
        Q(C, s * 0.78, 0.40, 0, 0.38, 0.10, 1.52, C_OBSIDIAN_L, MAT_SMOOTH, 0, s * 0.26);
      }
      // Tall stepped cylindrical crown (top cap at y = 1.48 <= 1.52)
      Q(C, 0, 0.72, 0, 1.24, 0.72, 1.26, C_BURGUNDY_D);
      Q(C, 0, 1.18, 0, 1.30, 0.48, 1.32, C_BURGUNDY);
      Q(C, 0, 1.44, 0, 1.32, 0.08, 1.34, C_OBSIDIAN);
      // Crimson hatband + gold fillets + front gold buckle
      Q(C, 0, 0.47, 0, 1.30, 0.16, 1.32, C_SHOGUN_RED);
      Q(C, 0, 0.40, 0, 1.32, 0.035, 1.34, C_GOLD);
      Q(C, 0, 0.54, 0, 1.32, 0.035, 1.34, C_GOLD);
      Q(T, 0, 0.47, 0.66, 0.20, 0.6, 0.20, C_GOLD_L, MAT_SMOOTH, HP);
      P(0, 0.47, 0.675, 0.14, 0.035, 0.035, C_GOLD_D);
      // Tucked white Ace playing card on right side with crimson diamond pip & gold pin
      P(0.63, 0.68, 0.14, 0.06, 0.40, 0.28, C_WHITE, MAT_SMOOTH, -0.10, -0.22, 0.15);
      P(0.665, 0.70, 0.14, 0.025, 0.11, 0.11, C_SHOGUN_RED, MAT_SMOOTH, Math.PI * 0.25 - 0.10, -0.22, 0.15);
      Q(E, 0.67, 0.52, 0.15, 0.08, 0.08, 0.08, C_GOLD_L);
    } else if (hatId === 18) {
      // Prospector's Lantern Hat: weathered leather brim, C+E crown (top <= 1.16), dark leather band, bronze buckle & glowing front brass lantern.
      Q(C, 0, 0.34, 0.04, 1.84, 0.11, 1.94, C_LEATHER_D);
      Q(C, 0, 0.32, 0.56, 1.28, 0.10, 0.96, C_LEATHER_D, MAT_SMOOTH, 0.12);
      // Lower cylinder + rounded dome crown (top at y = 1.16 <= 1.18)
      Q(C, 0, 0.62, -0.02, 1.28, 0.56, 1.34, C_LEATHER);
      Q(E, 0, 0.94, -0.02, 1.24, 0.44, 1.30, C_LEATHER_D);
      // Dark leather strap + bronze side buckle & rivet
      Q(C, 0, 0.46, -0.02, 1.32, 0.14, 1.38, C_OBSIDIAN_L);
      Q(T, 0.66, 0.46, -0.02, 0.16, 0.6, 0.16, C_BRONZE, MAT_SMOOTH, 0, HP);
      Q(E, -0.66, 0.46, -0.02, 0.08, 0.08, 0.08, C_BRONZE);
      // Solid bronze bracket anchoring glowing MAT_NEON amber lantern directly into crown wall (lz = 0.53..0.75)
      P(0, 0.68, 0.64, 0.22, 0.14, 0.22, C_BRONZE);
      const pulse = 1.0 + 0.04 * Math.sin(simTime * 5.0);
      Q(C, 0, 0.68, 0.74, 0.24 * pulse, 0.26, 0.24 * pulse, C_AMBER_GLOW, MAT_NEON);
      Q(C, 0, 0.83, 0.74, 0.28, 0.06, 0.28, C_GOLD);
      Q(E, 0, 0.87, 0.74, 0.18, 0.06, 0.18, C_GOLD_L);
      Q(C, 0, 0.53, 0.74, 0.28, 0.06, 0.28, C_GOLD);
      Q(T, 0, 0.91, 0.74, 0.14, 0.65, 0.14, C_BRONZE, MAT_SMOOTH, HP);
    } else if (hatId === 19) {
      // Rancher's Cream Hat: wide cream felt brim with upturned side curves, enclosed base crown + cattleman crease, leather band & gold buckle.
      Q(C, 0, 0.34, 0.02, 1.80, 0.11, 2.02, C_CREAM_FELT);
      for (let s = -1; s <= 1; s += 2) {
        Q(C, s * 0.80, 0.44, 0.02, 0.42, 0.10, 1.72, C_CREAM_D, MAT_SMOOTH, 0, s * 0.34);
      }
      // Sleek tapered cowboy crown enclosing R6 head dome + subtle center crease and front pinches (top <= 1.15)
      Q(C, 0, 0.62, -0.02, 1.26, 0.48, 1.34, C_CREAM_FELT);
      Q(C, 0, 0.88, -0.02, 1.12, 0.28, 1.24, C_CREAM_FELT);
      Q(E, 0, 0.98, -0.02, 1.10, 0.34, 1.22, C_CREAM_FELT);
      Q(E, 0, 1.11, -0.02, 0.24, 0.08, 0.96, C_CREAM_D);
      Q(E, -0.28, 0.94, 0.44, 0.14, 0.22, 0.12, C_CREAM_D);
      Q(E, 0.28, 0.94, 0.44, 0.14, 0.22, 0.12, C_CREAM_D);
      // Dark leather band + front gold buckle + rear rivet
      Q(C, 0, 0.46, -0.02, 1.32, 0.15, 1.38, C_LEATHER_D);
      P(0, 0.46, 0.67, 0.24, 0.16, 0.06, C_GOLD);
      Q(T, 0, 0.46, 0.69, 0.20, 0.65, 0.20, C_GOLD_L, MAT_SMOOTH, HP);
      Q(E, 0, 0.46, -0.71, 0.10, 0.10, 0.08, C_GOLD_L);
    } else if (hatId === 20) {
      // Orbital Astro Helmet: sleek ceramic-white EVA helmet with recessed panoramic dark-sapphire visor,
      // sculpted brow & chin breather guard, titanium neck collar + lock ring, rear life-support pack & cyan antenna.
      Q(E, 0, 0.12, -0.04, 1.54, 1.36, 1.54, C_CERAMIC);
      Q(E, 0, 0.26, -0.14, 0.30, 1.10, 1.28, C_CERAMIC_D);
      P(0, 0.10, -0.76, 0.72, 0.74, 0.24, C_CERAMIC_D);
      P(0, 0.22, -0.89, 0.52, 0.08, 0.04, C_STEEL);
      P(0, 0.08, -0.89, 0.52, 0.08, 0.04, C_STEEL);
      P(0, -0.06, -0.89, 0.52, 0.08, 0.04, C_STEEL);
      Q(E, 0.22, 0.36, -0.89, 0.10, 0.10, 0.06, C_PLASMA_CYAN, MAT_NEON);
      // Neck collar + external lock torus (no torso penetration)
      Q(C, 0, -0.50, 0, 1.38, 0.16, 1.38, C_STEEL);
      Q(T, 0, -0.46, 0, 1.46, 0.55, 1.46, C_GUNMETAL);
      // Recessed wraparound panoramic dark-sapphire visor framed by sculpted brow & chin guard
      Q(C, 0, 0.10, 0.06, 1.48, 0.54, 1.44, C_VISOR_SAPPHIRE);
      Q(C, 0, 0.10, 0.08, 1.42, 0.46, 1.44, C_OBSIDIAN);
      P(0, 0.10, 0.79, 0.96, 0.44, 0.06, C_VISOR_SAPPHIRE);
      // Subtle gold-amber reflective visor glint stripe + slim cyan HUD line
      P(-0.22, 0.22, 0.825, 0.36, 0.055, 0.025, C_PLASMA_CYAN, MAT_NEON);
      // Sculpted ceramic brow overhang + chin/jaw guard with steel breather vent
      P(0, 0.42, 0.54, 1.14, 0.18, 0.56, C_CERAMIC, MAT_SMOOTH, 0.16);
      P(0, 0.34, 0.79, 1.06, 0.06, 0.08, C_GUNMETAL);
      P(0, -0.24, 0.54, 1.10, 0.24, 0.54, C_CERAMIC, MAT_SMOOTH, -0.10);
      P(0, -0.26, 0.80, 0.48, 0.14, 0.08, C_GUNMETAL);
      P(0, -0.26, 0.845, 0.36, 0.04, 0.03, C_STEEL);
      // Side temple cheeks + comms pods + left vertical steel antenna (top 1.095 <= 1.12)
      for (let s = -1; s <= 1; s += 2) {
        P(s * 0.62, 0.10, 0.56, 0.16, 0.56, 0.36, C_CERAMIC_D, MAT_SMOOTH, 0, 0, s * -0.24);
        Q(C, s * 0.78, 0.08, -0.02, 0.30, 0.14, 0.30, C_GUNMETAL, MAT_SMOOTH, 0, HP);
        Q(C, s * 0.84, 0.08, -0.02, 0.16, 0.06, 0.16, C_STEEL, MAT_SMOOTH, 0, HP);
      }
      Q(C, -0.82, 0.54, -0.10, 0.07, 0.94, 0.07, C_STEEL);
      Q(E, -0.82, 1.03, -0.10, 0.13, 0.13, 0.13, C_PLASMA_CYAN, MAT_NEON);
    } else if (hatId === 21) {
      // Holo-Scouter Headset: 6-segment top arch, 4-segment rear band, right comms cup + antenna + articulated cyan holo lens,
      // left compact ear cup + 2-segment outer boom mic.
      let ox = -0.70, oy = 0.34;
      for (let i = 1; i <= 6; i++) {
        const th = -HP + (i / 6) * Math.PI;
        const x = Math.sin(th) * 0.70, y = 0.34 + 0.32 * Math.cos(th);
        seg(C, ox, oy, 0, x, y, 0, 0.09, C_GUNMETAL, MAT_SMOOTH, 0.20);
        if (i < 6) Q(E, x, y, 0, 0.09, 0.09, 0.20, C_OBSIDIAN_L);
        ox = x; oy = y;
      }
      seg(C, -0.70, 0.34, 0, -0.64, 0.18, 0.0, 0.07, C_STEEL);
      seg(C, 0.70, 0.34, 0, 0.66, 0.22, 0.04, 0.07, C_STEEL);
      // Curved 4-segment rear band connecting left & right ear cups (zero gap)
      seg(C, -0.64, 0.10, 0.0, -0.46, 0.10, -0.46, 0.11, C_GUNMETAL);
      Q(E, -0.46, 0.10, -0.46, 0.11, 0.11, 0.11, C_OBSIDIAN_L);
      seg(C, -0.46, 0.10, -0.46, 0, 0.10, -0.63, 0.11, C_GUNMETAL);
      Q(E, 0, 0.10, -0.63, 0.11, 0.11, 0.11, C_OBSIDIAN_L);
      seg(C, 0, 0.10, -0.63, 0.46, 0.10, -0.46, 0.11, C_GUNMETAL);
      Q(E, 0.46, 0.10, -0.46, 0.11, 0.11, 0.11, C_OBSIDIAN_L);
      seg(C, 0.46, 0.10, -0.46, 0.66, 0.10, 0.04, 0.11, C_GUNMETAL);
      // Right ear cup + neon cyan ring + angled steel antenna + neon tip (top 1.035 <= 1.04)
      Q(C, 0.66, 0.10, 0.04, 0.42, 0.18, 0.42, C_OBSIDIAN, MAT_SMOOTH, 0, HP);
      Q(T, 0.72, 0.10, 0.04, 0.28, 0.55, 0.28, C_PLASMA_CYAN, MAT_NEON, 0, HP);
      seg(C, 0.72, 0.26, -0.04, 0.78, 0.96, -0.12, 0.07, C_STEEL);
      Q(E, 0.78, 0.98, -0.12, 0.11, 0.11, 0.11, C_PLASMA_CYAN, MAT_NEON);
      // Articulated 2-segment arm strictly outside r = 0.59 holding cyan holo lens + slim frames
      seg(C, 0.66, 0.10, 0.18, 0.58, 0.10, 0.58, 0.06, C_GUNMETAL);
      Q(E, 0.58, 0.10, 0.58, 0.08, 0.08, 0.08, C_STEEL);
      seg(C, 0.58, 0.10, 0.58, 0.38, 0.10, 0.66, 0.06, C_GUNMETAL);
      P(0.18, 0.10, 0.66, 0.42, 0.24, 0.06, C_PLASMA_CYAN, MAT_NEON);
      P(0.18, 0.23, 0.66, 0.44, 0.035, 0.075, C_OBSIDIAN_L);
      P(0.18, -0.03, 0.66, 0.44, 0.035, 0.075, C_OBSIDIAN_L);
      // Left compact ear cup + outer boom mic + capsule
      Q(C, -0.64, 0.10, 0.0, 0.34, 0.14, 0.34, C_GUNMETAL, MAT_SMOOTH, 0, HP);
      seg(C, -0.64, 0.06, 0.12, -0.64, 0.02, 0.24, 0.05, C_OBSIDIAN_L);
      seg(C, -0.64, 0.02, 0.24, -0.54, -0.12, 0.54, 0.05, C_OBSIDIAN_L);
      Q(E, -0.54, -0.12, 0.54, 0.065, 0.065, 0.065, C_STEEL);
      seg(C, -0.54, -0.12, 0.54, -0.24, -0.16, 0.64, 0.05, C_OBSIDIAN_L);
      Q(E, -0.24, -0.16, 0.64, 0.12, 0.10, 0.12, C_OBSIDIAN);
    } else if (hatId === 22) {
      // Plasma Halo: titanium emitter band with 4 magnetic nodes, floating cyan + violet neon tori,
      // and 2 orbiting steel/cyan emitter spheres (peak <= 1.09 <= 1.16).
      Q(C, 0, 0.46, 0, 1.24, 0.11, 1.24, C_GUNMETAL);
      for (let i = 0; i < 4; i++) {
        const a = i * HP;
        const sa = Math.sin(a), ca = Math.cos(a);
        Q(E, sa * 0.62, 0.46, ca * 0.62, 0.14, 0.14, 0.14, C_STEEL);
        Q(E, sa * 0.67, 0.46, ca * 0.67, 0.07, 0.07, 0.07, C_PLASMA_CYAN, MAT_NEON);
      }
      const bob = 0.04 * Math.sin(simTime * 3.0);
      const hy = 0.96 + bob;
      Q(T, 0, hy, 0, 1.38, 0.55, 1.38, C_PLASMA_CYAN, MAT_NEON);
      Q(T, 0, hy, 0, 1.14, 0.35, 1.14, C_VIOLET, MAT_NEON);
      for (let i = 0; i < 2; i++) {
        const a = simTime * 2.2 + i * Math.PI;
        const ox = Math.cos(a) * 0.69, oz = Math.sin(a) * 0.69;
        Q(E, ox, hy, oz, 0.18, 0.18, 0.18, C_STEEL);
        Q(E, ox, hy, oz, 0.11, 0.11, 0.20, C_PLASMA_CYAN, MAT_NEON, 0, 0, a);
      }
    } else if (hatId === 23) {
      // Paladin Plume Helm: polished steel greathelm (y >= -0.58), deeply anchored T-visor (zero lateral air gap & zero z-fighting),
      // gold brow/collar/crest mount, and 4 descending crimson plume ellipsoids (top <= 1.36 <= 1.38).
      Q(C, 0, 0.04, 0, 1.36, 1.24, 1.38, C_STEEL);
      Q(E, 0, 0.62, 0, 1.34, 0.52, 1.36, C_STEEL_L);
      Q(C, 0, -0.51, 0, 1.42, 0.14, 1.44, C_GOLD);
      P(0, 0.06, 0.59, 0.86, 0.78, 0.28, C_STEEL_L);
      P(0, 0.44, 0.61, 0.94, 0.10, 0.30, C_GOLD);
      P(0, 0.16, 0.74, 0.72, 0.14, 0.06, C_OBSIDIAN);
      P(0, -0.115, 0.74, 0.14, 0.41, 0.06, C_OBSIDIAN);
      for (const s of [-1, 1]) {
        P(s * 0.24, -0.06, 0.735, 0.14, 0.045, 0.03, C_OBSIDIAN);
        P(s * 0.24, -0.20, 0.735, 0.14, 0.045, 0.03, C_OBSIDIAN);
      }
      P(0, 0.92, -0.02, 0.18, 0.18, 0.72, C_GOLD);
      Q(E, 0, 1.14, 0.14, 0.24, 0.28, 0.46, C_SHOGUN_BRIGHT);
      Q(E, 0, 1.20, -0.14, 0.24, 0.30, 0.50, C_SHOGUN_RED);
      Q(E, 0, 1.04, -0.44, 0.22, 0.34, 0.44, C_SHOGUN_BRIGHT);
      Q(E, 0, 0.78, -0.66, 0.20, 0.38, 0.32, C_SHOGUN_RED);
    } else if (hatId === 24) {
      // Elven Leaf Circlet: 360-deg gold band + rear filigree, front V-tiara + apex joint sphere + neon sapphire gem,
      // and 2 pairs of swept emerald leaves strictly outside r = 0.59 (top <= 0.84 <= 0.86).
      Q(T, 0, 0.38, 0, 1.34, 0.75, 1.34, C_GOLD);
      Q(E, 0, 0.38, -0.66, 0.24, 0.14, 0.10, C_GOLD_L);
      for (const s of [-1, 1]) {
        seg(C, s * 0.34, 0.42, 0.56, 0, 0.74, 0.64, 0.10, C_GOLD_L);
      }
      Q(E, 0, 0.74, 0.64, 0.10, 0.10, 0.10, C_GOLD_L);
      Q(E, 0, 0.56, 0.66, 0.24, 0.30, 0.12, C_GOLD);
      Q(E, 0, 0.56, 0.71, 0.14, 0.20, 0.08, C_SAPPHIRE, MAT_NEON);
      for (const s of [-1, 1]) {
        Q(E, s * 0.68, 0.60, 0.08, 0.12, 0.46, 0.22, C_EMERALD, MAT_SMOOTH, -0.30, -s * 0.35);
        Q(E, s * 0.68, 0.52, -0.22, 0.11, 0.40, 0.20, C_EMERALD_D, MAT_SMOOTH, -0.55, -s * 0.42);
      }
    } else if (hatId === 25) {
      // Jester's Twin Bells: gold band + recessed inner cylinder enclosed by split violet/crimson domes,
      // 2 gently swaying curved tails (peak <= 1.26 <= 1.28) tipped with golden bells & dark grooves.
      Q(C, 0, 0.34, 0, 1.34, 0.16, 1.36, C_GOLD);
      Q(C, 0, 0.48, 0, 1.18, 0.26, 1.20, C_OBSIDIAN_L);
      Q(E, -0.18, 0.52, 0, 1.04, 0.68, 1.32, C_VIOLET);
      Q(E, 0.18, 0.52, 0, 1.04, 0.68, 1.32, C_SHOGUN_RED);
      for (const s of [-1, 1]) {
        const col = s < 0 ? C_VIOLET_L : C_SHOGUN_BRIGHT;
        const sway = 0.04 * Math.sin(simTime * 4.0 + s);
        seg(F, s * 0.26, 0.76, 0, s * 0.60, 1.18, 0.04, 0.24, col);
        Q(E, s * 0.60, 1.18, 0.04, 0.16, 0.16, 0.16, col);
        seg(F, s * 0.60, 1.18, 0.04, s * 0.94, 1.06 + sway * 0.5, 0.08, 0.16, col);
        Q(E, s * 0.94, 1.06 + sway * 0.5, 0.08, 0.12, 0.12, 0.12, col);
        seg(F, s * 0.94, 1.06 + sway * 0.5, 0.08, s * 1.04, 0.88 + sway, 0.10, 0.12, col);
        Q(E, s * 1.06, 0.84 + sway, 0.10, 0.22, 0.22, 0.22, C_GOLD_L);
        Q(T, s * 1.06, 0.84 + sway, 0.10, 0.22, 0.40, 0.22, C_OBSIDIAN_L);
      }
    } else if (hatId === 26) {
      // Platinum Roadblocks Chain: neck torus + rear chain beads (outside tapered chin r = 0.521),
      // V-chain routed over z = 0.57 before descending below torso top y = -0.58,
      // and non-coplanar "R" medallion oriented for the viewer (-x = viewer's left).
      Q(T, 0, -0.52, 0, 1.24, 0.65, 1.18, C_PLATINUM);
      Q(E, 0, -0.52, -0.56, 0.12, 0.11, 0.12, C_PLATINUM_L);
      for (const s of [-1, 1]) {
        Q(E, s * 0.24, -0.52, -0.56, 0.115, 0.105, 0.115, C_PLATINUM_L);
        Q(E, s * 0.44, -0.52, -0.45, 0.115, 0.105, 0.115, C_PLATINUM_L);
        // V-chain descending over z = 0.57 (clean clearance in front of torso z = 0.50)
        seg(C, s * 0.44, -0.52, 0.46, s * 0.42, -0.55, 0.57, 0.11, C_PLATINUM);
        Q(E, s * 0.42, -0.55, 0.57, 0.125, 0.125, 0.125, C_PLATINUM_L);
        seg(C, s * 0.42, -0.55, 0.57, s * 0.34, -0.80, 0.57, 0.11, C_PLATINUM);
        Q(E, s * 0.34, -0.80, 0.57, 0.125, 0.125, 0.125, C_PLATINUM_L);
        seg(C, s * 0.34, -0.80, 0.57, s * 0.20, -1.08, 0.57, 0.11, C_PLATINUM);
        Q(E, s * 0.20, -1.08, 0.57, 0.125, 0.125, 0.125, C_PLATINUM_L);
        seg(C, s * 0.20, -1.08, 0.57, s * 0.08, -1.32, 0.57, 0.11, C_PLATINUM);
        Q(E, s * 0.08, -1.32, 0.57, 0.12, 0.12, 0.12, C_PLATINUM_L);
      }
      // Bail & non-coplanar medallion stack
      Q(T, 0, -1.33, 0.57, 0.16, 0.55, 0.16, C_PLATINUM_L, MAT_SMOOTH, HP);
      P(0, -1.62, 0.55, 0.62, 0.62, 0.06, C_PLATINUM_D);
      P(0, -1.62, 0.565, 0.56, 0.56, 0.07, C_PLATINUM_L);
      P(0, -1.62, 0.595, 0.44, 0.44, 0.05, C_SHOGUN_RED);
      // Raised platinum "R" oriented for viewer (-x = viewer's left, +x = viewer's right)
      P(-0.10, -1.62, 0.63, 0.07, 0.34, 0.036, C_PLATINUM_L);
      P(-0.01, -1.48, 0.63, 0.20, 0.065, 0.034, C_PLATINUM_L);
      P(-0.01, -1.62, 0.63, 0.20, 0.065, 0.034, C_PLATINUM_L);
      P(0.09, -1.55, 0.63, 0.065, 0.19, 0.035, C_PLATINUM_L);
      seg(C, 0.00, -1.63, 0.63, 0.11, -1.78, 0.63, 0.068, C_PLATINUM_L, MAT_SMOOTH, 0.036);
    } else if (hatId === 27) {
      // Impaled Chest Sword: strictly collinear tilted axis piercing the torso front-to-back,
      // flush impact rings parallel to torso, protruding gold hilt & leather grip in front, steel blade & tip out back.
      const rx = -0.14;
      const ry = 0.08;
      const ux = Math.sin(ry) * Math.cos(rx);
      const uy = -Math.sin(rx);
      const uz = Math.cos(ry) * Math.cos(rx);
      const pt = (s: number): [number, number, number] => [0.06 + s * ux, -1.42 + s * uy, s * uz];
      const sideX = Math.cos(ry);
      const sideZ = -Math.sin(ry);
      const sHit = 0.50 / uz;
      const fHit = pt(sHit);
      const bHit = pt(-sHit);
      // Flush impact wound rings parallel to torso planes (z = ±0.50)
      Q(C, fHit[0], fHit[1], 0.515, 0.30, 0.03, 0.30, C_SHOGUN_RED, MAT_SMOOTH, HP);
      Q(C, fHit[0], fHit[1], 0.522, 0.18, 0.025, 0.18, C_OBSIDIAN_L, MAT_SMOOTH, HP);
      Q(C, bHit[0], bHit[1], -0.515, 0.28, 0.03, 0.28, C_SHOGUN_RED, MAT_SMOOTH, HP);
      Q(C, bHit[0], bHit[1], -0.522, 0.17, 0.025, 0.17, C_OBSIDIAN_L, MAT_SMOOTH, HP);
      // Front blade stub + gold crossguard + leather grip + 3 dark grip rings + gold pommel
      const f0 = pt(0.50), f1 = pt(0.84);
      seg(C, f0[0], f0[1], f0[2], f1[0], f1[1], f1[2], 0.18, C_STEEL_L, MAT_SMOOTH, 0.07);
      const cg = pt(0.86);
      P(cg[0], cg[1], cg[2], 0.92, 0.13, 0.11, C_GOLD, MAT_SMOOTH, rx, 0, ry);
      for (const s of [-1, 1]) {
        Q(E, cg[0] + s * 0.46 * sideX, cg[1], cg[2] + s * 0.46 * sideZ, 0.17, 0.17, 0.17, C_GOLD_L);
      }
      Q(E, cg[0], cg[1], cg[2], 0.14, 0.16, 0.15, C_SHOGUN_BRIGHT);
      const g0 = pt(0.90), g1 = pt(1.38);
      seg(C, g0[0], g0[1], g0[2], g1[0], g1[1], g1[2], 0.11, C_LEATHER_D);
      for (const rs of [1.02, 1.14, 1.26]) {
        const rp = pt(rs);
        Q(T, rp[0], rp[1], rp[2], 0.13, 0.45, 0.13, C_OBSIDIAN_L, MAT_SMOOTH, HP + rx, 0, ry);
      }
      const pom = pt(1.44);
      Q(E, pom[0], pom[1], pom[2], 0.22, 0.22, 0.22, C_GOLD_L);
      Q(T, pom[0], pom[1], pom[2], 0.22, 0.40, 0.22, C_GOLD, MAT_SMOOTH, HP + rx, 0, ry);
      // Back protruding steel blade + tapered platinum cone tip
      const b0 = pt(-0.50), b1 = pt(-1.12), b2 = pt(-1.42);
      seg(C, b0[0], b0[1], b0[2], b1[0], b1[1], b1[2], 0.18, C_STEEL_L, MAT_SMOOTH, 0.07);
      seg(K, b1[0], b1[1], b1[2], b2[0], b2[1], b2[2], 0.18, C_PLATINUM_L, MAT_SMOOTH, 0.07);
    } else if (hatId === 28) {
      // G. Glasses: matte-black angular shades at z = 0.63, silver bridge & "G" temple accents,
      // and continuous 360-deg wraparound temple arms strictly outside head r = 0.59 (top <= 0.24 <= 0.26).
      P(0, 0.21, 0.63, 0.88, 0.06, 0.06, C_OBSIDIAN_L);
      P(0, 0.12, 0.64, 0.12, 0.045, 0.05, C_SILVER);
      for (const s of [-1, 1]) {
        // Non-coplanar outer frame + dark angular lens + subtle upper-corner glare
        P(s * 0.25, 0.10, 0.62, 0.42, 0.29, 0.05, C_OBSIDIAN_L);
        P(s * 0.25, 0.10, 0.63, 0.36, 0.23, 0.06, C_OBSIDIAN);
        P(s * 0.25 + 0.10, 0.16, 0.664, 0.09, 0.03, 0.012, C_STEEL_L);
        // Continuous 360-deg temple arm strictly outside r = 0.59
        seg(C, s * 0.44, 0.15, 0.63, s * 0.64, 0.14, 0.46, 0.08, C_OBSIDIAN_L);
        Q(E, s * 0.64, 0.14, 0.46, 0.09, 0.09, 0.09, C_OBSIDIAN_L);
        seg(C, s * 0.64, 0.14, 0.46, s * 0.64, 0.12, -0.34, 0.08, C_OBSIDIAN_L);
        Q(E, s * 0.64, 0.12, -0.34, 0.08, 0.08, 0.08, C_OBSIDIAN_L);
        seg(C, s * 0.64, 0.12, -0.34, s * 0.60, -0.06, -0.44, 0.075, C_OBSIDIAN);
        Q(E, s * 0.60, -0.06, -0.44, 0.075, 0.075, 0.075, C_OBSIDIAN);
        // Silver "G" accent emblem on outer temple near hinge
        P(s * 0.675, 0.135, 0.28, 0.025, 0.075, 0.11, C_SILVER);
        P(s * 0.682, 0.135, 0.28, 0.018, 0.032, 0.055, C_OBSIDIAN_L);
        P(s * 0.686, 0.130, 0.255, 0.016, 0.020, 0.045, C_SILVER);
      }
    } else if (hatId === 29) {
      // Realistic Sculpted Ears: anatomically layered 3D ears dynamically tinted from headRGB (with hit-flash).
      const skinBase: RGB = headRGB;
      const skinShade: RGB = [headRGB[0] * 0.72, headRGB[1] * 0.70, headRGB[2] * 0.70];
      const skinDeep: RGB = [headRGB[0] * 0.52, headRGB[1] * 0.50, headRGB[2] * 0.50];
      const skinHi: RGB = [
        Math.min(1, headRGB[0] * 1.06),
        Math.min(1, headRGB[1] * 1.06),
        Math.min(1, headRGB[2] * 1.06),
      ];
      for (const s of [-1, 1]) {
        // Base ear shell
        Q(E, s * 0.61, 0.04, -0.02, 0.16, 0.40, 0.26, skinBase, MAT_SMOOTH, 0, s * -0.10, s * -0.22);
        // 4 curved helix rim segments + joint spheres in skinHi
        Q(E, s * 0.60, 0.14, 0.08, 0.065, 0.065, 0.065, skinHi);
        seg(C, s * 0.60, 0.14, 0.08, s * 0.64, 0.23, 0.01, 0.065, skinHi);
        Q(E, s * 0.64, 0.23, 0.01, 0.068, 0.068, 0.068, skinHi);
        seg(C, s * 0.64, 0.23, 0.01, s * 0.67, 0.19, -0.09, 0.065, skinHi);
        Q(E, s * 0.67, 0.19, -0.09, 0.068, 0.068, 0.068, skinHi);
        seg(C, s * 0.67, 0.19, -0.09, s * 0.67, 0.05, -0.13, 0.065, skinHi);
        Q(E, s * 0.67, 0.05, -0.13, 0.068, 0.068, 0.068, skinHi);
        seg(C, s * 0.67, 0.05, -0.13, s * 0.63, -0.11, -0.07, 0.065, skinHi);
        Q(E, s * 0.63, -0.11, -0.07, 0.065, 0.065, 0.065, skinHi);
        // Shaded concha bowl + clearly visible auditory canal
        Q(E, s * 0.64, 0.04, 0.01, 0.10, 0.24, 0.16, skinShade);
        Q(E, s * 0.675, 0.00, 0.03, 0.045, 0.11, 0.09, skinDeep);
        // Antihelix ridge, tragus bump, and smoothly blended earlobe
        Q(E, s * 0.66, 0.07, -0.05, 0.08, 0.18, 0.09, skinBase);
        Q(E, s * 0.61, 0.00, 0.08, 0.08, 0.09, 0.07, skinHi);
        Q(E, s * 0.605, -0.13, -0.01, 0.11, 0.14, 0.14, skinBase);
      }
    }
  }

  /**
   * Renders a custom 16x16 pixel-art T-Shirt on the front chest using horizontal RLE micro-tiles.
   * Zero extra GPU textures, identical appearance in WebGPU & WebGL2, zero per-frame allocations!
   */
  private pushCustomTShirt(
    pixels: Uint8Array,
    baseOff: number,
    px: number, torsoY: number, pz: number,
    yaw: number, cy: number, siny: number,
    sxz: number, sy: number
  ): void {
    const decalW = 1.56;
    const decalH = 1.56;
    const cellW = decalW / 16;
    const cellH = decalH / 16;
    const frontZ = 0.525;
    const wx = (lx: number, lz: number) => px + (lx * cy + lz * siny) * sxz;
    const wz = (lx: number, lz: number) => pz + (-lx * siny + lz * cy) * sxz;

    for (let row = 0; row < 16; row++) {
      let col = 0;
      const ly = torsoY + ((7.5 - row) * cellH) * sy;
      while (col < 16) {
        const val = pixels[baseOff + row * 16 + col];
        if (val === 0) { col++; continue; }
        let runEnd = col + 1;
        while (runEnd < 16 && pixels[baseOff + row * 16 + runEnd] === val) runEnd++;
        const runLen = runEnd - col;
        const centerCol = (col + runEnd) * 0.5 - 8.0;
        const lx = centerCol * cellW;
        const rgb = getBrickRGB(val - 1);
        this.pushBrick(
          true,
          wx(lx, frontZ), ly, wz(lx, frontZ),
          0, yaw, 0,
          (runLen * cellW + 0.004) * sxz, (cellH + 0.004) * sy, 0.03 * sxz,
          rgb[0], rgb[1], rgb[2], 1.0,
          MAT_SMOOTH
        );
        col = runEnd;
      }
    }
  }

  private sortBatchBackToFront(buf: Float32Array, count: number, camX: number, camY: number, camZ: number): void {
    if (count <= 1) return;
    const dist = this.sortDistSq;
    const order = this.sortOrder;
    for (let i = 0; i < count; i++) {
      const o = i * INSTANCE_FLOATS;
      const dx = buf[o + 12] - camX;
      const dy = buf[o + 13] - camY;
      const dz = buf[o + 14] - camZ;
      dist[i] = dx * dx + dy * dy + dz * dz;
      order[i] = i;
    }
    // In-place insertion / quicksort hybrid on index array (descending = farthest first)
    const sortRange = (lo: number, hi: number): void => {
      if (hi - lo <= 16) {
        for (let i = lo + 1; i <= hi; i++) {
          const idx = order[i];
          const d = dist[idx];
          let j = i - 1;
          while (j >= lo && dist[order[j]] < d) {
            order[j + 1] = order[j];
            j--;
          }
          order[j + 1] = idx;
        }
        return;
      }
      const pivot = dist[order[(lo + hi) >> 1]];
      let i = lo;
      let j = hi;
      while (i <= j) {
        while (dist[order[i]] > pivot) i++;
        while (dist[order[j]] < pivot) j--;
        if (i <= j) {
          const tmp = order[i];
          order[i] = order[j];
          order[j] = tmp;
          i++;
          j--;
        }
      }
      if (lo < j) sortRange(lo, j);
      if (i < hi) sortRange(i, hi);
    };
    sortRange(0, count - 1);

    const scratch = this.sortScratch;
    for (let i = 0; i < count; i++) {
      const src = order[i] * INSTANCE_FLOATS;
      const dst = i * INSTANCE_FLOATS;
      for (let k = 0; k < INSTANCE_FLOATS; k++) {
        scratch[dst + k] = buf[src + k];
      }
    }
    buf.set(scratch.subarray(0, count * INSTANCE_FLOATS), 0);
  }

  public buildFromWorld(
    world: WorldState,
    hideLocalSlot = -1,
    viewProj?: Float32Array,
    camX?: number,
    camY?: number,
    camZ?: number,
    lightViewProj?: Float32Array
  ): void {
    this.brickOpaqueCount = 0;
    this.brickTranspCount = 0;
    this.wedgeOpaqueCount = 0;
    this.wedgeTranspCount = 0;
    this.headCount = 0;
    this.sphereCount = 0;
    this.swordCount = 0;
    this.propCount.fill(0);
    this.pointLightCount = 0;
    this.lastCulledCount = 0;

    const lightRefX = camX ?? 0;
    const lightRefY = camY ?? 12;
    const lightRefZ = camZ ?? 0;

    const doCull = !!viewProj && world.brickCount > 64;
    const hasShadowFrustum = doCull && !!lightViewProj;
    if (doCull && viewProj) {
      this.extractFrustumPlanes(viewProj, this.frustumPlanes);
      if (lightViewProj) {
        this.extractFrustumPlanes(lightViewProj, this.shadowFrustumPlanes);
      }
    }

    const quakeX = world.quakeIntensity > 0 ? Math.sin(world.simTime * 42) * world.quakeIntensity : 0;
    const quakeZ = world.quakeIntensity > 0 ? Math.cos(world.simTime * 37) * world.quakeIntensity : 0;

    // 1. Static / Kinematic / Spleef World Bricks (fast AABB matrix + 6-plane camera & shadow frustum culling)
    for (let i = 0; i < world.brickCount; i++) {
      if (!world.bActive[i]) continue;
      const cx = world.bPosX[i] + quakeX;
      const cy = world.bPosY[i];
      const cz = world.bPosZ[i] + quakeZ;
      const hx = world.bHalfX[i];
      const hy = world.bHalfY[i];
      const hz = world.bHalfZ[i];
      const whx = world.brickWorldHalfX(i);
      const whz = world.brickWorldHalfZ(i);
      const isDyn = (world.bFlags[i] & BF_DYNAMIC) !== 0;
      const qo = i * 4;
      const qx = world.bQuat[qo];
      const qy = world.bQuat[qo + 1];
      const qz = world.bQuat[qo + 2];
      const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];
      const is90Y = Math.abs(qy) <= 1e-4 || Math.abs(Math.abs(qy) - Math.SQRT1_2) <= 1e-3 || Math.abs(Math.abs(qy) - 1) <= 1e-3;
      const hasQuat = isDyn || Math.abs(qx) > 1e-4 || Math.abs(qz) > 1e-4 || (!is90Y && Math.abs(qy) > 1e-4);
      const a = world.bAlpha[i];
      if (doCull) {
        const ex = (hasQuat ? Math.hypot(hx, hy, hz) : whx) + 0.25;
        const ey = (hasQuat ? Math.hypot(hx, hy, hz) : hy) + 0.25;
        const ez = (hasQuat ? Math.hypot(hx, hy, hz) : whz) + 0.25;
        if (!this.aabbInFrustum(cx, cy, cz, ex, ey, ez, this.frustumPlanes)) {
          // Preserve off-screen opaque bricks inside the sun shadow frustum so shadows never pop out!
          const castsVisibleShadow = a >= 0.99 && hasShadowFrustum && this.aabbInFrustum(cx, cy, cz, ex, ey, ez, this.shadowFrustumPlanes);
          if (!castsVisibleShadow) {
            this.lastCulledCount++;
            continue;
          }
        }
      }

      let r = world.bColR[i];
      let g = world.bColG[i];
      let b = world.bColB[i];
      let mat = world.bMat[i];

      if ((world.bFlags[i] & (BF_VANISHING | BF_SPLEEF)) && world.bTimer[i] > 0) {
        const blink = Math.sin(world.simTime * 38) > 0 ? 1 : 0;
        r = blink ? 1.0 : 0.98;
        g = blink ? 0.96 : 0.22;
        b = blink ? 0.96 : 0.18;
        mat = MAT_NEON;
      } else if (world.bFlags[i] & BF_BURNING) {
        const flicker = 0.5 + 0.5 * Math.sin(world.simTime * 18 + i * 1.7);
        r = 1.0;
        g = 0.22 + flicker * 0.35;
        b = 0.04;
        mat = MAT_NEON;
      }

      // Register dynamic point lights for MAT_NEON bricks (nearest 16 to camera)
      if (mat === MAT_NEON) {
        const maxH = Math.max(hx, hy, hz);
        const radius = Math.min(36, Math.max(10, maxH * 3.5 + 10));
        const dx = cx - lightRefX;
        const dy = cy - lightRefY;
        const dz = cz - lightRefZ;
        const d2 = dx * dx + dy * dy + dz * dz;
        const maxDist = radius + 140;
        if (d2 <= maxDist * maxDist) {
          const intensity = Math.min(1.4, 0.72 + maxH * 0.08);
          if (this.pointLightCount < MAX_POINT_LIGHTS) {
            const slot = this.pointLightCount++;
            const lo = slot * 4;
            this.pointLightPos[lo] = cx;
            this.pointLightPos[lo + 1] = cy;
            this.pointLightPos[lo + 2] = cz;
            this.pointLightPos[lo + 3] = radius;
            this.pointLightCol[lo] = r;
            this.pointLightCol[lo + 1] = g;
            this.pointLightCol[lo + 2] = b;
            this.pointLightCol[lo + 3] = intensity;
            this.pointLightDistSq[slot] = d2;
          } else {
            let farSlot = 0;
            let farD2 = this.pointLightDistSq[0];
            for (let k = 1; k < MAX_POINT_LIGHTS; k++) {
              if (this.pointLightDistSq[k] > farD2) {
                farD2 = this.pointLightDistSq[k];
                farSlot = k;
              }
            }
            if (d2 < farD2) {
              const lo = farSlot * 4;
              this.pointLightPos[lo] = cx;
              this.pointLightPos[lo + 1] = cy;
              this.pointLightPos[lo + 2] = cz;
              this.pointLightPos[lo + 3] = radius;
              this.pointLightCol[lo] = r;
              this.pointLightCol[lo + 1] = g;
              this.pointLightCol[lo + 2] = b;
              this.pointLightCol[lo + 3] = intensity;
              this.pointLightDistSq[farSlot] = d2;
            }
          }
        }
      }

      const rot = world.bRotY[i] & 3;
      const shape = world.bShape[i];

      if (shape === SHAPE_SPHERE) {
        if (hasQuat) {
          this.pushPropQuat(PROP_SPHERE, cx, cy, cz, qx, qy, qz, qw, hx * 2, hy * 2, hz * 2, r, g, b, mat);
        } else {
          this.pushSphere(cx, cy, cz, hx * 2, hy * 2, hz * 2, r, g, b, a, mat);
        }
      } else if (shape === SHAPE_CYLINDER) {
        if (hasQuat) {
          this.pushPropQuat(PROP_CYL, cx, cy, cz, qx, qy, qz, qw, hx * 2, hy * 2, hz * 2, r, g, b, mat);
        } else {
          this.pushProp(PROP_CYL, cx, cy, cz, 0, rot * (Math.PI * 0.5), 0, hx * 2, hy * 2, hz * 2, r, g, b, mat);
        }
      } else if (shape === SHAPE_CORNER_WEDGE) {
        if (hasQuat) {
          this.pushPropQuat(PROP_CORNER_WEDGE, cx, cy, cz, qx, qy, qz, qw, hx * 2, hy * 2, hz * 2, r, g, b, mat);
        } else {
          this.pushProp(PROP_CORNER_WEDGE, cx, cy, cz, 0, rot * (Math.PI * 0.5), 0, hx * 2, hy * 2, hz * 2, r, g, b, mat);
        }
      } else if (shape === SHAPE_WEDGE) {
        if (hasQuat) {
          this.pushWedgeQuat(a >= 0.99, cx, cy, cz, qx, qy, qz, qw, hx * 2, hy * 2, hz * 2, r, g, b, a, mat);
        } else {
          this.pushWedge(
            a >= 0.99,
            cx, cy, cz,
            rot * (Math.PI * 0.5),
            hx * 2, hy * 2, hz * 2,
            r, g, b, a, mat
          );
        }
      } else if (hasQuat) {
        this.pushBrickQuat(
          cx, cy, cz,
          qx, qy, qz, qw,
          hx * 2, hy * 2, hz * 2,
          r, g, b, a, mat,
          a >= 0.99
        );
      } else if (rot !== 0) {
        this.pushBrick(
          a >= 0.99,
          cx, cy, cz,
          0, rot * (Math.PI * 0.5), 0,
          hx * 2, hy * 2, hz * 2,
          r, g, b, a, mat
        );
      } else {
        this.pushBrickAABB(
          a >= 0.99,
          cx, cy, cz,
          hx * 2, hy * 2, hz * 2,
          r, g, b, a, mat
        );
      }
    }

    // 2. Natural Disaster Visuals (Acid, Tsunami, Volcano, Lightning, Lobby Phase Beacon)
    const disasterActive = (world.mode === MODE_DISASTER && world.roundPhase === 'active' && world.disasterPhase === DISASTER_PHASE_ACTIVE) || (world.mode !== MODE_DISASTER && world.disasterType !== DISASTER_NONE);
    if (world.hazardFluidActive || (disasterActive && world.isActiveDisaster(DISASTER_ACID))) {
      this.pushBrick(
        false,
        0, world.acidLevel - 0.5, 0,
        0, 0, 0,
        140, 1.0, 140,
        BRICK_COLOR.ACID_GREEN[0], BRICK_COLOR.ACID_GREEN[1], BRICK_COLOR.ACID_GREEN[2], 0.62,
        MAT_NEON
      );
    }
    if (disasterActive && world.isActiveDisaster(DISASTER_TSUNAMI) && world.tsunamiActive) {
      // Towering translucent tsunami wall sweeping along X + white foam crest
      this.pushBrick(false, world.tsunamiX, 5.5, 0, 0, 0, 0, 13.5, 13.0, 78, 0.08, 0.48, 0.88, 0.72, MAT_SMOOTH);
      this.pushBrick(false, world.tsunamiX + world.tsunamiDir * 4.5, 12.2, 0, 0, 0, 0, 4.8, 2.2, 78, 0.90, 0.97, 1.0, 0.85, MAT_NEON);
    }
    if (disasterActive && world.isActiveDisaster(DISASTER_VOLCANO)) {
      // Offshore stepped volcano cone at (-44, -6, -42) with glowing magma crater
      const vx = -44, vz = -42;
      this.pushBrick(true, vx, -1.0, vz, 0, 0, 0, 22, 10, 22, 0.24, 0.21, 0.20, 1.0, MAT_SMOOTH);
      this.pushBrick(true, vx, 6.5, vz, 0, 0, 0, 15, 7, 15, 0.20, 0.17, 0.17, 1.0, MAT_SMOOTH);
      this.pushBrick(true, vx, 12.0, vz, 0, 0, 0, 9.5, 5, 9.5, 0.16, 0.14, 0.14, 1.0, MAT_SMOOTH);
      this.pushBrick(true, vx, 14.8, vz, 0, 0, 0, 6.5, 1.0, 6.5, 1.0, 0.30, 0.05, 1.0, MAT_NEON);
    }
    if (disasterActive && world.lightningWarnTimer > 0) {
      const pulse = 0.45 + 0.55 * Math.abs(Math.sin(world.simTime * 18));
      this.pushBrick(false, world.lightningX, world.lightningY + 0.2, world.lightningZ, 0, 0, 0, 6.5, 0.35, 6.5, 1.0, 0.92, 0.15, 0.35 + pulse * 0.45, MAT_NEON);
      this.pushBrick(false, world.lightningX, world.lightningY + 22, world.lightningZ, 0, 0, 0, 0.5, 44, 0.5, 1.0, 0.96, 0.4, 0.25 + pulse * 0.4, MAT_NEON);
    }
    if (world.lightningStrikeFlash > 0.05) {
      this.pushBrick(false, world.lightningX, world.lightningY + 26, world.lightningZ, 0, 0, 0, 2.4, 54, 2.4, 1.0, 0.98, 0.65, Math.min(0.95, world.lightningStrikeFlash), MAT_NEON);
    }
    if (world.mode === MODE_DISASTER && world.lobbySpawnCount > 0) {
      // Dynamic Lobby canopy phase beacon strip
      let br = 0.15, bg = 0.65, bb = 1.0;
      if (world.disasterPhase === DISASTER_PHASE_GRACE) { br = 1.0; bg = 0.72; bb = 0.12; }
      else if (world.disasterPhase === DISASTER_PHASE_ACTIVE) {
        const p = 0.55 + 0.45 * Math.sin(world.simTime * 8);
        br = 1.0; bg = 0.12 * p; bb = 0.10;
      } else if (world.disasterPhase !== DISASTER_PHASE_INTERMISSION) { br = 0.18; bg = 0.90; bb = 0.38; }
      this.pushBrick(true, 0, 36.2, 61.25, 0, 0, 0, 18.0, 0.7, 0.3, br, bg, bb, 1.0, MAT_NEON);
    }

    // 3. Articulated 6-Part Classic R6 Avatars + Custom Colors, Faces, T-Shirts, Hats & Tools
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (!world.pConnected[i] || !world.pAlive[i]) continue;
      if (i === hideLocalSlot) continue;

      const ao = i * AVATAR_BYTES;
      const headRGB = getBrickRGB(world.pAvatar[ao + 0]);
      const torsoRGB = getBrickRGB(world.pAvatar[ao + 1]);
      const leftArmRGB = getBrickRGB(world.pAvatar[ao + 2]);
      const rightArmRGB = getBrickRGB(world.pAvatar[ao + 3]);
      const leftLegRGB = getBrickRGB(world.pAvatar[ao + 4]);
      const rightLegRGB = getBrickRGB(world.pAvatar[ao + 5]);
      const faceStyle = world.pAvatar[ao + 6];
      const hatId = world.pAvatar[ao + 7];
      const tshirtId = world.pHasCustomTShirt[i] ? 0 : world.pAvatar[ao + 8];

      const px = world.pPosX[i];
      const py = world.pPosY[i];
      const pz = world.pPosZ[i];
      const yaw = world.pYaw[i];
      const sy = world.pSquashY[i];
      const sxz = 1 / Math.sqrt(Math.max(0.6, sy));
      const flash = world.pHitFlash[i] > 0 ? 0.65 : 0.0;

      const cy = Math.cos(yaw);
      const siny = Math.sin(yaw);

      const spd = Math.hypot(world.pVelX[i], world.pVelZ[i]);
      const moveAmt = Math.min(1, spd / 12);
      const phase = world.pAnimPhase[i];
      let legSwing = Math.sin(phase) * 0.78 * moveAmt;
      let leftArmRot = -legSwing * 0.9;
      let rightArmRot = legSwing * 0.9;

      if (world.pClimbing[i]) {
        legSwing = Math.sin(phase * 1.4) * 0.65;
        leftArmRot = -2.3 + Math.sin(phase * 1.4) * 0.55;
        rightArmRot = -2.3 - Math.sin(phase * 1.4) * 0.55;
      } else if (!world.pGrounded[i]) {
        leftArmRot = -2.45;
        rightArmRot = -2.45;
        legSwing = 0.28;
      }

      const tool = world.getEquippedToolId(i);
      if (tool !== 0) {
        rightArmRot = -1.48;
        if (world.isRangedTool(tool)) {
          rightArmRot -= clamp(world.pPitch[i], -0.9, 0.9);
        }
        if (world.pLungeTimer[i] > 0) {
          rightArmRot = -1.56;
        } else if (world.pSwingTimer[i] > 0) {
          const st = world.pSwingTimer[i] / 0.28;
          rightArmRot = -2.35 + (1 - st) * 1.65;
        }
      }

      const mix = (c: readonly [number, number, number], ch: number) =>
        c[ch] + (1.0 - c[ch]) * flash;

      const wx = (lx: number, lz: number) => px + (lx * cy + lz * siny) * sxz;
      const wz = (lx: number, lz: number) => pz + (-lx * siny + lz * cy) * sxz;

      // Torso
      const torsoY = py + 3.0 * sy;
      this.pushBrick(
        true,
        px, torsoY, pz,
        0, yaw, 0,
        2.0 * sxz, 2.0 * sy, 1.0 * sxz,
        mix(torsoRGB, 0), mix(torsoRGB, 1), mix(torsoRGB, 2), 1.0,
        tshirtId > 0 ? MAT_TSHIRT : MAT_SMOOTH,
        tshirtId > 0 ? tshirtId : 2.0 * sxz
      );

      // Custom 16x16 Pixel-Art T-Shirt on front chest
      if (world.pHasCustomTShirt[i]) {
        this.pushCustomTShirt(world.pCustomTShirt, i * 256, px, torsoY, pz, yaw, cy, siny, sxz, sy);
      }

      // Head
      const headY = py + 4.58 * sy;
      this.pushHead(
        px, headY, pz,
        0, yaw, 0,
        1.18 * sxz, 1.18 * sy, 1.18 * sxz,
        mix(headRGB, 0), mix(headRGB, 1), mix(headRGB, 2),
        faceStyle, flash
      );

      // Procedural Hat / Accessory
      if (hatId > 0) {
        this.pushHat(hatId, px, headY, pz, yaw, cy, siny, sxz, sy, world.simTime, [mix(headRGB, 0), mix(headRGB, 1), mix(headRGB, 2)]);
      }

      // Left Leg
      {
        const a = legSwing;
        const offY = -1.0 * Math.cos(a);
        const offZ = -1.0 * Math.sin(a);
        this.pushBrick(true, wx(-0.50, offZ), py + (2.0 + offY) * sy, wz(-0.50, offZ), a, yaw, 0, 0.98 * sxz, 2.0 * sy, 0.98 * sxz, mix(leftLegRGB, 0), mix(leftLegRGB, 1), mix(leftLegRGB, 2), 1.0, MAT_SMOOTH);
      }

      // Right Leg
      {
        const a = -legSwing;
        const offY = -1.0 * Math.cos(a);
        const offZ = -1.0 * Math.sin(a);
        this.pushBrick(true, wx(0.50, offZ), py + (2.0 + offY) * sy, wz(0.50, offZ), a, yaw, 0, 0.98 * sxz, 2.0 * sy, 0.98 * sxz, mix(rightLegRGB, 0), mix(rightLegRGB, 1), mix(rightLegRGB, 2), 1.0, MAT_SMOOTH);
      }

      // Left Arm
      {
        const a = leftArmRot;
        const offY = -0.92 * Math.cos(a);
        const offZ = -0.92 * Math.sin(a);
        this.pushBrick(true, wx(-1.50, offZ), py + (3.85 + offY) * sy, wz(-1.50, offZ), a, yaw, 0, 0.98 * sxz, 1.96 * sy, 0.98 * sxz, mix(leftArmRGB, 0), mix(leftArmRGB, 1), mix(leftArmRGB, 2), 1.0, MAT_SMOOTH);
      }

      // Right Arm + Equipped Tool
      {
        const a = rightArmRot;
        const offY = -0.92 * Math.cos(a);
        const offZ = -0.92 * Math.sin(a);
        this.pushBrick(true, wx(1.50, offZ), py + (3.85 + offY) * sy, wz(1.50, offZ), a, yaw, 0, 0.98 * sxz, 1.96 * sy, 0.98 * sxz, mix(rightArmRGB, 0), mix(rightArmRGB, 1), mix(rightArmRGB, 2), 1.0, MAT_SMOOTH);

        if (tool !== 0) {
          const handY = -1.82 * Math.cos(a);
          const handZ = -1.82 * Math.sin(a);
          const hx = wx(1.50, handZ);
          const hy = py + (3.85 + handY) * sy;
          const hz = wz(1.50, handZ);

          // Tool frame = the fist, rotated with the arm: +y up, +z forward when the arm points forward.
          this.beginTool(hx, hy, hz, a + Math.PI * 0.5, yaw);
          if (tool === TOOL_SWORD) this.pushToolSword(world.pLungeTimer[i] > 0);
          else if (tool === TOOL_ROCKET) this.pushToolRocket();
          else if (tool === TOOL_SLINGSHOT) this.pushToolSlingshot();
          else if (tool === TOOL_BOMB) this.pushToolBomb(world.simTime);
          else if (tool === TOOL_SNOWBALL) this.pushToolSnowball();
          else if (tool >= TOOL_CUSTOM_BASE) {
            const cdef = world.getCustomToolDef(tool);
            if (cdef) this.pushCustomTool(cdef, world.pLungeTimer[i] > 0, world.simTime);
          }
        }
      }

      // Soft contact shadow disc
      if (world.pGrounded[i]) {
        this.pushBrick(false, px, py + 0.04, pz, 0, yaw, 0, 2.1, 0.04, 1.6, 0.04, 0.06, 0.10, 0.32, MAT_SMOOTH);
      }
    }

    // 3b. Humanoid NPCs: same R6 rig as players (enemies: green skin + sword), zero per-frame allocation
    for (let n = 0; n < world.npcCount; n++) {
      if (!world.nActive[n] || world.nHp[n] <= 0) continue;
      const enemy = world.nMode[n] === NPC_ENEMY;
      const skin = enemy ? BRICK_COLOR.BRIGHT_GREEN : BRICK_COLOR.BRIGHT_YELLOW;
      const legs = enemy ? BRICK_COLOR.REDDISH_BROWN : BRICK_COLOR.DARK_GREEN;
      const torso = getBrickRGB(world.nColor[n]);
      const fl = world.nHitFlash[n] > 0 ? 0.65 : 0.0;
      const px = world.nPosX[n], py = world.nPosY[n], pz = world.nPosZ[n];
      const yaw = world.nYaw[n];
      const cy = Math.cos(yaw), sn = Math.sin(yaw);
      const moveAmt = Math.min(1, Math.hypot(world.nVelX[n], world.nVelZ[n]) / 12);
      let legSwing = Math.sin(world.nAnimPhase[n]) * 0.78 * moveAmt;
      let lArm = -legSwing * 0.9;
      let rArm = legSwing * 0.9;
      if (!world.nGrounded[n]) { lArm = -2.45; rArm = -2.45; legSwing = 0.28; }
      if (enemy) rArm = world.nSwing[n] > 0 ? -2.35 + (1 - world.nSwing[n] / 0.28) * 1.65 : -1.48;

      this.pushBrick(true, px, py + 3.0, pz, 0, yaw, 0, 2.0, 2.0, 1.0,
        torso[0] + (1 - torso[0]) * fl, torso[1] + (1 - torso[1]) * fl, torso[2] + (1 - torso[2]) * fl, 1.0, MAT_SMOOTH, 2.0);
      this.pushHead(px, py + 4.58, pz, 0, yaw, 0, 1.18, 1.18, 1.18,
        skin[0] + (1 - skin[0]) * fl, skin[1] + (1 - skin[1]) * fl, skin[2] + (1 - skin[2]) * fl, 0, fl);
      this.pushR6Limb(px, py, pz, yaw, cy, sn, -0.5, 2.0, 1.0, 2.0, legSwing, legs, fl);
      this.pushR6Limb(px, py, pz, yaw, cy, sn, 0.5, 2.0, 1.0, 2.0, -legSwing, legs, fl);
      this.pushR6Limb(px, py, pz, yaw, cy, sn, -1.5, 3.85, 0.92, 1.96, lArm, skin, fl);
      this.pushR6Limb(px, py, pz, yaw, cy, sn, 1.5, 3.85, 0.92, 1.96, rArm, skin, fl);
      if (enemy) {
        const handY = -1.82 * Math.cos(rArm);
        const handZ = -1.82 * Math.sin(rArm);
        this.beginTool(px + 1.5 * cy + handZ * sn, py + 3.85 + handY, pz - 1.5 * sn + handZ * cy, rArm + Math.PI * 0.5, yaw);
        this.pushToolSword(false);
      }
      if (world.nGrounded[n]) {
        this.pushBrick(false, px, py + 0.04, pz, 0, yaw, 0, 2.1, 0.04, 1.6, 0.04, 0.06, 0.10, 0.32, MAT_SMOOTH);
      }
    }

    // 4. Dynamic Rigid-Body Debris Pool
    for (let i = 0; i < MAX_DEBRIS; i++) {
      if (!world.dActive[i]) continue;
      const qo = i * 4;
      this.pushBrickQuat(
        world.dPosX[i], world.dPosY[i], world.dPosZ[i],
        world.dQuat[qo], world.dQuat[qo + 1], world.dQuat[qo + 2], world.dQuat[qo + 3],
        world.dHalfX[i] * 2, world.dHalfY[i] * 2, world.dHalfZ[i] * 2,
        world.dColR[i], world.dColG[i], world.dColB[i], 1.0,
        world.dMat[i]
      );
    }

    // 5. Active Projectiles
    for (let i = 0; i < MAX_PROJECTILES; i++) {
      if (!world.prActive[i]) continue;
      const t = world.prType[i];
      const x = world.prPosX[i], y = world.prPosY[i], z = world.prPosZ[i];
      if (world.prColorIdx[i] > 0) {
        const col = getBrickRGB(world.prColorIdx[i] - 1);
        this.pushSphere(x, y, z, t === PROJ_ROCKET ? 1.35 : 0.9, t === PROJ_ROCKET ? 1.35 : 0.9, t === PROJ_ROCKET ? 1.35 : 0.9, col[0], col[1], col[2], 1.0, MAT_NEON);
      } else if (t === PROJ_ROCKET) {
        this.pushSphere(x, y, z, 1.25, 1.25, 1.25, 0.98, 0.35, 0.10, 1.0, MAT_NEON);
      } else if (t === PROJ_PELLET) {
        this.pushSphere(x, y, z, 0.75, 0.75, 0.75, 0.95, 0.88, 0.25, 1.0, MAT_SMOOTH);
      } else if (t === PROJ_BOMB) {
        const pulse = Math.sin(world.simTime * 22) > 0;
        this.pushSphere(x, y, z, 1.55, 1.55, 1.55, pulse ? 1.0 : 0.12, pulse ? 0.20 : 0.12, pulse ? 0.12 : 0.14, 1.0, pulse ? MAT_NEON : MAT_SMOOTH);
      } else if (t === PROJ_SNOWBALL) {
        this.pushSphere(x, y, z, 1.1, 1.1, 1.1, 0.94, 0.98, 1.0, 1.0, MAT_NEON);
      } else if (t === PROJ_METEOR) {
        this.pushSphere(x, y, z, 3.8, 3.8, 3.8, 1.0, 0.32, 0.08, 1.0, MAT_NEON);
      } else if (t === PROJ_LAVA) {
        this.pushSphere(x, y, z, 2.5, 2.5, 2.5, 1.0, 0.22, 0.04, 1.0, MAT_NEON);
      }
    }

    // 6. Pooled Particles
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (!world.ptActive[i]) continue;
      const ratio = Math.max(0.05, world.ptLife[i] / (world.ptMaxLife[i] || 1));
      const sz = world.ptSize[i] * (0.4 + 0.8 * ratio);
      this.pushBrick(
        false,
        world.ptPosX[i], world.ptPosY[i], world.ptPosZ[i],
        world.simTime * 3 + i, world.simTime * 2 + i, 0,
        sz, sz, sz,
        world.ptColR[i], world.ptColG[i], world.ptColB[i], ratio * 0.88,
        MAT_NEON
      );
    }

    // 7. Sort transparent batches back-to-front relative to camera (eliminates alpha overlap artifacts)
    if (camX !== undefined && camY !== undefined && camZ !== undefined) {
      if (this.brickTranspCount > 1) {
        this.sortBatchBackToFront(this.brickTransp, this.brickTranspCount, camX, camY, camZ);
      }
      if (this.wedgeTranspCount > 1) {
        this.sortBatchBackToFront(this.wedgeTransp, this.wedgeTranspCount, camX, camY, camZ);
      }
    }
  }
}
