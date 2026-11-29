// Zero-allocation per-frame instance buffer builder for WebGPU and WebGL2 renderers.
// Supports 15 procedural blocky hats, 10 faces, 11 official T-shirts, and RLE 16x16 custom pixel-art T-shirts.
// Instance layout: 24 floats (96 bytes):
//   [0..15]  column-major 4x4 model matrix
//   [16..19] r, g, b, alpha
//   [20..23] materialType, paramX (scaleX or faceStyle/tshirtId), paramY (scaleY or flash), paramZ (scaleZ)

import { mat4FromPosEulerScale, mat4FromPosQuatScale } from './math';
import { BRICK_COLOR } from './colors';
import { AVATAR_BYTES, getBrickRGB } from './avatar';
import {
  WorldState,
  MAX_PLAYERS,
  MAX_DEBRIS,
  MAX_PROJECTILES,
  MAX_PARTICLES,
  MAT_SMOOTH,
  MAT_NEON,
  MAT_HEAD,
  MAT_TSHIRT,
  BF_VANISHING,
  BF_SPLEEF,
  MODE_DISASTER,
  DISASTER_ACID,
  PROJ_ROCKET,
  PROJ_PELLET,
  PROJ_BOMB,
  PROJ_SNOWBALL,
  PROJ_METEOR,
  TOOL_SWORD,
  TOOL_ROCKET,
  TOOL_SLINGSHOT,
  TOOL_BOMB,
  TOOL_SNOWBALL,
} from './physics';

export const INSTANCE_FLOATS = 24;
export const INSTANCE_BYTES = INSTANCE_FLOATS * 4;

export const MAX_BRICK_INST = 16384;
export const MAX_TRANSP_INST = 4096;
export const MAX_HEAD_INST = 16;
export const MAX_SPHERE_INST = 512;
export const MAX_SWORD_INST = 16;

// Smooth accessory meshes (index = props[] slot; renderers build them in this order). PROP_SPHERE routes to the sphere batch.
export const PROP_CYL = 0;
export const PROP_CONE = 1;
export const PROP_FRUSTUM = 2;
export const PROP_TORUS = 3;
export const PROP_SPHERE = 4;
export const PROP_MESH_COUNT = 4;
export const MAX_PROP_INST = 1024;

// Klautthe accessory palette (RGB 0..1), module-level so hats allocate no color arrays per frame.
type RGB = readonly [number, number, number];
const C_WHITE: RGB = [0.96, 0.96, 0.97];
const C_INK: RGB = [0.08, 0.09, 0.11];
const C_RED: RGB = [0.80, 0.16, 0.12];
const C_RED_L: RGB = [0.88, 0.22, 0.16];
const C_RED_D: RGB = [0.62, 0.10, 0.08];
const C_YEL: RGB = [0.97, 0.80, 0.16];
const C_YEL_L: RGB = [0.99, 0.87, 0.28];
const C_YEL_D: RGB = [0.90, 0.70, 0.10];
const C_SILVER: RGB = [0.80, 0.83, 0.87];
const C_LAMP: RGB = [1.0, 0.95, 0.72];
const C_BLACK: RGB = [0.07, 0.08, 0.10];
const C_BLACK_S: RGB = [0.10, 0.11, 0.14];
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
const C_CYAN_D: RGB = [0.06, 0.66, 0.86];
const C_MAGENTA: RGB = [1.0, 0.22, 0.78];
const C_FRAME: RGB = [0.16, 0.20, 0.26];
const C_LEATHER: RGB = [0.36, 0.22, 0.13];
const C_LEATHER_L: RGB = [0.44, 0.28, 0.17];
const C_LEATHER_D: RGB = [0.26, 0.16, 0.10];
const C_BONE: RGB = [0.94, 0.92, 0.86];
const C_CHAR: RGB = [0.20, 0.22, 0.26];
const C_CHAR_L: RGB = [0.24, 0.26, 0.31];
const C_CHAR_D: RGB = [0.15, 0.16, 0.19];
const C_TEAL: RGB = [0.10, 0.62, 0.62];
const C_CUSHION: RGB = [0.14, 0.15, 0.18];
const BEANIE_COLORS: readonly RGB[] = [C_RED, [0.12, 0.48, 0.86], C_YEL, [0.26, 0.72, 0.30]];

