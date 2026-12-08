// Zero-allocation per-frame instance buffer builder for WebGPU and WebGL2 renderers.
// Supports 15 procedural blocky hats, 10 faces, 11 official T-shirts, and RLE 16x16 custom pixel-art T-shirts.
// Instance layout: 24 floats (96 bytes):
//   [0..15]  column-major 4x4 model matrix
//   [16..19] r, g, b, alpha
//   [20..23] materialType, paramX (scaleX or faceStyle/tshirtId), paramY (scaleY or flash), paramZ (scaleZ)

import { mat4FromPosEulerScale, mat4FromPosQuatScale, clamp } from './math';
import { BRICK_COLOR } from './colors';
import { resolveSkyboxId } from './atmosphere';
import { AVATAR_BYTES, getBrickRGB, LIVE_HAT_MIN_ID, LIVE_HAT_PARTS, SHIRT_MAX_PX } from './avatar';
import { ANIM_CH_COUNT, MAX_ACCESSORY_BRICKS, findAnimation, sampleAnimation, type CharAccessory, type CharPart, type CharLook, type CustomAnimation } from './charLook';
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
  MAT_WATER,
  MAT_CONTACT_SHADOW,
  EMOTE_DANCE,
  EMOTE_WAVE,
  BF_VANISHING,
  BF_SPLEEF,
  BF_BURNING,
  BF_DYNAMIC,
  BF_MOVING,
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
const SHIRT_LOD_DIST_SQ = 30 * 30;
export const MAX_TRANSP_INST = 16384;
export const MAX_HEAD_INST = 48; // 8 players + 32 NPCs (MAX_NPCS) + margin
export const MAX_SPHERE_INST = 2048;
export const MAX_SPHERE_TRANSP_INST = 1024;
export const MAX_CYL_TRANSP_INST = 1024;
export const MAX_CW_TRANSP_INST = 1024;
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
export const MAX_STATIC_SPHERE_INST = MAX_SPHERE_INST - 256;
export const MAX_STATIC_PROP_INST = MAX_PROP_INST - 512;
export const MAX_POINT_LIGHTS = 16;
// Accessories leave headroom so hats, projectiles and particles pushed later are never starved
const ACC_SPHERE_CAP = MAX_SPHERE_INST - 128;
const ACC_PROP_CAP = MAX_PROP_INST - 128;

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

const DEFAULT_HEAD_RGB: RGB = [0.96, 0.80, 0.19];
const STATIC_EXCL_FLAGS = BF_DYNAMIC | BF_MOVING | BF_VANISHING | BF_SPLEEF | BF_BURNING;
const CHUNK_INV = 1 / 32;

const SB_BO = 0;  // brickOpaque
const SB_BT = 1;  // brickTransp
const SB_WO = 2;  // wedgeOpaque
const SB_WT = 3;  // wedgeTransp
const SB_SO = 4;  // spheres (a >= 0.99)
const SB_ST = 5;  // spheres (a < 0.99)
const SB_CO = 6;  // cylinder (a >= 0.99)
const SB_CT = 7;  // cylinder (a < 0.99)
const SB_CWO = 8; // corner wedge (a >= 0.99)
const SB_CWT = 9; // corner wedge (a < 0.99)
const SB_COUNT = 10;

interface StaticChunk {
  cx: number; cy: number; cz: number;
  hx: number; hy: number; hz: number;
  ocx: number; ocy: number; ocz: number;
  ohx: number; ohy: number; ohz: number;
  totalCount: number;
  opaqueCount: number;
  transpCount: number;
  counts: Int32Array;
  views: (Float32Array | null)[];
  bounds: (Float32Array | null)[];
}

function writeRotYMat4(
  buf: Float32Array, o: number,
  px: number, py: number, pz: number,
  rot: number,
  sx: number, sy: number, sz: number
): void {
  buf[o + 1] = 0; buf[o + 3] = 0;
  buf[o + 4] = 0; buf[o + 5] = sy; buf[o + 6] = 0; buf[o + 7] = 0;
  buf[o + 9] = 0; buf[o + 11] = 0;
  buf[o + 12] = px; buf[o + 13] = py; buf[o + 14] = pz; buf[o + 15] = 1;
  if (rot === 0) {
    buf[o] = sx; buf[o + 2] = 0; buf[o + 8] = 0; buf[o + 10] = sz;
  } else if (rot === 1) {
    buf[o] = 0; buf[o + 2] = -sx; buf[o + 8] = sz; buf[o + 10] = 0;
  } else if (rot === 2) {
    buf[o] = -sx; buf[o + 2] = 0; buf[o + 8] = 0; buf[o + 10] = -sz;
  } else {
    buf[o] = 0; buf[o + 2] = sx; buf[o + 8] = -sz; buf[o + 10] = 0;
  }
}

function safeBulkCopy(
  dst: Float32Array,
  dstCount: number,
  maxInst: number,
  src: Float32Array,
  srcCount: number
): number {
  const avail = maxInst - dstCount;
  if (avail <= 0 || srcCount <= 0) return dstCount;
  if (srcCount <= avail) {
    dst.set(src, dstCount * INSTANCE_FLOATS);
    return dstCount + srcCount;
  }
  const dstOff = dstCount * INSTANCE_FLOATS;
  const copyFloats = avail * INSTANCE_FLOATS;
  for (let i = 0; i < copyFloats; i++) dst[dstOff + i] = src[i];
  return maxInst;
}

function copyOneRecord(dst: Float32Array, dstCount: number, src: Float32Array, so: number): void {
  const o = dstCount * INSTANCE_FLOATS;
  dst[o] = src[so]; dst[o + 1] = src[so + 1]; dst[o + 2] = src[so + 2]; dst[o + 3] = src[so + 3];
  dst[o + 4] = src[so + 4]; dst[o + 5] = src[so + 5]; dst[o + 6] = src[so + 6]; dst[o + 7] = src[so + 7];
  dst[o + 8] = src[so + 8]; dst[o + 9] = src[so + 9]; dst[o + 10] = src[so + 10]; dst[o + 11] = src[so + 11];
  dst[o + 12] = src[so + 12]; dst[o + 13] = src[so + 13]; dst[o + 14] = src[so + 14]; dst[o + 15] = src[so + 15];
  dst[o + 16] = src[so + 16]; dst[o + 17] = src[so + 17]; dst[o + 18] = src[so + 18]; dst[o + 19] = src[so + 19];
  dst[o + 20] = src[so + 20]; dst[o + 21] = src[so + 21]; dst[o + 22] = src[so + 22]; dst[o + 23] = src[so + 23];
}

function tricorneCrownZ(y: number): number {
  const t = (y - 0.70) / 0.55;
  const v = 1 - t * t;
  return v > 0 ? 0.62 * Math.sqrt(v) : 0;
}

export interface RenderBatchesCaps {
  brickOpaque?: number;
  brickTransp?: number;
  wedgeOpaque?: number;
  wedgeTransp?: number;
  head?: number;
  sphere?: number;
  sphereTransp?: number;
  cylTransp?: number;
  cwTransp?: number;
  prop?: number;
}

export class RenderBatches {
  private readonly maxBrickInst: number;
  private readonly maxTranspInst: number;
  private readonly maxWedgeInst: number;
  private readonly maxWedgeTranspInst: number;
  private readonly maxHeadInst: number;
  private readonly maxSphereInst: number;
  private readonly maxSphereTranspInst: number;
  private readonly maxCylTranspInst: number;
  private readonly maxCwTranspInst: number;
  private readonly maxPropInst: number;
  private readonly maxStaticSphereInst: number;
  private readonly maxStaticPropInst: number;
  private readonly accSphereCap: number;
  private readonly accPropCap: number;

  public readonly brickOpaque: Float32Array;
  public brickOpaqueCount = 0;

  public readonly brickTransp: Float32Array;
  public brickTranspCount = 0;

  public readonly wedgeOpaque: Float32Array;
  public wedgeOpaqueCount = 0;

  public readonly wedgeTransp: Float32Array;
  public wedgeTranspCount = 0;

  public readonly heads: Float32Array;
  public headCount = 0;

  public readonly spheres: Float32Array;
  public sphereCount = 0;

  public readonly sphereTransp: Float32Array;
  public sphereTranspCount = 0;

  public readonly cylTransp: Float32Array;
  public cylTranspCount = 0;

  public readonly cwTransp: Float32Array;
  public cwTranspCount = 0;

  // Preallocated scratch buffers for zero-allocation back-to-front transparent sorting
  private readonly sortOrder: Int32Array;
  private readonly sortDistSq: Float32Array;
  private readonly sortScratch: Float32Array;
  private readonly sortStack = new Int32Array(64);

  // Preallocated scratch for grounded avatar contact shadows (appended after static transparent sort)
  public readonly contactShadowBuf = new Float32Array(128 * INSTANCE_FLOATS);
  public contactShadowCount = 0;

  public readonly props: readonly Float32Array[];
  public readonly propCount = new Int32Array(PROP_MESH_COUNT);

  constructor(caps?: RenderBatchesCaps) {
    this.maxBrickInst = caps?.brickOpaque ?? MAX_BRICK_INST;
    this.maxTranspInst = caps?.brickTransp ?? MAX_TRANSP_INST;
    this.maxWedgeInst = caps?.wedgeOpaque ?? MAX_WEDGE_INST;
    this.maxWedgeTranspInst = caps?.wedgeTransp ?? MAX_WEDGE_TRANSP_INST;
    this.maxHeadInst = caps?.head ?? MAX_HEAD_INST;
    this.maxSphereInst = caps?.sphere ?? MAX_SPHERE_INST;
    this.maxSphereTranspInst = caps?.sphereTransp ?? MAX_SPHERE_TRANSP_INST;
    this.maxCylTranspInst = caps?.cylTransp ?? MAX_CYL_TRANSP_INST;
    this.maxCwTranspInst = caps?.cwTransp ?? MAX_CW_TRANSP_INST;
    this.maxPropInst = caps?.prop ?? MAX_PROP_INST;
    this.maxStaticSphereInst = caps?.sphere !== undefined ? Math.max(1, this.maxSphereInst - Math.min(256, this.maxSphereInst >> 2)) : MAX_STATIC_SPHERE_INST;
    this.maxStaticPropInst = caps?.prop !== undefined ? Math.max(1, this.maxPropInst - Math.min(512, this.maxPropInst >> 2)) : MAX_STATIC_PROP_INST;
    this.accSphereCap = caps?.sphere !== undefined ? Math.max(1, this.maxSphereInst - Math.min(128, this.maxSphereInst >> 3)) : ACC_SPHERE_CAP;
    this.accPropCap = caps?.prop !== undefined ? Math.max(1, this.maxPropInst - Math.min(128, this.maxPropInst >> 3)) : ACC_PROP_CAP;

    this.brickOpaque = new Float32Array(this.maxBrickInst * INSTANCE_FLOATS);
    this.brickTransp = new Float32Array(this.maxTranspInst * INSTANCE_FLOATS);
    this.wedgeOpaque = new Float32Array(this.maxWedgeInst * INSTANCE_FLOATS);
    this.wedgeTransp = new Float32Array(this.maxWedgeTranspInst * INSTANCE_FLOATS);
    this.heads = new Float32Array(this.maxHeadInst * INSTANCE_FLOATS);
    this.spheres = new Float32Array(this.maxSphereInst * INSTANCE_FLOATS);
    this.sphereTransp = new Float32Array(this.maxSphereTranspInst * INSTANCE_FLOATS);
    this.cylTransp = new Float32Array(this.maxCylTranspInst * INSTANCE_FLOATS);
    this.cwTransp = new Float32Array(this.maxCwTranspInst * INSTANCE_FLOATS);

    const maxSort = Math.max(
      this.maxTranspInst,
      this.maxWedgeTranspInst,
      this.maxSphereTranspInst,
      this.maxCylTranspInst,
      this.maxCwTranspInst
    );
    this.sortOrder = new Int32Array(maxSort);
    this.sortDistSq = new Float32Array(maxSort);
    this.sortScratch = new Float32Array(maxSort * INSTANCE_FLOATS);
    this.props = Array.from({ length: PROP_MESH_COUNT }, () => new Float32Array(this.maxPropInst * INSTANCE_FLOATS));
  }

  // Dynamic MAT_NEON point lights (up to 16 nearest to camera, zero allocations per frame)
  public readonly pointLightPos = new Float32Array(MAX_POINT_LIGHTS * 4); // [x, y, z, radius]
  public readonly pointLightCol = new Float32Array(MAX_POINT_LIGHTS * 4); // [r, g, b, intensity]
  public pointLightCount = 0;
  private readonly pointLightDistSq = new Float32Array(MAX_POINT_LIGHTS);
  private pointLightEvictedDistSq = Infinity;

  // 6 frustum planes * 7 floats [a, b, c, d, |a|, |b|, |c|] (zero allocations, zero Math.abs in hot loop)
  private readonly frustumPlanes = new Float32Array(42);
  private readonly shadowFrustumPlanes = new Float32Array(42);
  private readonly nearShadowFrustumPlanes = new Float32Array(42);
  public lastCulledCount = 0;

  // Dirty-tracked static prefix counts & versions for partial GPU uploads
  public staticBrickOpaqueCount = 0;
  public staticBrickOpaqueVersion = 0;
  public skyboxId = 0;
  public quakeOffsetX = 0;
  public quakeOffsetZ = 0;
  public staticBrickShadowStart = 0;
  public staticBrickNearShadowStart = 0;
  public staticBrickMainEnd = 0;
  public staticBrickNearShadowEnd = 0;
  public staticWedgeOpaqueCount = 0;
  public staticWedgeOpaqueVersion = 0;
  public staticWedgeShadowStart = 0;
  public staticWedgeNearShadowStart = 0;
  public staticWedgeMainEnd = 0;
  public staticWedgeNearShadowEnd = 0;
  public spheresStaticCount = 0;
  public spheresStaticVersion = 0;
  public staticSphereShadowStart = 0;
  public staticSphereNearShadowStart = 0;
  public staticSphereMainEnd = 0;
  public staticSphereNearShadowEnd = 0;
  public readonly propsStaticCount = new Int32Array(PROP_MESH_COUNT);
  public readonly propsStaticVersion = new Int32Array(PROP_MESH_COUNT);
  public readonly staticPropShadowStart = new Int32Array(PROP_MESH_COUNT);
  public readonly staticPropNearShadowStart = new Int32Array(PROP_MESH_COUNT);
  public readonly staticPropMainEnd = new Int32Array(PROP_MESH_COUNT);
  public readonly staticPropNearShadowEnd = new Int32Array(PROP_MESH_COUNT);

  // Dirty-tracked translucent versions (skips unchanged translucent GPU re-uploads)
  public staticBrickTranspCount = 0;
  public staticBrickTranspVersion = 0;
  public brickTranspVersion = 0;
  public wedgeTranspVersion = 0;
  public sphereTranspVersion = 0;
  public cylTranspVersion = 0;
  public cwTranspVersion = 0;

  // Lazy-allocated 32x32 spatial chunk cache (0 bytes allocated in constructor)
  private cachedWorld: WorldState | null = null;
  private cachedStaticVersion = -1;
  private cachedBrickCount = -1;
  private staticChunks: StaticChunk[] = [];
  private cacheBufs: (Float32Array | null)[] = new Array(SB_COUNT).fill(null);
  private cacheFullViews: (Float32Array | null)[] = new Array(SB_COUNT).fill(null);
  private cacheBoundsBufs: (Float32Array | null)[] = new Array(SB_COUNT).fill(null);
  private cacheTotalCounts = new Int32Array(SB_COUNT);
  private cacheNeonBuf: Float32Array | null = null;
  private cacheNeonCount = 0;
  private dynamicBrickIds = new Int32Array(0);
  private dynamicBrickCount = 0;

  // Static-camera fast-path state
  private staticCachePopulated = false;
  private lastStaticDoCull = false;
  private lastStaticHasShadow = false;
  private lastStaticHasNearShadow = false;
  private lastStaticZeroToOneDepth = false;
  private readonly lastViewProj = new Float32Array(16);
  private readonly lastLightViewProj = new Float32Array(16);
  private readonly lastLightViewProjNear = new Float32Array(16);
  private staticWedgeTranspCount = 0;
  private staticSphereTranspCount = 0;
  private staticCylTranspCount = 0;
  private staticCwTranspCount = 0;
  private staticLastCulledCount = 0;
  private cachedVisibleTranspBrick: Float32Array | null = null;
  private cachedVisibleTranspWedge: Float32Array | null = null;
  private cachedVisibleTranspSphere: Float32Array | null = null;
  private cachedVisibleTranspCyl: Float32Array | null = null;
  private cachedVisibleTranspCw: Float32Array | null = null;
  private cachedTranspBrickValid = false;
  private cachedTranspWedgeValid = false;
  private cachedTranspSphereValid = false;
  private cachedTranspCylValid = false;
  private cachedTranspCwValid = false;
  private lastBrickTranspCount = -1;
  private lastWedgeTranspCount = -1;
  private lastSphereTranspCount = -1;
  private lastCylTranspCount = -1;
  private lastCwTranspCount = -1;
  private chunkCamState = new Uint8Array(0);
  private chunkShadowState = new Uint8Array(0);
  private chunkNearShadowState = new Uint8Array(0);
  private chunkTmpCamCls = new Uint8Array(0);
  private chunkTmpShCls = new Uint8Array(0);
  private chunkTmpNearShCls = new Uint8Array(0);

  private lastSortCamX = NaN;
  private lastSortCamY = NaN;
  private lastSortCamZ = NaN;
  private lastTranspBrickSortedPure = false;
  private lastTranspWedgeSortedPure = false;
  private lastTranspSphereSortedPure = false;
  private lastTranspCylSortedPure = false;
  private lastTranspCwSortedPure = false;

  // Scratch fields for zero-allocation player & hat loops
  private readonly headRGBScratch: [number, number, number] = [0.96, 0.80, 0.19];
  private readonly earShadeScratch: [number, number, number] = [0, 0, 0];
  private readonly earDeepScratch: [number, number, number] = [0, 0, 0];
  private readonly earHiScratch: [number, number, number] = [0, 0, 0];
  private hatPx = 0;
  private hatPy = 0;
  private hatPz = 0;
  private hatYaw = 0;
  private hatCy = 1;
  private hatSiny = 0;
  private hatSxz = 1;
  private hatSy = 1;

  private extractFrustumPlanes(
    vp: Float32Array,
    p: Float32Array = this.frustumPlanes,
    zeroToOneDepth = false
  ): void {
    let a = vp[3] + vp[0], b = vp[7] + vp[4], c = vp[11] + vp[8];
    p[0] = a; p[1] = b; p[2] = c; p[3] = vp[15] + vp[12];
    p[4] = a < 0 ? -a : a; p[5] = b < 0 ? -b : b; p[6] = c < 0 ? -c : c;

    a = vp[3] - vp[0]; b = vp[7] - vp[4]; c = vp[11] - vp[8];
    p[7] = a; p[8] = b; p[9] = c; p[10] = vp[15] - vp[12];
    p[11] = a < 0 ? -a : a; p[12] = b < 0 ? -b : b; p[13] = c < 0 ? -c : c;

    a = vp[3] + vp[1]; b = vp[7] + vp[5]; c = vp[11] + vp[9];
    p[14] = a; p[15] = b; p[16] = c; p[17] = vp[15] + vp[13];
    p[18] = a < 0 ? -a : a; p[19] = b < 0 ? -b : b; p[20] = c < 0 ? -c : c;

    a = vp[3] - vp[1]; b = vp[7] - vp[5]; c = vp[11] - vp[9];
    p[21] = a; p[22] = b; p[23] = c; p[24] = vp[15] - vp[13];
    p[25] = a < 0 ? -a : a; p[26] = b < 0 ? -b : b; p[27] = c < 0 ? -c : c;

    if (zeroToOneDepth) {
      a = vp[2]; b = vp[6]; c = vp[10];
      p[28] = a; p[29] = b; p[30] = c; p[31] = vp[14];
    } else {
      a = vp[3] + vp[2]; b = vp[7] + vp[6]; c = vp[11] + vp[10];
      p[28] = a; p[29] = b; p[30] = c; p[31] = vp[15] + vp[14];
    }
    p[32] = a < 0 ? -a : a; p[33] = b < 0 ? -b : b; p[34] = c < 0 ? -c : c;

    a = vp[3] - vp[2]; b = vp[7] - vp[6]; c = vp[11] - vp[10];
    p[35] = a; p[36] = b; p[37] = c; p[38] = vp[15] - vp[14];
    p[39] = a < 0 ? -a : a; p[40] = b < 0 ? -b : b; p[41] = c < 0 ? -c : c;
  }

  // Returns 0 = OUTSIDE, 1 = INTERSECT, 2 = INSIDE (unrolled, zero Math.abs)
  private aabbFrustumClassify(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, p: Float32Array): number {
    let inside = 2;
    let d = p[0] * cx + p[1] * cy + p[2] * cz + p[3];
    let r = hx * p[4] + hy * p[5] + hz * p[6];
    if (d < -r) return 0;
    if (d < r) inside = 1;

    d = p[7] * cx + p[8] * cy + p[9] * cz + p[10];
    r = hx * p[11] + hy * p[12] + hz * p[13];
    if (d < -r) return 0;
    if (d < r) inside = 1;

    d = p[14] * cx + p[15] * cy + p[16] * cz + p[17];
    r = hx * p[18] + hy * p[19] + hz * p[20];
    if (d < -r) return 0;
    if (d < r) inside = 1;

    d = p[21] * cx + p[22] * cy + p[23] * cz + p[24];
    r = hx * p[25] + hy * p[26] + hz * p[27];
    if (d < -r) return 0;
    if (d < r) inside = 1;

    d = p[28] * cx + p[29] * cy + p[30] * cz + p[31];
    r = hx * p[32] + hy * p[33] + hz * p[34];
    if (d < -r) return 0;
    if (d < r) inside = 1;

    d = p[35] * cx + p[36] * cy + p[37] * cz + p[38];
    r = hx * p[39] + hy * p[40] + hz * p[41];
    if (d < -r) return 0;
    if (d < r) inside = 1;

    return inside;
  }

  private aabbInFrustumFast(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, p: Float32Array): boolean {
    if (p[0] * cx + p[1] * cy + p[2] * cz + p[3] < -(hx * p[4] + hy * p[5] + hz * p[6])) return false;
    if (p[7] * cx + p[8] * cy + p[9] * cz + p[10] < -(hx * p[11] + hy * p[12] + hz * p[13])) return false;
    if (p[14] * cx + p[15] * cy + p[16] * cz + p[17] < -(hx * p[18] + hy * p[19] + hz * p[20])) return false;
    if (p[21] * cx + p[22] * cy + p[23] * cz + p[24] < -(hx * p[25] + hy * p[26] + hz * p[27])) return false;
    if (p[28] * cx + p[29] * cy + p[30] * cz + p[31] < -(hx * p[32] + hy * p[33] + hz * p[34])) return false;
    if (p[35] * cx + p[36] * cy + p[37] * cz + p[38] < -(hx * p[39] + hy * p[40] + hz * p[41])) return false;
    return true;
  }

