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
export const MAX_SPHERE_INST = 256;
export const MAX_SWORD_INST = 16;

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
   * Renders 14 procedural blocky R6 hats/accessories rigidly anchored to the head socket.
   */
  private pushHat(
    hatId: number,
    px: number, headY: number, pz: number,
    yaw: number, cy: number, siny: number,
    sxz: number, sy: number,
    simTime: number
  ): void {
    if (hatId <= 0) return;
    const wx = (lx: number, lz: number) => px + (lx * cy + lz * siny) * sxz;
    const wz = (lx: number, lz: number) => pz + (-lx * siny + lz * cy) * sxz;

    if (hatId === 1) {
      // Red Cap
      this.pushBrick(true, wx(0, -0.02), headY + 0.56 * sy, wz(0, -0.02), 0, yaw, 0, 1.28 * sxz, 0.44 * sy, 1.30 * sxz, 0.80, 0.16, 0.12, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0.56), headY + 0.36 * sy, wz(0, 0.56), 0, yaw, 0, 1.22 * sxz, 0.14 * sy, 0.72 * sxz, 0.68, 0.12, 0.09, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0.64), headY + 0.56 * sy, wz(0, 0.64), 0, yaw, 0, 0.38 * sxz, 0.24 * sy, 0.08 * sxz, 0.96, 0.96, 0.96, 1, MAT_SMOOTH);
    } else if (hatId === 2) {
      // Builder's Hard Hat
      this.pushBrick(true, wx(0, 0), headY + 0.60 * sy, wz(0, 0), 0, yaw, 0, 1.30 * sxz, 0.52 * sy, 1.30 * sxz, 0.97, 0.80, 0.16, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0.10), headY + 0.36 * sy, wz(0, 0.10), 0, yaw, 0, 1.54 * sxz, 0.14 * sy, 1.64 * sxz, 0.94, 0.75, 0.12, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0), headY + 0.88 * sy, wz(0, 0), 0, yaw, 0, 0.34 * sxz, 0.18 * sy, 1.28 * sxz, 0.99, 0.86, 0.25, 1, MAT_SMOOTH);
    } else if (hatId === 3) {
      // Top Hat
      this.pushBrick(true, wx(0, 0), headY + 0.54 * sy, wz(0, 0), 0, yaw, 0, 1.72 * sxz, 0.14 * sy, 1.72 * sxz, 0.09, 0.10, 0.12, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0), headY + 0.69 * sy, wz(0, 0), 0, yaw, 0, 1.24 * sxz, 0.20 * sy, 1.24 * sxz, 0.78, 0.14, 0.12, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0), headY + 1.16 * sy, wz(0, 0), 0, yaw, 0, 1.20 * sxz, 0.82 * sy, 1.20 * sxz, 0.10, 0.11, 0.14, 1, MAT_SMOOTH);
    } else if (hatId === 4) {
      // Classic Shades
      this.pushBrick(true, wx(-0.28, 0.58), headY + 0.10 * sy, wz(-0.28, 0.58), 0, yaw, 0, 0.48 * sxz, 0.26 * sy, 0.12 * sxz, 0.06, 0.07, 0.09, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0.28, 0.58), headY + 0.10 * sy, wz(0.28, 0.58), 0, yaw, 0, 0.48 * sxz, 0.26 * sy, 0.12 * sxz, 0.06, 0.07, 0.09, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0.58), headY + 0.14 * sy, wz(0, 0.58), 0, yaw, 0, 0.22 * sxz, 0.10 * sy, 0.12 * sxz, 0.18, 0.20, 0.24, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(-0.60, 0.12), headY + 0.12 * sy, wz(-0.60, 0.12), 0, yaw, 0, 0.10 * sxz, 0.10 * sy, 0.94 * sxz, 0.08, 0.09, 0.11, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0.60, 0.12), headY + 0.12 * sy, wz(0.60, 0.12), 0, yaw, 0, 0.10 * sxz, 0.10 * sy, 0.94 * sxz, 0.08, 0.09, 0.11, 1, MAT_SMOOTH);
    } else if (hatId === 5) {
      // Viking Helm
      this.pushBrick(true, wx(0, 0), headY + 0.54 * sy, wz(0, 0), 0, yaw, 0, 1.34 * sxz, 0.56 * sy, 1.34 * sxz, 0.58, 0.60, 0.64, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0), headY + 0.34 * sy, wz(0, 0), 0, yaw, 0, 1.40 * sxz, 0.18 * sy, 1.40 * sxz, 0.30, 0.32, 0.36, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(-0.82, 0), headY + 0.56 * sy, wz(-0.82, 0), 0, yaw, 0.35, 0.42 * sxz, 0.24 * sy, 0.24 * sxz, 0.94, 0.91, 0.80, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(-1.04, 0), headY + 0.80 * sy, wz(-1.04, 0), 0, yaw, 0.85, 0.22 * sxz, 0.44 * sy, 0.22 * sxz, 0.97, 0.95, 0.86, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0.82, 0), headY + 0.56 * sy, wz(0.82, 0), 0, yaw, -0.35, 0.42 * sxz, 0.24 * sy, 0.24 * sxz, 0.94, 0.91, 0.80, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(1.04, 0), headY + 0.80 * sy, wz(1.04, 0), 0, yaw, -0.85, 0.22 * sxz, 0.44 * sy, 0.22 * sxz, 0.97, 0.95, 0.86, 1, MAT_SMOOTH);
    } else if (hatId === 6) {
      // Golden Crown
      this.pushBrick(true, wx(0, 0), headY + 0.58 * sy, wz(0, 0), 0, yaw, 0, 1.32 * sxz, 0.26 * sy, 1.32 * sxz, 0.98, 0.78, 0.14, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(-0.50, 0.50), headY + 0.84 * sy, wz(-0.50, 0.50), 0, yaw, 0, 0.24 * sxz, 0.36 * sy, 0.24 * sxz, 1.0, 0.84, 0.18, 1, MAT_NEON);
      this.pushBrick(true, wx(0.50, 0.50), headY + 0.84 * sy, wz(0.50, 0.50), 0, yaw, 0, 0.24 * sxz, 0.36 * sy, 0.24 * sxz, 1.0, 0.84, 0.18, 1, MAT_NEON);
      this.pushBrick(true, wx(-0.50, -0.50), headY + 0.84 * sy, wz(-0.50, -0.50), 0, yaw, 0, 0.24 * sxz, 0.36 * sy, 0.24 * sxz, 1.0, 0.84, 0.18, 1, MAT_NEON);
      this.pushBrick(true, wx(0.50, -0.50), headY + 0.84 * sy, wz(0.50, -0.50), 0, yaw, 0, 0.24 * sxz, 0.36 * sy, 0.24 * sxz, 1.0, 0.84, 0.18, 1, MAT_NEON);
      this.pushBrick(true, wx(0, 0.54), headY + 0.90 * sy, wz(0, 0.54), 0, yaw, 0, 0.28 * sxz, 0.44 * sy, 0.22 * sxz, 1.0, 0.84, 0.18, 1, MAT_NEON);
      this.pushBrick(true, wx(0, 0.68), headY + 0.62 * sy, wz(0, 0.68), 0, yaw, 0, 0.22 * sxz, 0.22 * sy, 0.10 * sxz, 0.96, 0.14, 0.18, 1, MAT_NEON);
    } else if (hatId === 7) {
      // Domino Crown: obsidian band + tall black domino tiles with glowing white pips
      this.pushBrick(true, wx(0, 0), headY + 0.56 * sy, wz(0, 0), 0, yaw, 0, 1.38 * sxz, 0.24 * sy, 1.38 * sxz, 0.08, 0.09, 0.12, 1, MAT_SMOOTH);
      const tiles: ReadonlyArray<[number, number]> = [[0, 0.62], [0, -0.62], [-0.62, 0], [0.62, 0]];
      for (const [tx, tz] of tiles) {
        this.pushBrick(true, wx(tx, tz), headY + 0.90 * sy, wz(tx, tz), 0, yaw, 0, 0.46 * sxz, 0.62 * sy, 0.16 * sxz, 0.07, 0.08, 0.11, 1, MAT_SMOOTH);
      }
      // White pips on front domino
      this.pushBrick(true, wx(-0.10, 0.72), headY + 1.02 * sy, wz(-0.10, 0.72), 0, yaw, 0, 0.10 * sxz, 0.10 * sy, 0.06 * sxz, 0.98, 0.98, 1.0, 1, MAT_NEON);
      this.pushBrick(true, wx(0.10, 0.72), headY + 1.02 * sy, wz(0.10, 0.72), 0, yaw, 0, 0.10 * sxz, 0.10 * sy, 0.06 * sxz, 0.98, 0.98, 1.0, 1, MAT_NEON);
      this.pushBrick(true, wx(0, 0.72), headY + 0.78 * sy, wz(0, 0.72), 0, yaw, 0, 0.10 * sxz, 0.10 * sy, 0.06 * sxz, 0.98, 0.98, 1.0, 1, MAT_NEON);
    } else if (hatId === 8) {
      // Wizard Hat: wide midnight-blue brim + gold band + 3-tier spire
      this.pushBrick(true, wx(0, 0), headY + 0.52 * sy, wz(0, 0), 0, yaw, 0, 1.98 * sxz, 0.14 * sy, 1.98 * sxz, 0.11, 0.22, 0.52, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0), headY + 0.66 * sy, wz(0, 0), 0, yaw, 0, 1.26 * sxz, 0.18 * sy, 1.26 * sxz, 0.96, 0.78, 0.18, 1, MAT_NEON);
      this.pushBrick(true, wx(0, 0), headY + 0.96 * sy, wz(0, 0), 0, yaw, 0, 1.02 * sxz, 0.46 * sy, 1.02 * sxz, 0.13, 0.25, 0.58, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, -0.06), headY + 1.34 * sy, wz(0, -0.06), 0, yaw, 0, 0.66 * sxz, 0.42 * sy, 0.66 * sxz, 0.15, 0.28, 0.64, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, -0.14), headY + 1.66 * sy, wz(0, -0.14), 0, yaw, 0, 0.34 * sxz, 0.34 * sy, 0.34 * sxz, 0.17, 0.32, 0.70, 1, MAT_SMOOTH);
    } else if (hatId === 9) {
      // Valkyrie Helm: royal gold dome + cyan neon brow + stepped golden side wings
      this.pushBrick(true, wx(0, 0), headY + 0.56 * sy, wz(0, 0), 0, yaw, 0, 1.34 * sxz, 0.54 * sy, 1.34 * sxz, 0.94, 0.76, 0.20, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0.64), headY + 0.48 * sy, wz(0, 0.64), 0, yaw, 0, 0.88 * sxz, 0.16 * sy, 0.14 * sxz, 0.12, 0.88, 0.98, 1, MAT_NEON);
      for (const side of [-1, 1]) {
        this.pushBrick(true, wx(side * 0.84, -0.06), headY + 0.64 * sy, wz(side * 0.84, -0.06), 0, yaw, side * -0.3, 0.42 * sxz, 0.26 * sy, 0.56 * sxz, 0.98, 0.84, 0.24, 1, MAT_SMOOTH);
        this.pushBrick(true, wx(side * 1.06, -0.18), headY + 0.92 * sy, wz(side * 1.06, -0.18), 0, yaw, side * -0.5, 0.32 * sxz, 0.44 * sy, 0.46 * sxz, 1.0, 0.90, 0.38, 1, MAT_NEON);
      }
    } else if (hatId === 10) {
      // Pirate Tricorne
      this.pushBrick(true, wx(0, 0), headY + 0.56 * sy, wz(0, 0), 0, yaw, 0, 1.36 * sxz, 0.46 * sy, 1.36 * sxz, 0.32, 0.20, 0.12, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0.32), headY + 0.64 * sy, wz(0, 0.32), 0, yaw, 0, 1.78 * sxz, 0.32 * sy, 0.92 * sxz, 0.26, 0.16, 0.10, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0.78), headY + 0.66 * sy, wz(0, 0.78), 0, yaw, 0, 0.36 * sxz, 0.24 * sy, 0.10 * sxz, 0.96, 0.78, 0.18, 1, MAT_NEON);
    } else if (hatId === 11) {
      // Propeller Beanie (spinning propeller!)
      this.pushBrick(true, wx(-0.32, 0.32), headY + 0.56 * sy, wz(-0.32, 0.32), 0, yaw, 0, 0.66 * sxz, 0.44 * sy, 0.66 * sxz, 0.85, 0.18, 0.14, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0.32, 0.32), headY + 0.56 * sy, wz(0.32, 0.32), 0, yaw, 0, 0.66 * sxz, 0.44 * sy, 0.66 * sxz, 0.12, 0.48, 0.86, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(-0.32, -0.32), headY + 0.56 * sy, wz(-0.32, -0.32), 0, yaw, 0, 0.66 * sxz, 0.44 * sy, 0.66 * sxz, 0.96, 0.82, 0.18, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0.32, -0.32), headY + 0.56 * sy, wz(0.32, -0.32), 0, yaw, 0, 0.66 * sxz, 0.44 * sy, 0.66 * sxz, 0.26, 0.72, 0.30, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0), headY + 0.86 * sy, wz(0, 0), 0, yaw, 0, 0.14 * sxz, 0.24 * sy, 0.14 * sxz, 0.88, 0.88, 0.90, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0), headY + 0.98 * sy, wz(0, 0), 0, yaw + simTime * 7.5, 0, 1.32 * sxz, 0.08 * sy, 0.18 * sxz, 0.96, 0.22, 0.14, 1, MAT_NEON);
    } else if (hatId === 12) {
      // Classic Fedora
      this.pushBrick(true, wx(0, 0.04), headY + 0.50 * sy, wz(0, 0.04), 0, yaw, 0, 1.76 * sxz, 0.12 * sy, 1.82 * sxz, 0.20, 0.22, 0.26, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0), headY + 0.64 * sy, wz(0, 0), 0, yaw, 0, 1.24 * sxz, 0.16 * sy, 1.28 * sxz, 0.95, 0.95, 0.96, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0, 0), headY + 0.86 * sy, wz(0, 0), 0, yaw, 0, 1.18 * sxz, 0.38 * sy, 1.22 * sxz, 0.24, 0.26, 0.31, 1, MAT_SMOOTH);
    } else if (hatId === 13) {
      // Studio Headphones
      this.pushBrick(true, wx(0, 0), headY + 0.64 * sy, wz(0, 0), 0, yaw, 0, 1.44 * sxz, 0.16 * sy, 0.34 * sxz, 0.12, 0.13, 0.16, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(-0.68, 0), headY + 0.32 * sy, wz(-0.68, 0), 0, yaw, 0, 0.18 * sxz, 0.64 * sy, 0.28 * sxz, 0.12, 0.13, 0.16, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0.68, 0), headY + 0.32 * sy, wz(0.68, 0), 0, yaw, 0, 0.18 * sxz, 0.64 * sy, 0.28 * sxz, 0.12, 0.13, 0.16, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(-0.74, 0), headY + 0.04 * sy, wz(-0.74, 0), 0, yaw, 0, 0.26 * sxz, 0.56 * sy, 0.56 * sxz, 0.84, 0.16, 0.12, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0.74, 0), headY + 0.04 * sy, wz(0.74, 0), 0, yaw, 0, 0.26 * sxz, 0.56 * sy, 0.56 * sxz, 0.84, 0.16, 0.12, 1, MAT_SMOOTH);
    } else if (hatId === 14) {
      // Neon Visor
      this.pushBrick(true, wx(0, 0.58), headY + 0.12 * sy, wz(0, 0.58), 0, yaw, 0, 1.24 * sxz, 0.30 * sy, 0.18 * sxz, 0.10, 0.90, 1.0, 1, MAT_NEON);
      this.pushBrick(true, wx(-0.64, 0.18), headY + 0.12 * sy, wz(-0.64, 0.18), 0, yaw, 0, 0.14 * sxz, 0.24 * sy, 0.84 * sxz, 0.16, 0.20, 0.26, 1, MAT_SMOOTH);
      this.pushBrick(true, wx(0.64, 0.18), headY + 0.12 * sy, wz(0.64, 0.18), 0, yaw, 0, 0.14 * sxz, 0.24 * sy, 0.84 * sxz, 0.16, 0.20, 0.26, 1, MAT_SMOOTH);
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