export class RenderBatches {
  public readonly brickOpaque = new Float32Array(MAX_BRICK_INST * INSTANCE_FLOATS);
  public brickOpaqueCount = 0;

  public readonly brickTransp = new Float32Array(MAX_TRANSP_INST * INSTANCE_FLOATS);
  public brickTranspCount = 0;

  public readonly heads = new Float32Array(MAX_HEAD_INST * INSTANCE_FLOATS);
  public headCount = 0;

  public readonly spheres = new Float32Array(MAX_SPHERE_INST * INSTANCE_FLOATS);
  public sphereCount = 0;

  public readonly swords = new Float32Array(MAX_SWORD_INST * INSTANCE_FLOATS);
  public swordCount = 0;

  public readonly props: readonly Float32Array[] = Array.from({ length: PROP_MESH_COUNT }, () => new Float32Array(MAX_PROP_INST * INSTANCE_FLOATS));
  public readonly propCount = new Int32Array(PROP_MESH_COUNT);

  // 6 frustum planes (a, b, c, d) extracted from viewProj (zero allocations)
  private readonly frustumPlanes = new Float32Array(24);
  public lastCulledCount = 0;

  private extractFrustumPlanes(vp: Float32Array): void {
    const p = this.frustumPlanes;
    p[0] = vp[3] + vp[0];  p[1] = vp[7] + vp[4];  p[2] = vp[11] + vp[8];  p[3] = vp[15] + vp[12];
    p[4] = vp[3] - vp[0];  p[5] = vp[7] - vp[4];  p[6] = vp[11] - vp[8];  p[7] = vp[15] - vp[12];
    p[8] = vp[3] + vp[1];  p[9] = vp[7] + vp[5];  p[10] = vp[11] + vp[9]; p[11] = vp[15] + vp[13];
    p[12] = vp[3] - vp[1]; p[13] = vp[7] - vp[5]; p[14] = vp[11] - vp[9]; p[15] = vp[15] - vp[13];
    p[16] = vp[3] + vp[2]; p[17] = vp[7] + vp[6]; p[18] = vp[11] + vp[10]; p[19] = vp[15] + vp[14];
    p[20] = vp[3] - vp[2]; p[21] = vp[7] - vp[6]; p[22] = vp[11] - vp[10]; p[23] = vp[15] - vp[14];
  }