  private registerPointLight(
    cx: number, cy: number, cz: number, radius: number,
    r: number, g: number, b: number, intensity: number,
    lightRefX: number, lightRefY: number, lightRefZ: number
  ): void {
    const dx = cx - lightRefX;
    const dy = cy - lightRefY;
    const dz = cz - lightRefZ;
    const d2 = dx * dx + dy * dy + dz * dz;
    const maxDist = radius + 140;
    if (d2 > maxDist * maxDist) return;
    const fadeStart = maxDist - 25;
    let effIntensity = intensity;
    if (d2 > fadeStart * fadeStart) {
      const t = Math.max(0, (maxDist - Math.sqrt(d2)) / 25);
      effIntensity = intensity * (t * t * (3 - 2 * t));
      if (effIntensity <= 1e-4) return;
    }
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
      this.pointLightCol[lo + 3] = effIntensity;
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
        if (farD2 < this.pointLightEvictedDistSq) this.pointLightEvictedDistSq = farD2;
        const lo = farSlot * 4;
        this.pointLightPos[lo] = cx;
        this.pointLightPos[lo + 1] = cy;
        this.pointLightPos[lo + 2] = cz;
        this.pointLightPos[lo + 3] = radius;
        this.pointLightCol[lo] = r;
        this.pointLightCol[lo + 1] = g;
        this.pointLightCol[lo + 2] = b;
        this.pointLightCol[lo + 3] = effIntensity;
        this.pointLightDistSq[farSlot] = d2;
      } else if (d2 < this.pointLightEvictedDistSq) {
        this.pointLightEvictedDistSq = d2;
      }
    }
  }

  private pushBrickAABB(
    opaque: boolean,
    px: number, py: number, pz: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number, a: number,
    mat: number
  ): void {
    const buf = opaque ? this.brickOpaque : this.brickTransp;
    const max = opaque ? this.maxBrickInst : this.maxTranspInst;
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

  private pushBrickRot90(
    opaque: boolean,
    px: number, py: number, pz: number,
    rot: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number, a: number,
    mat: number
  ): void {
    const buf = opaque ? this.brickOpaque : this.brickTransp;
    const max = opaque ? this.maxBrickInst : this.maxTranspInst;
    const count = opaque ? this.brickOpaqueCount : this.brickTranspCount;
    if (count >= max) return;
    const o = count * INSTANCE_FLOATS;
    writeRotYMat4(buf, o, px, py, pz, rot, sx, sy, sz);
    buf[o + 16] = r; buf[o + 17] = g; buf[o + 18] = b; buf[o + 19] = a;
    buf[o + 20] = mat; buf[o + 21] = sx; buf[o + 22] = sy; buf[o + 23] = sz;
    if (opaque) this.brickOpaqueCount = count + 1;
    else this.brickTranspCount = count + 1;
  }

  private pushWedgeRot90(
    opaque: boolean,
    px: number, py: number, pz: number,
    rot: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number, a: number,
    mat: number
  ): void {
    const buf = opaque ? this.wedgeOpaque : this.wedgeTransp;
    const max = opaque ? this.maxWedgeInst : this.maxWedgeTranspInst;
    const count = opaque ? this.wedgeOpaqueCount : this.wedgeTranspCount;
    if (count >= max) return;
    const o = count * INSTANCE_FLOATS;
    writeRotYMat4(buf, o, px, py, pz, rot, sx, sy, sz);
    buf[o + 16] = r; buf[o + 17] = g; buf[o + 18] = b; buf[o + 19] = a;
    buf[o + 20] = mat; buf[o + 21] = sx; buf[o + 22] = sy; buf[o + 23] = sz;
    if (opaque) this.wedgeOpaqueCount = count + 1;
    else this.wedgeTranspCount = count + 1;
  }

  private pushPropRot90(
    kind: number,
    px: number, py: number, pz: number,
    rot: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number, a: number,
    mat: number,
    maxCap?: number
  ): void {
    let buf: Float32Array;
    let idx: number;
    if (a < 0.99 || mat === MAT_WATER) {
      if (kind === PROP_SPHERE) {
        if (this.sphereTranspCount >= this.maxSphereTranspInst) return;
        buf = this.sphereTransp; idx = this.sphereTranspCount++;
      } else if (kind === PROP_CYL) {
        if (this.cylTranspCount >= this.maxCylTranspInst) return;
        buf = this.cylTransp; idx = this.cylTranspCount++;
      } else if (kind === PROP_CORNER_WEDGE) {
        if (this.cwTranspCount >= this.maxCwTranspInst) return;
        buf = this.cwTransp; idx = this.cwTranspCount++;
      } else {
        const cap = maxCap ?? this.maxPropInst;
        if (this.propCount[kind] >= cap) return;
        buf = this.props[kind]; idx = this.propCount[kind]++;
      }
    } else if (kind === PROP_SPHERE) {
      const cap = maxCap ?? this.maxSphereInst;
      if (this.sphereCount >= cap) return;
      buf = this.spheres; idx = this.sphereCount++;
    } else {
      const cap = maxCap ?? this.maxPropInst;
      if (this.propCount[kind] >= cap) return;
      buf = this.props[kind]; idx = this.propCount[kind]++;
    }
    const o = idx * INSTANCE_FLOATS;
    writeRotYMat4(buf, o, px, py, pz, rot, sx, sy, sz);
    buf[o + 16] = r; buf[o + 17] = g; buf[o + 18] = b; buf[o + 19] = a;
    buf[o + 20] = mat; buf[o + 21] = sx; buf[o + 22] = sy; buf[o + 23] = sz;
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
    const max = opaque ? this.maxWedgeInst : this.maxWedgeTranspInst;
    const count = opaque ? this.wedgeOpaqueCount : this.wedgeTranspCount;
    if (count >= max) return;
    const o = count * INSTANCE_FLOATS;
    if (ry === 0) writeRotYMat4(buf, o, px, py, pz, 0, sx, sy, sz);
    else mat4FromPosEulerScale(buf, o, px, py, pz, 0, ry, 0, sx, sy, sz);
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
    const max = opaque ? this.maxBrickInst : this.maxTranspInst;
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
    opaque = true,
    paramX?: number
  ): void {
    const buf = opaque ? this.brickOpaque : this.brickTransp;
    const max = opaque ? this.maxBrickInst : this.maxTranspInst;
    const count = opaque ? this.brickOpaqueCount : this.brickTranspCount;
    if (count >= max) return;
    const o = count * INSTANCE_FLOATS;
    mat4FromPosQuatScale(buf, o, px, py, pz, qx, qy, qz, qw, sx, sy, sz);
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

  private pushHead(
    px: number, py: number, pz: number,
    rx: number, ry: number, rz: number,
    sx: number, sy: number, sz: number,
    r: number, g: number, b: number,
    faceStyle: number, flash: number
  ): void {
    if (this.headCount >= this.maxHeadInst) return;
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
    mat: number,
    maxCap = this.maxSphereInst,
    rotY = 0
  ): void {
    let buf: Float32Array;
    let idx: number;
    if (a < 0.99 || mat === MAT_WATER) {
      if (this.sphereTranspCount >= this.maxSphereTranspInst) return;
      buf = this.sphereTransp; idx = this.sphereTranspCount++;
    } else {
      if (this.sphereCount >= maxCap) return;
      buf = this.spheres; idx = this.sphereCount++;
    }
    const o = idx * INSTANCE_FLOATS;
    writeRotYMat4(buf, o, px, py, pz, rotY & 3, sx, sy, sz);
    buf[o + 16] = r;
    buf[o + 17] = g;
    buf[o + 18] = b;
    buf[o + 19] = a;
    buf[o + 20] = mat;
    buf[o + 21] = sx;
    buf[o + 22] = sy;
    buf[o + 23] = sz;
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
      if (this.sphereCount >= this.maxSphereInst) return;
      buf = this.spheres; idx = this.sphereCount++;
    } else {
      if (this.propCount[kind] >= this.maxPropInst) return;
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
    r: number, g: number, b: number, a: number,
    mat: number,
    maxCap?: number
  ): void {
    let buf: Float32Array;
    let idx: number;
    if (a < 0.99 || mat === MAT_WATER) {
      if (kind === PROP_SPHERE) {
        if (this.sphereTranspCount >= this.maxSphereTranspInst) return;
        buf = this.sphereTransp; idx = this.sphereTranspCount++;
      } else if (kind === PROP_CYL) {
        if (this.cylTranspCount >= this.maxCylTranspInst) return;
        buf = this.cylTransp; idx = this.cylTranspCount++;
      } else if (kind === PROP_CORNER_WEDGE) {
        if (this.cwTranspCount >= this.maxCwTranspInst) return;
        buf = this.cwTransp; idx = this.cwTranspCount++;
      } else {
        const cap = maxCap ?? this.maxPropInst;
        if (this.propCount[kind] >= cap) return;
        buf = this.props[kind]; idx = this.propCount[kind]++;
      }
    } else if (kind === PROP_SPHERE) {
      const cap = maxCap ?? this.maxSphereInst;
      if (this.sphereCount >= cap) return;
      buf = this.spheres; idx = this.sphereCount++;
    } else {
      const cap = maxCap ?? this.maxPropInst;
      if (this.propCount[kind] >= cap) return;
      buf = this.props[kind]; idx = this.propCount[kind]++;
    }
    const o = idx * INSTANCE_FLOATS;
    mat4FromPosQuatScale(buf, o, px, py, pz, qx, qy, qz, qw, sx, sy, sz);
    buf[o + 16] = r; buf[o + 17] = g; buf[o + 18] = b; buf[o + 19] = a;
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
    const max = opaque ? this.maxWedgeInst : this.maxWedgeTranspInst;
    const count = opaque ? this.wedgeOpaqueCount : this.wedgeTranspCount;
    if (count >= max) return;
    const o = count * INSTANCE_FLOATS;
    mat4FromPosQuatScale(buf, o, px, py, pz, qx, qy, qz, qw, sx, sy, sz);
    buf[o + 16] = r; buf[o + 17] = g; buf[o + 18] = b; buf[o + 19] = a;
    buf[o + 20] = mat; buf[o + 21] = sx; buf[o + 22] = sy; buf[o + 23] = sz;
    if (opaque) this.wedgeOpaqueCount = count + 1;
    else this.wedgeTranspCount = count + 1;
  }

  private pushContactShadow(
    px: number, py: number, pz: number,
    rx: number, yaw: number, rz: number,
    sx: number, sy: number, sz: number
  ): void {
    if (this.contactShadowCount >= 128) return;
    const o = this.contactShadowCount * INSTANCE_FLOATS;
    const buf = this.contactShadowBuf;
    mat4FromPosEulerScale(buf, o, px, py, pz, rx, yaw, rz, sx, sy, sz);
    buf[o + 16] = 0.04;
    buf[o + 17] = 0.06;
    buf[o + 18] = 0.10;
    buf[o + 19] = 0.34;
    buf[o + 20] = MAT_CONTACT_SHADOW;
    buf[o + 21] = sx;
    buf[o + 22] = sy;
    buf[o + 23] = sz;
    this.contactShadowCount++;
  }

  private ensureTranspCacheBuf(cur: Float32Array | null, needFloats: number): Float32Array {
    if (cur && cur.length >= needFloats) return cur;
    let cap = cur ? cur.length : 256 * INSTANCE_FLOATS;
    while (cap < needFloats) cap *= 2;
    return new Float32Array(cap);
  }

  private emitChunkOpaqueSubBatches(ch: StaticChunk): void {
    const cnts = ch.counts;
    const views = ch.views;
    if (cnts[SB_BO] > 0) this.brickOpaqueCount = safeBulkCopy(this.brickOpaque, this.brickOpaqueCount, this.maxBrickInst, views[SB_BO]!, cnts[SB_BO]);
    if (cnts[SB_WO] > 0) this.wedgeOpaqueCount = safeBulkCopy(this.wedgeOpaque, this.wedgeOpaqueCount, this.maxWedgeInst, views[SB_WO]!, cnts[SB_WO]);
    if (cnts[SB_SO] > 0) this.sphereCount = safeBulkCopy(this.spheres, this.sphereCount, this.maxStaticSphereInst, views[SB_SO]!, cnts[SB_SO]);
    if (cnts[SB_CO] > 0) this.propCount[PROP_CYL] = safeBulkCopy(this.props[PROP_CYL], this.propCount[PROP_CYL], this.maxStaticPropInst, views[SB_CO]!, cnts[SB_CO]);
    if (cnts[SB_CWO] > 0) this.propCount[PROP_CORNER_WEDGE] = safeBulkCopy(this.props[PROP_CORNER_WEDGE], this.propCount[PROP_CORNER_WEDGE], this.maxStaticPropInst, views[SB_CWO]!, cnts[SB_CWO]);
  }

  private emitChunkTranspSubBatchesFull(ch: StaticChunk): void {
    const cnts = ch.counts;
    const views = ch.views;
    if (cnts[SB_BT] > 0) this.brickTranspCount = safeBulkCopy(this.brickTransp, this.brickTranspCount, this.maxTranspInst, views[SB_BT]!, cnts[SB_BT]);
    if (cnts[SB_WT] > 0) this.wedgeTranspCount = safeBulkCopy(this.wedgeTransp, this.wedgeTranspCount, this.maxWedgeTranspInst, views[SB_WT]!, cnts[SB_WT]);
    if (cnts[SB_ST] > 0) this.sphereTranspCount = safeBulkCopy(this.sphereTransp, this.sphereTranspCount, this.maxSphereTranspInst, views[SB_ST]!, cnts[SB_ST]);
    if (cnts[SB_CT] > 0) this.cylTranspCount = safeBulkCopy(this.cylTransp, this.cylTranspCount, this.maxCylTranspInst, views[SB_CT]!, cnts[SB_CT]);
    if (cnts[SB_CWT] > 0) this.cwTranspCount = safeBulkCopy(this.cwTransp, this.cwTranspCount, this.maxCwTranspInst, views[SB_CWT]!, cnts[SB_CWT]);
  }

  private cullChunkTranspSubBatches(ch: StaticChunk): void {
    const cnts = ch.counts;
    const views = ch.views;
    const bnds = ch.bounds;
    if (cnts[SB_BT] > 0) this.brickTranspCount = this.cullSubBatch(views[SB_BT]!, bnds[SB_BT]!, cnts[SB_BT], this.brickTransp, this.brickTranspCount, this.maxTranspInst, false, true, false);
    if (cnts[SB_WT] > 0) this.wedgeTranspCount = this.cullSubBatch(views[SB_WT]!, bnds[SB_WT]!, cnts[SB_WT], this.wedgeTransp, this.wedgeTranspCount, this.maxWedgeTranspInst, false, true, false);
    if (cnts[SB_ST] > 0) this.sphereTranspCount = this.cullSubBatch(views[SB_ST]!, bnds[SB_ST]!, cnts[SB_ST], this.sphereTransp, this.sphereTranspCount, this.maxSphereTranspInst, false, true, false);
    if (cnts[SB_CT] > 0) this.cylTranspCount = this.cullSubBatch(views[SB_CT]!, bnds[SB_CT]!, cnts[SB_CT], this.cylTransp, this.cylTranspCount, this.maxCylTranspInst, false, true, false);
    if (cnts[SB_CWT] > 0) this.cwTranspCount = this.cullSubBatch(views[SB_CWT]!, bnds[SB_CWT]!, cnts[SB_CWT], this.cwTransp, this.cwTranspCount, this.maxCwTranspInst, false, true, false);
  }

  // ---- Held tools: multi-part models built in the fist's frame (no per-frame allocation) ----
  private tfX = 0; private tfY = 0; private tfZ = 0;
  private tfT = 0; private tfCt = 1; private tfSt = 0;
  private tfYaw = 0; private tfCy = 1; private tfSy = 0;

  // Limb frame left by the last pushR6Limb: center + R = Ry(yaw)·Rx(a)·Rz(r) local Y axis (accessories, tool hand).
  private limbCx = 0; private limbCy = 0; private limbCz = 0;
  private limbYx = 0; private limbYy = 1; private limbYz = 0;
  private readonly animPose = new Float32Array(ANIM_CH_COUNT);
  private readonly lookAnimSrc: (CharLook | null)[] = new Array(MAX_PLAYERS).fill(null);
  private readonly lookAnimRef: (CustomAnimation | null)[] = new Array(MAX_PLAYERS).fill(null);
  private lookAnimList: readonly CustomAnimation[] | null = null;
  // Accessory frame quaternion (fq*) and composed output (oq*)
  private fqx = 0; private fqy = 0; private fqz = 0; private fqw = 1;

  /** Sets the tool frame: origin at the fist, R = Ry(yaw)·Rx(t). */
  /** One R6 limb hinged at pivotY, pitch a, roll r, body scale sxz/sy (flash whitens the color). */
  private pushR6Limb(
    px: number, py: number, pz: number, yaw: number, cy: number, sn: number,
    lx: number, pivotY: number, half: number, len: number, a: number,
    c: readonly [number, number, number], fl: number, r = 0, sxz = 1, sy = 1
  ): void {
    const ca = Math.cos(a), sa = Math.sin(a), cr = Math.cos(r), sr = Math.sin(r);
    // Column 1 of mat4FromPosEulerScale(rx=a, ry=yaw, rz=r): the limb's local +Y in world space
    const yx = -cy * sr + sn * sa * cr, yy = ca * cr, yz = sn * sr + cy * sa * cr;
    this.limbYx = yx; this.limbYy = yy; this.limbYz = yz;
    this.limbCx = px + lx * cy * sxz - half * yx * sy;
    this.limbCy = py + (pivotY - half * yy) * sy;
    this.limbCz = pz - lx * sn * sxz - half * yz * sy;
    this.pushBrick(
      true, this.limbCx, this.limbCy, this.limbCz, a, yaw, r, 0.98 * sxz, len * sy, 0.98 * sxz,
      c[0] + (1 - c[0]) * fl, c[1] + (1 - c[1]) * fl, c[2] + (1 - c[2]) * fl, 1.0, MAT_SMOOTH
    );
  }

  /** Frame quaternion for Euler Ry(yaw)·Rx(pitch)·Rz(roll) (same convention as mat4FromPosEulerScale). */
  private setFrameQuat(yaw: number, pitch: number, roll: number): void {
    const hy = yaw * 0.5, hx = pitch * 0.5, hz = roll * 0.5;
    const ys = Math.sin(hy), yc = Math.cos(hy), xs = Math.sin(hx), xc = Math.cos(hx), zs = Math.sin(hz), zc = Math.cos(hz);
    // qy·qx
    const ax = yc * xs, ay = ys * xc, az = -ys * xs, aw = yc * xc;
    // (qy·qx)·qz
    this.fqx = ax * zc + ay * zs;
    this.fqy = ay * zc - ax * zs;
    this.fqz = aw * zs + az * zc;
    this.fqw = aw * zc - az * zs;
  }

  /** Draws every accessory attached to one body part, in that part's frame Ry(yaw)·Rx(pitch)·Rz(roll). */
  private pushPartAccessories(
    world: WorldState, acc: readonly CharAccessory[], part: CharPart,
    ox: number, oy: number, oz: number, yaw: number, pitch: number, roll: number, sxz: number, sy: number
  ): void {
    let framed = false;
    for (let k = 0; k < acc.length; k++) {
      if (acc[k].part !== part) continue;
      if (!framed) { this.setFrameQuat(yaw, pitch, roll); framed = true; }
      this.pushAccessory(world, acc[k], ox, oy, oz, sxz, sy);
    }
  }

  /**
   * Draws the place bricks tagged acc.tag on a body part frame (origin ox/oy/oz, rotation fq*), anchored at the
   * tagged bricks' bounds center plus the accessory offset, scaled by the body scale. No allocation.
   */
  private pushAccessory(world: WorldState, acc: CharAccessory, ox: number, oy: number, oz: number, sxz: number, sy: number): void {
    const list = world.getBricksByTag(acc.tag);
    const n = list.length < MAX_ACCESSORY_BRICKS ? list.length : MAX_ACCESSORY_BRICKS;
    if (n === 0) return;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let activeCount = 0;
    for (let k = 0; k < n; k++) {
      const b = list[k];
      if (!world.bActive[b]) continue;
      activeCount++;
      const x = world.bPosX[b], y = world.bPosY[b], z = world.bPosZ[b];
      const hx = world.bHalfX[b], hy = world.bHalfY[b], hz = world.bHalfZ[b];
      if (x - hx < minX) minX = x - hx; if (x + hx > maxX) maxX = x + hx;
      if (y - hy < minY) minY = y - hy; if (y + hy > maxY) maxY = y + hy;
      if (z - hz < minZ) minZ = z - hz; if (z + hz > maxZ) maxZ = z + hz;
    }
    if (activeCount === 0) return;
    const ax = (minX + maxX) * 0.5, ay = (minY + maxY) * 0.5, az = (minZ + maxZ) * 0.5;
    const qx = this.fqx, qy = this.fqy, qz = this.fqz, qw = this.fqw;
    for (let k = 0; k < n; k++) {
      const b = list[k];
      if (!world.bActive[b]) continue;
      // Local offset in the part frame (+x right, +y up, +z forward), scaled with the body
      const lx = (world.bPosX[b] - ax + acc.x) * sxz, ly = (world.bPosY[b] - ay + acc.y) * sy, lz = (world.bPosZ[b] - az + acc.z) * sxz;
      // v' = v + 2w(q×v) + 2q×(q×v)
      const tx = 2 * (qy * lz - qz * ly), ty = 2 * (qz * lx - qx * lz), tz = 2 * (qx * ly - qy * lx);
      const wx = ox + lx + qw * tx + (qy * tz - qz * ty);
      const wy = oy + ly + qw * ty + (qz * tx - qx * tz);
      const wz = oz + lz + qw * tz + (qx * ty - qy * tx);
      // Brick orientation: non-identity quaternion, else its 90° Y steps
      const bo = b * 4;
      let bx = world.bQuat[bo], by = world.bQuat[bo + 1], bz = world.bQuat[bo + 2], bw = world.bQuat[bo + 3];
      const hasQuat = Math.abs(bx) > 1e-4 || Math.abs(by) > 1e-4 || Math.abs(bz) > 1e-4;
      if (!hasQuat) {
        const h = (world.bRotY[b] & 3) * (Math.PI / 4);
        bx = 0; by = Math.sin(h); bz = 0; bw = Math.cos(h);
      }
      // frame · brick
      const rx = qw * bx + qx * bw + qy * bz - qz * by;
      const ry = qw * by - qx * bz + qy * bw + qz * bx;
      const rz = qw * bz + qx * by - qy * bx + qz * bw;
      const rw = qw * bw - qx * bx - qy * by - qz * bz;
      const sx = world.bHalfX[b] * 2 * sxz, sY = world.bHalfY[b] * 2 * sy, sz = world.bHalfZ[b] * 2 * sxz;
      const a = world.bAlpha[b];
      const shape = world.bShape[b];
      const cr = world.bColR[b], cg = world.bColG[b], cb = world.bColB[b], mat = world.bMat[b];
      const accOpaque = a >= 0.99 && mat !== MAT_WATER;
      if (shape === SHAPE_SPHERE) this.pushPropQuat(PROP_SPHERE, wx, wy, wz, rx, ry, rz, rw, sx, sY, sz, cr, cg, cb, a, mat, this.accSphereCap);
      else if (shape === SHAPE_CYLINDER) this.pushPropQuat(PROP_CYL, wx, wy, wz, rx, ry, rz, rw, sx, sY, sz, cr, cg, cb, a, mat, this.accPropCap);
      else if (shape === SHAPE_CORNER_WEDGE) this.pushPropQuat(PROP_CORNER_WEDGE, wx, wy, wz, rx, ry, rz, rw, sx, sY, sz, cr, cg, cb, a, mat, this.accPropCap);
      else if (shape === SHAPE_WEDGE) this.pushWedgeQuat(accOpaque, wx, wy, wz, rx, ry, rz, rw, sx, sY, sz, cr, cg, cb, a, mat);
      else this.pushBrickQuat(wx, wy, wz, rx, ry, rz, rw, sx, sY, sz, cr, cg, cb, a, mat, accOpaque);
    }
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
    this.tp(kind, (x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5, dia, L, dia, c, mat, Math.atan2(dz, dy), Math.asin(clamp(-dx / L, -1, 1)));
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
  private hatWx(lx: number, lz: number): number {
    return this.hatPx + (lx * this.hatCy + lz * this.hatSiny) * this.hatSxz;
  }

  private hatWz(lx: number, lz: number): number {
    return this.hatPz + (-lx * this.hatSiny + lz * this.hatCy) * this.hatSxz;
  }

  private hatP(lx: number, ly: number, lz: number, w: number, h: number, d: number, c: RGB, mat = MAT_SMOOTH, rx = 0, rz = 0, ry = 0): void {
    this.pushBrick(
      true,
      this.hatPx + (lx * this.hatCy + lz * this.hatSiny) * this.hatSxz,
      this.hatPy + ly * this.hatSy,
      this.hatPz + (-lx * this.hatSiny + lz * this.hatCy) * this.hatSxz,
      rx, this.hatYaw + ry, rz,
      w * this.hatSxz, h * this.hatSy, d * this.hatSxz,
      c[0], c[1], c[2], 1, mat
    );
  }

  private hatQ(k: number, lx: number, ly: number, lz: number, w: number, h: number, d: number, c: RGB, mat = MAT_SMOOTH, rx = 0, rz = 0, ry = 0): void {
    this.pushProp(
      k,
      this.hatPx + (lx * this.hatCy + lz * this.hatSiny) * this.hatSxz,
      this.hatPy + ly * this.hatSy,
      this.hatPz + (-lx * this.hatSiny + lz * this.hatCy) * this.hatSxz,
      rx, this.hatYaw + ry, rz,
      w * this.hatSxz, h * this.hatSy, d * this.hatSxz,
      c[0], c[1], c[2], mat
    );
  }

  private hatSeg(k: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, dia: number, c: RGB, mat = MAT_SMOOTH, depth = dia): void {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const L = Math.hypot(dx, dy, dz) || 1;
    this.hatQ(k, (x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5, dia, L, depth, c, mat, Math.atan2(dz, dy), Math.asin(clamp(-dx / L, -1, 1)));
  }

  private hatStar(lx: number, ly: number, lz: number, size: number): void {
    this.hatQ(PROP_SPHERE, lx, ly, lz, size, size * 0.28, 0.04, C_STAR, MAT_NEON);
    this.hatQ(PROP_SPHERE, lx, ly, lz, size * 0.28, size, 0.04, C_STAR, MAT_NEON);
  }

  private pushHat(
    hatId: number,
    px: number, headY: number, pz: number,
    yaw: number, cy: number, siny: number,
    sxz: number, sy: number,
    simTime: number,
    headRGB: RGB = DEFAULT_HEAD_RGB
  ): void {
    if (hatId <= 0) return;
    this.hatPx = px;
    this.hatPy = headY;
    this.hatPz = pz;
    this.hatYaw = yaw;
    this.hatCy = cy;
    this.hatSiny = siny;
    this.hatSxz = sxz;
    this.hatSy = sy;
    const HP = Math.PI * 0.5;
    const E = PROP_SPHERE, C = PROP_CYL, K = PROP_CONE, F = PROP_FRUSTUM, T = PROP_TORUS;

    if (hatId >= LIVE_HAT_MIN_ID) {
      const parts = LIVE_HAT_PARTS.get(hatId);
      if (parts) {
        for (let i = 0; i < parts.length; i++) {
          const q = parts[i];
          this.hatQ(q.k, q.x, q.y, q.z, q.w, q.h, q.d, q.c, q.mat, q.rx, q.rz, q.ry);
        }
      }
      return;
    }

    if (hatId === 1) {
      // Red Cap: tall rounded crown, deep sweatband hiding the seam, thick curved bill, crest, back adjuster
      this.hatQ(E, 0, 0.40, -0.02, 1.28, 1.02, 1.28, C_RED);
      this.hatQ(C, 0, 0.27, -0.02, 1.28, 0.16, 1.28, C_RED_D);
      this.hatQ(E, 0, 0.91, -0.02, 0.18, 0.10, 0.18, C_RED_D);
      this.hatQ(C, 0, 0.30, 0.70, 1.12, 0.11, 1.05, C_RED_D, MAT_SMOOTH, 0.30);
      this.hatQ(C, 0, 0.56, 0.595, 0.32, 0.04, 0.28, C_WHITE, MAT_SMOOTH, HP);
      this.hatQ(T, 0, 0.56, 0.617, 0.20, 0.7, 0.18, C_RED, MAT_SMOOTH, HP);
      this.hatQ(C, 0, 0.36, -0.64, 0.34, 0.05, 0.16, C_INK, MAT_SMOOTH, HP);
      this.hatQ(E, 0, 0.36, -0.665, 0.14, 0.07, 0.04, C_SILVER);
    } else if (hatId === 2) {
      // Builder's Hard Hat: safety-orange shell + ridge, thick oval brim, reflective stripe, glowing headlamp
      this.hatQ(C, 0, 0.30, 0.06, 1.62, 0.10, 1.80, C_ORANGE_D);
      this.hatQ(E, 0, 0.46, 0, 1.34, 1.00, 1.42, C_ORANGE);
      this.hatQ(E, 0, 0.66, 0, 0.28, 0.64, 1.46, C_ORANGE_L);
      this.hatQ(C, 0, 0.55, 0, 1.34, 0.08, 1.42, C_SILVER, MAT_NEON);
      this.hatQ(C, 0, 0.62, 0.69, 0.28, 0.12, 0.28, C_INK, MAT_SMOOTH, HP);
      this.hatQ(E, 0, 0.62, 0.76, 0.20, 0.20, 0.08, C_LAMP, MAT_NEON);
    } else if (hatId === 3) {
      // Top Hat: wide thick brim, tall silk crown (lifted off pure black), sheen lip, crimson band, gold ring buckle
      this.hatQ(C, 0, 0.52, 0, 1.90, 0.10, 1.78, C_BLACK);
      this.hatQ(C, 0, 1.00, 0, 1.08, 0.95, 1.08, C_TOPHAT);
      this.hatQ(C, 0, 1.44, 0, 1.14, 0.08, 1.14, C_BLACK_HI);
      this.hatQ(C, 0, 0.68, 0, 1.12, 0.20, 1.12, C_CRIMSON);
      this.hatQ(T, 0, 0.68, 0.565, 0.26, 0.6, 0.24, C_GOLD, MAT_NEON, HP);
    } else if (hatId === 4) {
      // Aviators: large teardrop gradient lenses in gunmetal rims, bridge + brow bar, temples with ear hooks
      for (let s = -1; s <= 1; s += 2) {
        this.hatQ(C, s * 0.28, 0.08, 0.63, 0.48, 0.04, 0.38, C_LENS, MAT_SMOOTH, HP);
        this.hatQ(E, s * 0.24, -0.04, 0.635, 0.36, 0.26, 0.03, C_LENS);
        this.hatQ(E, s * 0.26, -0.01, 0.655, 0.30, 0.12, 0.02, C_LENS_TINT);
        this.hatQ(T, s * 0.28, 0.08, 0.645, 0.52, 0.7, 0.42, C_GUNMETAL, MAT_SMOOTH, HP);
        this.hatSeg(C, s * 0.52, 0.16, 0.64, s * 0.62, 0.18, 0.42, 0.06, C_GUNMETAL);
        this.hatSeg(C, s * 0.62, 0.18, 0.42, s * 0.62, 0.18, -0.20, 0.06, C_GUNMETAL);
        this.hatSeg(C, s * 0.62, 0.18, -0.20, s * 0.60, 0.02, -0.36, 0.07, C_INK);
      }
      this.hatSeg(C, -0.08, 0.18, 0.645, 0.08, 0.18, 0.645, 0.05, C_GUNMETAL);
      this.hatSeg(C, -0.14, 0.27, 0.645, 0.14, 0.27, 0.645, 0.05, C_GUNMETAL);
      this.hatQ(E, -0.38, 0.16, 0.66, 0.10, 0.035, 0.02, C_WHITE, MAT_NEON);
    } else if (hatId === 5) {
      // Viking Helm: taller steel dome, deep bronze band + crest, rivets, nose guard, thick curved ivory horns
      this.hatQ(E, 0, 0.44, 0, 1.34, 1.18, 1.34, C_STEEL);
      this.hatQ(C, 0, 0.30, 0, 1.38, 0.20, 1.38, C_BRONZE);
      this.hatQ(E, 0, 0.66, 0, 0.16, 0.76, 1.40, C_BRONZE);
      this.hatQ(E, 0, 0.10, 0.66, 0.14, 0.46, 0.07, C_STEEL);
      for (let k = 0; k < 8; k++) {
        const a = (k + 0.5) * Math.PI * 0.25;
        this.hatQ(E, Math.sin(a) * 0.69, 0.30, Math.cos(a) * 0.69, 0.09, 0.09, 0.09, C_STEEL_L);
      }
      for (let s = -1; s <= 1; s += 2) {
        this.hatSeg(C, s * 0.58, 0.47, 0, s * 0.70, 0.51, 0, 0.42, C_BRONZE);
        this.hatSeg(C, s * 0.62, 0.50, 0, s * 0.92, 0.62, 0, 0.36, C_IVORY_D);
        this.hatQ(E, s * 0.92, 0.62, 0, 0.36, 0.36, 0.36, C_IVORY_D);
        this.hatSeg(C, s * 0.92, 0.62, 0, s * 1.12, 0.84, 0, 0.30, C_IVORY);
        this.hatQ(E, s * 1.12, 0.84, 0, 0.30, 0.30, 0.30, C_IVORY);
        this.hatSeg(C, s * 1.12, 0.84, 0, s * 1.20, 1.08, 0, 0.23, C_IVORY);
        this.hatQ(E, s * 1.20, 1.08, 0, 0.23, 0.23, 0.23, C_IVORY);
        this.hatSeg(K, s * 1.20, 1.08, 0, s * 1.16, 1.36, 0, 0.23, C_IVORY_L);
      }
    } else if (hatId === 6) {
      // Golden Crown: raised gold band framed by bronze/gold rims, velvet fill + dome, tall cone points with pearls, big jewels, orb & cross
      this.hatQ(C, 0, 0.62, 0, 1.30, 0.28, 1.30, C_VELVET);
      this.hatQ(E, 0, 0.74, 0, 1.06, 0.80, 1.06, C_VELVET);
      this.hatQ(C, 0, 0.62, 0, 1.34, 0.28, 1.34, C_GOLD);
      this.hatQ(T, 0, 0.48, 0, 1.40, 1.0, 1.40, C_BRONZE);
      this.hatQ(T, 0, 0.76, 0, 1.40, 0.9, 1.40, C_GOLD_L);
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI * 0.25;
        const x = Math.sin(a) * 0.62, z = Math.cos(a) * 0.62;
        const tall = (k & 1) === 0;
        this.hatQ(K, x, tall ? 1.05 : 0.97, z, 0.26, tall ? 0.58 : 0.42, 0.26, C_GOLD);
        if (tall) this.hatQ(E, x, 1.36, z, 0.17, 0.17, 0.17, C_PEARL);
        else this.hatQ(E, Math.sin(a) * 0.68, 0.62, Math.cos(a) * 0.68, 0.09, 0.09, 0.09, C_WHITE, MAT_NEON);
      }
      this.hatQ(E, 0, 0.62, 0.68, 0.22, 0.24, 0.09, C_RUBY, MAT_NEON);
      this.hatQ(E, 0.68, 0.62, 0, 0.08, 0.20, 0.17, C_SAPPHIRE, MAT_NEON);
      this.hatQ(E, -0.68, 0.62, 0, 0.08, 0.20, 0.17, C_SAPPHIRE, MAT_NEON);
      this.hatQ(E, 0, 0.62, -0.68, 0.17, 0.20, 0.08, C_EMERALD, MAT_NEON);
      this.hatQ(E, 0, 1.16, 0, 0.22, 0.22, 0.22, C_GOLD);
      this.hatSeg(C, 0, 1.24, 0, 0, 1.48, 0, 0.06, C_GOLD_L, MAT_NEON);
      this.hatSeg(C, -0.08, 1.38, 0, 0.08, 1.38, 0, 0.06, C_GOLD_L, MAT_NEON);
    } else if (hatId === 7) {
      // Domino Crown: obsidian band with gold rims + dome, four big out-tilted domino tiles with gold outline and glowing pips
      this.hatQ(C, 0, 0.56, 0, 1.36, 0.26, 1.36, C_OBSIDIAN);
      this.hatQ(T, 0, 0.43, 0, 1.42, 0.9, 1.42, C_GOLD_D);
      this.hatQ(T, 0, 0.69, 0, 1.42, 0.9, 1.42, C_GOLD);
      this.hatQ(E, 0, 0.68, 0, 1.00, 0.60, 1.00, C_OBSIDIAN);
      this.hatQ(E, 0, 1.00, 0, 0.26, 0.26, 0.26, C_WHITE, MAT_NEON);
      const tilt = 0.10, st = Math.sin(tilt), ct = Math.cos(tilt);
      for (let k = 0; k < 4; k++) {
        const ry = (k + 0.5) * HP; // diagonal: front view shows two angled faces, not edge-on prongs
        const nx = Math.sin(ry), nz = Math.cos(ry);
        const tx = nx * 0.64, tz = nz * 0.64, ty = 1.08;
        this.hatP(tx - nx * 0.03, ty, tz - nz * 0.03, 0.62, 0.91, 0.10, C_GOLD, MAT_SMOOTH, tilt, 0, ry);
        this.hatP(tx, ty, tz, 0.56, 0.85, 0.14, C_OBSIDIAN_L, MAT_SMOOTH, tilt, 0, ry);
        this.hatP(tx + nx * 0.075, ty, tz + nz * 0.075, 0.44, 0.03, 0.02, C_GOLD, MAT_SMOOTH, tilt, 0, ry);
        {
          const o1 = 0.08 + 0.26 * st;
          this.hatQ(E, tx + nx * o1 + nz * 0.13, ty + 0.26 * ct, tz + nz * o1 - nx * 0.13, 0.12, 0.12, 0.12, C_WHITE, MAT_NEON);
          const o2 = 0.08 + 0.12 * st;
          this.hatQ(E, tx + nx * o2 - nz * 0.13, ty + 0.12 * ct, tz + nz * o2 + nx * 0.13, 0.12, 0.12, 0.12, C_WHITE, MAT_NEON);
          const o3 = 0.08 - 0.20 * st;
          this.hatQ(E, tx + nx * o3, ty - 0.20 * ct, tz + nz * o3, 0.12, 0.12, 0.12, C_WHITE, MAT_NEON);
        }
      }
    } else if (hatId === 8) {
      // Wizard Hat: wide thick brim, violet band with gold trim, tall tapering spire bending into a star-lit tip
      this.hatQ(C, 0, 0.50, 0, 2.20, 0.10, 2.20, C_MIDNIGHT_D);
      this.hatQ(C, 0, 0.64, 0, 1.32, 0.18, 1.32, C_VIOLET);
      this.hatQ(T, 0, 0.73, 0, 1.34, 0.8, 1.34, C_GOLD_D);
      this.hatSeg(F, 0, 0.58, 0, 0.02, 1.35, 0, 1.30, C_MIDNIGHT);
      this.hatQ(E, 0.02, 1.35, 0, 0.65, 0.65, 0.65, C_MIDNIGHT);
      this.hatSeg(F, 0.02, 1.35, 0, 0.14, 1.85, 0, 0.65, C_MIDNIGHT_L);
      this.hatQ(E, 0.14, 1.85, 0, 0.325, 0.325, 0.325, C_MIDNIGHT_L);
      this.hatSeg(F, 0.14, 1.85, 0, 0.40, 2.10, 0, 0.325, C_MIDNIGHT_L);
      this.hatQ(E, 0.40, 2.10, 0, 0.16, 0.16, 0.16, C_MIDNIGHT_L);
      this.hatSeg(K, 0.40, 2.10, 0, 0.68, 2.08, 0, 0.16, C_MIDNIGHT_L);
      this.hatQ(E, 0.72, 2.08, 0, 0.18, 0.18, 0.18, C_STAR, MAT_NEON);
      this.hatStar(-0.25, 0.92, 0.46, 0.26);
      this.hatStar(0.32, 0.80, 0.48, 0.20);
      this.hatStar(0.10, 1.60, 0.25, 0.18);
    } else if (hatId === 9) {
      // Valkyrie Helm: steel dome with gold band + crest, cyan brow + gem, flat dark-gold cheek guards, large fanned wings
      this.hatQ(E, 0, 0.44, 0, 1.34, 1.18, 1.34, C_STEEL_L);
      this.hatQ(C, 0, 0.30, 0, 1.38, 0.20, 1.38, C_GOLD_D);
      this.hatQ(E, 0, 0.66, 0, 0.14, 0.76, 1.40, C_GOLD);
      this.hatQ(E, 0, 0.46, 0.67, 0.86, 0.12, 0.12, C_CYAN, MAT_NEON);
      this.hatQ(E, 0, 0.62, 0.64, 0.18, 0.22, 0.10, C_CYAN, MAT_NEON);
      for (let s = -1; s <= 1; s += 2) {
        this.hatQ(E, s * 0.61, 0.08, 0.26, 0.06, 0.46, 0.44, C_GOLD_D);
        for (let f = 0; f < 5; f++) {
          const a = 0.10 + 0.30 * f;
          const len = 1.00 - 0.10 * f;
          const c = f < 2 ? C_WHITE : f < 4 ? C_PEARL : C_GOLD_L;
          this.hatQ(E, s * (0.74 + Math.sin(a) * len * 0.5), 0.66 + Math.cos(a) * len * 0.5, -0.12 - 0.02 * f, 0.20, len, 0.09, c, MAT_SMOOTH, 0, -s * a);
        }
        this.hatQ(E, s * 0.72, 0.64, -0.08, 0.18, 0.30, 0.30, C_GOLD);
        this.hatQ(E, s * 0.81, 0.66, -0.06, 0.10, 0.10, 0.10, C_CYAN, MAT_NEON);
      }
    } else if (hatId === 10) {
      // Pirate Tricorne: three wide leather walls forming a triangle seen from above (point at the front),
      // tapering ends cross into sharp corners; gold braid peeks over each wall; skull & crossbones above the point
      this.hatQ(C, 0, 0.57, 0, 1.28, 0.08, 1.28, C_LEATHER_D);
      this.hatQ(E, 0, 0.70, 0, 1.24, 1.10, 1.24, C_LEATHER);
      for (let k = 0; k < 3; k++) {
        const phi = k === 0 ? Math.PI : k === 1 ? Math.PI / 3 : -Math.PI / 3;
        const nx = Math.sin(phi), nz = Math.cos(phi);
        // flat-bottomed wall: straight strip below + half-ellipse above (its lower half hides inside the strip)
        this.hatQ(E, nx * 0.615, 0.80, nz * 0.615, 2.30, 0.58, 0.05, C_GOLD, MAT_SMOOTH, 0, 0, phi);
        this.hatQ(E, nx * 0.64, 0.80, nz * 0.64, 2.22, 0.50, 0.10, C_LEATHER_D, MAT_SMOOTH, 0, 0, phi);
        this.hatP(nx * 0.64, 0.675, nz * 0.64, 2.22, 0.25, 0.11, C_LEATHER_D, MAT_SMOOTH, 0, 0, phi);
      }
      this.hatSeg(C, -0.18, 0.98, tricorneCrownZ(0.98) + 0.01, 0.18, 1.18, tricorneCrownZ(1.18) + 0.01, 0.06, C_BONE);
      this.hatSeg(C, 0.18, 0.98, tricorneCrownZ(0.98) + 0.01, -0.18, 1.18, tricorneCrownZ(1.18) + 0.01, 0.06, C_BONE);
      this.hatQ(E, 0, 1.08, tricorneCrownZ(1.08) + 0.03, 0.30, 0.28, 0.10, C_BONE);
      this.hatQ(E, 0, 0.97, tricorneCrownZ(0.97) + 0.02, 0.17, 0.08, 0.07, C_BONE);
      this.hatQ(E, -0.065, 1.10, tricorneCrownZ(1.10) + 0.075, 0.07, 0.07, 0.03, C_INK);
      this.hatQ(E, 0.065, 1.10, tricorneCrownZ(1.10) + 0.075, 0.07, 0.07, 0.03, C_INK);
      this.hatQ(E, -0.64, 1.12, -0.30, 0.16, 0.95, 0.26, C_RED, MAT_SMOOTH, -0.55, 0.20);
      this.hatQ(E, -0.70, 1.48, -0.58, 0.09, 0.32, 0.18, C_WHITE, MAT_SMOOTH, -0.75, 0.20);
    } else if (hatId === 11) {
      // Propeller Beanie: smooth four-color paneled dome, thick white cuff, raised gold hub, long two-tone propeller
      for (let q = 0; q < 4; q++) {
        const qx = q & 1 ? 1 : -1, qz = q & 2 ? -1 : 1;
        this.hatQ(E, qx * 0.03, 0.48, qz * 0.03, 1.24, 1.04, 1.24, BEANIE_COLORS[q]);
      }
      this.hatQ(T, 0, 0.32, 0, 1.30, 1.6, 1.30, C_WHITE);
      this.hatQ(C, 0, 1.05, 0, 0.09, 0.14, 0.09, C_SILVER);
      this.hatQ(E, 0, 1.12, 0, 0.20, 0.14, 0.20, C_GOLD);
      const spin = yaw + simTime * 7.5;
      const hy = headY + 1.16 * sy;
      const hx = this.hatWx(0, 0), hz = this.hatWz(0, 0);
      const ux = Math.cos(spin) * sxz, uz = -Math.sin(spin) * sxz;
      for (let b = -1; b <= 1; b += 2) {
        const c = b > 0 ? C_RED : BEANIE_COLORS[1];
        this.pushProp(E, hx + ux * 0.45 * b, hy, hz + uz * 0.45 * b, 0, spin, 0, 0.90 * sxz, 0.05 * sy, 0.24 * sxz, c[0], c[1], c[2], MAT_SMOOTH);
        this.pushProp(E, hx + ux * 0.88 * b, hy, hz + uz * 0.88 * b, 0, spin, 0, 0.10 * sxz, 0.07 * sy, 0.10 * sxz, C_STAR[0], C_STAR[1], C_STAR[2], MAT_NEON);
      }
    } else if (hatId === 12) {
      // Charcoal Fedora: mid-grey tapered crown with center dent + front pinches, black band, snap-brim, long teal feather
      this.hatQ(C, 0, 0.50, 0.02, 1.90, 0.10, 1.84, C_FEDORA_D, MAT_SMOOTH, 0.08);
      this.hatQ(C, 0, 0.69, 0, 1.14, 0.48, 1.18, C_FEDORA);
      this.hatQ(E, 0, 0.93, 0, 1.06, 0.30, 1.10, C_FEDORA);
      this.hatQ(E, 0, 1.04, -0.02, 0.24, 0.10, 0.84, C_FEDORA_D);
      this.hatQ(E, -0.24, 0.96, 0.42, 0.14, 0.20, 0.10, C_FEDORA_D);
      this.hatQ(E, 0.24, 0.96, 0.42, 0.14, 0.20, 0.10, C_FEDORA_D);
      this.hatQ(C, 0, 0.58, 0, 1.18, 0.14, 1.22, C_INK);
      this.hatQ(E, 0.58, 0.58, -0.10, 0.07, 0.14, 0.20, C_INK);
      this.hatQ(E, 0.56, 0.84, 0.28, 0.07, 0.55, 0.12, C_TEAL, MAT_SMOOTH, 0, -0.45);
      this.hatQ(E, 0.60, 0.76, 0.22, 0.06, 0.34, 0.09, C_LEATHER, MAT_SMOOTH, 0, -0.75);
    } else if (hatId === 13) {
      // Studio Headphones: flat padded strap arching just over the head, silver sliders, round red cups, cushion rings, glowing logo
      let ox = -0.70, oy = 0.34;
      for (let i = 1; i <= 6; i++) {
        const th = -HP + (i / 6) * Math.PI;
        const x = Math.sin(th) * 0.70, y = 0.34 + 0.32 * Math.cos(th);
        this.hatSeg(C, ox, oy, 0, x, y, 0, 0.10, C_INK, MAT_SMOOTH, 0.26);
        if (i < 6) this.hatQ(E, x, y, 0, 0.10, 0.10, 0.26, C_INK);
        ox = x; oy = y;
      }
      for (let s = -1; s <= 1; s += 2) {
        this.hatSeg(C, s * 0.70, 0.34, 0, s * 0.72, 0.22, 0, 0.07, C_SILVER);
        this.hatQ(C, s * 0.74, 0.02, 0, 0.62, 0.18, 0.62, C_RED, MAT_SMOOTH, 0, HP);
        this.hatQ(T, s * 0.64, 0.02, 0, 0.60, 1.2, 0.60, C_CUSHION, MAT_SMOOTH, 0, HP);
        this.hatQ(C, s * 0.64, 0.02, 0, 0.48, 0.06, 0.48, C_CUSHION, MAT_SMOOTH, 0, HP);
        this.hatQ(C, s * 0.84, 0.02, 0, 0.48, 0.04, 0.48, C_RED_D, MAT_SMOOTH, 0, HP);
        this.hatQ(T, s * 0.865, 0.02, 0, 0.24, 0.6, 0.24, C_WHITE, MAT_NEON, 0, HP);
      }
    } else if (hatId === 14) {
      // Neon Visor: tall curved wraparound lens in a dark frame, head strap for the back view, big magenta emitters, scanline
      this.hatQ(T, 0, 0.14, 0, 1.24, 1.2, 1.24, C_FRAME);
      this.hatQ(E, 0, 0.12, 0.40, 1.38, 0.44, 0.66, C_FRAME);
      this.hatQ(E, 0, 0.12, 0.43, 1.34, 0.34, 0.62, C_CYAN, MAT_NEON);
      for (let s = -1; s <= 1; s += 2) {
        this.hatQ(E, s * 0.68, 0.14, 0.40, 0.12, 0.14, 0.14, C_MAGENTA, MAT_NEON);
      }
      const scan = Math.sin(simTime * 3) * 0.36;
      this.hatQ(E, scan, 0.12, 0.43 + 0.31 * Math.sqrt(1 - (scan / 0.67) ** 2) + 0.012, 0.06, 0.30, 0.02, C_WHITE, MAT_NEON);
    } else if (hatId === 15) {
      // Ice Crown (special, R$ only): frosted ice tiara, ring of jagged out-leaning crystal shards (some glowing),
      // taller center cluster, and a continuous stateless drift of frost particles rising off the crown.
      this.hatQ(C, 0, 0.42, 0, 1.30, 0.22, 1.30, C_ICE_D);
      this.hatQ(T, 0, 0.31, 0, 1.36, 1.0, 1.36, C_ICE_L);
      this.hatQ(T, 0, 0.53, 0, 1.36, 0.9, 1.36, C_ICE_L);
      this.hatQ(E, 0, 0.56, 0, 1.14, 0.40, 1.14, C_ICE);
      const SHARDS = 11;
      for (let i = 0; i < SHARDS; i++) {
        const a = (i / SHARDS) * Math.PI * 2;
        const sa = Math.sin(a), ca = Math.cos(a);
        const h = 0.55 + 0.38 * Math.abs(Math.sin(i * 2.7 + 0.6)) + (Math.abs(a - Math.PI) > 2.4 ? 0.22 : 0); // tallest at front
        const glow = i % 3 === 0;
        this.hatSeg(K, sa * 0.56, 0.50, ca * 0.56, sa * (0.56 + h * 0.28), 0.50 + h, ca * (0.56 + h * 0.28), 0.30, glow ? C_ICE_GLOW : (i & 1 ? C_ICE_L : C_ICE), glow ? MAT_NEON : MAT_SMOOTH);
        this.hatQ(E, sa * 0.66, 0.42, ca * 0.66, 0.12, 0.14, 0.12, C_ICE_L, MAT_NEON);
      }
      this.hatSeg(K, 0, 0.62, 0, 0.04, 1.62, 0.06, 0.34, C_ICE_GLOW, MAT_NEON);
      this.hatSeg(K, -0.16, 0.62, -0.04, -0.30, 1.30, 0.02, 0.28, C_ICE_L);
      this.hatSeg(K, 0.16, 0.62, -0.04, 0.32, 1.38, -0.06, 0.28, C_ICE);
      // frost particles: each loops every ~2.9s, rising and spiralling outward while shrinking and fading
      const PARTS = 22;
      for (let i = 0; i < PARTS; i++) {
        const ph = (simTime * 0.35 + i * 0.6180339) % 1;
        const ang = i * 2.39996 + simTime * 0.5 + ph * 1.6;
        const rad = 0.35 + 0.55 * ph;
        const lx = Math.sin(ang) * rad, lz = Math.cos(ang) * rad;
        const size = (0.20 * (1 - ph) + 0.05) * sxz;
        const c = i % 3 === 0 ? C_ICE_L : C_ICE_D;
        this.pushBrick(false, this.hatWx(lx, lz), headY + (0.70 + ph * 1.55) * sy, this.hatWz(lx, lz),
          simTime * 2.1 + i, simTime * 1.7 + i * 0.7, 0.785, size, size, size, c[0], c[1], c[2], 0.35 + 0.6 * (1 - ph), MAT_NEON);
      }
      // twinkles on shard tips
      for (let i = 0; i < 4; i++) {
        const tw = Math.max(0, Math.sin(simTime * 3.1 + i * 1.9));
        if (tw <= 0.05) continue;
        const a = (i * 3 / SHARDS) * Math.PI * 2;
        this.hatQ(E, Math.sin(a) * 0.80, 1.20 + 0.06 * i, Math.cos(a) * 0.80, 0.10 * tw, 0.10 * tw, 0.10 * tw, C_WHITE, MAT_NEON);
      }
    } else if (hatId === 16) {
      // Crimson Kabuto: black lacquer hachi dome with radial suji ribs & gold tehen, crimson band + angled mabizashi visor,
      // 3-tier flared shikoro neck/side guard, fukigaeshi ear-flaps, glowing solar maedate, and sweeping golden kuwagata horns.
      // 1. Hachi (dome) + radial crimson/gold ribs + tehen top ornament
      this.hatQ(E, 0, 0.50, -0.02, 1.38, 0.96, 1.42, C_OBSIDIAN);
      this.hatQ(E, 0, 0.54, -0.02, 0.10, 0.94, 1.45, C_GOLD);
      this.hatQ(E, 0, 0.53, -0.02, 1.41, 0.93, 0.12, C_SHOGUN_RED);
      this.hatQ(E, 0, 0.52, -0.02, 1.40, 0.93, 0.10, C_SHOGUN_RED, MAT_SMOOTH, 0, 0, Math.PI * 0.25);
      this.hatQ(E, 0, 0.52, -0.02, 1.40, 0.93, 0.10, C_SHOGUN_RED, MAT_SMOOTH, 0, 0, -Math.PI * 0.25);
      this.hatQ(C, 0, 0.98, -0.02, 0.24, 0.10, 0.24, C_GOLD);
      this.hatQ(E, 0, 1.03, -0.02, 0.14, 0.07, 0.14, C_GOLD_L);

      // 2. Crimson band hiding head seam + angled black lacquer mabizashi visor with gold front rim
      this.hatQ(C, 0, 0.30, -0.02, 1.42, 0.14, 1.46, C_SHOGUN_RED);
      this.hatP(0, 0.30, 0.68, 1.06, 0.11, 0.38, C_OBSIDIAN_L, MAT_SMOOTH, 0.32);
      this.hatP(0, 0.25, 0.85, 1.08, 0.06, 0.08, C_GOLD, MAT_SMOOTH, 0.32);

      // 3. Shikoro (3-tier stepped neck & side guard wrapping -z and ±x, clear of +z face)
      for (let tier = 0; tier < 3; tier++) {
        const ly = 0.14 - tier * 0.14;
        const flare = tier * 0.07;
        const col = tier === 1 ? C_OBSIDIAN : C_SHOGUN_RED;
        this.hatP(0, ly, -0.74 - flare, 1.24 + flare * 1.4, 0.13, 0.13, col, MAT_SMOOTH, 0.18);
        for (let s = -1; s <= 1; s += 2) {
          this.hatP(s * (0.64 + flare * 0.85), ly, -(0.52 + flare * 0.85), 0.62 + flare * 0.4, 0.13, 0.13, col, MAT_SMOOTH, 0.18, 0, -s * 0.72);
          this.hatP(s * (0.76 + flare), ly, -0.08, 0.13, 0.13, 0.64 + flare * 0.3, col, MAT_SMOOTH, 0, s * 0.18);
        }
      }
      // Gold lower trim along bottom shikoro tier
      this.hatP(0, -0.21, -0.90, 1.54, 0.05, 0.12, C_GOLD, MAT_SMOOTH, 0.18);
      for (let s = -1; s <= 1; s += 2) {
        this.hatP(s * 0.79, -0.21, -0.67, 0.70, 0.05, 0.12, C_GOLD, MAT_SMOOTH, 0.18, 0, -s * 0.72);
        this.hatP(s * 0.92, -0.21, -0.08, 0.12, 0.05, 0.72, C_GOLD, MAT_SMOOTH, 0, s * 0.18);
      }

      // 4. Fukigaeshi (angled crimson side ear-flaps with gold border & rivet)
      for (let s = -1; s <= 1; s += 2) {
        this.hatP(s * 0.73, 0.22, 0.23, 0.08, 0.34, 0.30, C_GOLD, MAT_SMOOTH, 0, s * 0.25, s * 0.35);
        this.hatP(s * 0.75, 0.22, 0.24, 0.10, 0.28, 0.24, C_SHOGUN_RED, MAT_SMOOTH, 0, s * 0.25, s * 0.35);
        this.hatQ(E, s * 0.80, 0.22, 0.26, 0.10, 0.10, 0.10, C_GOLD_L);
      }

      // 5. Maedate (solar crest) + Kuwagata (sweeping golden crescent horns, tips <= 1.58)
      this.hatP(0, 0.56, 0.68, 0.28, 0.24, 0.14, C_GOLD);
      this.hatQ(C, 0, 0.72, 0.72, 0.30, 0.08, 0.30, C_SHOGUN_BRIGHT, MAT_NEON, HP);
      this.hatQ(T, 0, 0.72, 0.72, 0.34, 0.65, 0.34, C_GOLD_L, MAT_SMOOTH, HP);
      for (let s = -1; s <= 1; s += 2) {
        this.hatSeg(F, s * 0.12, 0.58, 0.70, s * 0.48, 0.78, 0.73, 0.30, C_GOLD, MAT_SMOOTH, 0.13);
        this.hatQ(E, s * 0.48, 0.78, 0.73, 0.22, 0.22, 0.12, C_GOLD);
        this.hatSeg(F, s * 0.48, 0.78, 0.73, s * 0.78, 1.08, 0.72, 0.24, C_GOLD, MAT_SMOOTH, 0.12);
        this.hatQ(E, s * 0.78, 1.08, 0.72, 0.20, 0.20, 0.11, C_GOLD);
        this.hatSeg(F, s * 0.78, 1.08, 0.72, s * 0.84, 1.38, 0.68, 0.20, C_GOLD_L, MAT_SMOOTH, 0.11);
        this.hatQ(E, s * 0.84, 1.38, 0.68, 0.15, 0.15, 0.10, C_GOLD_L);
        this.hatSeg(K, s * 0.84, 1.38, 0.68, s * 0.70, 1.57, 0.64, 0.15, C_GOLD_L, MAT_SMOOTH, 0.10);
      }
    } else if (hatId === 17) {
      // Gambler's Stovepipe: thick curved brim, stepped burgundy cylinder crown (no frustum), crimson band with gold trim & buckle, tucked Ace card.
      this.hatQ(C, 0, 0.34, 0, 1.76, 0.11, 1.88, C_OBSIDIAN);
      for (let s = -1; s <= 1; s += 2) {
        this.hatQ(C, s * 0.78, 0.40, 0, 0.38, 0.10, 1.52, C_OBSIDIAN_L, MAT_SMOOTH, 0, s * 0.26);
      }
      // Tall stepped cylindrical crown (top cap at y = 1.48 <= 1.52)
      this.hatQ(C, 0, 0.72, 0, 1.24, 0.72, 1.26, C_BURGUNDY_D);
      this.hatQ(C, 0, 1.18, 0, 1.30, 0.48, 1.32, C_BURGUNDY);
      this.hatQ(C, 0, 1.44, 0, 1.32, 0.08, 1.34, C_OBSIDIAN);
      // Crimson hatband + gold fillets + front gold buckle
      this.hatQ(C, 0, 0.47, 0, 1.30, 0.16, 1.32, C_SHOGUN_RED);
      this.hatQ(C, 0, 0.40, 0, 1.32, 0.035, 1.34, C_GOLD);
      this.hatQ(C, 0, 0.54, 0, 1.32, 0.035, 1.34, C_GOLD);
      this.hatQ(T, 0, 0.47, 0.66, 0.20, 0.6, 0.20, C_GOLD_L, MAT_SMOOTH, HP);
      this.hatP(0, 0.47, 0.675, 0.14, 0.035, 0.035, C_GOLD_D);
      // Tucked white Ace playing card on right side with crimson diamond pip & gold pin
      this.hatP(0.63, 0.68, 0.14, 0.06, 0.40, 0.28, C_WHITE, MAT_SMOOTH, -0.10, -0.22, 0.15);
      this.hatP(0.665, 0.70, 0.14, 0.025, 0.11, 0.11, C_SHOGUN_RED, MAT_SMOOTH, Math.PI * 0.25 - 0.10, -0.22, 0.15);
      this.hatQ(E, 0.67, 0.52, 0.15, 0.08, 0.08, 0.08, C_GOLD_L);
    } else if (hatId === 18) {
      // Prospector's Lantern Hat: weathered leather brim, C+E crown (top <= 1.16), dark leather band, bronze buckle & glowing front brass lantern.
      this.hatQ(C, 0, 0.34, 0.04, 1.84, 0.11, 1.94, C_LEATHER_D);
      this.hatQ(C, 0, 0.32, 0.56, 1.28, 0.10, 0.96, C_LEATHER_D, MAT_SMOOTH, 0.12);
      // Lower cylinder + rounded dome crown (top at y = 1.16 <= 1.18)
      this.hatQ(C, 0, 0.62, -0.02, 1.28, 0.56, 1.34, C_LEATHER);
      this.hatQ(E, 0, 0.94, -0.02, 1.24, 0.44, 1.30, C_LEATHER_D);
      // Dark leather strap + bronze side buckle & rivet
      this.hatQ(C, 0, 0.46, -0.02, 1.32, 0.14, 1.38, C_OBSIDIAN_L);
      this.hatQ(T, 0.66, 0.46, -0.02, 0.16, 0.6, 0.16, C_BRONZE, MAT_SMOOTH, 0, HP);
      this.hatQ(E, -0.66, 0.46, -0.02, 0.08, 0.08, 0.08, C_BRONZE);
      // Solid bronze bracket anchoring glowing MAT_NEON amber lantern directly into crown wall (lz = 0.53..0.75)
      this.hatP(0, 0.68, 0.64, 0.22, 0.14, 0.22, C_BRONZE);
      const pulse = 1.0 + 0.04 * Math.sin(simTime * 5.0);
      this.hatQ(C, 0, 0.68, 0.74, 0.24 * pulse, 0.26, 0.24 * pulse, C_AMBER_GLOW, MAT_NEON);
      this.hatQ(C, 0, 0.83, 0.74, 0.28, 0.06, 0.28, C_GOLD);
      this.hatQ(E, 0, 0.87, 0.74, 0.18, 0.06, 0.18, C_GOLD_L);
      this.hatQ(C, 0, 0.53, 0.74, 0.28, 0.06, 0.28, C_GOLD);
      this.hatQ(T, 0, 0.91, 0.74, 0.14, 0.65, 0.14, C_BRONZE, MAT_SMOOTH, HP);
    } else if (hatId === 19) {
      // Rancher's Cream Hat: wide cream felt brim with upturned side curves, enclosed base crown + cattleman crease, leather band & gold buckle.
      this.hatQ(C, 0, 0.34, 0.02, 1.80, 0.11, 2.02, C_CREAM_FELT);
      for (let s = -1; s <= 1; s += 2) {
        this.hatQ(C, s * 0.80, 0.44, 0.02, 0.42, 0.10, 1.72, C_CREAM_D, MAT_SMOOTH, 0, s * 0.34);
      }
      // Sleek tapered cowboy crown enclosing R6 head dome + subtle center crease and front pinches (top <= 1.15)
      this.hatQ(C, 0, 0.62, -0.02, 1.26, 0.48, 1.34, C_CREAM_FELT);
      this.hatQ(C, 0, 0.88, -0.02, 1.12, 0.28, 1.24, C_CREAM_FELT);
      this.hatQ(E, 0, 0.98, -0.02, 1.10, 0.34, 1.22, C_CREAM_FELT);
      this.hatQ(E, 0, 1.11, -0.02, 0.24, 0.08, 0.96, C_CREAM_D);
      this.hatQ(E, -0.28, 0.94, 0.44, 0.14, 0.22, 0.12, C_CREAM_D);
      this.hatQ(E, 0.28, 0.94, 0.44, 0.14, 0.22, 0.12, C_CREAM_D);
      // Dark leather band + front gold buckle + rear rivet
      this.hatQ(C, 0, 0.46, -0.02, 1.32, 0.15, 1.38, C_LEATHER_D);
      this.hatP(0, 0.46, 0.67, 0.24, 0.16, 0.06, C_GOLD);
      this.hatQ(T, 0, 0.46, 0.69, 0.20, 0.65, 0.20, C_GOLD_L, MAT_SMOOTH, HP);
      this.hatQ(E, 0, 0.46, -0.71, 0.10, 0.10, 0.08, C_GOLD_L);
    } else if (hatId === 20) {
      // Orbital Astro Helmet: sleek ceramic-white EVA helmet with recessed panoramic dark-sapphire visor,
      // sculpted brow & chin breather guard, titanium neck collar + lock ring, rear life-support pack & cyan antenna.
      this.hatQ(E, 0, 0.12, -0.04, 1.54, 1.36, 1.54, C_CERAMIC);
      this.hatQ(E, 0, 0.26, -0.14, 0.30, 1.10, 1.28, C_CERAMIC_D);
      this.hatP(0, 0.10, -0.76, 0.72, 0.74, 0.24, C_CERAMIC_D);
      this.hatP(0, 0.22, -0.89, 0.52, 0.08, 0.04, C_STEEL);
      this.hatP(0, 0.08, -0.89, 0.52, 0.08, 0.04, C_STEEL);
      this.hatP(0, -0.06, -0.89, 0.52, 0.08, 0.04, C_STEEL);
      this.hatQ(E, 0.22, 0.36, -0.89, 0.10, 0.10, 0.06, C_PLASMA_CYAN, MAT_NEON);
      // Neck collar + external lock torus (no torso penetration)
      this.hatQ(C, 0, -0.50, 0, 1.38, 0.16, 1.38, C_STEEL);
      this.hatQ(T, 0, -0.46, 0, 1.46, 0.55, 1.46, C_GUNMETAL);
      // Recessed wraparound panoramic dark-sapphire visor framed by sculpted brow & chin guard
      this.hatQ(C, 0, 0.10, 0.06, 1.48, 0.54, 1.44, C_VISOR_SAPPHIRE);
      this.hatQ(C, 0, 0.10, 0.08, 1.42, 0.46, 1.44, C_OBSIDIAN);
      this.hatP(0, 0.10, 0.79, 0.96, 0.44, 0.06, C_VISOR_SAPPHIRE);
      // Subtle gold-amber reflective visor glint stripe + slim cyan HUD line
      this.hatP(-0.22, 0.22, 0.825, 0.36, 0.055, 0.025, C_PLASMA_CYAN, MAT_NEON);
      // Sculpted ceramic brow overhang + chin/jaw guard with steel breather vent
      this.hatP(0, 0.42, 0.54, 1.14, 0.18, 0.56, C_CERAMIC, MAT_SMOOTH, 0.16);
      this.hatP(0, 0.34, 0.79, 1.06, 0.06, 0.08, C_GUNMETAL);
      this.hatP(0, -0.24, 0.54, 1.10, 0.24, 0.54, C_CERAMIC, MAT_SMOOTH, -0.10);
      this.hatP(0, -0.26, 0.80, 0.48, 0.14, 0.08, C_GUNMETAL);
      this.hatP(0, -0.26, 0.845, 0.36, 0.04, 0.03, C_STEEL);
      // Side temple cheeks + comms pods + left vertical steel antenna (top 1.095 <= 1.12)
      for (let s = -1; s <= 1; s += 2) {
        this.hatP(s * 0.62, 0.10, 0.56, 0.16, 0.56, 0.36, C_CERAMIC_D, MAT_SMOOTH, 0, 0, s * -0.24);
        this.hatQ(C, s * 0.78, 0.08, -0.02, 0.30, 0.14, 0.30, C_GUNMETAL, MAT_SMOOTH, 0, HP);
        this.hatQ(C, s * 0.84, 0.08, -0.02, 0.16, 0.06, 0.16, C_STEEL, MAT_SMOOTH, 0, HP);
      }
      this.hatQ(C, -0.82, 0.54, -0.10, 0.07, 0.94, 0.07, C_STEEL);
      this.hatQ(E, -0.82, 1.03, -0.10, 0.13, 0.13, 0.13, C_PLASMA_CYAN, MAT_NEON);
    } else if (hatId === 21) {
      // Holo-Scouter Headset: 6-segment top arch, 4-segment rear band, right comms cup + antenna + articulated cyan holo lens,
      // left compact ear cup + 2-segment outer boom mic.
      let ox = -0.70, oy = 0.34;
      for (let i = 1; i <= 6; i++) {
        const th = -HP + (i / 6) * Math.PI;
        const x = Math.sin(th) * 0.70, y = 0.34 + 0.32 * Math.cos(th);
        this.hatSeg(C, ox, oy, 0, x, y, 0, 0.09, C_GUNMETAL, MAT_SMOOTH, 0.20);
        if (i < 6) this.hatQ(E, x, y, 0, 0.09, 0.09, 0.20, C_OBSIDIAN_L);
        ox = x; oy = y;
      }
      this.hatSeg(C, -0.70, 0.34, 0, -0.64, 0.18, 0.0, 0.07, C_STEEL);
      this.hatSeg(C, 0.70, 0.34, 0, 0.66, 0.22, 0.04, 0.07, C_STEEL);
      // Curved 4-segment rear band connecting left & right ear cups (zero gap)
      this.hatSeg(C, -0.64, 0.10, 0.0, -0.46, 0.10, -0.46, 0.11, C_GUNMETAL);
      this.hatQ(E, -0.46, 0.10, -0.46, 0.11, 0.11, 0.11, C_OBSIDIAN_L);
      this.hatSeg(C, -0.46, 0.10, -0.46, 0, 0.10, -0.63, 0.11, C_GUNMETAL);
      this.hatQ(E, 0, 0.10, -0.63, 0.11, 0.11, 0.11, C_OBSIDIAN_L);
      this.hatSeg(C, 0, 0.10, -0.63, 0.46, 0.10, -0.46, 0.11, C_GUNMETAL);
      this.hatQ(E, 0.46, 0.10, -0.46, 0.11, 0.11, 0.11, C_OBSIDIAN_L);
      this.hatSeg(C, 0.46, 0.10, -0.46, 0.66, 0.10, 0.04, 0.11, C_GUNMETAL);
      // Right ear cup + neon cyan ring + angled steel antenna + neon tip (top 1.035 <= 1.04)
      this.hatQ(C, 0.66, 0.10, 0.04, 0.42, 0.18, 0.42, C_OBSIDIAN, MAT_SMOOTH, 0, HP);
      this.hatQ(T, 0.72, 0.10, 0.04, 0.28, 0.55, 0.28, C_PLASMA_CYAN, MAT_NEON, 0, HP);
      this.hatSeg(C, 0.72, 0.26, -0.04, 0.78, 0.96, -0.12, 0.07, C_STEEL);
      this.hatQ(E, 0.78, 0.98, -0.12, 0.11, 0.11, 0.11, C_PLASMA_CYAN, MAT_NEON);
      // Articulated 2-segment arm strictly outside r = 0.59 holding cyan holo lens + slim frames
      this.hatSeg(C, 0.66, 0.10, 0.18, 0.58, 0.10, 0.58, 0.06, C_GUNMETAL);
      this.hatQ(E, 0.58, 0.10, 0.58, 0.08, 0.08, 0.08, C_STEEL);
      this.hatSeg(C, 0.58, 0.10, 0.58, 0.38, 0.10, 0.66, 0.06, C_GUNMETAL);
      this.hatP(0.18, 0.10, 0.66, 0.42, 0.24, 0.06, C_PLASMA_CYAN, MAT_NEON);
      this.hatP(0.18, 0.23, 0.66, 0.44, 0.035, 0.075, C_OBSIDIAN_L);
      this.hatP(0.18, -0.03, 0.66, 0.44, 0.035, 0.075, C_OBSIDIAN_L);
      // Left compact ear cup + outer boom mic + capsule
      this.hatQ(C, -0.64, 0.10, 0.0, 0.34, 0.14, 0.34, C_GUNMETAL, MAT_SMOOTH, 0, HP);
      this.hatSeg(C, -0.64, 0.06, 0.12, -0.64, 0.02, 0.24, 0.05, C_OBSIDIAN_L);
      this.hatSeg(C, -0.64, 0.02, 0.24, -0.54, -0.12, 0.54, 0.05, C_OBSIDIAN_L);
      this.hatQ(E, -0.54, -0.12, 0.54, 0.065, 0.065, 0.065, C_STEEL);
      this.hatSeg(C, -0.54, -0.12, 0.54, -0.24, -0.16, 0.64, 0.05, C_OBSIDIAN_L);
      this.hatQ(E, -0.24, -0.16, 0.64, 0.12, 0.10, 0.12, C_OBSIDIAN);
    } else if (hatId === 22) {
      // Plasma Halo: titanium emitter band with 4 magnetic nodes, floating cyan + violet neon tori,
      // and 2 orbiting steel/cyan emitter spheres (peak <= 1.09 <= 1.16).
      this.hatQ(C, 0, 0.46, 0, 1.24, 0.11, 1.24, C_GUNMETAL);
      for (let i = 0; i < 4; i++) {
        const a = i * HP;
        const sa = Math.sin(a), ca = Math.cos(a);
        this.hatQ(E, sa * 0.62, 0.46, ca * 0.62, 0.14, 0.14, 0.14, C_STEEL);
        this.hatQ(E, sa * 0.67, 0.46, ca * 0.67, 0.07, 0.07, 0.07, C_PLASMA_CYAN, MAT_NEON);
      }
      const bob = 0.04 * Math.sin(simTime * 3.0);
      const hy = 0.96 + bob;
      this.hatQ(T, 0, hy, 0, 1.38, 0.55, 1.38, C_PLASMA_CYAN, MAT_NEON);
      this.hatQ(T, 0, hy, 0, 1.14, 0.35, 1.14, C_VIOLET, MAT_NEON);
      for (let i = 0; i < 2; i++) {
        const a = simTime * 2.2 + i * Math.PI;
        const ox = Math.cos(a) * 0.69, oz = Math.sin(a) * 0.69;
        this.hatQ(E, ox, hy, oz, 0.18, 0.18, 0.18, C_STEEL);
        this.hatQ(E, ox, hy, oz, 0.11, 0.11, 0.20, C_PLASMA_CYAN, MAT_NEON, 0, 0, -a);
      }
    } else if (hatId === 23) {
      // Paladin Plume Helm: polished steel greathelm (y >= -0.58), deeply anchored T-visor (zero lateral air gap & zero z-fighting),
      // gold brow/collar/crest mount, and 4 descending crimson plume ellipsoids (top <= 1.36 <= 1.38).
      this.hatQ(C, 0, 0.04, 0, 1.36, 1.24, 1.38, C_STEEL);
      this.hatQ(E, 0, 0.62, 0, 1.34, 0.52, 1.36, C_STEEL_L);
      this.hatQ(C, 0, -0.51, 0, 1.42, 0.14, 1.44, C_GOLD);
      this.hatP(0, 0.06, 0.59, 0.86, 0.78, 0.28, C_STEEL_L);
      this.hatP(0, 0.44, 0.61, 0.94, 0.10, 0.30, C_GOLD);
      this.hatP(0, 0.16, 0.74, 0.72, 0.14, 0.06, C_OBSIDIAN);
      this.hatP(0, -0.115, 0.74, 0.14, 0.41, 0.06, C_OBSIDIAN);
      for (let s = -1; s <= 1; s += 2) {
        this.hatP(s * 0.24, -0.06, 0.735, 0.14, 0.045, 0.03, C_OBSIDIAN);
        this.hatP(s * 0.24, -0.20, 0.735, 0.14, 0.045, 0.03, C_OBSIDIAN);
      }
      this.hatP(0, 0.92, -0.02, 0.18, 0.18, 0.72, C_GOLD);
      this.hatQ(E, 0, 1.14, 0.14, 0.24, 0.28, 0.46, C_SHOGUN_BRIGHT);
      this.hatQ(E, 0, 1.20, -0.14, 0.24, 0.30, 0.50, C_SHOGUN_RED);
      this.hatQ(E, 0, 1.04, -0.44, 0.22, 0.34, 0.44, C_SHOGUN_BRIGHT);
      this.hatQ(E, 0, 0.78, -0.66, 0.20, 0.38, 0.32, C_SHOGUN_RED);
    } else if (hatId === 24) {
      // Elven Leaf Circlet: 360-deg gold band + rear filigree, front V-tiara + apex joint sphere + neon sapphire gem,
      // and 2 pairs of swept emerald leaves strictly outside r = 0.59 (top <= 0.84 <= 0.86).
      this.hatQ(T, 0, 0.38, 0, 1.34, 0.75, 1.34, C_GOLD);
      this.hatQ(E, 0, 0.38, -0.66, 0.24, 0.14, 0.10, C_GOLD_L);
      for (let s = -1; s <= 1; s += 2) {
        this.hatSeg(C, s * 0.34, 0.42, 0.56, 0, 0.74, 0.64, 0.10, C_GOLD_L);
      }
      this.hatQ(E, 0, 0.74, 0.64, 0.10, 0.10, 0.10, C_GOLD_L);
      this.hatQ(E, 0, 0.56, 0.66, 0.24, 0.30, 0.12, C_GOLD);
      this.hatQ(E, 0, 0.56, 0.71, 0.14, 0.20, 0.08, C_SAPPHIRE, MAT_NEON);
      for (let s = -1; s <= 1; s += 2) {
        this.hatQ(E, s * 0.68, 0.60, 0.08, 0.12, 0.46, 0.22, C_EMERALD, MAT_SMOOTH, -0.30, -s * 0.35);
        this.hatQ(E, s * 0.68, 0.52, -0.22, 0.11, 0.40, 0.20, C_EMERALD_D, MAT_SMOOTH, -0.55, -s * 0.42);
      }
    } else if (hatId === 25) {
      // Jester's Twin Bells: gold band + recessed inner cylinder enclosed by split violet/crimson domes,
      // 2 gently swaying curved tails (peak <= 1.26 <= 1.28) tipped with golden bells & dark grooves.
      this.hatQ(C, 0, 0.34, 0, 1.34, 0.16, 1.36, C_GOLD);
      this.hatQ(C, 0, 0.48, 0, 1.18, 0.26, 1.20, C_OBSIDIAN_L);
      this.hatQ(E, -0.18, 0.52, 0, 1.04, 0.68, 1.32, C_VIOLET);
      this.hatQ(E, 0.18, 0.52, 0, 1.04, 0.68, 1.32, C_SHOGUN_RED);
      for (let s = -1; s <= 1; s += 2) {
        const col = s < 0 ? C_VIOLET_L : C_SHOGUN_BRIGHT;
        const sway = 0.04 * Math.sin(simTime * 4.0 + s);
        this.hatSeg(F, s * 0.26, 0.76, 0, s * 0.60, 1.18, 0.04, 0.24, col);
        this.hatQ(E, s * 0.60, 1.18, 0.04, 0.16, 0.16, 0.16, col);
        this.hatSeg(F, s * 0.60, 1.18, 0.04, s * 0.94, 1.06 + sway * 0.5, 0.08, 0.16, col);
        this.hatQ(E, s * 0.94, 1.06 + sway * 0.5, 0.08, 0.12, 0.12, 0.12, col);
        this.hatSeg(F, s * 0.94, 1.06 + sway * 0.5, 0.08, s * 1.04, 0.88 + sway, 0.10, 0.12, col);
        this.hatQ(E, s * 1.06, 0.84 + sway, 0.10, 0.22, 0.22, 0.22, C_GOLD_L);
        this.hatQ(T, s * 1.06, 0.84 + sway, 0.10, 0.22, 0.40, 0.22, C_OBSIDIAN_L);
      }
    } else if (hatId === 26) {
      // Platinum Roadblocks Chain: neck torus + rear chain beads (outside tapered chin r = 0.521),
      // V-chain routed over z = 0.57 before descending below torso top y = -0.58,
      // and non-coplanar "R" medallion oriented for the viewer (-x = viewer's left).
      this.hatQ(T, 0, -0.52, 0, 1.24, 0.65, 1.18, C_PLATINUM);
      this.hatQ(E, 0, -0.52, -0.56, 0.12, 0.11, 0.12, C_PLATINUM_L);
      for (let s = -1; s <= 1; s += 2) {
        this.hatQ(E, s * 0.24, -0.52, -0.56, 0.115, 0.105, 0.115, C_PLATINUM_L);
        this.hatQ(E, s * 0.44, -0.52, -0.45, 0.115, 0.105, 0.115, C_PLATINUM_L);
        // V-chain descending over z = 0.57 (clean clearance in front of torso z = 0.50)
        this.hatSeg(C, s * 0.44, -0.52, 0.46, s * 0.42, -0.55, 0.57, 0.11, C_PLATINUM);
        this.hatQ(E, s * 0.42, -0.55, 0.57, 0.125, 0.125, 0.125, C_PLATINUM_L);
        this.hatSeg(C, s * 0.42, -0.55, 0.57, s * 0.34, -0.80, 0.57, 0.11, C_PLATINUM);
        this.hatQ(E, s * 0.34, -0.80, 0.57, 0.125, 0.125, 0.125, C_PLATINUM_L);
        this.hatSeg(C, s * 0.34, -0.80, 0.57, s * 0.20, -1.08, 0.57, 0.11, C_PLATINUM);
        this.hatQ(E, s * 0.20, -1.08, 0.57, 0.125, 0.125, 0.125, C_PLATINUM_L);
        this.hatSeg(C, s * 0.20, -1.08, 0.57, s * 0.08, -1.32, 0.57, 0.11, C_PLATINUM);
        this.hatQ(E, s * 0.08, -1.32, 0.57, 0.12, 0.12, 0.12, C_PLATINUM_L);
      }
      // Bail & non-coplanar medallion stack
      this.hatQ(T, 0, -1.33, 0.57, 0.16, 0.55, 0.16, C_PLATINUM_L, MAT_SMOOTH, HP);
      this.hatP(0, -1.62, 0.55, 0.62, 0.62, 0.06, C_PLATINUM_D);
      this.hatP(0, -1.62, 0.565, 0.56, 0.56, 0.07, C_PLATINUM_L);
      this.hatP(0, -1.62, 0.595, 0.44, 0.44, 0.05, C_SHOGUN_RED);
      // Raised platinum "R" oriented for viewer (-x = viewer's left, +x = viewer's right)
      this.hatP(-0.10, -1.62, 0.63, 0.07, 0.34, 0.036, C_PLATINUM_L);
      this.hatP(-0.01, -1.48, 0.63, 0.20, 0.065, 0.034, C_PLATINUM_L);
      this.hatP(-0.01, -1.62, 0.63, 0.20, 0.065, 0.034, C_PLATINUM_L);
      this.hatP(0.09, -1.55, 0.63, 0.065, 0.19, 0.035, C_PLATINUM_L);
      this.hatSeg(C, 0.00, -1.63, 0.63, 0.11, -1.78, 0.63, 0.068, C_PLATINUM_L, MAT_SMOOTH, 0.036);
    } else if (hatId === 27) {
      // Impaled Chest Sword: strictly collinear tilted axis piercing the torso front-to-back,
      // flush impact rings parallel to torso, protruding gold hilt & leather grip in front, steel blade & tip out back.
      const rx = -0.14;
      const ry = 0.08;
      const ux = Math.sin(ry) * Math.cos(rx);
      const uy = -Math.sin(rx);
      const uz = Math.cos(ry) * Math.cos(rx);
      const sideX = Math.cos(ry);
      const sideZ = -Math.sin(ry);
      const sHit = 0.50 / uz;
      const fHitX = 0.06 + sHit * ux, fHitY = -1.42 + sHit * uy;
      const bHitX = 0.06 - sHit * ux, bHitY = -1.42 - sHit * uy;
      // Flush impact wound rings parallel to torso planes (z = ±0.50)
      this.hatQ(C, fHitX, fHitY, 0.515, 0.30, 0.03, 0.30, C_SHOGUN_RED, MAT_SMOOTH, HP);
      this.hatQ(C, fHitX, fHitY, 0.522, 0.18, 0.025, 0.18, C_OBSIDIAN_L, MAT_SMOOTH, HP);
      this.hatQ(C, bHitX, bHitY, -0.515, 0.28, 0.03, 0.28, C_SHOGUN_RED, MAT_SMOOTH, HP);
      this.hatQ(C, bHitX, bHitY, -0.522, 0.17, 0.025, 0.17, C_OBSIDIAN_L, MAT_SMOOTH, HP);
      // Front blade stub + gold crossguard + leather grip + 3 dark grip rings + gold pommel
      this.hatSeg(C, 0.06 + 0.50 * ux, -1.42 + 0.50 * uy, 0.50 * uz, 0.06 + 0.84 * ux, -1.42 + 0.84 * uy, 0.84 * uz, 0.18, C_STEEL_L, MAT_SMOOTH, 0.07);
      const cgX = 0.06 + 0.86 * ux, cgY = -1.42 + 0.86 * uy, cgZ = 0.86 * uz;
      this.hatP(cgX, cgY, cgZ, 0.92, 0.13, 0.11, C_GOLD, MAT_SMOOTH, rx, 0, ry);
      for (let s = -1; s <= 1; s += 2) {
        this.hatQ(E, cgX + s * 0.46 * sideX, cgY, cgZ + s * 0.46 * sideZ, 0.17, 0.17, 0.17, C_GOLD_L);
      }
      this.hatQ(E, cgX, cgY, cgZ, 0.14, 0.16, 0.15, C_SHOGUN_BRIGHT);
      this.hatSeg(C, 0.06 + 0.90 * ux, -1.42 + 0.90 * uy, 0.90 * uz, 0.06 + 1.38 * ux, -1.42 + 1.38 * uy, 1.38 * uz, 0.11, C_LEATHER_D);
      for (let ri = 0; ri < 3; ri++) {
        const rs = 1.02 + ri * 0.12;
        this.hatQ(T, 0.06 + rs * ux, -1.42 + rs * uy, rs * uz, 0.13, 0.45, 0.13, C_OBSIDIAN_L, MAT_SMOOTH, HP + rx, 0, ry);
      }
      const pomX = 0.06 + 1.44 * ux, pomY = -1.42 + 1.44 * uy, pomZ = 1.44 * uz;
      this.hatQ(E, pomX, pomY, pomZ, 0.22, 0.22, 0.22, C_GOLD_L);
      this.hatQ(T, pomX, pomY, pomZ, 0.22, 0.40, 0.22, C_GOLD, MAT_SMOOTH, HP + rx, 0, ry);
      // Back protruding steel blade + tapered platinum cone tip
      this.hatSeg(C, 0.06 - 0.50 * ux, -1.42 - 0.50 * uy, -0.50 * uz, 0.06 - 1.12 * ux, -1.42 - 1.12 * uy, -1.12 * uz, 0.18, C_STEEL_L, MAT_SMOOTH, 0.07);
      this.hatSeg(K, 0.06 - 1.12 * ux, -1.42 - 1.12 * uy, -1.12 * uz, 0.06 - 1.42 * ux, -1.42 - 1.42 * uy, -1.42 * uz, 0.18, C_PLATINUM_L, MAT_SMOOTH, 0.07);
    } else if (hatId === 28) {
      // G. Glasses: matte-black angular shades at z = 0.63, silver bridge & "G" temple accents,
      // and continuous 360-deg wraparound temple arms strictly outside head r = 0.59 (top <= 0.24 <= 0.26).
      this.hatP(0, 0.21, 0.63, 0.88, 0.06, 0.06, C_OBSIDIAN_L);
      this.hatP(0, 0.12, 0.64, 0.12, 0.045, 0.05, C_SILVER);
      for (let s = -1; s <= 1; s += 2) {
        // Non-coplanar outer frame + dark angular lens + subtle upper-corner glare
        this.hatP(s * 0.25, 0.10, 0.62, 0.42, 0.29, 0.05, C_OBSIDIAN_L);
        this.hatP(s * 0.25, 0.10, 0.63, 0.36, 0.23, 0.06, C_OBSIDIAN);
        this.hatP(s * 0.25 + 0.10, 0.16, 0.664, 0.09, 0.03, 0.012, C_STEEL_L);
        // Continuous 360-deg temple arm strictly outside r = 0.59
        this.hatSeg(C, s * 0.44, 0.15, 0.63, s * 0.64, 0.14, 0.46, 0.08, C_OBSIDIAN_L);
        this.hatQ(E, s * 0.64, 0.14, 0.46, 0.09, 0.09, 0.09, C_OBSIDIAN_L);
        this.hatSeg(C, s * 0.64, 0.14, 0.46, s * 0.64, 0.12, -0.34, 0.08, C_OBSIDIAN_L);
        this.hatQ(E, s * 0.64, 0.12, -0.34, 0.08, 0.08, 0.08, C_OBSIDIAN_L);
        this.hatSeg(C, s * 0.64, 0.12, -0.34, s * 0.60, -0.06, -0.44, 0.075, C_OBSIDIAN);
        this.hatQ(E, s * 0.60, -0.06, -0.44, 0.075, 0.075, 0.075, C_OBSIDIAN);
        // Silver "G" accent emblem on outer temple near hinge
        this.hatP(s * 0.675, 0.135, 0.28, 0.025, 0.075, 0.11, C_SILVER);
        this.hatP(s * 0.682, 0.135, 0.28, 0.018, 0.032, 0.055, C_OBSIDIAN_L);
        this.hatP(s * 0.686, 0.130, 0.255, 0.016, 0.020, 0.045, C_SILVER);
      }
    } else if (hatId === 29) {
      // Realistic Sculpted Ears: anatomically layered 3D ears dynamically tinted from headRGB (with hit-flash).
      const skinBase: RGB = headRGB;
      const skinShade = this.earShadeScratch;
      skinShade[0] = headRGB[0] * 0.72; skinShade[1] = headRGB[1] * 0.70; skinShade[2] = headRGB[2] * 0.70;
      const skinDeep = this.earDeepScratch;
      skinDeep[0] = headRGB[0] * 0.52; skinDeep[1] = headRGB[1] * 0.50; skinDeep[2] = headRGB[2] * 0.50;
      const skinHi = this.earHiScratch;
      skinHi[0] = Math.min(1, headRGB[0] * 1.06);
      skinHi[1] = Math.min(1, headRGB[1] * 1.06);
      skinHi[2] = Math.min(1, headRGB[2] * 1.06);
      for (let s = -1; s <= 1; s += 2) {
        // Base ear shell
        this.hatQ(E, s * 0.61, 0.04, -0.02, 0.16, 0.40, 0.26, skinBase, MAT_SMOOTH, 0, s * -0.10, s * -0.22);
        // 4 curved helix rim segments + joint spheres in skinHi
        this.hatQ(E, s * 0.60, 0.14, 0.08, 0.065, 0.065, 0.065, skinHi);
        this.hatSeg(C, s * 0.60, 0.14, 0.08, s * 0.64, 0.23, 0.01, 0.065, skinHi);
        this.hatQ(E, s * 0.64, 0.23, 0.01, 0.068, 0.068, 0.068, skinHi);
        this.hatSeg(C, s * 0.64, 0.23, 0.01, s * 0.67, 0.19, -0.09, 0.065, skinHi);
        this.hatQ(E, s * 0.67, 0.19, -0.09, 0.068, 0.068, 0.068, skinHi);
        this.hatSeg(C, s * 0.67, 0.19, -0.09, s * 0.67, 0.05, -0.13, 0.065, skinHi);
        this.hatQ(E, s * 0.67, 0.05, -0.13, 0.068, 0.068, 0.068, skinHi);
        this.hatSeg(C, s * 0.67, 0.05, -0.13, s * 0.63, -0.11, -0.07, 0.065, skinHi);
        this.hatQ(E, s * 0.63, -0.11, -0.07, 0.065, 0.065, 0.065, skinHi);
        // Shaded concha bowl + clearly visible auditory canal
        this.hatQ(E, s * 0.64, 0.04, 0.01, 0.10, 0.24, 0.16, skinShade);
        this.hatQ(E, s * 0.675, 0.00, 0.03, 0.045, 0.11, 0.09, skinDeep);
        // Antihelix ridge, tragus bump, and smoothly blended earlobe
        this.hatQ(E, s * 0.66, 0.07, -0.05, 0.08, 0.18, 0.09, skinBase);
        this.hatQ(E, s * 0.61, 0.00, 0.08, 0.08, 0.09, 0.07, skinHi);
        this.hatQ(E, s * 0.605, -0.13, -0.01, 0.11, 0.14, 0.14, skinBase);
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
    srcRes: number,
    px: number, torsoY: number, pz: number,
    yaw: number, cy: number, siny: number,
    sxz: number, sy: number,
    qx = 0, qy = 0, qz = 0, qw = 1, useQuat = false
  ): void {
    // LOD: far 32×32 shirts sample every other cell (same instance cost as 16×16)
    let step = 1;
    if (srcRes > 16 && this.shirtCamX === this.shirtCamX) {
      const dx = px - this.shirtCamX, dy = torsoY - this.shirtCamY, dz = pz - this.shirtCamZ;
      if (dx * dx + dy * dy + dz * dz > SHIRT_LOD_DIST_SQ) step = 2;
    }
    const res = srcRes / step;
    const rowStride = srcRes * step;
    // covers the whole 2×2 torso front
    const decalW = 2.0;
    const decalH = 2.0;
    const cellW = decalW / res;
    const cellH = decalH / res;
    const half = res * 0.5;
    const frontZ = 0.525;
    const fzSin = frontZ * siny;
    const fzCos = frontZ * cy;

    for (let row = 0; row < res; row++) {
      let col = 0;
      const localY = ((half - 0.5 - row) * cellH) * sy;
      const ly = torsoY + localY;
      while (col < res) {
        const val = pixels[baseOff + row * rowStride + col * step];
        if (val === 0) { col++; continue; }
        let runEnd = col + 1;
        while (runEnd < res && pixels[baseOff + row * rowStride + runEnd * step] === val) runEnd++;
        const runLen = runEnd - col;
        const centerCol = (col + runEnd) * 0.5 - half;
        const lx = centerCol * cellW;
        const rgb = getBrickRGB(val - 1);
        const tw = (runLen * cellW + 0.004) * sxz;
        const th = (cellH + 0.004) * sy;
        const td = 0.03 * sxz;
        if (useQuat) {
          const vx = lx * sxz, vy = localY, vz = frontZ * sxz;
          const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
          this.pushBrickQuat(
            px + vx + qw * tx + (qy * tz - qz * ty),
            torsoY + vy + qw * ty + (qz * tx - qx * tz),
            pz + vz + qw * tz + (qx * ty - qy * tx),
            qx, qy, qz, qw,
            tw, th, td,
            rgb[0], rgb[1], rgb[2], 1.0,
            MAT_SMOOTH, true
          );
        } else {
          this.pushBrick(
            true,
            px + (lx * cy + fzSin) * sxz, ly, pz + (-lx * siny + fzCos) * sxz,
            0, yaw, 0,
            tw, th, td,
            rgb[0], rgb[1], rgb[2], 1.0,
            MAT_SMOOTH
          );
        }
        col = runEnd;
      }
    }
  }

  private shirtCamX = NaN;
  private shirtCamY = 0;
  private shirtCamZ = 0;

  private sortBatchBackToFront(buf: Float32Array, count: number, camX: number, camY: number, camZ: number, startIdx = 0): void {
    if (count <= 1) return;
    const baseFloat = startIdx * INSTANCE_FLOATS;
    const dist = this.sortDistSq;
    const order = this.sortOrder;
    for (let i = 0; i < count; i++) {
      const o = baseFloat + i * INSTANCE_FLOATS;
      const dx = buf[o + 12] - camX;
      const dy = buf[o + 13] - camY;
      const dz = buf[o + 14] - camZ;
      dist[i] = dx * dx + dy * dy + dz * dz;
      order[i] = i;
    }

    // Iterative insertion / quicksort hybrid on index array (descending = farthest first).
    // Always pushes larger partition first -> max stack depth <= 2 * ceil(log2(count)) <= 28.
    const stack = this.sortStack;
    let sp = 0;
    let lo = 0;
    let hi = count - 1;
    while (true) {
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
        if (sp === 0) break;
        hi = stack[--sp];
        lo = stack[--sp];
        continue;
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
      const leftSize = j - lo;
      const rightSize = hi - i;
      if (leftSize > rightSize) {
        if (lo < j) {
          stack[sp++] = lo;
          stack[sp++] = j;
        }
        if (i < hi) {
          lo = i;
        } else if (sp > 0) {
          hi = stack[--sp];
          lo = stack[--sp];
        } else {
          break;
        }
      } else {
        if (i < hi) {
          stack[sp++] = i;
          stack[sp++] = hi;
        }
        if (lo < j) {
          hi = j;
        } else if (sp > 0) {
          hi = stack[--sp];
          lo = stack[--sp];
        } else {
          break;
        }
      }
    }

    const scratch = this.sortScratch;
    for (let i = 0; i < count; i++) {
      const srcOff = baseFloat + order[i] * INSTANCE_FLOATS;
      const dstOff = i * INSTANCE_FLOATS;
      for (let k = 0; k < INSTANCE_FLOATS; k++) {
        scratch[dstOff + k] = buf[srcOff + k];
      }
    }
    const totalFloats = count * INSTANCE_FLOATS;
    for (let i = 0; i < totalFloats; i++) {
      buf[baseFloat + i] = scratch[i];
    }
  }

  private rebuildStaticCache(world: WorldState): void {
    const n = world.brickCount;
    const bActive = world.bActive;
    const bFlags = world.bFlags;
    const bPosX = world.bPosX;
    const bPosY = world.bPosY;
    const bPosZ = world.bPosZ;
    const bHalfX = world.bHalfX;
    const bHalfY = world.bHalfY;
    const bHalfZ = world.bHalfZ;
    const bRotY = world.bRotY;
    const bQuat = world.bQuat;
    const bAlpha = world.bAlpha;
    const bColR = world.bColR;
    const bColG = world.bColG;
    const bColB = world.bColB;
    const bMat = world.bMat;
    const bShape = world.bShape;

    this.dynamicBrickCount = 0;
    const chunkMap = new Map<number, number>();
    const chunks: StaticChunk[] = [];
    const totalCounts = this.cacheTotalCounts;
    totalCounts.fill(0);
    let totalNeon = 0;

    // Temporary flat arrays for Pass 1 -> Pass 2 (allocated only on static cache rebuild)
    let staticCount = 0;
    const staticIdxArr = new Int32Array(n);
    const staticChunkArr = new Int32Array(n);
    const staticKindArr = new Uint8Array(n);

    for (let i = 0; i < n; i++) {
      if ((bFlags[i] & STATIC_EXCL_FLAGS) !== 0) {
        if (this.dynamicBrickCount >= this.dynamicBrickIds.length) {
          const next = new Int32Array(Math.max(64, this.dynamicBrickIds.length * 2));
          next.set(this.dynamicBrickIds);
          this.dynamicBrickIds = next;
        }
        this.dynamicBrickIds[this.dynamicBrickCount++] = i;
        continue;
      }
      if (!bActive[i]) continue;

      const cxKey = Math.floor(bPosX[i] * CHUNK_INV);
      const czKey = Math.floor(bPosZ[i] * CHUNK_INV);
      const mapKey = (cxKey + 32768) * 65536 + (czKey + 32768);
      let chunkId = chunkMap.get(mapKey);
      let chunk: StaticChunk;
      if (chunkId === undefined) {
        chunkId = chunks.length;
        chunkMap.set(mapKey, chunkId);
        chunk = {
          cx: 0, cy: 0, cz: 0, hx: 0, hy: 0, hz: 0,
          ocx: 0, ocy: 0, ocz: 0, ohx: 0, ohy: 0, ohz: 0,
          totalCount: 0, opaqueCount: 0, transpCount: 0,
          counts: new Int32Array(SB_COUNT),
          views: new Array<Float32Array | null>(SB_COUNT).fill(null),
          bounds: new Array<Float32Array | null>(SB_COUNT).fill(null),
        };
        chunks.push(chunk);
      } else {
        chunk = chunks[chunkId];
      }

      const opaque = bAlpha[i] >= 0.99 && bMat[i] !== MAT_WATER;
      const shape = bShape[i];
      let kind: number;
      if (shape === SHAPE_SPHERE) kind = opaque ? SB_SO : SB_ST;
      else if (shape === SHAPE_CYLINDER) kind = opaque ? SB_CO : SB_CT;
      else if (shape === SHAPE_CORNER_WEDGE) kind = opaque ? SB_CWO : SB_CWT;
      else if (shape === SHAPE_WEDGE) kind = opaque ? SB_WO : SB_WT;
      else kind = opaque ? SB_BO : SB_BT;

      chunk.totalCount++;
      if (opaque) chunk.opaqueCount++;
      else chunk.transpCount++;
      chunk.counts[kind]++;
      totalCounts[kind]++;

      if (bMat[i] === MAT_NEON) {
        totalNeon++;
      }

      staticIdxArr[staticCount] = i;
      staticChunkArr[staticCount] = chunkId;
      staticKindArr[staticCount] = kind;
      staticCount++;
    }

    // Lazy-allocate contiguous backing buffers sized to actual static brick counts
    for (let k = 0; k < SB_COUNT; k++) {
      const cnt = totalCounts[k];
      const needFloats = cnt * INSTANCE_FLOATS;
      const needBounds = cnt * 6;
      if (cnt === 0) {
        this.cacheFullViews[k] = null;
        continue;
      }
      if (!this.cacheBufs[k] || this.cacheBufs[k]!.length < needFloats) {
        this.cacheBufs[k] = new Float32Array(needFloats);
      }
      this.cacheFullViews[k] = this.cacheBufs[k]!.subarray(0, needFloats);
      if (!this.cacheBoundsBufs[k] || this.cacheBoundsBufs[k]!.length < needBounds) {
        this.cacheBoundsBufs[k] = new Float32Array(needBounds);
      }
    }

    if (totalNeon > 0 && (!this.cacheNeonBuf || this.cacheNeonBuf.length < totalNeon * 8)) {
      this.cacheNeonBuf = new Float32Array(totalNeon * 8);
    }
    this.cacheNeonCount = totalNeon;

    // Assign pre-sliced per-chunk views once (zero .subarray() in hot frame loop)
    const numChunks = chunks.length;
    const cursors = new Int32Array(numChunks * SB_COUNT);
    const runningOff = new Int32Array(SB_COUNT);
    let neonCursor = 0;

    // Per-chunk min/max bounds accumulators
    const minX = new Float64Array(numChunks); const maxX = new Float64Array(numChunks);
    const minY = new Float64Array(numChunks); const maxY = new Float64Array(numChunks);
    const minZ = new Float64Array(numChunks); const maxZ = new Float64Array(numChunks);
    const ominX = new Float64Array(numChunks); const omaxX = new Float64Array(numChunks);
    const ominY = new Float64Array(numChunks); const omaxY = new Float64Array(numChunks);
    const ominZ = new Float64Array(numChunks); const omaxZ = new Float64Array(numChunks);

    for (let c = 0; c < numChunks; c++) {
      const ch = chunks[c];
      minX[c] = Infinity; minY[c] = Infinity; minZ[c] = Infinity;
      maxX[c] = -Infinity; maxY[c] = -Infinity; maxZ[c] = -Infinity;
      ominX[c] = Infinity; ominY[c] = Infinity; ominZ[c] = Infinity;
      omaxX[c] = -Infinity; omaxY[c] = -Infinity; omaxZ[c] = -Infinity;
      const baseCursor = c * SB_COUNT;
      for (let k = 0; k < SB_COUNT; k++) {
        const cnt = ch.counts[k];
        if (cnt > 0) {
          const start = runningOff[k];
          cursors[baseCursor + k] = start;
          ch.views[k] = this.cacheBufs[k]!.subarray(start * INSTANCE_FLOATS, (start + cnt) * INSTANCE_FLOATS);
          ch.bounds[k] = this.cacheBoundsBufs[k]!.subarray(start * 6, (start + cnt) * 6);
          runningOff[k] = start + cnt;
        }
      }

    }

    // Pass 2: Precompute exact 24-float records, conservative bounds (+0.25), and neon records
    for (let s = 0; s < staticCount; s++) {
      const i = staticIdxArr[s];
      const c = staticChunkArr[s];
      const kind = staticKindArr[s];
      const posIdx = cursors[c * SB_COUNT + kind]++;
      const buf = this.cacheBufs[kind]!;
      const bnd = this.cacheBoundsBufs[kind]!;

      const cx = bPosX[i], cy = bPosY[i], cz = bPosZ[i];
      const hx = bHalfX[i], hy = bHalfY[i], hz = bHalfZ[i];
      const rot = bRotY[i] & 3;
      const whx = (rot & 1) ? hz : hx;
      const whz = (rot & 1) ? hx : hz;
      const qo = i * 4;
      const qx = bQuat[qo], qy = bQuat[qo + 1], qz = bQuat[qo + 2];
      const qw = (qx === 0 && qy === 0 && qz === 0 && bQuat[qo + 3] === 0) ? 1 : bQuat[qo + 3];
      const hasQuat = Math.abs(qx) > 1e-4 || Math.abs(qy) > 1e-4 || Math.abs(qz) > 1e-4;

      let ex: number, ey: number, ez: number;
      if (hasQuat) {
        const rad = Math.hypot(hx, hy, hz) + 0.25;
        ex = rad; ey = rad; ez = rad;
      } else {
        ex = whx + 0.25; ey = hy + 0.25; ez = whz + 0.25;
      }

      const bo = posIdx * 6;
      bnd[bo] = cx; bnd[bo + 1] = cy; bnd[bo + 2] = cz;
      bnd[bo + 3] = ex; bnd[bo + 4] = ey; bnd[bo + 5] = ez;

      if (cx - ex < minX[c]) minX[c] = cx - ex;
      if (cx + ex > maxX[c]) maxX[c] = cx + ex;
      if (cy - ey < minY[c]) minY[c] = cy - ey;
      if (cy + ey > maxY[c]) maxY[c] = cy + ey;
      if (cz - ez < minZ[c]) minZ[c] = cz - ez;
      if (cz + ez > maxZ[c]) maxZ[c] = cz + ez;

      const a = bAlpha[i];
      const opaque = a >= 0.99 && bMat[i] !== MAT_WATER;
      if (opaque) {
        if (cx - ex < ominX[c]) ominX[c] = cx - ex;
        if (cx + ex > omaxX[c]) omaxX[c] = cx + ex;
        if (cy - ey < ominY[c]) ominY[c] = cy - ey;
        if (cy + ey > omaxY[c]) omaxY[c] = cy + ey;
        if (cz - ez < ominZ[c]) ominZ[c] = cz - ez;
        if (cz + ez > omaxZ[c]) omaxZ[c] = cz + ez;
      }

      const o = posIdx * INSTANCE_FLOATS;
      const sx = hx * 2, sy = hy * 2, sz = hz * 2;
      const r = bColR[i], g = bColG[i], b = bColB[i];
      const mat = bMat[i];
      const shape = bShape[i];

      if (shape === SHAPE_SPHERE) {
        if (hasQuat) {
          mat4FromPosQuatScale(buf, o, cx, cy, cz, qx, qy, qz, qw, sx, sy, sz);
        } else {
          writeRotYMat4(buf, o, cx, cy, cz, rot, sx, sy, sz);
        }
      } else if (hasQuat) {
        mat4FromPosQuatScale(buf, o, cx, cy, cz, qx, qy, qz, qw, sx, sy, sz);
      } else {
        writeRotYMat4(buf, o, cx, cy, cz, rot, sx, sy, sz);
      }

      buf[o + 16] = r; buf[o + 17] = g; buf[o + 18] = b; buf[o + 19] = a;
      buf[o + 20] = mat; buf[o + 21] = sx; buf[o + 22] = sy; buf[o + 23] = sz;

      if (mat === MAT_NEON) {
        const maxH = hx > hy ? (hx > hz ? hx : hz) : (hy > hz ? hy : hz);
        const radius = Math.min(36, Math.max(10, maxH * 3.5 + 10));
        const intensity = Math.min(1.4, 0.72 + maxH * 0.08);
        const no = (neonCursor++) * 8;
        const nb = this.cacheNeonBuf!;
        nb[no] = cx; nb[no + 1] = cy; nb[no + 2] = cz; nb[no + 3] = radius;
        nb[no + 4] = r; nb[no + 5] = g; nb[no + 6] = b; nb[no + 7] = intensity;
      }
    }

    for (let c = 0; c < numChunks; c++) {
      const ch = chunks[c];
      ch.cx = (minX[c] + maxX[c]) * 0.5;
      ch.cy = (minY[c] + maxY[c]) * 0.5;
      ch.cz = (minZ[c] + maxZ[c]) * 0.5;
      ch.hx = (maxX[c] - minX[c]) * 0.5;
      ch.hy = (maxY[c] - minY[c]) * 0.5;
      ch.hz = (maxZ[c] - minZ[c]) * 0.5;
      if (ch.opaqueCount > 0) {
        ch.ocx = (ominX[c] + omaxX[c]) * 0.5;
        ch.ocy = (ominY[c] + omaxY[c]) * 0.5;
        ch.ocz = (ominZ[c] + omaxZ[c]) * 0.5;
        ch.ohx = (omaxX[c] - ominX[c]) * 0.5;
        ch.ohy = (omaxY[c] - ominY[c]) * 0.5;
        ch.ohz = (omaxZ[c] - ominZ[c]) * 0.5;
      }
    }

    this.staticChunks = chunks;
    if (this.chunkCamState.length < numChunks) {
      let cap = Math.max(64, this.chunkCamState.length);
      while (cap < numChunks) cap *= 2;
      this.chunkCamState = new Uint8Array(cap);
      this.chunkShadowState = new Uint8Array(cap);
      this.chunkNearShadowState = new Uint8Array(cap);
      this.chunkTmpCamCls = new Uint8Array(cap);
      this.chunkTmpShCls = new Uint8Array(cap);
      this.chunkTmpNearShCls = new Uint8Array(cap);
    }
    this.chunkCamState.fill(0, 0, numChunks);
    this.chunkShadowState.fill(0, 0, numChunks);
    this.chunkNearShadowState.fill(0, 0, numChunks);
    this.cachedWorld = world;
    this.cachedStaticVersion = world.renderStaticVersion;
    this.cachedBrickCount = n;
    this.staticCachePopulated = false;
    this.cachedTranspBrickValid = false;
    this.cachedTranspWedgeValid = false;
    this.cachedTranspSphereValid = false;
    this.cachedTranspCylValid = false;
    this.cachedTranspCwValid = false;
    this.lastTranspBrickSortedPure = false;
    this.lastTranspWedgeSortedPure = false;
    this.lastTranspSphereSortedPure = false;
    this.lastTranspCylSortedPure = false;
    this.lastTranspCwSortedPure = false;
  }

  private emitSingleBrickLinear(
    world: WorldState,
    i: number,
    doCull: boolean,
    hasShadowFrustum: boolean,
    hasNearShadowFrustum: boolean,
    quakeX: number,
    quakeZ: number,
    lightRefX: number,
    lightRefY: number,
    lightRefZ: number
  ): void {
    const cx = world.bPosX[i] + quakeX;
    const cy = world.bPosY[i];
    const cz = world.bPosZ[i] + quakeZ;
    const hx = world.bHalfX[i];
    const hy = world.bHalfY[i];
    const hz = world.bHalfZ[i];
    const rot = world.bRotY[i] & 3;
    const whx = (rot & 1) ? hz : hx;
    const whz = (rot & 1) ? hx : hz;
    const flags = world.bFlags[i];
    const isDyn = (flags & BF_DYNAMIC) !== 0;
    const qo = i * 4;
    const qx = world.bQuat[qo];
    const qy = world.bQuat[qo + 1];
    const qz = world.bQuat[qo + 2];
    const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];
    const hasQuat = isDyn || Math.abs(qx) > 1e-4 || Math.abs(qy) > 1e-4 || Math.abs(qz) > 1e-4;
    const a = world.bAlpha[i];
    let r = world.bColR[i];
    let g = world.bColG[i];
    let b = world.bColB[i];
    let mat = world.bMat[i];

    if ((flags & (BF_VANISHING | BF_SPLEEF)) && world.bTimer[i] > 0) {
      const blink = Math.sin(world.simTime * 38) > 0 ? 1 : 0;
      r = blink ? 1.0 : 0.98;
      g = blink ? 0.96 : 0.22;
      b = blink ? 0.96 : 0.18;
      mat = MAT_NEON;
    } else if (flags & BF_BURNING) {
      const flicker = 0.5 + 0.5 * Math.sin(world.simTime * 18 + i * 1.7);
      r = 1.0;
      g = 0.22 + flicker * 0.35;
      b = 0.04;
      mat = MAT_NEON;
    }

    // Register dynamic neon point lights before frustum culling so lights behind the camera stay stable
    if (mat === MAT_NEON) {
      const maxH = hx > hy ? (hx > hz ? hx : hz) : (hy > hz ? hy : hz);
      const radius = Math.min(36, Math.max(10, maxH * 3.5 + 10));
      const intensity = Math.min(1.4, 0.72 + maxH * 0.08);
      this.registerPointLight(cx, cy, cz, radius, r, g, b, intensity, lightRefX, lightRefY, lightRefZ);
    }

    if (doCull) {
      let ex: number, ey: number, ez: number;
      if (hasQuat) {
        const rad = Math.hypot(hx, hy, hz) + 0.25;
        ex = rad; ey = rad; ez = rad;
      } else {
        ex = whx + 0.25; ey = hy + 0.25; ez = whz + 0.25;
      }
      if (!this.aabbInFrustumFast(cx, cy, cz, ex, ey, ez, this.frustumPlanes)) {
        const castsVisibleShadow = a >= 0.99 && mat !== MAT_WATER && (
          (hasShadowFrustum && this.aabbInFrustumFast(cx, cy, cz, ex, ey, ez, this.shadowFrustumPlanes)) ||
          (hasNearShadowFrustum && this.aabbInFrustumFast(cx, cy, cz, ex, ey, ez, this.nearShadowFrustumPlanes))
        );
        if (!castsVisibleShadow) {
          this.lastCulledCount++;
          return;
        }
      }
    }

    const isOpaque = a >= 0.99 && mat !== MAT_WATER;
    const isStaticBrick = (flags & STATIC_EXCL_FLAGS) === 0;
    const sphereCap = isStaticBrick ? this.maxStaticSphereInst : this.maxSphereInst;
    const propCap = isStaticBrick ? this.maxStaticPropInst : this.maxPropInst;
    const shape = world.bShape[i];
    if (shape === SHAPE_SPHERE) {
      if (hasQuat) {
        this.pushPropQuat(PROP_SPHERE, cx, cy, cz, qx, qy, qz, qw, hx * 2, hy * 2, hz * 2, r, g, b, a, mat, sphereCap);
      } else {
        this.pushSphere(cx, cy, cz, hx * 2, hy * 2, hz * 2, r, g, b, a, mat, sphereCap, rot);
      }
    } else if (shape === SHAPE_CYLINDER) {
      if (hasQuat) {
        this.pushPropQuat(PROP_CYL, cx, cy, cz, qx, qy, qz, qw, hx * 2, hy * 2, hz * 2, r, g, b, a, mat, propCap);
      } else {
        this.pushPropRot90(PROP_CYL, cx, cy, cz, rot, hx * 2, hy * 2, hz * 2, r, g, b, a, mat, propCap);
      }
    } else if (shape === SHAPE_CORNER_WEDGE) {
      if (hasQuat) {
        this.pushPropQuat(PROP_CORNER_WEDGE, cx, cy, cz, qx, qy, qz, qw, hx * 2, hy * 2, hz * 2, r, g, b, a, mat, propCap);
      } else {
        this.pushPropRot90(PROP_CORNER_WEDGE, cx, cy, cz, rot, hx * 2, hy * 2, hz * 2, r, g, b, a, mat, propCap);
      }
    } else if (shape === SHAPE_WEDGE) {
      if (hasQuat) {
        this.pushWedgeQuat(isOpaque, cx, cy, cz, qx, qy, qz, qw, hx * 2, hy * 2, hz * 2, r, g, b, a, mat);
      } else {
        this.pushWedgeRot90(isOpaque, cx, cy, cz, rot, hx * 2, hy * 2, hz * 2, r, g, b, a, mat);
      }
    } else if (hasQuat) {
      this.pushBrickQuat(cx, cy, cz, qx, qy, qz, qw, hx * 2, hy * 2, hz * 2, r, g, b, a, mat, isOpaque);
    } else if (rot !== 0) {
      this.pushBrickRot90(isOpaque, cx, cy, cz, rot, hx * 2, hy * 2, hz * 2, r, g, b, a, mat);
    } else {
      this.pushBrickAABB(isOpaque, cx, cy, cz, hx * 2, hy * 2, hz * 2, r, g, b, a, mat);
    }
  }

  private cullSubBatch(
    srcView: Float32Array,
    srcBounds: Float32Array,
    count: number,
    dst: Float32Array,
    dstCount: number,
    maxInst: number,
    isOpaque: boolean,
    checkCam: boolean,
    checkShadow: boolean,
    checkNearShadow = false
  ): number {
    const camP = this.frustumPlanes;
    const shP = this.shadowFrustumPlanes;
    const shNearP = this.nearShadowFrustumPlanes;
    let culled = 0;
    for (let i = 0; i < count; i++) {
      const bo = i * 6;
      const cx = srcBounds[bo], cy = srcBounds[bo + 1], cz = srcBounds[bo + 2];
      const ex = srcBounds[bo + 3], ey = srcBounds[bo + 4], ez = srcBounds[bo + 5];
      let visible = false;
      if (checkCam) {
        visible = this.aabbInFrustumFast(cx, cy, cz, ex, ey, ez, camP);
        if (!visible && isOpaque) {
          if (checkShadow) visible = this.aabbInFrustumFast(cx, cy, cz, ex, ey, ez, shP);
          if (!visible && checkNearShadow) visible = this.aabbInFrustumFast(cx, cy, cz, ex, ey, ez, shNearP);
        }
      } else {
        if (checkShadow) visible = this.aabbInFrustumFast(cx, cy, cz, ex, ey, ez, shP);
        if (!visible && checkNearShadow) visible = this.aabbInFrustumFast(cx, cy, cz, ex, ey, ez, shNearP);
      }
      if (!visible) {
        culled++;
        continue;
      }
      if (dstCount < maxInst) {
        copyOneRecord(dst, dstCount, srcView, i * INSTANCE_FLOATS);
        dstCount++;
      }
    }
    this.lastCulledCount += culled;
    return dstCount;
  }

  private cullChunkOpaqueSubBatches(
    ch: StaticChunk,
    checkCam: boolean,
    checkShadow: boolean,
    checkNearShadow: boolean
  ): void {
    const cnts = ch.counts;
    const views = ch.views;
    const bnds = ch.bounds;
    if (cnts[SB_BO] > 0) this.brickOpaqueCount = this.cullSubBatch(views[SB_BO]!, bnds[SB_BO]!, cnts[SB_BO], this.brickOpaque, this.brickOpaqueCount, this.maxBrickInst, true, checkCam, checkShadow, checkNearShadow);
    if (cnts[SB_WO] > 0) this.wedgeOpaqueCount = this.cullSubBatch(views[SB_WO]!, bnds[SB_WO]!, cnts[SB_WO], this.wedgeOpaque, this.wedgeOpaqueCount, this.maxWedgeInst, true, checkCam, checkShadow, checkNearShadow);
    if (cnts[SB_SO] > 0) this.sphereCount = this.cullSubBatch(views[SB_SO]!, bnds[SB_SO]!, cnts[SB_SO], this.spheres, this.sphereCount, this.maxStaticSphereInst, true, checkCam, checkShadow, checkNearShadow);
    if (cnts[SB_CO] > 0) this.propCount[PROP_CYL] = this.cullSubBatch(views[SB_CO]!, bnds[SB_CO]!, cnts[SB_CO], this.props[PROP_CYL], this.propCount[PROP_CYL], this.maxStaticPropInst, true, checkCam, checkShadow, checkNearShadow);
    if (cnts[SB_CWO] > 0) this.propCount[PROP_CORNER_WEDGE] = this.cullSubBatch(views[SB_CWO]!, bnds[SB_CWO]!, cnts[SB_CWO], this.props[PROP_CORNER_WEDGE], this.propCount[PROP_CORNER_WEDGE], this.maxStaticPropInst, true, checkCam, checkShadow, checkNearShadow);
  }

  public buildFromWorld(
    world: WorldState,
    hideLocalSlot = -1,
    viewProj?: Float32Array,
    camX?: number,
    camY?: number,
    camZ?: number,
    lightViewProj?: Float32Array,
    zeroToOneDepth = false,
    lightRefXArg?: number,
    lightRefYArg?: number,
    lightRefZArg?: number,
    lightViewProjNear?: Float32Array
  ): void {
    this.brickOpaqueCount = 0;
    this.brickTranspCount = 0;
    this.wedgeOpaqueCount = 0;
    this.wedgeTranspCount = 0;
    this.headCount = 0;
    this.sphereCount = 0;
    this.sphereTranspCount = 0;
    this.cylTranspCount = 0;
    this.cwTranspCount = 0;
    this.contactShadowCount = 0;
    this.propCount.fill(0);
    this.pointLightCount = 0;
    this.pointLightEvictedDistSq = Infinity;
    this.lastCulledCount = 0;
    this.skyboxId = resolveSkyboxId(world);

    this.shirtCamX = camX ?? NaN;
    this.shirtCamY = camY ?? 0;
    this.shirtCamZ = camZ ?? 0;
    const lightRefX = lightRefXArg ?? camX ?? 0;
    const lightRefY = lightRefYArg ?? camY ?? 12;
    const lightRefZ = lightRefZArg ?? camZ ?? 0;

    const hasFrustum = !!viewProj;
    const doCull = hasFrustum && world.brickCount > 64;
    const hasShadowFrustum = hasFrustum && !!lightViewProj;
    const hasNearShadowFrustum = hasFrustum && !!lightViewProjNear;
    if (hasFrustum && viewProj) {
      this.extractFrustumPlanes(viewProj, this.frustumPlanes, zeroToOneDepth);
      if (hasShadowFrustum && lightViewProj) {
        this.extractFrustumPlanes(lightViewProj, this.shadowFrustumPlanes, zeroToOneDepth);
      }
      if (hasNearShadowFrustum && lightViewProjNear) {
        this.extractFrustumPlanes(lightViewProjNear, this.nearShadowFrustumPlanes, zeroToOneDepth);
      }
    }

    let staticHit = false;
    const camSortUnchanged =
      camX !== undefined && camY !== undefined && camZ !== undefined &&
      camX === this.lastSortCamX && camY === this.lastSortCamY && camZ === this.lastSortCamZ;

    // 1. Static / Kinematic / Spleef World Bricks (quake offset applied in GPU vertex shaders, keeping spatial cache intact)
    if (world.quakeIntensity > 0) {
      this.quakeOffsetX = Math.sin(world.simTime * 42) * world.quakeIntensity;
      this.quakeOffsetZ = Math.cos(world.simTime * 37) * world.quakeIntensity;
    } else {
      this.quakeOffsetX = 0;
      this.quakeOffsetZ = 0;
    }
    {
      let cacheRebuilt = false;
      if (
        world !== this.cachedWorld ||
        world.renderStaticVersion !== this.cachedStaticVersion ||
        world.brickCount !== this.cachedBrickCount
      ) {
        this.rebuildStaticCache(world);
        cacheRebuilt = true;
      }

      if (
        !cacheRebuilt &&
        this.staticCachePopulated &&
        doCull === this.lastStaticDoCull &&
        hasShadowFrustum === this.lastStaticHasShadow &&
        hasNearShadowFrustum === this.lastStaticHasNearShadow &&
        zeroToOneDepth === this.lastStaticZeroToOneDepth
      ) {
        if (!doCull) {
          staticHit = true;
        } else if (viewProj) {
          let same = true;
          const lvp = this.lastViewProj;
          for (let k = 0; k < 16; k++) {
            if (viewProj[k] !== lvp[k]) { same = false; break; }
          }
          if (same && hasShadowFrustum && lightViewProj) {
            const llvp = this.lastLightViewProj;
            for (let k = 0; k < 16; k++) {
              if (lightViewProj[k] !== llvp[k]) { same = false; break; }
            }
          }
          if (same && hasNearShadowFrustum && lightViewProjNear) {
            const llvpN = this.lastLightViewProjNear;
            for (let k = 0; k < 16; k++) {
              if (lightViewProjNear[k] !== llvpN[k]) { same = false; break; }
            }
          }
          staticHit = same;
        }
      }

      if (staticHit) {
        // Static-camera fast-path: reuse static opaque prefixes in-place!
        this.brickOpaqueCount = this.staticBrickOpaqueCount;
        this.wedgeOpaqueCount = this.staticWedgeOpaqueCount;
        this.brickTranspCount = this.staticBrickTranspCount;
        this.wedgeTranspCount = this.staticWedgeTranspCount;
        this.sphereCount = this.spheresStaticCount;
        this.sphereTranspCount = this.staticSphereTranspCount;
        this.cylTranspCount = this.staticCylTranspCount;
        this.cwTranspCount = this.staticCwTranspCount;
        for (let p = 0; p < PROP_MESH_COUNT; p++) this.propCount[p] = this.propsStaticCount[p];
        this.lastCulledCount = this.staticLastCulledCount;

        // Restore pre-dynamic, pre-sort transparent static prefix if prior frame mixed dynamic transparents
        if (this.staticBrickTranspCount > 0 && !this.lastTranspBrickSortedPure && this.cachedVisibleTranspBrick) {
          const fl = this.staticBrickTranspCount * INSTANCE_FLOATS;
          const src = this.cachedVisibleTranspBrick;
          const dst = this.brickTransp;
          for (let k = 0; k < fl; k++) dst[k] = src[k];
        }
        if (this.staticWedgeTranspCount > 0 && !this.lastTranspWedgeSortedPure && this.cachedVisibleTranspWedge) {
          const fl = this.staticWedgeTranspCount * INSTANCE_FLOATS;
          const src = this.cachedVisibleTranspWedge;
          const dst = this.wedgeTransp;
          for (let k = 0; k < fl; k++) dst[k] = src[k];
        }
        if (this.staticSphereTranspCount > 0 && !this.lastTranspSphereSortedPure && this.cachedVisibleTranspSphere) {
          const fl = this.staticSphereTranspCount * INSTANCE_FLOATS;
          const src = this.cachedVisibleTranspSphere;
          const dst = this.sphereTransp;
          for (let k = 0; k < fl; k++) dst[k] = src[k];
        }
        if (this.staticCylTranspCount > 0 && !this.lastTranspCylSortedPure && this.cachedVisibleTranspCyl) {
          const fl = this.staticCylTranspCount * INSTANCE_FLOATS;
          const src = this.cachedVisibleTranspCyl;
          const dst = this.cylTransp;
          for (let k = 0; k < fl; k++) dst[k] = src[k];
        }
        if (this.staticCwTranspCount > 0 && !this.lastTranspCwSortedPure && this.cachedVisibleTranspCw) {
          const fl = this.staticCwTranspCount * INSTANCE_FLOATS;
          const src = this.cachedVisibleTranspCw;
          const dst = this.cwTransp;
          for (let k = 0; k < fl; k++) dst[k] = src[k];
        }

      } else {
        // Cache miss: check chunk-level opaque residency on moving camera before re-packing static opaques
        let opaqueBuffersUpdated = true;

        if (!doCull) {
          const tc = this.cacheTotalCounts;
          const fv = this.cacheFullViews;
          if (tc[SB_BO] > 0) this.brickOpaqueCount = safeBulkCopy(this.brickOpaque, 0, this.maxBrickInst, fv[SB_BO]!, tc[SB_BO]);
          if (tc[SB_BT] > 0) this.brickTranspCount = safeBulkCopy(this.brickTransp, 0, this.maxTranspInst, fv[SB_BT]!, tc[SB_BT]);
          if (tc[SB_WO] > 0) this.wedgeOpaqueCount = safeBulkCopy(this.wedgeOpaque, 0, this.maxWedgeInst, fv[SB_WO]!, tc[SB_WO]);
          if (tc[SB_WT] > 0) this.wedgeTranspCount = safeBulkCopy(this.wedgeTransp, 0, this.maxWedgeTranspInst, fv[SB_WT]!, tc[SB_WT]);
          if (tc[SB_SO] > 0) this.sphereCount = safeBulkCopy(this.spheres, this.sphereCount, this.maxStaticSphereInst, fv[SB_SO]!, tc[SB_SO]);
          if (tc[SB_ST] > 0) this.sphereTranspCount = safeBulkCopy(this.sphereTransp, this.sphereTranspCount, this.maxSphereTranspInst, fv[SB_ST]!, tc[SB_ST]);
          if (tc[SB_CO] > 0) this.propCount[PROP_CYL] = safeBulkCopy(this.props[PROP_CYL], this.propCount[PROP_CYL], this.maxStaticPropInst, fv[SB_CO]!, tc[SB_CO]);
          if (tc[SB_CT] > 0) this.cylTranspCount = safeBulkCopy(this.cylTransp, this.cylTranspCount, this.maxCylTranspInst, fv[SB_CT]!, tc[SB_CT]);
          if (tc[SB_CWO] > 0) this.propCount[PROP_CORNER_WEDGE] = safeBulkCopy(this.props[PROP_CORNER_WEDGE], this.propCount[PROP_CORNER_WEDGE], this.maxStaticPropInst, fv[SB_CWO]!, tc[SB_CWO]);
          if (tc[SB_CWT] > 0) this.cwTranspCount = safeBulkCopy(this.cwTransp, this.cwTranspCount, this.maxCwTranspInst, fv[SB_CWT]!, tc[SB_CWT]);

          this.staticBrickShadowStart = 0;
          this.staticBrickNearShadowStart = 0;
          this.staticBrickMainEnd = this.brickOpaqueCount;
          this.staticBrickNearShadowEnd = this.brickOpaqueCount;
          this.staticWedgeShadowStart = 0;
          this.staticWedgeNearShadowStart = 0;
          this.staticWedgeMainEnd = this.wedgeOpaqueCount;
          this.staticWedgeNearShadowEnd = this.wedgeOpaqueCount;
          this.staticSphereShadowStart = 0;
          this.staticSphereNearShadowStart = 0;
          this.staticSphereMainEnd = this.sphereCount;
          this.staticSphereNearShadowEnd = this.sphereCount;
          for (let p = 0; p < PROP_MESH_COUNT; p++) {
            this.staticPropShadowStart[p] = 0;
            this.staticPropNearShadowStart[p] = 0;
            this.staticPropMainEnd[p] = this.propCount[p];
            this.staticPropNearShadowEnd[p] = this.propCount[p];
          }
        } else {
          const chunks = this.staticChunks;
          const numChunks = chunks.length;
          const camP = this.frustumPlanes;
          const shP = this.shadowFrustumPlanes;
          const shNearP = this.nearShadowFrustumPlanes;
          const tmpCam = this.chunkTmpCamCls;
          const tmpSh = this.chunkTmpShCls;
          const tmpShNear = this.chunkTmpNearShCls;
          const camSt = this.chunkCamState;
          const shSt = this.chunkShadowState;
          const shNearSt = this.chunkNearShadowState;
          const hasAnyShadow = hasShadowFrustum || hasNearShadowFrustum;

          const canReuseOpaque =
            !cacheRebuilt &&
            this.staticCachePopulated &&
            doCull === this.lastStaticDoCull &&
            hasShadowFrustum === this.lastStaticHasShadow &&
            hasNearShadowFrustum === this.lastStaticHasNearShadow &&
            zeroToOneDepth === this.lastStaticZeroToOneDepth;

          let opaqueResidencyHit = canReuseOpaque;

          for (let c = 0; c < numChunks; c++) {
            const ch = chunks[c];
            const cls = this.aabbFrustumClassify(ch.cx, ch.cy, ch.cz, ch.hx, ch.hy, ch.hz, camP);
            tmpCam[c] = cls;
            let sCls = 0;
            let snCls = 0;
            if (ch.opaqueCount > 0) {
              if (hasShadowFrustum) {
                sCls = this.aabbFrustumClassify(ch.ocx, ch.ocy, ch.ocz, ch.ohx, ch.ohy, ch.ohz, shP);
              }
              if (hasNearShadowFrustum) {
                snCls = this.aabbFrustumClassify(ch.ocx, ch.ocy, ch.ocz, ch.ohx, ch.ohy, ch.ohz, shNearP);
              }
            }
            tmpSh[c] = sCls;
            tmpShNear[c] = snCls;
            if (opaqueResidencyHit && ch.opaqueCount > 0) {
              if (cls > 0 && camSt[c] !== 2) opaqueResidencyHit = false;
              else if (hasShadowFrustum && sCls > 0 && shSt[c] !== 2) opaqueResidencyHit = false;
              else if (hasNearShadowFrustum && snCls > 0 && shNearSt[c] !== 2) opaqueResidencyHit = false;
            }
          }

          if (opaqueResidencyHit) {
            // Moving camera hit: all visible & shadow-casting opaque chunks are already resident on GPU!
            // Zero static opaque copies, zero version bumps, zero static GPU re-uploads.
            opaqueBuffersUpdated = false;
            this.brickOpaqueCount = this.staticBrickOpaqueCount;
            this.wedgeOpaqueCount = this.staticWedgeOpaqueCount;
            this.sphereCount = this.spheresStaticCount;
            for (let p = 0; p < PROP_MESH_COUNT; p++) this.propCount[p] = this.propsStaticCount[p];

            // Still cull static transparents accurately for the new camera
            for (let c = 0; c < numChunks; c++) {
              const ch = chunks[c];
              const cls = tmpCam[c];
              if (cls === 2) {
                if (ch.transpCount > 0) this.emitChunkTranspSubBatchesFull(ch);
              } else if (cls === 1) {
                if (ch.transpCount > 0) this.cullChunkTranspSubBatches(ch);
              } else if ((hasShadowFrustum && tmpSh[c] > 0) || (hasNearShadowFrustum && tmpShNear[c] > 0)) {
                this.lastCulledCount += ch.transpCount;
              } else {
                this.lastCulledCount += ch.totalCount;
              }
            }
          } else if (canReuseOpaque) {
            // Moving camera crossed outside hysteresis envelope: re-pack static opaques with padded
            // chunk hysteresis in 5 decoupled segments:
            // [Seg0: camOnly | Seg1: cam+FarOnly | Seg2: cam+Near | Seg3: offCam+Near | Seg4: offCam+FarOnly]
            // Main draws [0..mainEnd), Far draws [shadowStart..staticCount), Near draws [nearStart..nearEnd).
            const HYSTERESIS_PAD = 48.0;
            const NEAR_HYSTERESIS_PAD = 32.0;
            for (let c = 0; c < numChunks; c++) {
              const ch = chunks[c];
              if (ch.opaqueCount === 0) {
                camSt[c] = 0;
                shSt[c] = 0;
                shNearSt[c] = 0;
                continue;
              }
              const inCamPad = tmpCam[c] > 0 || this.aabbInFrustumFast(ch.ocx, ch.ocy, ch.ocz, ch.ohx + HYSTERESIS_PAD, ch.ohy + HYSTERESIS_PAD, ch.ohz + HYSTERESIS_PAD, camP);
              const inFarPad = hasShadowFrustum && (tmpSh[c] > 0 || this.aabbInFrustumFast(ch.ocx, ch.ocy, ch.ocz, ch.ohx + HYSTERESIS_PAD, ch.ohy + HYSTERESIS_PAD, ch.ohz + HYSTERESIS_PAD, shP));
              const inNearPad = hasNearShadowFrustum && (tmpShNear[c] > 0 || this.aabbInFrustumFast(ch.ocx, ch.ocy, ch.ocz, ch.ohx + NEAR_HYSTERESIS_PAD, ch.ohy + NEAR_HYSTERESIS_PAD, ch.ohz + NEAR_HYSTERESIS_PAD, shNearP));
              camSt[c] = inCamPad ? 2 : 0;
              shSt[c] = (inFarPad || inNearPad) ? 2 : 0;
              shNearSt[c] = inNearPad ? 2 : 0;
            }
            // Seg 0: camera-only (outside both Far and Near shadow frustums)
            if (hasAnyShadow) {
              for (let c = 0; c < numChunks; c++) {
                if (camSt[c] === 2 && shSt[c] === 0) this.emitChunkOpaqueSubBatches(chunks[c]);
              }
            }
            this.staticBrickShadowStart = this.brickOpaqueCount;
            this.staticWedgeShadowStart = this.wedgeOpaqueCount;
            this.staticSphereShadowStart = this.sphereCount;
            for (let p = 0; p < PROP_MESH_COUNT; p++) this.staticPropShadowStart[p] = this.propCount[p];
            // Seg 1: camera + Far-only (outside Near cascade; skipped by Near shadow pass)
            if (hasNearShadowFrustum && hasShadowFrustum) {
              for (let c = 0; c < numChunks; c++) {
                if (camSt[c] === 2 && shSt[c] === 2 && shNearSt[c] === 0) this.emitChunkOpaqueSubBatches(chunks[c]);
              }
            }
            this.staticBrickNearShadowStart = this.brickOpaqueCount;
            this.staticWedgeNearShadowStart = this.wedgeOpaqueCount;
            this.staticSphereNearShadowStart = this.sphereCount;
            for (let p = 0; p < PROP_MESH_COUNT; p++) this.staticPropNearShadowStart[p] = this.propCount[p];
            // Seg 2: camera + Near (or camera + Far / all camera when !hasNearShadowFrustum)
            if (hasNearShadowFrustum) {
              for (let c = 0; c < numChunks; c++) {
                if (camSt[c] === 2 && shNearSt[c] === 2) this.emitChunkOpaqueSubBatches(chunks[c]);
              }
            } else {
              for (let c = 0; c < numChunks; c++) {
                if (camSt[c] === 2 && (!hasShadowFrustum || shSt[c] === 2)) this.emitChunkOpaqueSubBatches(chunks[c]);
              }
            }
            this.staticBrickMainEnd = this.brickOpaqueCount;
            this.staticWedgeMainEnd = this.wedgeOpaqueCount;
            this.staticSphereMainEnd = this.sphereCount;
            for (let p = 0; p < PROP_MESH_COUNT; p++) this.staticPropMainEnd[p] = this.propCount[p];
            // Seg 3: off-camera + Near (or off-camera + Far when !hasNearShadowFrustum)
            if (hasNearShadowFrustum) {
              for (let c = 0; c < numChunks; c++) {
                if (camSt[c] === 0 && shNearSt[c] === 2) this.emitChunkOpaqueSubBatches(chunks[c]);
              }
            } else if (hasShadowFrustum) {
              for (let c = 0; c < numChunks; c++) {
                if (camSt[c] === 0 && shSt[c] === 2) this.emitChunkOpaqueSubBatches(chunks[c]);
              }
            }
            this.staticBrickNearShadowEnd = this.brickOpaqueCount;
            this.staticWedgeNearShadowEnd = this.wedgeOpaqueCount;
            this.staticSphereNearShadowEnd = this.sphereCount;
            for (let p = 0; p < PROP_MESH_COUNT; p++) this.staticPropNearShadowEnd[p] = this.propCount[p];
            // Seg 4: off-camera + Far-only (outside Near cascade; skipped by Main & Near passes)
            if (hasNearShadowFrustum && hasShadowFrustum) {
              for (let c = 0; c < numChunks; c++) {
                if (camSt[c] === 0 && shSt[c] === 2 && shNearSt[c] === 0) this.emitChunkOpaqueSubBatches(chunks[c]);
              }
            }
            // Exact transparent culling
            for (let c = 0; c < numChunks; c++) {
              const ch = chunks[c];
              const cls = tmpCam[c];
              if (cls === 2) {
                if (ch.transpCount > 0) this.emitChunkTranspSubBatchesFull(ch);
              } else if (cls === 1) {
                if (ch.transpCount > 0) this.cullChunkTranspSubBatches(ch);
              } else if ((hasShadowFrustum && tmpSh[c] > 0) || (hasNearShadowFrustum && tmpShNear[c] > 0)) {
                this.lastCulledCount += ch.transpCount;
              } else {
                this.lastCulledCount += ch.totalCount;
              }
            }
          } else {
            // Initial exact frustum + dual-cascade shadow cull (after rebuildStaticCache or mode change),
            // emitted in 5 decoupled segments:
            // [Seg0: camOnly | Seg1: cam+FarOnly | Seg2: cam+Near | Seg3: offCam+Near | Seg4: offCam+FarOnly]
            // Seg 0: camera-visible, completely outside both Far and Near shadow frustums
            if (hasAnyShadow) {
              for (let c = 0; c < numChunks; c++) {
                const ch = chunks[c];
                const cls = tmpCam[c];
                if (cls === 0 || ch.opaqueCount === 0) continue;
                if ((hasShadowFrustum && tmpSh[c] > 0) || (hasNearShadowFrustum && tmpShNear[c] > 0)) continue;
                if (cls === 2) {
                  this.emitChunkOpaqueSubBatches(ch);
                  camSt[c] = 2;
                } else {
                  this.cullChunkOpaqueSubBatches(ch, true, false, false);
                  camSt[c] = 1;
                }
                shSt[c] = 0;
                shNearSt[c] = 0;
              }
            }
            this.staticBrickShadowStart = this.brickOpaqueCount;
            this.staticWedgeShadowStart = this.wedgeOpaqueCount;
            this.staticSphereShadowStart = this.sphereCount;
            for (let p = 0; p < PROP_MESH_COUNT; p++) this.staticPropShadowStart[p] = this.propCount[p];

            // Seg 1: camera-visible + Far-only (completely outside Near cascade)
            if (hasNearShadowFrustum && hasShadowFrustum) {
              for (let c = 0; c < numChunks; c++) {
                const ch = chunks[c];
                const cls = tmpCam[c];
                if (cls === 0 || ch.opaqueCount === 0 || tmpSh[c] === 0 || tmpShNear[c] > 0) continue;
                if (cls === 2 || tmpSh[c] === 2) {
                  this.emitChunkOpaqueSubBatches(ch);
                  camSt[c] = 2;
                  shSt[c] = 2;
                } else {
                  this.cullChunkOpaqueSubBatches(ch, true, true, false);
                  camSt[c] = 1;
                  shSt[c] = 1;
                }
                shNearSt[c] = 0;
              }
            }
            this.staticBrickNearShadowStart = this.brickOpaqueCount;
            this.staticWedgeNearShadowStart = this.wedgeOpaqueCount;
            this.staticSphereNearShadowStart = this.sphereCount;
            for (let p = 0; p < PROP_MESH_COUNT; p++) this.staticPropNearShadowStart[p] = this.propCount[p];

            // Seg 2: camera-visible + Near (or remaining camera-visible when !hasNearShadowFrustum)
            for (let c = 0; c < numChunks; c++) {
              const ch = chunks[c];
              const cls = tmpCam[c];
              if (cls === 0 || ch.opaqueCount === 0) continue;
              if (hasNearShadowFrustum) {
                const snCls = tmpShNear[c];
                if (snCls === 0) continue;
                const sCls = hasShadowFrustum ? tmpSh[c] : 0;
                if (cls === 2 || snCls === 2 || sCls === 2) {
                  this.emitChunkOpaqueSubBatches(ch);
                  camSt[c] = 2;
                  shSt[c] = 2;
                  shNearSt[c] = 2;
                } else {
                  this.cullChunkOpaqueSubBatches(ch, true, sCls > 0, true);
                  camSt[c] = 1;
                  shSt[c] = 1;
                  shNearSt[c] = 1;
                }
              } else {
                if (hasShadowFrustum && tmpSh[c] === 0) continue;
                const sCls = hasShadowFrustum ? tmpSh[c] : 0;
                if (cls === 2 || sCls === 2) {
                  this.emitChunkOpaqueSubBatches(ch);
                  camSt[c] = 2;
                  shSt[c] = hasShadowFrustum ? 2 : 0;
                } else {
                  this.cullChunkOpaqueSubBatches(ch, true, hasShadowFrustum, false);
                  camSt[c] = 1;
                  shSt[c] = hasShadowFrustum ? 1 : 0;
                }
                shNearSt[c] = 0;
              }
            }
            this.staticBrickMainEnd = this.brickOpaqueCount;
            this.staticWedgeMainEnd = this.wedgeOpaqueCount;
            this.staticSphereMainEnd = this.sphereCount;
            for (let p = 0; p < PROP_MESH_COUNT; p++) this.staticPropMainEnd[p] = this.propCount[p];

            // Seg 3: off-camera + Near (or off-camera + Far when !hasNearShadowFrustum)
            if (hasNearShadowFrustum) {
              for (let c = 0; c < numChunks; c++) {
                const ch = chunks[c];
                if (tmpCam[c] !== 0 || ch.opaqueCount === 0) continue;
                const snCls = tmpShNear[c];
                if (snCls === 0) continue;
                camSt[c] = 0;
                const sCls = hasShadowFrustum ? tmpSh[c] : 0;
                if (snCls === 2 || sCls === 2) {
                  this.emitChunkOpaqueSubBatches(ch);
                  shSt[c] = 2;
                  shNearSt[c] = 2;
                } else {
                  this.cullChunkOpaqueSubBatches(ch, false, sCls > 0, true);
                  shSt[c] = 1;
                  shNearSt[c] = 1;
                }
              }
            } else if (hasShadowFrustum) {
              for (let c = 0; c < numChunks; c++) {
                const ch = chunks[c];
                if (tmpCam[c] !== 0 || ch.opaqueCount === 0) continue;
                const sCls = tmpSh[c];
                if (sCls === 0) continue;
                camSt[c] = 0;
                shNearSt[c] = 0;
                if (sCls === 2) {
                  this.emitChunkOpaqueSubBatches(ch);
                  shSt[c] = 2;
                } else {
                  this.cullChunkOpaqueSubBatches(ch, false, true, false);
                  shSt[c] = 1;
                }
              }
            }
            this.staticBrickNearShadowEnd = this.brickOpaqueCount;
            this.staticWedgeNearShadowEnd = this.wedgeOpaqueCount;
            this.staticSphereNearShadowEnd = this.sphereCount;
            for (let p = 0; p < PROP_MESH_COUNT; p++) this.staticPropNearShadowEnd[p] = this.propCount[p];

            // Seg 4: off-camera + Far-only (outside Near cascade)
            if (hasNearShadowFrustum && hasShadowFrustum) {
              for (let c = 0; c < numChunks; c++) {
                const ch = chunks[c];
                if (tmpCam[c] !== 0 || ch.opaqueCount === 0) continue;
                const sCls = tmpSh[c];
                if (sCls === 0 || tmpShNear[c] > 0) continue;
                camSt[c] = 0;
                shNearSt[c] = 0;
                if (sCls === 2) {
                  this.emitChunkOpaqueSubBatches(ch);
                  shSt[c] = 2;
                } else {
                  this.cullChunkOpaqueSubBatches(ch, false, true, false);
                  shSt[c] = 1;
                }
              }
            }

            // Exact transparent culling & culled count accounting for completely outside chunks
            for (let c = 0; c < numChunks; c++) {
              const ch = chunks[c];
              const cls = tmpCam[c];
              if (cls === 2) {
                if (ch.transpCount > 0) this.emitChunkTranspSubBatchesFull(ch);
              } else if (cls === 1) {
                if (ch.transpCount > 0) this.cullChunkTranspSubBatches(ch);
              } else {
                camSt[c] = 0;
                const inAnySh = ch.opaqueCount > 0 && ((hasShadowFrustum && tmpSh[c] > 0) || (hasNearShadowFrustum && tmpShNear[c] > 0));
                if (inAnySh) {
                  this.lastCulledCount += ch.transpCount;
                } else {
                  shSt[c] = 0;
                  shNearSt[c] = 0;
                  this.lastCulledCount += ch.totalCount;
                }
              }
            }
          }
        }

        // Snapshot static prefix counts (translucent snapshots deferred lazily until mixed with dynamic transparents!)
        this.staticBrickTranspCount = this.brickTranspCount;
        this.staticWedgeTranspCount = this.wedgeTranspCount;
        this.staticSphereTranspCount = this.sphereTranspCount;
        this.staticCylTranspCount = this.cylTranspCount;
        this.staticCwTranspCount = this.cwTranspCount;
        this.staticLastCulledCount = this.lastCulledCount;
        this.cachedTranspBrickValid = false;
        this.cachedTranspWedgeValid = false;
        this.cachedTranspSphereValid = false;
        this.cachedTranspCylValid = false;
        this.cachedTranspCwValid = false;

        this.lastStaticDoCull = doCull;
        this.lastStaticHasShadow = hasShadowFrustum;
        this.lastStaticHasNearShadow = hasNearShadowFrustum;
        this.lastStaticZeroToOneDepth = zeroToOneDepth;
        if (doCull && viewProj) {
          this.lastViewProj.set(viewProj);
          if (hasShadowFrustum && lightViewProj) this.lastLightViewProj.set(lightViewProj);
          if (hasNearShadowFrustum && lightViewProjNear) this.lastLightViewProjNear.set(lightViewProjNear);
        }
        this.staticCachePopulated = true;
        this.lastTranspBrickSortedPure = false;
        this.lastTranspWedgeSortedPure = false;
        this.lastTranspSphereSortedPure = false;
        this.lastTranspCylSortedPure = false;
        this.lastTranspCwSortedPure = false;

        if (opaqueBuffersUpdated) {
          this.staticBrickOpaqueCount = this.brickOpaqueCount;
          this.staticWedgeOpaqueCount = this.wedgeOpaqueCount;
          this.spheresStaticCount = this.sphereCount;
          for (let p = 0; p < PROP_MESH_COUNT; p++) {
            this.propsStaticCount[p] = this.propCount[p];
            this.propsStaticVersion[p] = (this.propsStaticVersion[p] + 1) | 0;
          }
          this.staticBrickOpaqueVersion = (this.staticBrickOpaqueVersion + 1) | 0;
          this.staticWedgeOpaqueVersion = (this.staticWedgeOpaqueVersion + 1) | 0;
          this.spheresStaticVersion = (this.spheresStaticVersion + 1) | 0;
        }
      }

      // Register all nearby static MAT_NEON point lights independent of camera/shadow frustum
      // so rotating the camera never pops room or water lighting on/off (zero per-frame allocations).
      const staticNeonCount = this.cacheNeonCount;
      if (staticNeonCount > 0 && this.cacheNeonBuf) {
        const nb = this.cacheNeonBuf;
        for (let k = 0; k < staticNeonCount; k++) {
          const o = k * 8;
          this.registerPointLight(
            nb[o], nb[o + 1], nb[o + 2], nb[o + 3],
            nb[o + 4], nb[o + 5], nb[o + 6], nb[o + 7],
            lightRefX, lightRefY, lightRefZ
          );
        }
      }

      // Dynamic / moving / burning / vanishing / spleef bricks appended after static prefix
      const dynCount = this.dynamicBrickCount;
      const dynIds = this.dynamicBrickIds;
      const bActive = world.bActive;
      for (let d = 0; d < dynCount; d++) {
        const bi = dynIds[d];
        if (!bActive[bi]) continue;
        this.emitSingleBrickLinear(world, bi, doCull, hasShadowFrustum, hasNearShadowFrustum, 0, 0, lightRefX, lightRefY, lightRefZ);
      }

      // Smoothly fade lights near the 17th-closest (evicted) distance so moving through
      // neon-dense maps (>16 MAT_NEON bricks) never hard-pops point lights on/off.
      if (this.pointLightCount === MAX_POINT_LIGHTS && this.pointLightEvictedDistSq < Infinity) {
        const cutDist = Math.sqrt(this.pointLightEvictedDistSq);
        const band = Math.min(18, Math.max(6, cutDist * 0.25));
        const fadeStart = Math.max(0, cutDist - band);
        const fadeStartSq = fadeStart * fadeStart;
        const invBand = 1 / band;
        for (let k = 0; k < MAX_POINT_LIGHTS; k++) {
          const ld2 = this.pointLightDistSq[k];
          if (ld2 > fadeStartSq) {
            const t = Math.max(0, Math.min(1, (cutDist - Math.sqrt(ld2)) * invBand));
            this.pointLightCol[k * 4 + 3] *= t * t * (3 - 2 * t);
          }
        }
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
      if (i === hideLocalSlot) {
        // First-person viewmodel for equipped tool so players see active weapon & swing/lunge feedback
        const fpTool = world.getEquippedToolId(i);
        if (fpTool !== 0) {
          const yaw = world.pYaw[i];
          const pitch = clamp(world.pPitch[i], -1.15, 1.25);
          const cy = Math.cos(yaw), siny = Math.sin(yaw);
          const cp = Math.cos(pitch), sp = Math.sin(pitch);
          const fx = siny * cp, fy = sp, fz = cy * cp;
          const rx = -cy, rz = siny;
          const fpLook = world.pLook[i];
          const fpSy = fpLook ? fpLook.h : 1;
          let fpRootY = 0;
          if (fpLook && fpLook.anim) {
            if (this.lookAnimSrc[i] !== fpLook || this.lookAnimList !== world.customAnims) {
              if (this.lookAnimList !== world.customAnims) this.lookAnimSrc.fill(null);
              this.lookAnimList = world.customAnims;
              this.lookAnimSrc[i] = fpLook;
              this.lookAnimRef[i] = findAnimation(world.customAnims, fpLook.anim);
            }
            const fpAnim = this.lookAnimRef[i];
            if (fpAnim && sampleAnimation(fpAnim, world.simTime - world.pLookAnimStart[i], this.animPose)) {
              fpRootY = this.animPose[10] * fpSy;
            }
          }
          const seatDrop = world.pSeatedBrick[i] >= 0 ? 1.35 * fpSy : 0;
          const eyeX = world.pPosX[i], eyeY = world.pPosY[i] + 4.45 * fpSy + fpRootY - seatDrop, eyeZ = world.pPosZ[i];
          const lungeBoost = world.pLungeTimer[i] > 0 ? 0.55 : 0;
          const swingAng = world.pSwingTimer[i] > 0 ? -0.95 + (1 - world.pSwingTimer[i] / 0.28) * 1.45 : 0;
          const vx = eyeX + fx * (1.25 + lungeBoost) + rx * 0.62;
          const vy = eyeY + fy * (1.25 + lungeBoost) - 0.52;
          const vz = eyeZ + fz * (1.25 + lungeBoost) + rz * 0.62;
          this.beginTool(vx, vy, vz, -pitch + swingAng, yaw);
          if (fpTool === TOOL_SWORD) this.pushToolSword(world.pLungeTimer[i] > 0);
          else if (fpTool === TOOL_ROCKET) this.pushToolRocket();
          else if (fpTool === TOOL_SLINGSHOT) this.pushToolSlingshot();
          else if (fpTool === TOOL_BOMB) this.pushToolBomb(world.simTime);
          else if (fpTool === TOOL_SNOWBALL) this.pushToolSnowball();
          else if (fpTool >= TOOL_CUSTOM_BASE) {
            const cdef = world.getCustomToolDef(fpTool);
            if (cdef) this.pushCustomTool(cdef, world.pLungeTimer[i] > 0, world.simTime);
          }
        }
        continue;
      }

      const ao = i * AVATAR_BYTES;
      // Place-scripted look overrides (colors, scale, hidden items, animation, accessories); null = own avatar
      const look = world.pLook[i];
      const lc = look ? look.colors : null;
      const headRGB = getBrickRGB(lc && lc[0] >= 0 ? lc[0] : world.pAvatar[ao + 0]);
      const torsoRGB = getBrickRGB(lc && lc[1] >= 0 ? lc[1] : world.pAvatar[ao + 1]);
      const leftArmRGB = getBrickRGB(lc && lc[2] >= 0 ? lc[2] : world.pAvatar[ao + 2]);
      const rightArmRGB = getBrickRGB(lc && lc[3] >= 0 ? lc[3] : world.pAvatar[ao + 3]);
      const leftLegRGB = getBrickRGB(lc && lc[4] >= 0 ? lc[4] : world.pAvatar[ao + 4]);
      const rightLegRGB = getBrickRGB(lc && lc[5] >= 0 ? lc[5] : world.pAvatar[ao + 5]);
      const faceStyle = world.pAvatar[ao + 6];
      const hatId = look && look.hideHat ? 0 : world.pAvatar[ao + 7];
      const showCustomShirt = world.pHasCustomTShirt[i] && !(look && look.hideShirt);
      const tshirtId = world.pHasCustomTShirt[i] || (look && look.hideShirt) ? 0 : world.pAvatar[ao + 8];

      const px = world.pPosX[i];
      const pyBase = world.pPosY[i];
      const pz = world.pPosZ[i];
      const yaw = world.pYaw[i];
      const sy = world.pSquashY[i] * (look ? look.h : 1);
      const sxz = (1 / Math.sqrt(Math.max(0.6, world.pSquashY[i]))) * (look ? look.w : 1);
      let animOn = false;
      if (look && look.anim) {
        // Resolve the name only when the look or the animation list changes (findAnimation lowercases strings)
        if (this.lookAnimSrc[i] !== look || this.lookAnimList !== world.customAnims) {
          if (this.lookAnimList !== world.customAnims) this.lookAnimSrc.fill(null);
          this.lookAnimList = world.customAnims;
          this.lookAnimSrc[i] = look;
          this.lookAnimRef[i] = findAnimation(world.customAnims, look.anim);
        }
        const anim = this.lookAnimRef[i];
        if (anim) animOn = sampleAnimation(anim, world.simTime - world.pLookAnimStart[i], this.animPose);
      }
      const pose = this.animPose;
      const isSeated = world.pSeatedBrick[i] >= 0;
      const py = (animOn ? pyBase + pose[10] * sy : pyBase) - (isSeated ? 1.35 * sy : 0); // pose[10] = rootY
      const cullK = look && look.acc.length > 0 ? 3 : 1; // accessories can reach past the body box
      if (
        hasFrustum &&
        !this.aabbInFrustumFast(px, py + 3.5 * sy, pz, 4.0 * sxz * cullK, 4.5 * sy * cullK, 4.0 * sxz * cullK, this.frustumPlanes) &&
        !(hasShadowFrustum && this.aabbInFrustumFast(px, py + 3.5 * sy, pz, 4.0 * sxz * cullK, 4.5 * sy * cullK, 4.0 * sxz * cullK, this.shadowFrustumPlanes)) &&
        !(hasNearShadowFrustum && this.aabbInFrustumFast(px, py + 3.5 * sy, pz, 4.0 * sxz * cullK, 4.5 * sy * cullK, 4.0 * sxz * cullK, this.nearShadowFrustumPlanes))
      ) {
        this.lastCulledCount++;
        continue;
      }
      const flash = world.pHitFlash[i] > 0 ? 0.65 : 0.0;

      const cy = Math.cos(yaw);
      const siny = Math.sin(yaw);

      const spd = Math.hypot(world.pVelX[i], world.pVelZ[i]);
      const moveAmt = Math.min(1, spd / 12);
      const phase = world.pAnimPhase[i];
      let legSwing = Math.sin(phase) * 0.78 * moveAmt;
      let leftArmRot = -legSwing * 0.9;
      let rightArmRot = legSwing * 0.9;

      let lLegA = legSwing, rLegA = -legSwing, lArmR = 0, rArmR = 0, lLegR = 0, rLegR = 0, headPitch = 0, headYaw = 0;
      if (isSeated) {
        lLegA = -1.48;
        rLegA = -1.48;
        lLegR = -0.06;
        rLegR = 0.06;
        leftArmRot = -1.15;
        rightArmRot = -1.15;
      } else if (world.pClimbing[i]) {
        legSwing = Math.sin(phase * 1.4) * 0.65;
        lLegA = legSwing;
        rLegA = -legSwing;
        leftArmRot = -2.3 + Math.sin(phase * 1.4) * 0.55;
        rightArmRot = -2.3 - Math.sin(phase * 1.4) * 0.55;
      } else if (world.pSwimming[i]) {
        const swimP = phase * 1.45 + world.simTime * 3.8;
        leftArmRot = -2.05 + Math.sin(swimP) * 0.72;
        rightArmRot = -2.05 - Math.sin(swimP) * 0.72;
        lArmR = -0.35;
        rArmR = 0.35;
        lLegA = Math.sin(swimP * 1.5) * 0.55;
        rLegA = -Math.sin(swimP * 1.5) * 0.55;
      } else if (!world.pGrounded[i]) {
        leftArmRot = -2.45;
        rightArmRot = -2.45;
        lLegA = 0.28;
        rLegA = -0.28;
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

      if (!animOn && !isSeated && !world.pClimbing[i] && !world.pSwimming[i] && world.pGrounded[i]) {
        const emote = world.pEmote[i];
        if (emote === EMOTE_WAVE) {
          const wv = world.simTime * 8.0;
          rightArmRot = -2.85;
          rArmR = 0.28 + Math.sin(wv) * 0.35;
          headYaw = Math.sin(wv * 0.5) * 0.12;
        } else if (emote === EMOTE_DANCE) {
          const dn = world.simTime * 7.5;
          leftArmRot = -1.35 + Math.sin(dn) * 0.85;
          rightArmRot = -1.35 - Math.sin(dn) * 0.85;
          lArmR = -0.35 - Math.abs(Math.sin(dn)) * 0.25;
          rArmR = 0.35 + Math.abs(Math.sin(dn)) * 0.25;
          lLegA = Math.sin(dn) * 0.32;
          rLegA = -Math.sin(dn) * 0.32;
          headYaw = Math.sin(dn * 0.5) * 0.22;
        }
      }

      // Custom animation replaces the procedural pose (ANIM_CHANNELS order; swing + = forward, raise + = outward)
      if (animOn) {
        const D = Math.PI / 180;
        headPitch = pose[0] * D; headYaw = pose[1] * D;
        leftArmRot = -pose[2] * D; lArmR = -pose[3] * D;
        rightArmRot = -pose[4] * D; rArmR = pose[5] * D;
        lLegA = -pose[6] * D; lLegR = -pose[7] * D;
        rLegA = -pose[8] * D; rLegR = pose[9] * D;
      }

      // Torso
      const torsoY = py + 3.0 * sy;
      this.pushBrick(
        true,
        px, torsoY, pz,
        0, yaw, 0,
        2.0 * sxz, 2.0 * sy, 1.0 * sxz,
        torsoRGB[0] + (1.0 - torsoRGB[0]) * flash,
        torsoRGB[1] + (1.0 - torsoRGB[1]) * flash,
        torsoRGB[2] + (1.0 - torsoRGB[2]) * flash,
        1.0,
        tshirtId > 0 ? MAT_TSHIRT : MAT_SMOOTH,
        tshirtId > 0 ? tshirtId : 2.0 * sxz
      );

      // Custom 16×16 / 32×32 pixel-art T-Shirt over the whole chest
      if (showCustomShirt) {
        this.pushCustomTShirt(world.pCustomTShirt, i * SHIRT_MAX_PX, world.pShirtRes[i], px, torsoY, pz, yaw, cy, siny, sxz, sy);
      }

      // Head
      const headY = py + 4.58 * sy;
      const hr = headRGB[0] + (1.0 - headRGB[0]) * flash;
      const hg = headRGB[1] + (1.0 - headRGB[1]) * flash;
      const hb = headRGB[2] + (1.0 - headRGB[2]) * flash;
      this.pushHead(
        px, headY, pz,
        headPitch, yaw + headYaw, 0,
        1.18 * sxz, 1.18 * sy, 1.18 * sxz,
        hr, hg, hb,
        faceStyle, flash
      );

      // Procedural Hat / Accessory (follows head yaw only: pushHat's frame has no pitch)
      if (hatId > 0) {
        const hs = this.headRGBScratch;
        hs[0] = hr; hs[1] = hg; hs[2] = hb;
        const hyaw = yaw + headYaw;
        this.pushHat(hatId, px, headY, pz, hyaw, headYaw === 0 ? cy : Math.cos(hyaw), headYaw === 0 ? siny : Math.sin(hyaw), sxz, sy, world.simTime, hs);
      }

      // Accessories on the head (head yaw + pitch) and torso
      if (look && look.acc.length > 0) {
        this.pushPartAccessories(world, look.acc, 'head', px, headY, pz, yaw + headYaw, headPitch, 0, sxz, sy);
        this.pushPartAccessories(world, look.acc, 'torso', px, torsoY, pz, yaw, 0, 0, sxz, sy);
      }

      // Limbs (pitch + roll, body scale); limb accessories ride each limb's frame
      this.pushR6Limb(px, py, pz, yaw, cy, siny, -0.5, 2.0, 1.0, 2.0, lLegA, leftLegRGB, flash, lLegR, sxz, sy);
      if (look) this.pushPartAccessories(world, look.acc, 'leftLeg', this.limbCx, this.limbCy, this.limbCz, yaw, lLegA, lLegR, sxz, sy);
      this.pushR6Limb(px, py, pz, yaw, cy, siny, 0.5, 2.0, 1.0, 2.0, rLegA, rightLegRGB, flash, rLegR, sxz, sy);
      if (look) this.pushPartAccessories(world, look.acc, 'rightLeg', this.limbCx, this.limbCy, this.limbCz, yaw, rLegA, rLegR, sxz, sy);
      this.pushR6Limb(px, py, pz, yaw, cy, siny, -1.5, 3.85, 0.92, 1.96, leftArmRot, leftArmRGB, flash, lArmR, sxz, sy);
      if (look) this.pushPartAccessories(world, look.acc, 'leftArm', this.limbCx, this.limbCy, this.limbCz, yaw, leftArmRot, lArmR, sxz, sy);
      this.pushR6Limb(px, py, pz, yaw, cy, siny, 1.5, 3.85, 0.92, 1.96, rightArmRot, rightArmRGB, flash, rArmR, sxz, sy);

      // Equipped tool at the right fist (pivot - 1.82 along the arm = center - 0.90); tool follows arm pitch, not roll
      if (tool !== 0) {
        const hx = this.limbCx - 0.90 * this.limbYx * sy;
        const hy = this.limbCy - 0.90 * this.limbYy * sy;
        const hz = this.limbCz - 0.90 * this.limbYz * sy;

        // Tool frame = the fist, rotated with the arm: +y up, +z forward when the arm points forward.
        this.beginTool(hx, hy, hz, rightArmRot + Math.PI * 0.5, yaw);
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
      if (look) this.pushPartAccessories(world, look.acc, 'rightArm', this.limbCx, this.limbCy, this.limbCz, yaw, rightArmRot, rArmR, sxz, sy);

      // Spawn protection ForceField aura (translucent sphere -> shared sphereTransp batch for WebGL2 + WebGPU parity)
      if (world.pSpawnProtect[i] > 0) {
        const spPulse = 0.5 + 0.5 * Math.sin(world.simTime * 6.0);
        const spFade = Math.min(1, world.pSpawnProtect[i] * 2.0);
        const spAlpha = (0.16 + 0.06 * spPulse) * spFade;
        const spScale = 1.0 + 0.025 * spPulse;
        this.pushSphere(
          px, py + 2.85 * sy, pz,
          4.8 * sxz * spScale, 6.2 * sy * spScale, 4.8 * sxz * spScale,
          0.38, 0.78, 1.0, spAlpha,
          MAT_NEON
        );
      }

      // Soft contact shadow disc (isolated batch rendered before water/glass; aligns to ramps & scale)
      if (world.pGrounded[i] && !world.pSwimming[i] && world.pSeatedBrick[i] < 0) {
        let csRx = 0, csRy = yaw, csRz = 0;
        let csSx = 2.1 * sxz, csSz = 1.6 * sxz;
        const stood = world.pStandingBrick[i];
        if (stood >= 0 && world.bActive[stood] && world.bShape[stood] === SHAPE_WEDGE) {
          const rot = world.bRotY[stood] & 3;
          const whx = (rot & 1) ? world.bHalfZ[stood] : world.bHalfX[stood];
          const whz = (rot & 1) ? world.bHalfX[stood] : world.bHalfZ[stood];
          const slopeRun = (rot & 1) ? whx * 2 : whz * 2;
          const slope = Math.atan2(world.bHalfY[stood] * 2, Math.max(0.001, slopeRun));
          csRy = 0;
          csSx = 1.9 * sxz;
          csSz = 1.9 * sxz;
          if (rot === 0) csRx = -slope;
          else if (rot === 2) csRx = slope;
          else if (rot === 1) csRz = slope;
          else csRz = -slope;
        }
        this.pushContactShadow(px, pyBase + 0.04, pz, csRx, csRy, csRz, csSx, 0.04, csSz);
      }
    }

    // 3b. Humanoid NPCs: same R6 rig as players (enemies: green skin + sword), zero per-frame allocation
    for (let n = 0; n < world.npcCount; n++) {
      if (!world.nActive[n] || world.nHp[n] <= 0) continue;
      const px = world.nPosX[n], py = world.nPosY[n], pz = world.nPosZ[n];
      if (
        hasFrustum &&
        !this.aabbInFrustumFast(px, py + 3.0, pz, 3.5, 4.0, 3.5, this.frustumPlanes) &&
        !(hasShadowFrustum && this.aabbInFrustumFast(px, py + 3.0, pz, 3.5, 4.0, 3.5, this.shadowFrustumPlanes)) &&
        !(hasNearShadowFrustum && this.aabbInFrustumFast(px, py + 3.0, pz, 3.5, 4.0, 3.5, this.nearShadowFrustumPlanes))
      ) {
        this.lastCulledCount++;
        continue;
      }
      const enemy = world.nMode[n] === NPC_ENEMY;
      const skin = enemy ? BRICK_COLOR.BRIGHT_GREEN : BRICK_COLOR.BRIGHT_YELLOW;
      const legs = enemy ? BRICK_COLOR.REDDISH_BROWN : BRICK_COLOR.DARK_GREEN;
      const torso = getBrickRGB(world.nColor[n]);
      const fl = world.nHitFlash[n] > 0 ? 0.65 : 0.0;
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
        this.pushContactShadow(px, py + 0.04, pz, 0, yaw, 0, 2.1, 0.04, 1.6);
      }
    }

    // 4. Dynamic Rigid-Body Debris Pool
    for (let i = 0; i < MAX_DEBRIS; i++) {
      if (!world.dActive[i]) continue;
      if (hasFrustum) {
        const rad = Math.hypot(world.dHalfX[i], world.dHalfY[i], world.dHalfZ[i]) + 0.5;
        if (
          !this.aabbInFrustumFast(world.dPosX[i], world.dPosY[i], world.dPosZ[i], rad, rad, rad, this.frustumPlanes) &&
          !(hasShadowFrustum && this.aabbInFrustumFast(world.dPosX[i], world.dPosY[i], world.dPosZ[i], rad, rad, rad, this.shadowFrustumPlanes)) &&
          !(hasNearShadowFrustum && this.aabbInFrustumFast(world.dPosX[i], world.dPosY[i], world.dPosZ[i], rad, rad, rad, this.nearShadowFrustumPlanes))
        ) {
          this.lastCulledCount++;
          continue;
        }
      }
      const qo = i * 4;
      const dMat = world.dMat[i];
      if (dMat === MAT_HEAD) {
        if (this.headCount < this.maxHeadInst) {
          const ho = this.headCount * INSTANCE_FLOATS;
          mat4FromPosQuatScale(
            this.heads, ho,
            world.dPosX[i], world.dPosY[i], world.dPosZ[i],
            world.dQuat[qo], world.dQuat[qo + 1], world.dQuat[qo + 2], world.dQuat[qo + 3],
            world.dHalfX[i] * 2, world.dHalfY[i] * 2, world.dHalfZ[i] * 2
          );
          this.heads[ho + 16] = world.dColR[i];
          this.heads[ho + 17] = world.dColG[i];
          this.heads[ho + 18] = world.dColB[i];
          this.heads[ho + 19] = 1.0;
          this.heads[ho + 20] = MAT_HEAD;
          this.heads[ho + 21] = world.dParam[i];
          this.heads[ho + 22] = 0.0;
          this.heads[ho + 23] = 0.0;
          this.headCount++;
          const owner = world.dOwnerSlot[i];
          if (owner >= 0 && owner < MAX_PLAYERS) {
            const look = world.pLook[owner];
            const hatId = look && look.hideHat ? 0 : world.pAvatar[owner * AVATAR_BYTES + 7];
            const hasHeadAcc = !!(look && look.acc.length > 0);
            if (hatId > 0 || hasHeadAcc) {
              const qx = world.dQuat[qo], qy = world.dQuat[qo + 1], qz = world.dQuat[qo + 2], qw = world.dQuat[qo + 3];
              const sinP = clamp(2 * (qw * qx - qy * qz), -1, 1);
              const rPitch = Math.asin(sinP);
              const rYaw = Math.abs(sinP) > 0.9999
                ? Math.atan2(-2 * (qx * qz - qw * qy), 1 - 2 * (qy * qy + qz * qz))
                : Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qx * qx + qy * qy));
              const rRoll = Math.abs(sinP) > 0.9999
                ? 0
                : Math.atan2(2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz));
              const sxz = (world.dHalfX[i] * 2) / 1.18;
              const sy = (world.dHalfY[i] * 2) / 1.18;
              if (hatId > 0) {
                const hs = this.headRGBScratch;
                hs[0] = world.dColR[i]; hs[1] = world.dColG[i]; hs[2] = world.dColB[i];
                this.pushHat(hatId, world.dPosX[i], world.dPosY[i], world.dPosZ[i], rYaw, Math.cos(rYaw), Math.sin(rYaw), sxz, sy, world.simTime, hs);
              }
              if (hasHeadAcc && look) {
                this.pushPartAccessories(world, look.acc, 'head', world.dPosX[i], world.dPosY[i], world.dPosZ[i], rYaw, rPitch, rRoll, sxz, sy);
              }
            }
          }
        }
      } else {
        this.pushBrickQuat(
          world.dPosX[i], world.dPosY[i], world.dPosZ[i],
          world.dQuat[qo], world.dQuat[qo + 1], world.dQuat[qo + 2], world.dQuat[qo + 3],
          world.dHalfX[i] * 2, world.dHalfY[i] * 2, world.dHalfZ[i] * 2,
          world.dColR[i], world.dColG[i], world.dColB[i], 1.0,
          dMat, true, dMat === MAT_TSHIRT ? world.dParam[i] : undefined
        );
        const owner = world.dOwnerSlot[i];
        if (owner >= 0 && owner < MAX_PLAYERS) {
          const look = world.pLook[owner];
          const needCustomShirt = dMat === MAT_SMOOTH && world.dParam[i] === 255 && world.pHasCustomTShirt[owner] && !(look && look.hideShirt);
          const hasTorsoAcc = !!(look && look.acc.length > 0);
          if (needCustomShirt || hasTorsoAcc) {
            const qx = world.dQuat[qo], qy = world.dQuat[qo + 1], qz = world.dQuat[qo + 2], qw = world.dQuat[qo + 3];
            const sinP = clamp(2 * (qw * qx - qy * qz), -1, 1);
            const rPitch = Math.asin(sinP);
            const rYaw = Math.abs(sinP) > 0.9999
              ? Math.atan2(-2 * (qx * qz - qw * qy), 1 - 2 * (qy * qy + qz * qz))
              : Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qx * qx + qy * qy));
            const rRoll = Math.abs(sinP) > 0.9999
              ? 0
              : Math.atan2(2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz));
            const sxz = world.dHalfX[i];
            const sy = world.dHalfY[i];
            if (needCustomShirt) {
              this.pushCustomTShirt(world.pCustomTShirt, owner * SHIRT_MAX_PX, world.pShirtRes[owner], world.dPosX[i], world.dPosY[i], world.dPosZ[i], rYaw, Math.cos(rYaw), Math.sin(rYaw), sxz, sy, qx, qy, qz, qw, true);
            }
            if (hasTorsoAcc && look) {
              this.pushPartAccessories(world, look.acc, 'torso', world.dPosX[i], world.dPosY[i], world.dPosZ[i], rYaw, rPitch, rRoll, sxz, sy);
            }
          }
        }
      }
    }

    // 5. Active Projectiles
    for (let i = 0; i < MAX_PROJECTILES; i++) {
      if (!world.prActive[i]) continue;
      const t = world.prType[i];
      const x = world.prPosX[i], y = world.prPosY[i], z = world.prPosZ[i];
      if (hasFrustum) {
        const rad = t === PROJ_METEOR ? 2.5 : (t === PROJ_LAVA ? 1.8 : 1.2);
        if (
          !this.aabbInFrustumFast(x, y, z, rad, rad, rad, this.frustumPlanes) &&
          !(hasShadowFrustum && this.aabbInFrustumFast(x, y, z, rad, rad, rad, this.shadowFrustumPlanes)) &&
          !(hasNearShadowFrustum && this.aabbInFrustumFast(x, y, z, rad, rad, rad, this.nearShadowFrustumPlanes))
        ) {
          this.lastCulledCount++;
          continue;
        }
      }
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
      if (hasFrustum) {
        const rad = sz + 0.35;
        if (!this.aabbInFrustumFast(world.ptPosX[i], world.ptPosY[i], world.ptPosZ[i], rad, rad, rad, this.frustumPlanes)) {
          this.lastCulledCount++;
          continue;
        }
      }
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
    let skipBrickSort = false;
    let skipWedgeSort = false;
    let skipSphereSort = false;
    let skipCylSort = false;
    let skipCwSort = false;
    let pureBrick = false;
    let pureWedge = false;
    let pureSphere = false;
    let pureCyl = false;
    let pureCw = false;

    if (camX !== undefined && camY !== undefined && camZ !== undefined) {
      // Global back-to-front sort of brickTransp so dynamic transparents (particles, acid, moving glass)
      // blend in true depth order with static transparent bricks; lazily snapshot static prefix when mixed.
      pureBrick = this.brickTranspCount === this.staticBrickTranspCount;
      skipBrickSort = staticHit && camSortUnchanged && pureBrick && this.lastTranspBrickSortedPure;
      if (!skipBrickSort && this.brickTranspCount > 1) {
        if (!pureBrick && this.staticBrickTranspCount > 0 && !this.cachedTranspBrickValid) {
          const fl = this.staticBrickTranspCount * INSTANCE_FLOATS;
          this.cachedVisibleTranspBrick = this.ensureTranspCacheBuf(this.cachedVisibleTranspBrick, fl);
          const dst = this.cachedVisibleTranspBrick;
          const src = this.brickTransp;
          for (let k = 0; k < fl; k++) dst[k] = src[k];
          this.cachedTranspBrickValid = true;
        }
        this.sortBatchBackToFront(this.brickTransp, this.brickTranspCount, camX, camY, camZ);
      }
      this.lastTranspBrickSortedPure = pureBrick;

      pureWedge = this.wedgeTranspCount === this.staticWedgeTranspCount;
      skipWedgeSort = staticHit && camSortUnchanged && pureWedge && this.lastTranspWedgeSortedPure;
      if (!skipWedgeSort && this.wedgeTranspCount > 1) {
        if (!pureWedge && this.staticWedgeTranspCount > 0 && !this.cachedTranspWedgeValid) {
          const fl = this.staticWedgeTranspCount * INSTANCE_FLOATS;
          this.cachedVisibleTranspWedge = this.ensureTranspCacheBuf(this.cachedVisibleTranspWedge, fl);
          const dst = this.cachedVisibleTranspWedge;
          const src = this.wedgeTransp;
          for (let k = 0; k < fl; k++) dst[k] = src[k];
          this.cachedTranspWedgeValid = true;
        }
        this.sortBatchBackToFront(this.wedgeTransp, this.wedgeTranspCount, camX, camY, camZ);
      }
      this.lastTranspWedgeSortedPure = pureWedge;

      pureSphere = this.sphereTranspCount === this.staticSphereTranspCount;
      skipSphereSort = staticHit && camSortUnchanged && pureSphere && this.lastTranspSphereSortedPure;
      if (!skipSphereSort && this.sphereTranspCount > 1) {
        if (!pureSphere && this.staticSphereTranspCount > 0 && !this.cachedTranspSphereValid) {
          const fl = this.staticSphereTranspCount * INSTANCE_FLOATS;
          this.cachedVisibleTranspSphere = this.ensureTranspCacheBuf(this.cachedVisibleTranspSphere, fl);
          const dst = this.cachedVisibleTranspSphere;
          const src = this.sphereTransp;
          for (let k = 0; k < fl; k++) dst[k] = src[k];
          this.cachedTranspSphereValid = true;
        }
        this.sortBatchBackToFront(this.sphereTransp, this.sphereTranspCount, camX, camY, camZ);
      }
      this.lastTranspSphereSortedPure = pureSphere;

      pureCyl = this.cylTranspCount === this.staticCylTranspCount;
      skipCylSort = staticHit && camSortUnchanged && pureCyl && this.lastTranspCylSortedPure;
      if (!skipCylSort && this.cylTranspCount > 1) {
        if (!pureCyl && this.staticCylTranspCount > 0 && !this.cachedTranspCylValid) {
          const fl = this.staticCylTranspCount * INSTANCE_FLOATS;
          this.cachedVisibleTranspCyl = this.ensureTranspCacheBuf(this.cachedVisibleTranspCyl, fl);
          const dst = this.cachedVisibleTranspCyl;
          const src = this.cylTransp;
          for (let k = 0; k < fl; k++) dst[k] = src[k];
          this.cachedTranspCylValid = true;
        }
        this.sortBatchBackToFront(this.cylTransp, this.cylTranspCount, camX, camY, camZ);
      }
      this.lastTranspCylSortedPure = pureCyl;

      pureCw = this.cwTranspCount === this.staticCwTranspCount;
      skipCwSort = staticHit && camSortUnchanged && pureCw && this.lastTranspCwSortedPure;
      if (!skipCwSort && this.cwTranspCount > 1) {
        if (!pureCw && this.staticCwTranspCount > 0 && !this.cachedTranspCwValid) {
          const fl = this.staticCwTranspCount * INSTANCE_FLOATS;
          this.cachedVisibleTranspCw = this.ensureTranspCacheBuf(this.cachedVisibleTranspCw, fl);
          const dst = this.cachedVisibleTranspCw;
          const src = this.cwTransp;
          for (let k = 0; k < fl; k++) dst[k] = src[k];
          this.cachedTranspCwValid = true;
        }
        this.sortBatchBackToFront(this.cwTransp, this.cwTranspCount, camX, camY, camZ);
      }
      this.lastTranspCwSortedPure = pureCw;

      this.lastSortCamX = camX;
      this.lastSortCamY = camY;
      this.lastSortCamZ = camZ;
    } else {
      this.lastTranspBrickSortedPure = false;
      this.lastTranspWedgeSortedPure = false;
      this.lastTranspSphereSortedPure = false;
      this.lastTranspCylSortedPure = false;
      this.lastTranspCwSortedPure = false;
    }

    // Contact shadows render in their own dedicated pass before brickTransp so water/glass always sort over them.

    // Translucent dirty version tracking (enables zero-upload / tail-only upload on GPU)
    const brickPrefixUnchanged = staticHit && skipBrickSort;
    if (!brickPrefixUnchanged) {
      this.staticBrickTranspVersion = (this.staticBrickTranspVersion + 1) | 0;
    }
    if (!(brickPrefixUnchanged && pureBrick && this.lastBrickTranspCount === this.brickTranspCount)) {
      this.brickTranspVersion = (this.brickTranspVersion + 1) | 0;
    }
    if (!(staticHit && skipWedgeSort && pureWedge && this.lastWedgeTranspCount === this.wedgeTranspCount)) {
      this.wedgeTranspVersion = (this.wedgeTranspVersion + 1) | 0;
    }
    if (!(staticHit && skipSphereSort && pureSphere && this.lastSphereTranspCount === this.sphereTranspCount)) {
      this.sphereTranspVersion = (this.sphereTranspVersion + 1) | 0;
    }
    if (!(staticHit && skipCylSort && pureCyl && this.lastCylTranspCount === this.cylTranspCount)) {
      this.cylTranspVersion = (this.cylTranspVersion + 1) | 0;
    }
    if (!(staticHit && skipCwSort && pureCw && this.lastCwTranspCount === this.cwTranspCount)) {
      this.cwTranspVersion = (this.cwTranspVersion + 1) | 0;
    }
    this.lastBrickTranspCount = this.brickTranspCount;
    this.lastWedgeTranspCount = this.wedgeTranspCount;
    this.lastSphereTranspCount = this.sphereTranspCount;
    this.lastCylTranspCount = this.cylTranspCount;
    this.lastCwTranspCount = this.cwTranspCount;
  }
}