  private aabbInFrustum(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number): boolean {
    const p = this.frustumPlanes;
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
    mat: number
  ): void {
    if (this.brickOpaqueCount >= MAX_BRICK_INST) return;
    const o = this.brickOpaqueCount * INSTANCE_FLOATS;
    mat4FromPosQuatScale(this.brickOpaque, o, px, py, pz, qx, qy, qz, qw, sx, sy, sz);
    this.brickOpaque[o + 16] = r;
    this.brickOpaque[o + 17] = g;
    this.brickOpaque[o + 18] = b;
    this.brickOpaque[o + 19] = a;
    this.brickOpaque[o + 20] = mat;
    this.brickOpaque[o + 21] = sx;
    this.brickOpaque[o + 22] = sy;
    this.brickOpaque[o + 23] = sz;
    this.brickOpaqueCount++;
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
  private pushProp(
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

  /**
   * Klautthe premium accessory line: 14 smooth multi-part R6 accessories anchored to the head socket,
   * built from ellipsoids, soft cylinders, cones, frustum chains and tori (no voxel look).
   * Local frame: +x = avatar's right, +y = up from head center, +z = face direction. Head is a
   * 1.18 cylinder (radius 0.59, top at +0.59). R = Ry(yaw+ry)·Rx(rx)·Rz(rz): +rx tilts up toward +z,
   * +rz tilts +x toward +y.
   */
  private pushHat(
    hatId: number,
    px: number, headY: number, pz: number,
    yaw: number, cy: number, siny: number,
    sxz: number, sy: number,
    simTime: number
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
    // Mesh whose local +Y runs from point 0 to point 1 (cylinder/frustum/cone segments of horns, spires, rods).
    const seg = (k: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, dia: number, c: RGB, mat = MAT_SMOOTH) => {
      const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
      const L = Math.hypot(dx, dy, dz) || 1;
      Q(k, (x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5, dia, L, dia, c, mat, Math.atan2(dz, dy), Math.asin(-dx / L));
    };
    // Four-point sparkle: two crossed flat ellipsoids facing +z.
    const star = (lx: number, ly: number, lz: number, size: number) => {
      Q(E, lx, ly, lz, size, size * 0.28, 0.03, C_STAR, MAT_NEON);
      Q(E, lx, ly, lz, size * 0.28, size, 0.03, C_STAR, MAT_NEON);
    };

    if (hatId === 1) {
      // Red Cap: rounded crown, sweatband, top button, curved oval bill, white crest with red ring
      Q(E, 0, 0.42, -0.02, 1.26, 0.92, 1.26, C_RED);
      Q(C, 0, 0.37, -0.02, 1.24, 0.10, 1.24, C_RED_D);
      Q(E, 0, 0.87, -0.02, 0.16, 0.10, 0.16, C_RED_D);
      Q(C, 0, 0.34, 0.66, 1.10, 0.07, 0.96, C_RED_D, MAT_SMOOTH, 0.30);
      Q(C, 0, 0.56, 0.585, 0.30, 0.04, 0.26, C_WHITE, MAT_SMOOTH, HP);
      Q(T, 0, 0.56, 0.607, 0.18, 0.6, 0.16, C_RED, MAT_SMOOTH, HP);
    } else if (hatId === 2) {
      // Builder's Hard Hat: domed shell + center ridge, oval brim, reflective band, glowing headlamp
      Q(C, 0, 0.36, 0.06, 1.58, 0.06, 1.74, C_YEL_D);
      Q(E, 0, 0.40, 0, 1.32, 1.04, 1.40, C_YEL);
      Q(E, 0, 0.62, 0, 0.26, 0.66, 1.44, C_YEL_L);
      Q(T, 0, 0.50, 0, 1.34, 1.2, 1.42, C_SILVER, MAT_NEON);
      Q(C, 0, 0.58, 0.66, 0.26, 0.10, 0.26, C_INK, MAT_SMOOTH, HP);
      Q(E, 0, 0.58, 0.72, 0.18, 0.18, 0.08, C_LAMP, MAT_NEON);
    } else if (hatId === 3) {
      // Top Hat: oval brim, tall silk crown with sheen lip, crimson band, gold ring buckle
      Q(C, 0, 0.52, 0, 1.72, 0.07, 1.62, C_BLACK);
      Q(C, 0, 0.92, 0, 1.08, 0.78, 1.08, C_BLACK_S);
      Q(C, 0, 1.28, 0, 1.14, 0.08, 1.14, C_BLACK_HI);
      Q(C, 0, 0.66, 0, 1.12, 0.18, 1.12, C_CRIMSON);
      Q(T, 0, 0.66, 0.565, 0.24, 0.6, 0.22, C_GOLD, MAT_NEON, HP);
    } else if (hatId === 4) {
      // Shades → aviators: oval gradient lenses in round gold rims, wire bridge, hinges and temples
      for (let s = -1; s <= 1; s += 2) {
        Q(C, s * 0.27, 0.07, 0.63, 0.40, 0.04, 0.32, C_LENS, MAT_SMOOTH, HP);
        Q(C, s * 0.27, 0.01, 0.645, 0.32, 0.02, 0.12, C_LENS_TINT, MAT_SMOOTH, HP);
        Q(T, s * 0.27, 0.07, 0.645, 0.44, 0.5, 0.36, C_GOLD, MAT_SMOOTH, HP);
        seg(C, s * 0.48, 0.16, 0.64, s * 0.61, 0.18, 0.40, 0.035, C_GOLD);
        seg(C, s * 0.61, 0.18, 0.40, s * 0.61, 0.18, -0.30, 0.035, C_GOLD);
      }
      seg(C, -0.07, 0.15, 0.645, 0.07, 0.15, 0.645, 0.035, C_GOLD);
      seg(C, -0.12, 0.24, 0.645, 0.12, 0.24, 0.645, 0.03, C_GOLD);
      Q(E, -0.35, 0.14, 0.66, 0.09, 0.03, 0.02, C_WHITE, MAT_NEON);
    } else if (hatId === 5) {
      // Viking Helm: steel dome, bronze band + crest, rivets, nose guard, smooth curved ivory horns
      Q(E, 0, 0.42, 0, 1.34, 1.06, 1.34, C_STEEL);
      Q(C, 0, 0.36, 0, 1.38, 0.16, 1.38, C_BRONZE);
      Q(E, 0, 0.62, 0, 0.16, 0.68, 1.40, C_BRONZE);
      Q(E, 0, 0.14, 0.66, 0.13, 0.46, 0.06, C_STEEL);
      for (let k = 0; k < 8; k++) {
        const a = (k + 0.5) * Math.PI * 0.25;
        Q(E, Math.sin(a) * 0.69, 0.36, Math.cos(a) * 0.69, 0.08, 0.08, 0.08, C_STEEL_L);
      }
      for (let s = -1; s <= 1; s += 2) {
        seg(C, s * 0.58, 0.485, 0, s * 0.70, 0.52, 0, 0.36, C_BRONZE);
        seg(C, s * 0.62, 0.50, 0, s * 0.90, 0.60, 0, 0.30, C_IVORY_D);
        Q(E, s * 0.90, 0.60, 0, 0.30, 0.30, 0.30, C_IVORY_D);
        seg(C, s * 0.90, 0.60, 0, s * 1.08, 0.80, 0, 0.25, C_IVORY);
        Q(E, s * 1.08, 0.80, 0, 0.25, 0.25, 0.25, C_IVORY);
        seg(C, s * 1.08, 0.80, 0, s * 1.15, 1.02, 0, 0.19, C_IVORY);
        Q(E, s * 1.15, 1.02, 0, 0.19, 0.19, 0.19, C_IVORY);
        seg(K, s * 1.15, 1.02, 0, s * 1.11, 1.26, 0, 0.19, C_IVORY_L);
      }
    } else if (hatId === 6) {
      // Golden Crown: velvet dome, gold band with rolled rims, alternating cone points + pearls, jewels, orb & cross
      Q(E, 0, 0.62, 0, 1.06, 0.66, 1.06, C_VELVET);
      Q(C, 0, 0.54, 0, 1.34, 0.26, 1.34, C_GOLD);
      Q(T, 0, 0.42, 0, 1.40, 0.9, 1.40, C_GOLD_D);
      Q(T, 0, 0.67, 0, 1.40, 0.9, 1.40, C_GOLD_L);
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI * 0.25;
        const x = Math.sin(a) * 0.62, z = Math.cos(a) * 0.62;
        const tall = (k & 1) === 0;
        Q(K, x, tall ? 0.88 : 0.84, z, 0.20, tall ? 0.40 : 0.30, 0.20, C_GOLD);
        if (tall) Q(E, x, 1.08, z, 0.13, 0.13, 0.13, C_PEARL);
        else Q(E, Math.sin(a) * 0.68, 0.54, Math.cos(a) * 0.68, 0.07, 0.07, 0.07, C_WHITE, MAT_NEON);
      }
      Q(E, 0, 0.54, 0.68, 0.18, 0.20, 0.08, C_RUBY, MAT_NEON);
      Q(E, 0.68, 0.54, 0, 0.06, 0.16, 0.14, C_SAPPHIRE, MAT_NEON);
      Q(E, -0.68, 0.54, 0, 0.06, 0.16, 0.14, C_SAPPHIRE, MAT_NEON);
      Q(E, 0, 0.54, -0.68, 0.14, 0.16, 0.06, C_EMERALD, MAT_NEON);
      Q(E, 0, 0.98, 0, 0.20, 0.20, 0.20, C_GOLD);
      seg(C, 0, 1.06, 0, 0, 1.28, 0, 0.05, C_GOLD_L, MAT_NEON);
      seg(C, -0.07, 1.19, 0, 0.07, 1.19, 0, 0.05, C_GOLD_L, MAT_NEON);
    } else if (hatId === 7) {
      // Domino Crown: obsidian band with gold rims and dome, four domino tiles with glowing pearl pips
      Q(C, 0, 0.56, 0, 1.36, 0.24, 1.36, C_OBSIDIAN);
      Q(T, 0, 0.44, 0, 1.42, 0.9, 1.42, C_GOLD_D);
      Q(T, 0, 0.68, 0, 1.42, 0.9, 1.42, C_GOLD);
      Q(E, 0, 0.66, 0, 0.98, 0.56, 0.98, C_OBSIDIAN);
      Q(E, 0, 0.96, 0, 0.24, 0.24, 0.24, C_WHITE, MAT_NEON);
      for (let k = 0; k < 4; k++) {
        const nx = k === 1 ? 1 : k === 3 ? -1 : 0;
        const nz = k === 0 ? 1 : k === 2 ? -1 : 0;
        const ry = Math.atan2(nx, nz);
        const tx = nx * 0.64, tz = nz * 0.64;
        const fx = tx + nx * 0.08, fz = tz + nz * 0.08; // outer face
        P(tx, 0.92, tz, 0.48, 0.72, 0.14, C_OBSIDIAN_L, MAT_SMOOTH, 0, 0, ry);
        P(fx, 0.92, fz, 0.36, 0.025, 0.02, C_GOLD, MAT_SMOOTH, 0, 0, ry);
        Q(E, fx + nz * 0.11, 1.17, fz - nx * 0.11, 0.09, 0.09, 0.09, C_WHITE, MAT_NEON);
        Q(E, fx - nz * 0.11, 1.03, fz + nx * 0.11, 0.09, 0.09, 0.09, C_WHITE, MAT_NEON);
        Q(E, fx, 0.76, fz, 0.09, 0.09, 0.09, C_WHITE, MAT_NEON);
      }
    } else if (hatId === 8) {
      // Wizard Hat: wide oval brim, glowing gold band, tapering spire that bends into a star-lit tip
      Q(C, 0, 0.50, 0, 2.00, 0.05, 2.00, C_MIDNIGHT_D);
      Q(C, 0, 0.62, 0, 1.18, 0.16, 1.18, C_GOLD, MAT_NEON);
      seg(F, 0, 0.60, 0, 0.04, 1.02, 0, 1.08, C_MIDNIGHT);
      Q(E, 0.04, 1.02, 0, 0.54, 0.54, 0.54, C_MIDNIGHT);
      seg(F, 0.04, 1.02, 0, 0.20, 1.31, 0, 0.54, C_MIDNIGHT_L);
      Q(E, 0.20, 1.31, 0, 0.27, 0.27, 0.27, C_MIDNIGHT_L);
      seg(F, 0.20, 1.31, 0, 0.44, 1.45, 0, 0.27, C_MIDNIGHT_L);
      Q(E, 0.44, 1.45, 0, 0.135, 0.135, 0.135, C_MIDNIGHT_L);
      seg(K, 0.44, 1.45, 0, 0.68, 1.40, 0, 0.135, C_MIDNIGHT_L);
      Q(E, 0.72, 1.39, 0, 0.12, 0.12, 0.12, C_STAR, MAT_NEON);
      star(-0.22, 0.80, 0.39, 0.16);
      star(0.30, 0.72, 0.38, 0.11);
      star(0.12, 1.15, 0.23, 0.10);
    } else if (hatId === 9) {
      // Valkyrie Helm: gold dome, pearl crest, cyan brow + gem, cheek guards, five-feather fanned wings
      Q(E, 0, 0.42, 0, 1.34, 1.06, 1.34, C_GOLD);
      Q(C, 0, 0.36, 0, 1.38, 0.14, 1.38, C_GOLD_D);
      Q(E, 0, 0.62, 0, 0.12, 0.66, 1.38, C_PEARL);
      Q(E, 0, 0.40, 0.66, 0.86, 0.10, 0.10, C_CYAN, MAT_NEON);
      Q(E, 0, 0.54, 0.66, 0.16, 0.20, 0.10, C_CYAN, MAT_NEON);
      for (let s = -1; s <= 1; s += 2) {
        Q(E, s * 0.60, 0.14, 0.24, 0.10, 0.52, 0.50, C_GOLD);
        for (let f = 0; f < 5; f++) {
          const a = 0.10 + 0.30 * f;
          const len = 0.82 - 0.10 * f;
          const c = f < 2 ? C_WHITE : f < 4 ? C_PEARL : C_GOLD_L;
          Q(E, s * (0.74 + Math.sin(a) * len * 0.5), 0.62 + Math.cos(a) * len * 0.5, -0.12 - 0.02 * f, 0.18, len, 0.06, c, MAT_SMOOTH, 0, -s * a);
        }
        Q(E, s * 0.72, 0.60, -0.08, 0.16, 0.26, 0.26, C_GOLD_D);
        Q(E, s * 0.80, 0.62, -0.06, 0.08, 0.08, 0.08, C_CYAN, MAT_NEON);
      }
    } else if (hatId === 10) {
      // Pirate Tricorne: domed leather crown, three gold-edged upturned flaps, skull & crossbones, red plume
      const crownZ = (y: number) => 0.57 * Math.sqrt(Math.max(0, 1 - ((y - 0.48) / 0.43) ** 2));
      Q(C, 0, 0.46, 0, 1.66, 0.05, 1.66, C_LEATHER_D);
      Q(E, 0, 0.48, 0, 1.14, 0.86, 1.14, C_LEATHER);
      for (let k = 0; k < 3; k++) {
        const phi = k === 0 ? Math.PI : k === 1 ? 1.05 : -1.05;
        const nx = Math.sin(phi), nz = Math.cos(phi);
        // low, wide, strongly out-tilted flaps read as an upturned brim rather than round lobes
        Q(E, nx * 0.66, 0.535, nz * 0.66, 1.52, 0.38, 0.05, C_GOLD, MAT_SMOOTH, 0.62, 0, phi);
        Q(E, nx * 0.68, 0.53, nz * 0.68, 1.44, 0.32, 0.08, C_LEATHER_D, MAT_SMOOTH, 0.62, 0, phi);
      }
      seg(C, -0.15, 0.53, crownZ(0.53) + 0.01, 0.15, 0.67, crownZ(0.67) + 0.01, 0.04, C_BONE);
      seg(C, 0.15, 0.53, crownZ(0.53) + 0.01, -0.15, 0.67, crownZ(0.67) + 0.01, 0.04, C_BONE);
      Q(E, 0, 0.64, crownZ(0.64) + 0.02, 0.20, 0.18, 0.08, C_BONE);
      Q(E, 0, 0.56, crownZ(0.56) + 0.02, 0.12, 0.06, 0.06, C_BONE);
      Q(E, -0.045, 0.65, crownZ(0.65) + 0.055, 0.05, 0.05, 0.02, C_INK);
      Q(E, 0.045, 0.65, crownZ(0.65) + 0.055, 0.05, 0.05, 0.02, C_INK);
      Q(E, -0.58, 0.98, -0.28, 0.10, 0.72, 0.22, C_RED, MAT_SMOOTH, -0.55, 0.20);
      Q(E, -0.62, 1.26, -0.50, 0.06, 0.26, 0.14, C_WHITE, MAT_SMOOTH, -0.75, 0.20);
    } else if (hatId === 11) {
      // Propeller Beanie: four-color paneled dome, rolled white cuff, gold hub, spinning two-tone propeller
      for (let q = 0; q < 4; q++) {
        const qx = q & 1 ? 1 : -1, qz = q & 2 ? -1 : 1;
        Q(E, qx * 0.10, 0.44, qz * 0.10, 1.12, 0.88, 1.12, BEANIE_COLORS[q]);
      }
      Q(T, 0, 0.38, 0, 1.30, 1.1, 1.30, C_WHITE);
      Q(C, 0, 0.92, 0, 0.08, 0.14, 0.08, C_SILVER);
      Q(E, 0, 1.00, 0, 0.18, 0.12, 0.18, C_GOLD);
      const spin = yaw + simTime * 7.5;
      const hy = headY + 1.02 * sy;
      const hx = wx(0, 0), hz = wz(0, 0);
      const ux = Math.cos(spin) * sxz, uz = -Math.sin(spin) * sxz;
      for (let b = -1; b <= 1; b += 2) {
        const c = b > 0 ? C_RED : BEANIE_COLORS[1];
        this.pushProp(E, hx + ux * 0.34 * b, hy, hz + uz * 0.34 * b, 0, spin, 0, 0.66 * sxz, 0.04 * sy, 0.20 * sxz, c[0], c[1], c[2], MAT_SMOOTH);
        this.pushProp(E, hx + ux * 0.64 * b, hy, hz + uz * 0.64 * b, 0, spin, 0, 0.08 * sxz, 0.06 * sy, 0.08 * sxz, C_STAR[0], C_STAR[1], C_STAR[2], MAT_NEON);
      }
    } else if (hatId === 12) {
      // Charcoal Fedora: oval snap-brim, rounded pinched crown with top dent, white band with bow, teal feather
      Q(C, 0, 0.52, 0.02, 1.86, 0.06, 1.80, C_CHAR, MAT_SMOOTH, 0.06);
      Q(C, 0, 0.78, 0, 1.12, 0.46, 1.16, C_CHAR_L);
      Q(E, 0, 0.98, 0, 1.10, 0.26, 1.14, C_CHAR_L);
      Q(E, 0, 1.06, -0.02, 0.26, 0.10, 0.86, C_CHAR_D);
      Q(C, 0, 0.62, 0, 1.16, 0.14, 1.20, C_WHITE);
      Q(E, 0.56, 0.62, -0.10, 0.06, 0.12, 0.18, C_WHITE);
      Q(E, 0.54, 0.76, 0.30, 0.06, 0.38, 0.10, C_TEAL, MAT_SMOOTH, 0, -0.45);
      Q(E, 0.58, 0.70, 0.24, 0.05, 0.26, 0.08, C_LEATHER, MAT_SMOOTH, 0, -0.75);
    } else if (hatId === 13) {
      // Studio Headphones: smooth arched band with cushion, silver sliders, round red cups, cushion rings, glowing logo
      let ox = -0.70, oy = 0.32;
      for (let i = 1; i <= 6; i++) {
        const th = -HP + (i / 6) * Math.PI;
        const x = Math.sin(th) * 0.70, y = 0.32 + 0.38 * Math.cos(th);
        seg(C, ox, oy, 0, x, y, 0, 0.12, C_INK);
        if (i < 6) Q(E, x, y, 0, 0.12, 0.12, 0.12, C_INK);
        ox = x; oy = y;
      }
      Q(E, 0, 0.64, 0, 0.50, 0.06, 0.22, C_CUSHION);
      for (let s = -1; s <= 1; s += 2) {
        seg(C, s * 0.70, 0.34, 0, s * 0.72, 0.22, 0, 0.06, C_SILVER);
        Q(C, s * 0.74, 0.02, 0, 0.62, 0.18, 0.62, C_RED, MAT_SMOOTH, 0, HP);
        Q(T, s * 0.64, 0.02, 0, 0.60, 1.2, 0.60, C_CUSHION, MAT_SMOOTH, 0, HP);
        Q(C, s * 0.64, 0.02, 0, 0.48, 0.06, 0.48, C_CUSHION, MAT_SMOOTH, 0, HP);
        Q(C, s * 0.84, 0.02, 0, 0.48, 0.04, 0.48, C_RED_D, MAT_SMOOTH, 0, HP);
        Q(T, s * 0.865, 0.02, 0, 0.24, 0.6, 0.24, C_WHITE, MAT_NEON, 0, HP);
      }
    } else if (hatId === 14) {
      // Neon Visor: curved wraparound cyan lens, slim frame, magenta side emitters, temple straps, sweeping scanline
      Q(E, 0, 0.12, 0.40, 1.36, 0.32, 0.64, C_FRAME);
      Q(E, 0, 0.12, 0.42, 1.34, 0.24, 0.62, C_CYAN, MAT_NEON);
      for (let s = -1; s <= 1; s += 2) {
        Q(E, s * 0.67, 0.14, 0.40, 0.08, 0.10, 0.10, C_MAGENTA, MAT_NEON);
        seg(C, s * 0.64, 0.14, 0.34, s * 0.62, 0.14, -0.30, 0.06, C_FRAME);
      }
      const scan = Math.sin(simTime * 3) * 0.36;
      Q(E, scan, 0.12, 0.40 + 0.31 * Math.sqrt(1 - (scan / 0.67) ** 2) + 0.012, 0.06, 0.22, 0.02, C_WHITE, MAT_NEON);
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

  public buildFromWorld(world: WorldState, hideLocalSlot = -1, viewProj?: Float32Array): void {
    this.brickOpaqueCount = 0;
    this.brickTranspCount = 0;
    this.headCount = 0;
    this.sphereCount = 0;
    this.swordCount = 0;
    this.propCount.fill(0);
    this.lastCulledCount = 0;

    const doCull = !!viewProj && world.brickCount > 256;
    if (doCull && viewProj) {
      this.extractFrustumPlanes(viewProj);
    }

    const quakeX = world.quakeIntensity > 0 ? Math.sin(world.simTime * 42) * world.quakeIntensity : 0;
    const quakeZ = world.quakeIntensity > 0 ? Math.cos(world.simTime * 37) * world.quakeIntensity : 0;

    // 1. Static / Kinematic / Spleef World Bricks (fast AABB matrix + 6-plane frustum culling)
    for (let i = 0; i < world.brickCount; i++) {
      if (!world.bActive[i]) continue;
      const cx = world.bPosX[i] + quakeX;
      const cy = world.bPosY[i];
      const cz = world.bPosZ[i] + quakeZ;
      const hx = world.bHalfX[i];
      const hy = world.bHalfY[i];
      const hz = world.bHalfZ[i];
      if (doCull && !this.aabbInFrustum(cx, cy, cz, hx, hy, hz)) {
        this.lastCulledCount++;
        continue;
      }

      let r = world.bColR[i];
      let g = world.bColG[i];
      let b = world.bColB[i];
      const a = world.bAlpha[i];
      let mat = world.bMat[i];

      if ((world.bFlags[i] & (BF_VANISHING | BF_SPLEEF)) && world.bTimer[i] > 0) {
        const blink = Math.sin(world.simTime * 38) > 0 ? 1 : 0;
        r = blink ? 1.0 : 0.98;
        g = blink ? 0.96 : 0.22;
        b = blink ? 0.96 : 0.18;
        mat = MAT_NEON;
      }

      this.pushBrickAABB(
        a >= 0.99,
        cx, cy, cz,
        hx * 2, hy * 2, hz * 2,
        r, g, b, a, mat
      );
    }

    // 2. Natural Disaster / Scripted Rising Hazard Fluid Plane
    if (world.hazardFluidActive || (world.mode === MODE_DISASTER && world.disasterType === DISASTER_ACID)) {
      this.pushBrick(
        false,
        0, world.acidLevel - 0.5, 0,
        0, 0, 0,
        140, 1.0, 140,
        BRICK_COLOR.ACID_GREEN[0], BRICK_COLOR.ACID_GREEN[1], BRICK_COLOR.ACID_GREEN[2], 0.62,
        MAT_NEON
      );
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
        this.pushHat(hatId, px, headY, pz, yaw, cy, siny, sxz, sy, world.simTime);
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

          if (tool === TOOL_SWORD) {
            const isLunging = world.pLungeTimer[i] > 0;
            this.pushSword(hx, hy, hz, a + Math.PI * 0.5, yaw, isLunging ? 0.5 : 0, isLunging ? 0.65 : 0.84, isLunging ? 0.92 : 0.87, isLunging ? 1.0 : 0.91, isLunging ? MAT_NEON : MAT_SMOOTH);
          } else if (tool === TOOL_ROCKET) {
            this.pushBrick(true, hx, hy + 0.15, hz, 0, yaw, 0, 0.65, 0.65, 2.8, 0.22, 0.26, 0.22, 1.0, MAT_SMOOTH);
            this.pushBrick(true, wx(1.50, handZ + 1.45), hy + 0.15, wz(1.50, handZ + 1.45), 0, yaw, 0, 0.78, 0.78, 0.38, 0.92, 0.24, 0.12, 1.0, MAT_NEON);
          } else if (tool === TOOL_SLINGSHOT) {
            this.pushBrick(true, hx, hy + 0.1, hz, 0, yaw, 0, 0.42, 0.95, 0.42, 0.94, 0.74, 0.14, 1.0, MAT_SMOOTH);
          } else if (tool === TOOL_BOMB) {
            const blink = Math.sin(world.simTime * 16) > 0;
            this.pushSphere(hx, hy, hz, 1.1, 1.1, 1.1, blink ? 0.95 : 0.10, blink ? 0.20 : 0.10, blink ? 0.12 : 0.12, 1.0, blink ? MAT_NEON : MAT_SMOOTH);
          } else if (tool === TOOL_SNOWBALL) {
            this.pushBrick(true, hx, hy + 0.1, hz, 0, yaw, 0, 0.55, 0.55, 1.8, 0.22, 0.76, 0.96, 1.0, MAT_SMOOTH);
          }
        }
      }

      // Soft contact shadow disc
      if (world.pGrounded[i]) {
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
      if (t === PROJ_ROCKET) {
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
  }
}
