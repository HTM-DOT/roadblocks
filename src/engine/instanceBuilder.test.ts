import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WorldState,
  MAX_BRICKS,
  MAT_STUDDED,
  MAT_SMOOTH,
  MAT_NEON,
  MAT_WATER,
  SHAPE_BOX,
  SHAPE_WEDGE,
  SHAPE_CYLINDER,
  SHAPE_SPHERE,
  SHAPE_CORNER_WEDGE,
  BF_SOLID,
  BF_DYNAMIC,
  BF_MOVING,
  BF_BURNING,
  BF_VANISHING,
  BF_SPLEEF,
  NPC_ENEMY,
  PROJ_ROCKET,
  PROJ_BOMB,
  TOOL_SWORD,
  TOOL_ROCKET,
} from './physics';
import {
  RenderBatches,
  INSTANCE_FLOATS,
  INSTANCE_BYTES,
  MAX_BRICK_INST,
  MAX_TRANSP_INST,
  MAX_WEDGE_INST,
  MAX_WEDGE_TRANSP_INST,
  MAX_SPHERE_INST,
  MAX_SPHERE_TRANSP_INST,
  MAX_CYL_TRANSP_INST,
  MAX_CW_TRANSP_INST,
  MAX_STATIC_SPHERE_INST,
  MAX_STATIC_PROP_INST,
  MAX_PROP_INST,
  MAX_POINT_LIGHTS,
  PROP_MESH_COUNT,
  PROP_CYL,
  PROP_CORNER_WEDGE,
  PROP_SPHERE,
} from './instanceBuilder';
import {
  mat4Perspective,
  mat4LookAt,
  mat4Multiply,
  mat4Ortho,
  mat4FromPosEulerScale,
  mat4FromPosQuatScale,
} from './math';
import { AVATAR_BYTES } from './avatar';
import { ATMOSPHERE_PRESETS, cloneAtmosphere, lerpAtmosphereInPlace } from './atmosphere';
import { WebGL2FallbackRenderer } from './rendererWebGL2';
import { WebGPURenderer } from './rendererWebGPU';
import { GraphicsLayer } from './rendererLayer';

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeCamera(
  camX: number, camY: number, camZ: number,
  targetX: number, targetY: number, targetZ: number
) {
  const proj = new Float32Array(16);
  const view = new Float32Array(16);
  const vp = new Float32Array(16);
  mat4Perspective(proj, (65 * Math.PI) / 180, 16 / 9, 0.25, 1800, false);
  mat4LookAt(view, camX, camY, camZ, targetX, targetY, targetZ, 0, 1, 0);
  mat4Multiply(vp, proj, view);

  const lProj = new Float32Array(16);
  const lView = new Float32Array(16);
  const lvp = new Float32Array(16);
  mat4Ortho(lProj, -80, 80, -80, 80, -200, 250, false);
  mat4LookAt(lView, targetX + 60, targetY + 110, targetZ + 55, targetX, targetY, targetZ, 0, 1, 0);
  mat4Multiply(lvp, lProj, lView);

  return { vp, lvp, camX, camY, camZ };
}

// Reference HEAD implementation for brick culling, matrix emission, and point lights.
// Used to verify 100% behavioral equivalence of the spatial-chunked builder.
interface RefBrickOutput {
  brickOpaque: number[][];
  brickTransp: number[][];
  wedgeOpaque: number[][];
  wedgeTransp: number[][];
  spheres: number[][];
  sphereTransp: number[][];
  cylTransp: number[][];
  cwTransp: number[][];
  props: number[][][];
  pointLights: { pos: number[]; col: number[]; d2: number }[];
  culledCount: number;
}

function extractRefPlanes(vp: Float32Array): Float32Array {
  const p = new Float32Array(24);
  p[0] = vp[3] + vp[0];  p[1] = vp[7] + vp[4];  p[2] = vp[11] + vp[8];  p[3] = vp[15] + vp[12];
  p[4] = vp[3] - vp[0];  p[5] = vp[7] - vp[4];  p[6] = vp[11] - vp[8];  p[7] = vp[15] - vp[12];
  p[8] = vp[3] + vp[1];  p[9] = vp[7] + vp[5];  p[10] = vp[11] + vp[9]; p[11] = vp[15] + vp[13];
  p[12] = vp[3] - vp[1]; p[13] = vp[7] - vp[5]; p[14] = vp[11] - vp[9]; p[15] = vp[15] - vp[13];
  p[16] = vp[3] + vp[2]; p[17] = vp[7] + vp[6]; p[18] = vp[11] + vp[10]; p[19] = vp[15] + vp[14];
  p[20] = vp[3] - vp[2]; p[21] = vp[7] - vp[6]; p[22] = vp[11] - vp[10]; p[23] = vp[15] - vp[14];
  return p;
}

function refAabbInFrustum(
  cx: number, cy: number, cz: number,
  hx: number, hy: number, hz: number,
  p: Float32Array
): boolean {
  for (let i = 0; i < 24; i += 4) {
    const a = p[i], b = p[i + 1], c = p[i + 2], d = p[i + 3];
    const r = hx * Math.abs(a) + hy * Math.abs(b) + hz * Math.abs(c);
    if (a * cx + b * cy + c * cz + d < -r) return false;
  }
  return true;
}

function buildReferenceBricks(
  world: WorldState,
  viewProj?: Float32Array,
  camX?: number,
  camY?: number,
  camZ?: number,
  lightViewProj?: Float32Array
): RefBrickOutput {
  let evictedDistSq = Infinity;
  const out: RefBrickOutput = {
    brickOpaque: [],
    brickTransp: [],
    wedgeOpaque: [],
    wedgeTransp: [],
    spheres: [],
    sphereTransp: [],
    cylTransp: [],
    cwTransp: [],
    props: Array.from({ length: PROP_MESH_COUNT }, () => []),
    pointLights: [],
    culledCount: 0,
  };
  const lightRefX = camX ?? 0;
  const lightRefY = camY ?? 12;
  const lightRefZ = camZ ?? 0;

  const doCull = !!viewProj && world.brickCount > 64;
  const hasShadowFrustum = doCull && !!lightViewProj;
  const frustumPlanes = doCull && viewProj ? extractRefPlanes(viewProj) : null;
  const shadowPlanes = hasShadowFrustum && lightViewProj ? extractRefPlanes(lightViewProj) : null;

  const quakeX = world.quakeIntensity > 0 ? Math.sin(world.simTime * 42) * world.quakeIntensity : 0;
  const quakeZ = world.quakeIntensity > 0 ? Math.cos(world.simTime * 37) * world.quakeIntensity : 0;
  const tmp = new Float32Array(24);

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
    const hasQuat = isDyn || Math.abs(qx) > 1e-4 || Math.abs(qy) > 1e-4 || Math.abs(qz) > 1e-4;
    const a = world.bAlpha[i];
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

    if (mat === MAT_NEON) {
      const maxH = Math.max(hx, hy, hz);
      const radius = Math.min(36, Math.max(10, maxH * 3.5 + 10));
      const dx = cx - lightRefX;
      const dy = cy - lightRefY;
      const dz = cz - lightRefZ;
      const d2 = dx * dx + dy * dy + dz * dz;
      const maxDist = radius + 140;
      if (d2 <= maxDist * maxDist) {
        const baseIntensity = Math.min(1.4, 0.72 + maxH * 0.08);
        const fadeStart = maxDist - 25;
        let intensity = baseIntensity;
        if (d2 > fadeStart * fadeStart) {
          const t = Math.max(0, (maxDist - Math.sqrt(d2)) / 25);
          intensity = baseIntensity * (t * t * (3 - 2 * t));
        }
        if (intensity > 1e-4) {
          const entry = { pos: [cx, cy, cz, radius], col: [r, g, b, intensity], d2 };
          if (out.pointLights.length < MAX_POINT_LIGHTS) {
            out.pointLights.push(entry);
          } else {
            let farIdx = 0;
            for (let k = 1; k < MAX_POINT_LIGHTS; k++) {
              if (out.pointLights[k].d2 > out.pointLights[farIdx].d2) farIdx = k;
            }
            if (d2 < out.pointLights[farIdx].d2) {
              if (out.pointLights[farIdx].d2 < evictedDistSq) evictedDistSq = out.pointLights[farIdx].d2;
              out.pointLights[farIdx] = entry;
            } else if (d2 < evictedDistSq) {
              evictedDistSq = d2;
            }
          }
        }
      }
    }

    if (doCull && frustumPlanes) {
      const ex = (hasQuat ? Math.hypot(hx, hy, hz) : whx) + 0.25;
      const ey = (hasQuat ? Math.hypot(hx, hy, hz) : hy) + 0.25;
      const ez = (hasQuat ? Math.hypot(hx, hy, hz) : whz) + 0.25;
      if (!refAabbInFrustum(cx, cy, cz, ex, ey, ez, frustumPlanes)) {
        const castsVisibleShadow = a >= 0.99 && !!shadowPlanes && refAabbInFrustum(cx, cy, cz, ex, ey, ez, shadowPlanes);
        if (!castsVisibleShadow) {
          out.culledCount++;
          continue;
        }
      }
    }

    const rot = world.bRotY[i] & 3;
    const shape = world.bShape[i];
    const sx = hx * 2, sy = hy * 2, sz = hz * 2;
    const opaque = a >= 0.99;

    const pushMat = (target: number[][], max: number, alphaVal: number) => {
      if (target.length >= max) return;
      tmp[16] = r; tmp[17] = g; tmp[18] = b; tmp[19] = alphaVal;
      tmp[20] = mat; tmp[21] = sx; tmp[22] = sy; tmp[23] = sz;
      target.push(Array.from(tmp));
    };

    if (shape === SHAPE_SPHERE) {
      if (hasQuat) {
        mat4FromPosQuatScale(tmp, 0, cx, cy, cz, qx, qy, qz, qw, sx, sy, sz);
      } else {
        mat4FromPosEulerScale(tmp, 0, cx, cy, cz, 0, 0, 0, sx, sy, sz);
      }
      pushMat(opaque ? out.spheres : out.sphereTransp, opaque ? MAX_STATIC_SPHERE_INST : MAX_SPHERE_TRANSP_INST, a);
    } else if (shape === SHAPE_CYLINDER) {
      if (hasQuat) {
        mat4FromPosQuatScale(tmp, 0, cx, cy, cz, qx, qy, qz, qw, sx, sy, sz);
      } else {
        mat4FromPosEulerScale(tmp, 0, cx, cy, cz, 0, rot * (Math.PI * 0.5), 0, sx, sy, sz);
      }
      pushMat(opaque ? out.props[PROP_CYL] : out.cylTransp, opaque ? MAX_STATIC_PROP_INST : MAX_CYL_TRANSP_INST, a);
    } else if (shape === SHAPE_CORNER_WEDGE) {
      if (hasQuat) {
        mat4FromPosQuatScale(tmp, 0, cx, cy, cz, qx, qy, qz, qw, sx, sy, sz);
      } else {
        mat4FromPosEulerScale(tmp, 0, cx, cy, cz, 0, rot * (Math.PI * 0.5), 0, sx, sy, sz);
      }
      pushMat(opaque ? out.props[PROP_CORNER_WEDGE] : out.cwTransp, opaque ? MAX_STATIC_PROP_INST : MAX_CW_TRANSP_INST, a);
    } else if (shape === SHAPE_WEDGE) {
      if (hasQuat) {
        mat4FromPosQuatScale(tmp, 0, cx, cy, cz, qx, qy, qz, qw, sx, sy, sz);
      } else {
        mat4FromPosEulerScale(tmp, 0, cx, cy, cz, 0, rot * (Math.PI * 0.5), 0, sx, sy, sz);
      }
      pushMat(opaque ? out.wedgeOpaque : out.wedgeTransp, opaque ? MAX_WEDGE_INST : MAX_WEDGE_TRANSP_INST, a);
    } else {
      if (hasQuat) {
        mat4FromPosQuatScale(tmp, 0, cx, cy, cz, qx, qy, qz, qw, sx, sy, sz);
      } else if (rot !== 0) {
        mat4FromPosEulerScale(tmp, 0, cx, cy, cz, 0, rot * (Math.PI * 0.5), 0, sx, sy, sz);
      } else {
        tmp[0] = sx; tmp[1] = 0; tmp[2] = 0; tmp[3] = 0;
        tmp[4] = 0; tmp[5] = sy; tmp[6] = 0; tmp[7] = 0;
        tmp[8] = 0; tmp[9] = 0; tmp[10] = sz; tmp[11] = 0;
        tmp[12] = cx; tmp[13] = cy; tmp[14] = cz; tmp[15] = 1;
      }
      pushMat(opaque ? out.brickOpaque : out.brickTransp, opaque ? MAX_BRICK_INST : MAX_TRANSP_INST, a);
    }
  }
  if (out.pointLights.length === MAX_POINT_LIGHTS && evictedDistSq < Infinity) {
    const cutDist = Math.sqrt(evictedDistSq);
    const band = Math.min(18, Math.max(6, cutDist * 0.25));
    const fadeStart = Math.max(0, cutDist - band);
    const fadeStartSq = fadeStart * fadeStart;
    const invBand = 1 / band;
    for (let k = 0; k < MAX_POINT_LIGHTS; k++) {
      const ld2 = out.pointLights[k].d2;
      if (ld2 > fadeStartSq) {
        const t = Math.max(0, Math.min(1, (cutDist - Math.sqrt(ld2)) * invBand));
        out.pointLights[k].col[3] *= t * t * (3 - 2 * t);
      }
    }
  }
  return out;
}

function extractRecords(buf: Float32Array, count: number): number[][] {
  const res: number[][] = [];
  for (let i = 0; i < count; i++) {
    const o = i * INSTANCE_FLOATS;
    const row = new Array<number>(INSTANCE_FLOATS);
    for (let k = 0; k < INSTANCE_FLOATS; k++) row[k] = buf[o + k];
    res.push(row);
  }
  return res;
}

function compareRecordsCanonical(a: number[], b: number[]): number {
  const keys = [12, 13, 14, 20, 21, 22, 23, 16, 17, 18, 19, 0, 2, 8, 10, 1, 5, 6];
  for (const k of keys) {
    const d = a[k] - b[k];
    if (Math.abs(d) > 1e-4) return d;
  }
  return 0;
}

function assertBatchesEquivalent(actual: number[][], expected: number[][], label: string, eps = 1e-4): void {
  assert.equal(actual.length, expected.length, `${label} count mismatch (${actual.length} vs ${expected.length})`);
  const sA = [...actual].sort(compareRecordsCanonical);
  const sE = [...expected].sort(compareRecordsCanonical);
  for (let i = 0; i < sA.length; i++) {
    for (let k = 0; k < INSTANCE_FLOATS; k++) {
      const diff = Math.abs(sA[i][k] - sE[i][k]);
      assert.ok(
        diff <= eps,
        `${label}[${i}][${k}] mismatch: actual=${sA[i][k]} expected=${sE[i][k]} (diff=${diff})`
      );
    }
  }
}

function buildMixedWorld(includeEntities = false): WorldState {
  const w = new WorldState();
  const rng = createRng(4242);

  // 180 bricks spread across multiple 32x32 chunks (both inside and outside frustum)
  for (let i = 0; i < 180; i++) {
    const gx = (i % 15) - 7;
    const gz = Math.floor(i / 15) - 6;
    const x = gx * 22 + (rng() - 0.5) * 4;
    const z = gz * 22 + (rng() - 0.5) * 4;
    const y = 2 + (i % 5) * 3;
    const sx = 2 + (i % 4) * 1.5;
    const sy = 1.2 + (i % 3);
    const sz = 2 + ((i + 1) % 4) * 1.5;
    const isTransp = i % 9 === 0;
    const alpha = isTransp ? 0.5 : 1.0;
    const isNeon = i % 7 === 0;
    const mat = isNeon ? MAT_NEON : (i % 2 === 0 ? MAT_STUDDED : MAT_SMOOTH);
    const r = 0.2 + ((i * 37) % 80) / 100;
    const g = 0.2 + ((i * 53) % 80) / 100;
    const b = 0.2 + ((i * 71) % 80) / 100;

    const idx = w.addBrick(x, y, z, sx, sy, sz, r, g, b, mat, BF_SOLID, alpha, 0);
    // Assign varied shapes
    const m = i % 10;
    if (m === 1) w.bShape[idx] = SHAPE_WEDGE;
    else if (m === 2) w.bShape[idx] = SHAPE_SPHERE;
    else if (m === 3) w.bShape[idx] = SHAPE_CYLINDER;
    else if (m === 4) w.bShape[idx] = SHAPE_CORNER_WEDGE;

    // Assign rotY = 0..3
    if (i % 5 !== 0) {
      w.setBrickRotation(idx, i % 4);
    }

    // Arbitrary quaternion static bricks
    if (i % 17 === 0) {
      const ang = 0.7;
      const len = Math.hypot(0.3 * Math.sin(ang), 0.9 * Math.sin(ang), 0.2 * Math.sin(ang), Math.cos(ang));
      w.setBrickQuat(
        idx,
        (0.3 * Math.sin(ang)) / len,
        (0.9 * Math.sin(ang)) / len,
        (0.2 * Math.sin(ang)) / len,
        Math.cos(ang) / len
      );
    }

    // Dynamic / moving / burning / vanishing bricks
    if (i % 23 === 0) {
      w.setBrickAnchored(idx, false, true);
    } else if (i % 29 === 0) {
      w.setBrickMotion(idx, 0, 4, 1.5, 0.3);
    } else if (i % 31 === 0) {
      w.bFlags[idx] |= BF_BURNING;
    } else if (i % 37 === 0) {
      w.bFlags[idx] |= BF_VANISHING;
      w.bTimer[idx] = 1.2;
    }
  }

  // Oversized baseplate spanning multiple 32x32 chunks
  w.addBrick(0, -1, 0, 120, 2, 120, 0.3, 0.6, 0.3, MAT_STUDDED, BF_SOLID, 1.0, 0);

  if (includeEntities) {
    // Player 0 with hat + custom T-shirt + sword
    w.pConnected[0] = 1;
    w.pAlive[0] = 1;
    w.pPosX[0] = 4; w.pPosY[0] = 2; w.pPosZ[0] = 8;
    w.pYaw[0] = 0.6;
    w.pGrounded[0] = 1;
    w.pAvatar[0 * AVATAR_BYTES + 7] = 6; // Golden Crown
    w.pHasCustomTShirt[0] = 1;
    for (let px = 0; px < 256; px++) w.pCustomTShirt[px] = (px % 5 === 0) ? 3 : 0;
    w.pToolSlot[0] = 1;

    // Player 1 with hat 29 (Sculpted Ears) + rocket launcher
    w.pConnected[1] = 1;
    w.pAlive[1] = 1;
    w.pPosX[1] = -6; w.pPosY[1] = 2; w.pPosZ[1] = 12;
    w.pYaw[1] = -0.4;
    w.pGrounded[1] = 1;
    w.pAvatar[1 * AVATAR_BYTES + 7] = 29;
    w.pToolSlot[1] = 2;

    // Enemy NPC
    w.npcCount = 1;
    w.nActive[0] = 1;
    w.nHp[0] = 100;
    w.nMode[0] = NPC_ENEMY;
    w.nPosX[0] = 10; w.nPosY[0] = 2; w.nPosZ[0] = -4;
    w.nGrounded[0] = 1;

    // Debris
    w.dActive[0] = 1;
    w.dPosX[0] = 2; w.dPosY[0] = 5; w.dPosZ[0] = 2;
    w.dHalfX[0] = 0.5; w.dHalfY[0] = 0.5; w.dHalfZ[0] = 0.5;
    w.dQuat[3] = 1;

    // Projectiles
    w.prActive[0] = 1; w.prType[0] = PROJ_ROCKET;
    w.prPosX[0] = 0; w.prPosY[0] = 8; w.prPosZ[0] = 5;
    w.prActive[1] = 1; w.prType[1] = PROJ_BOMB;
    w.prPosX[1] = 3; w.prPosY[1] = 6; w.prPosZ[1] = 4;

    // Particles
    for (let pt = 0; pt < 10; pt++) {
      w.ptActive[pt] = 1;
      w.ptLife[pt] = 0.4;
      w.ptMaxLife[pt] = 1.0;
      w.ptSize[pt] = 0.5;
      w.ptPosX[pt] = pt * 1.5;
      w.ptPosY[pt] = 4;
      w.ptPosZ[pt] = 3;
    }
  }

  w.simTime = 5.25;
  return w;
}

test('1. Equivalence: mixed brick scene with frustum + shadow culling, unculled, and quakeIntensity > 0', () => {
  const world = buildMixedWorld(false);
  const cam = makeCamera(0, 28, 95, 0, 5, -20);
  const batches = new RenderBatches();

  // Case A: Culled with viewProj + lightViewProj
  batches.buildFromWorld(world, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  const refCulled = buildReferenceBricks(world, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);

  assert.equal(batches.lastCulledCount, refCulled.culledCount, 'culledCount mismatch');
  assertBatchesEquivalent(extractRecords(batches.brickOpaque, batches.brickOpaqueCount), refCulled.brickOpaque, 'brickOpaque (culled)');
  assertBatchesEquivalent(extractRecords(batches.brickTransp, batches.brickTranspCount), refCulled.brickTransp, 'brickTransp (culled)');
  assertBatchesEquivalent(extractRecords(batches.wedgeOpaque, batches.wedgeOpaqueCount), refCulled.wedgeOpaque, 'wedgeOpaque (culled)');
  assertBatchesEquivalent(extractRecords(batches.wedgeTransp, batches.wedgeTranspCount), refCulled.wedgeTransp, 'wedgeTransp (culled)');
  assertBatchesEquivalent(extractRecords(batches.spheres, batches.sphereCount), refCulled.spheres, 'spheres (culled)');
  assertBatchesEquivalent(extractRecords(batches.sphereTransp, batches.sphereTranspCount), refCulled.sphereTransp, 'sphereTransp (culled)');
  assertBatchesEquivalent(extractRecords(batches.cylTransp, batches.cylTranspCount), refCulled.cylTransp, 'cylTransp (culled)');
  assertBatchesEquivalent(extractRecords(batches.cwTransp, batches.cwTranspCount), refCulled.cwTransp, 'cwTransp (culled)');
  for (let p = 0; p < PROP_MESH_COUNT; p++) {
    assertBatchesEquivalent(extractRecords(batches.props[p], batches.propCount[p]), refCulled.props[p], `props[${p}] (culled)`);
  }

  // Verify point lights equivalence (nearest 16 MAT_NEON bricks that passed culling)
  assert.equal(batches.pointLightCount, refCulled.pointLights.length, 'pointLightCount mismatch');
  const actualLights: number[][] = [];
  for (let i = 0; i < batches.pointLightCount; i++) {
    const o = i * 4;
    actualLights.push([
      batches.pointLightPos[o], batches.pointLightPos[o + 1], batches.pointLightPos[o + 2], batches.pointLightPos[o + 3],
      batches.pointLightCol[o], batches.pointLightCol[o + 1], batches.pointLightCol[o + 2], batches.pointLightCol[o + 3],
    ]);
  }
  const expectedLights = refCulled.pointLights.map((l) => [...l.pos, ...l.col]);
  const sortLights = (a: number[], b: number[]) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
  actualLights.sort(sortLights);
  expectedLights.sort(sortLights);
  for (let i = 0; i < actualLights.length; i++) {
    for (let k = 0; k < 8; k++) {
      assert.ok(Math.abs(actualLights[i][k] - expectedLights[i][k]) <= 1e-4, `pointLight[${i}][${k}] mismatch`);
    }
  }

  // Case B: Unculled (viewProj = undefined)
  batches.buildFromWorld(world, -1, undefined, cam.camX, cam.camY, cam.camZ, undefined);
  const refUnculled = buildReferenceBricks(world, undefined, cam.camX, cam.camY, cam.camZ, undefined);
  assert.equal(batches.lastCulledCount, 0);
  assertBatchesEquivalent(extractRecords(batches.brickOpaque, batches.brickOpaqueCount), refUnculled.brickOpaque, 'brickOpaque (unculled)');
  assertBatchesEquivalent(extractRecords(batches.brickTransp, batches.brickTranspCount), refUnculled.brickTransp, 'brickTransp (unculled)');
  assertBatchesEquivalent(extractRecords(batches.wedgeOpaque, batches.wedgeOpaqueCount), refUnculled.wedgeOpaque, 'wedgeOpaque (unculled)');
  assertBatchesEquivalent(extractRecords(batches.wedgeTransp, batches.wedgeTranspCount), refUnculled.wedgeTransp, 'wedgeTransp (unculled)');
  assertBatchesEquivalent(extractRecords(batches.spheres, batches.sphereCount), refUnculled.spheres, 'spheres (unculled)');
  assertBatchesEquivalent(extractRecords(batches.sphereTransp, batches.sphereTranspCount), refUnculled.sphereTransp, 'sphereTransp (unculled)');
  assertBatchesEquivalent(extractRecords(batches.cylTransp, batches.cylTranspCount), refUnculled.cylTransp, 'cylTransp (unculled)');
  assertBatchesEquivalent(extractRecords(batches.cwTransp, batches.cwTranspCount), refUnculled.cwTransp, 'cwTransp (unculled)');

  // Case C: quakeIntensity > 0 (GPU shader uniform quakeOffsetX/Z preserves static spatial cache)
  batches.buildFromWorld(world, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  const verBeforeQuake = batches.staticBrickOpaqueVersion;
  world.quakeIntensity = 0.65;
  batches.buildFromWorld(world, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  const expectedQuakeX = Math.sin(world.simTime * 42) * world.quakeIntensity;
  const expectedQuakeZ = Math.cos(world.simTime * 37) * world.quakeIntensity;
  assert.ok(Math.abs(batches.quakeOffsetX - expectedQuakeX) < 1e-6, 'quakeOffsetX matches formula');
  assert.ok(Math.abs(batches.quakeOffsetZ - expectedQuakeZ) < 1e-6, 'quakeOffsetZ matches formula');
  assert.equal(batches.staticBrickOpaqueVersion, verBeforeQuake, 'quakeIntensity > 0 must NOT invalidate static brick cache');

  // Case D: Full scene with players (hats + custom T-shirt + tools), NPCs, debris, projectiles, particles
  const entityWorld = buildMixedWorld(true);
  const entityBatches = new RenderBatches();
  entityBatches.buildFromWorld(entityWorld, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.ok(entityBatches.headCount >= 3, 'expected 2 players + 1 NPC heads');
  assert.ok(entityBatches.sphereCount > 0, 'expected spheres from hats/tools/projectiles');
  assert.ok(entityBatches.brickTranspCount >= 10, 'expected particles + transparent bricks');
});

test('2. Cache invalidation across every WorldState mutation path', () => {
  const w = new WorldState();
  // Create enough bricks (>64) so culling is active
  for (let i = 0; i < 80; i++) {
    w.addBrick((i % 10) * 4 - 20, 2, Math.floor(i / 10) * 4 - 16, 2, 2, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  const cam = makeCamera(0, 30, 50, 0, 2, 0);
  const batches = new RenderBatches();

  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  const baseCount = batches.brickOpaqueCount;
  assert.equal(baseCount, 80);

  // 2a. addBrick
  let prevVer = w.renderStaticVersion;
  const addedIdx = w.addBrick(0, 6, 0, 2, 2, 2, 1, 0, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  assert.notEqual(w.renderStaticVersion, prevVer, 'addBrick must bump renderStaticVersion');
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.brickOpaqueCount, 81);

  // 2b. addWedge
  prevVer = w.renderStaticVersion;
  const wedgeIdx = w.addWedge(4, 6, 0, 2, 2, 2, 0, 1, 0, 1, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  assert.notEqual(w.renderStaticVersion, prevVer, 'addWedge must bump renderStaticVersion');
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.wedgeOpaqueCount, 1);

  // 2c. setBrickRotation
  prevVer = w.renderStaticVersion;
  w.setBrickRotation(wedgeIdx, 2);
  assert.notEqual(w.renderStaticVersion, prevVer, 'setBrickRotation must bump renderStaticVersion');
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  // For rot=2, m00 = -sx = -2
  assert.ok(Math.abs(batches.wedgeOpaque[0] - (-2)) < 1e-4, 'wedge rotation should update in cache');

  // 2d. setBrickQuat
  prevVer = w.renderStaticVersion;
  w.setBrickQuat(addedIdx, 0, 0, Math.SQRT1_2, Math.SQRT1_2);
  assert.notEqual(w.renderStaticVersion, prevVer, 'setBrickQuat must bump renderStaticVersion');
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);

  // 2e. setBrickMotion
  prevVer = w.renderStaticVersion;
  w.setBrickMotion(addedIdx, 0, 3, 2, 0);
  assert.notEqual(w.renderStaticVersion, prevVer, 'setBrickMotion must bump renderStaticVersion');
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  // Moving brick leaves static prefix, enters dynamic tail
  assert.equal(batches.staticBrickOpaqueCount, 80);
  assert.equal(batches.brickOpaqueCount, 81);

  // 2f. setBrickActive(idx, 0, true) with skipNetMark = true AND setBrickActive(idx, 1, false)
  prevVer = w.renderStaticVersion;
  w.setBrickActive(0, 0, true);
  assert.notEqual(w.renderStaticVersion, prevVer, 'setBrickActive(skipNetMark=true) must bump renderStaticVersion');
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.staticBrickOpaqueCount, 79);

  prevVer = w.renderStaticVersion;
  w.setBrickActive(0, 1, false);
  assert.notEqual(w.renderStaticVersion, prevVer, 'setBrickActive(1, false) must bump renderStaticVersion');
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.staticBrickOpaqueCount, 80);

  // 2g. setBrickAnchored(idx, false, true) with skipNetMark = true AND setBrickAnchored(idx, true, true)
  prevVer = w.renderStaticVersion;
  w.setBrickAnchored(1, false, true);
  assert.notEqual(w.renderStaticVersion, prevVer, 'setBrickAnchored(false, skipNetMark=true) must bump renderStaticVersion');
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.staticBrickOpaqueCount, 79);

  prevVer = w.renderStaticVersion;
  w.setBrickAnchored(1, true, true);
  assert.notEqual(w.renderStaticVersion, prevVer, 'setBrickAnchored(true, skipNetMark=true) must bump renderStaticVersion');
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.staticBrickOpaqueCount, 80);

  // 2h. Direct write + markRenderStaticDirty()
  prevVer = w.renderStaticVersion;
  w.bColR[2] = 0.99;
  w.markRenderStaticDirty();
  assert.notEqual(w.renderStaticVersion, prevVer, 'markRenderStaticDirty must bump renderStaticVersion');
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  let foundUpdatedColor = false;
  for (let i = 0; i < batches.brickOpaqueCount; i++) {
    if (Math.abs(batches.brickOpaque[i * INSTANCE_FLOATS + 16] - 0.99) < 1e-4) {
      foundUpdatedColor = true;
      break;
    }
  }
  assert.ok(foundUpdatedColor, 'direct color edit + markRenderStaticDirty should be visible');

  // 2i. quakeIntensity transition 0 -> 0.5 -> 0 (GPU offset without static cache invalidation)
  w.simTime = 1.0;
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  const preQuakeX = batches.brickOpaque[12];
  const preQuakeVer = batches.staticBrickOpaqueVersion;
  assert.equal(batches.quakeOffsetX, 0);
  w.quakeIntensity = 0.5;
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.notEqual(batches.quakeOffsetX, 0, 'quakeIntensity > 0 must set GPU quakeOffsetX');
  assert.equal(batches.brickOpaque[12], preQuakeX, 'static brick buffer stays intact during earthquake');
  assert.equal(batches.staticBrickOpaqueVersion, preQuakeVer, 'static cache version must not churn during earthquake');
  w.quakeIntensity = 0;
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.quakeOffsetX, 0, 'returning quakeIntensity to 0 must zero quakeOffsetX');
  assert.equal(batches.quakeOffsetZ, 0, 'returning quakeIntensity to 0 must zero quakeOffsetZ');

  // 2j. resetPools
  prevVer = w.renderStaticVersion;
  w.resetPools();
  assert.notEqual(w.renderStaticVersion, prevVer, 'resetPools must bump renderStaticVersion');
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.brickOpaqueCount, 0);
  assert.equal(batches.wedgeOpaqueCount, 0);
});

test('2k. Static-camera fast-path preserves transparent prefix across frames with dynamic particles', () => {
  const w = new WorldState();
  // 70 opaque bricks + 4 static transparent bricks
  for (let i = 0; i < 70; i++) {
    w.addBrick((i % 10) * 3 - 15, 1, Math.floor(i / 10) * 3 - 10, 2, 2, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  const transpPositions = [
    [0, 3, 10],
    [0, 3, 0],
    [0, 3, -10],
    [0, 3, -20],
  ];
  for (const [x, y, z] of transpPositions) {
    w.addBrick(x, y, z, 2, 2, 2, 0.2, 0.7, 0.9, MAT_SMOOTH, BF_SOLID, 0.5, 0);
  }

  // Add 3 dynamic particles that sit BETWEEN the transparent bricks in depth
  for (let p = 0; p < 3; p++) {
    w.ptActive[p] = 1;
    w.ptLife[p] = 0.5;
    w.ptMaxLife[p] = 1.0;
    w.ptSize[p] = 0.8;
    w.ptPosX[p] = 0;
    w.ptPosY[p] = 3;
    w.ptPosZ[p] = 5 - p * 10; // z = 5, -5, -15 (interleaved with static transp bricks!)
    w.ptColR[p] = 1; w.ptColG[p] = 0.2; w.ptColB[p] = 0.1;
  }

  const cam = makeCamera(0, 8, 30, 0, 3, 0);
  const batches = new RenderBatches();

  // Frame 1: builds cache + sorts interleaved static transparent bricks + dynamic particles
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.brickTranspCount, 7);

  // Frame 2: disable particles, same static camera -> must still emit the EXACT 4 static transparent bricks, uncorrupted!
  w.ptActive[0] = 0;
  w.ptActive[1] = 0;
  w.ptActive[2] = 0;
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.brickTranspCount, 4, 'static transparent prefix must not be corrupted by prior sortBatchBackToFront');

  const zs: number[] = [];
  for (let i = 0; i < batches.brickTranspCount; i++) {
    zs.push(batches.brickTransp[i * INSTANCE_FLOATS + 14]);
  }
  // Sorted back-to-front from camZ = 30 -> z = -20, -10, 0, 10
  assert.deepEqual(zs, [-20, -10, 0, 10]);
});

test('3. Capacity limits never throw RangeError', () => {
  const batches = new RenderBatches();

  // 3a. >2,100 spheres
  {
    const w = new WorldState();
    for (let i = 0; i < 2150; i++) {
      const idx = w.addBrick((i % 50) * 3, 2, Math.floor(i / 50) * 3, 2, 2, 2, 0.8, 0.2, 0.2, MAT_SMOOTH, BF_SOLID, 1.0, 0);
      w.bShape[idx] = SHAPE_SPHERE;
    }
    assert.doesNotThrow(() => batches.buildFromWorld(w, -1));
    assert.equal(batches.sphereCount, MAX_STATIC_SPHERE_INST);
  }

  // 3b. >8,200 wedges
  {
    const w = new WorldState();
    for (let i = 0; i < 8250; i++) {
      w.addWedge((i % 100) * 3, 2, Math.floor(i / 100) * 3, 2, 2, 2, 0.2, 0.8, 0.2, i % 4, MAT_SMOOTH, BF_SOLID, 1.0, 0);
    }
    assert.doesNotThrow(() => batches.buildFromWorld(w, -1));
    assert.equal(batches.wedgeOpaqueCount, MAX_WEDGE_INST);
  }

  // 3c. >16,500 transparent bricks
  {
    const w = new WorldState();
    for (let i = 0; i < 16500; i++) {
      w.addBrick((i % 128) * 3, 2, Math.floor(i / 128) * 3, 2, 2, 2, 0.2, 0.2, 0.8, MAT_SMOOTH, BF_SOLID, 0.5, 0);
    }
    assert.doesNotThrow(() => batches.buildFromWorld(w, -1, undefined, 0, 20, 0));
    assert.equal(batches.brickTranspCount, MAX_TRANSP_INST);
  }

  // 3d. 60,000 opaque bricks
  {
    const w = new WorldState();
    const n = Math.min(60000, MAX_BRICKS);
    for (let i = 0; i < n; i++) {
      w.addBrick((i % 250) * 3, 2, Math.floor(i / 250) * 3, 2, 2, 2, 0.6, 0.6, 0.6, MAT_SMOOTH, BF_SOLID, 1.0, 0);
    }
    assert.doesNotThrow(() => batches.buildFromWorld(w, -1));
    assert.equal(batches.brickOpaqueCount, n);
  }
});

test('4. Static version tracking (staticBrickOpaqueVersion / staticWedgeOpaqueVersion)', () => {
  const w = new WorldState();
  for (let i = 0; i < 70; i++) {
    w.addBrick((i % 10) * 3 - 15, 2, Math.floor(i / 10) * 3 - 10, 2, 2, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  for (let i = 0; i < 5; i++) {
    w.addWedge(i * 3 - 6, 4, 0, 2, 2, 2, 0.2, 0.8, 0.4, i % 4, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }

  const cam1 = makeCamera(0, 25, 45, 0, 2, 0);
  const cam2 = makeCamera(5, 25, 45, 0, 2, 0);
  const batches = new RenderBatches();

  // Frame 1
  batches.buildFromWorld(w, -1, cam1.vp, cam1.camX, cam1.camY, cam1.camZ, cam1.lvp);
  const bCount1 = batches.staticBrickOpaqueCount;
  const bVer1 = batches.staticBrickOpaqueVersion;
  const wCount1 = batches.staticWedgeOpaqueCount;
  const wVer1 = batches.staticWedgeOpaqueVersion;
  assert.equal(bCount1, 70);
  assert.equal(wCount1, 5);

  // Frame 2: identical camera + static scene -> counts and versions must NOT change
  batches.buildFromWorld(w, -1, cam1.vp, cam1.camX, cam1.camY, cam1.camZ, cam1.lvp);
  assert.equal(batches.staticBrickOpaqueCount, bCount1);
  assert.equal(batches.staticBrickOpaqueVersion, bVer1);
  assert.equal(batches.staticWedgeOpaqueCount, wCount1);
  assert.equal(batches.staticWedgeOpaqueVersion, wVer1);

  // Frame 3: camera moves slightly with all static chunks still resident -> versions MUST NOT needlessly bump (P1 #8)
  batches.buildFromWorld(w, -1, cam2.vp, cam2.camX, cam2.camY, cam2.camZ, cam2.lvp);
  assert.equal(batches.staticBrickOpaqueVersion, bVer1);
  assert.equal(batches.staticWedgeOpaqueVersion, wVer1);
  const bVer3 = batches.staticBrickOpaqueVersion;
  const wVer3 = batches.staticWedgeOpaqueVersion;

  // Frame 4: static brick mutates -> versions MUST change
  w.setBrickActive(0, 0, true);
  batches.buildFromWorld(w, -1, cam2.vp, cam2.camX, cam2.camY, cam2.camZ, cam2.lvp);
  assert.equal(batches.staticBrickOpaqueCount, 69);
  assert.notEqual(batches.staticBrickOpaqueVersion, bVer3);
  const bVer4 = batches.staticBrickOpaqueVersion;

  // Frame 5: staticBrickOpaqueCount drops to 0 -> version MUST still change
  w.resetPools();
  batches.buildFromWorld(w, -1, cam2.vp, cam2.camX, cam2.camY, cam2.camZ, cam2.lvp);
  assert.equal(batches.staticBrickOpaqueCount, 0);
  assert.notEqual(batches.staticBrickOpaqueVersion, bVer4);
  assert.equal(batches.staticWedgeOpaqueCount, 0);
  assert.notEqual(batches.staticWedgeOpaqueVersion, wVer3);
});

test('5. WebGL2 partial GPU upload: full -> partial tail -> zero-upload -> camera/static/batches invalidation', () => {
  interface SubDataCall {
    buf: number;
    dstByteOffset: number;
    srcOffset: number;
    length: number;
  }
  interface DrawCall {
    vao: number;
    instanceCount: number;
  }

  let nextVao = 1;
  let nextBuf = 1;
  let boundVao = 0;
  let boundArrayBuf = 0;
  const subDataCalls: SubDataCall[] = [];
  const drawCalls: DrawCall[] = [];

  const mockGl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406,
    DEPTH_TEST: 0x0b71,
    CULL_FACE: 0x0b44,
    BACK: 0x0405,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    BLEND: 0x0be2,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    TRIANGLES: 0x0004,
    UNSIGNED_SHORT: 0x1403,
    LEQUAL: 0x0203,
    LESS: 0x0201,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteShader: () => {},
    createVertexArray: () => nextVao++,
    getUniformLocation: () => ({}),
    bindVertexArray: (vao: number | null) => { boundVao = vao ?? 0; },
    createBuffer: () => nextBuf++,
    bindBuffer: (target: number, buf: number) => {
      if (target === 0x8892) boundArrayBuf = buf;
    },
    bufferData: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribDivisor: () => {},
    enable: () => {},
    disable: () => {},
    cullFace: () => {},
    viewport: () => {},
    clearColor: () => {},
    clear: () => {},
    useProgram: () => {},
    uniformMatrix4fv: () => {},
    uniform4f: () => {},
    uniform1i: () => {},
    uniform4fv: () => {},
    depthMask: () => {},
    depthFunc: () => {},
    blendFunc: () => {},
    drawArrays: () => {},
    bufferSubData: (_target: number, dstByteOffset: number, _data: Float32Array, srcOffset: number, length: number) => {
      subDataCalls.push({ buf: boundArrayBuf, dstByteOffset, srcOffset, length });
    },
    drawElementsInstanced: (_mode: number, _count: number, _type: number, _offset: number, instanceCount: number) => {
      drawCalls.push({ vao: boundVao, instanceCount });
    },
    deleteProgram: () => {},
    deleteVertexArray: () => {},
    deleteBuffer: () => {},
    getExtension: () => null,
  };

  const mockCanvas = {
    getContext: (id: string) => (id === 'webgl2' ? mockGl : null),
  } as unknown as HTMLCanvasElement;

  const renderer = WebGL2FallbackRenderer.create(mockCanvas);
  assert.ok(renderer, 'WebGL2FallbackRenderer.create should succeed with mock GL');

  // Capture the instBuf IDs created in constructor:
  // skyVao = 1, meshBrickOpaque: vao=2, vb=1, ib=2, instBuf=3
  // meshBrickTransp: vao=3, vb=4, ib=5, instBuf=6
  // meshWedgeOpaque: vao=4, vb=7, ib=8, instBuf=9
  const brickOpaqueBuf = 3;
  const brickOpaqueVao = 2;
  const wedgeOpaqueBuf = 9;
  const wedgeOpaqueVao = 4;

  const w = new WorldState();
  for (let i = 0; i < 70; i++) {
    w.addBrick((i % 10) * 3 - 15, 2, Math.floor(i / 10) * 3 - 10, 2, 2, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  // 2 dynamic opaque bricks (moving) + 4 static wedges + 1 dynamic wedge
  const dynBrick1 = w.addBrick(0, 6, 0, 2, 2, 2, 1, 0, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.setBrickMotion(dynBrick1, 0, 2, 1, 0);
  const dynBrick2 = w.addBrick(3, 6, 0, 2, 2, 2, 1, 0, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.setBrickMotion(dynBrick2, 0, 2, 1, 0);
  for (let i = 0; i < 4; i++) {
    w.addWedge(i * 3 - 4, 4, 0, 2, 2, 2, 0.2, 0.8, 0.4, i % 4, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  const dynWedge = w.addWedge(8, 4, 0, 2, 2, 2, 0.2, 0.8, 0.4, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.setBrickMotion(dynWedge, 0, 2, 1, 0);

  const cam1 = makeCamera(0, 25, 45, 0, 2, 0);
  const cam2 = makeCamera(6, 25, 45, 0, 2, 0);
  const invVP = new Float32Array(16);
  const batches = new RenderBatches();

  // Frame 1: Full upload [0 .. totalCount)
  batches.buildFromWorld(w, -1, cam1.vp, cam1.camX, cam1.camY, cam1.camZ, cam1.lvp);
  assert.equal(batches.staticBrickOpaqueCount, 70);
  assert.equal(batches.brickOpaqueCount, 72);
  assert.equal(batches.staticWedgeOpaqueCount, 4);
  assert.equal(batches.wedgeOpaqueCount, 5);

  subDataCalls.length = 0;
  drawCalls.length = 0;
  renderer.render(cam1.vp, invVP, cam1.lvp, cam1.camX, cam1.camY, cam1.camZ, 0, batches);

  const f1Brick = subDataCalls.filter((c) => c.buf === brickOpaqueBuf);
  const f1Wedge = subDataCalls.filter((c) => c.buf === wedgeOpaqueBuf);
  assert.equal(f1Brick.length, 1);
  assert.deepEqual(f1Brick[0], { buf: brickOpaqueBuf, dstByteOffset: 0, srcOffset: 0, length: 72 * INSTANCE_FLOATS });
  assert.equal(f1Wedge.length, 1);
  assert.deepEqual(f1Wedge[0], { buf: wedgeOpaqueBuf, dstByteOffset: 0, srcOffset: 0, length: 5 * INSTANCE_FLOATS });

  // Frame 2a: Static camera, same version, dynamic tail present -> ONLY tail uploaded!
  batches.buildFromWorld(w, -1, cam1.vp, cam1.camX, cam1.camY, cam1.camZ, cam1.lvp);
  subDataCalls.length = 0;
  drawCalls.length = 0;
  renderer.render(cam1.vp, invVP, cam1.lvp, cam1.camX, cam1.camY, cam1.camZ, 0.1, batches);

  const f2aBrick = subDataCalls.filter((c) => c.buf === brickOpaqueBuf);
  const f2aWedge = subDataCalls.filter((c) => c.buf === wedgeOpaqueBuf);
  assert.equal(f2aBrick.length, 1);
  assert.deepEqual(f2aBrick[0], {
    buf: brickOpaqueBuf,
    dstByteOffset: 70 * INSTANCE_BYTES,
    srcOffset: 70 * INSTANCE_FLOATS,
    length: 2 * INSTANCE_FLOATS,
  });
  assert.equal(f2aWedge.length, 1);
  assert.deepEqual(f2aWedge[0], {
    buf: wedgeOpaqueBuf,
    dstByteOffset: 4 * INSTANCE_BYTES,
    srcOffset: 4 * INSTANCE_FLOATS,
    length: 1 * INSTANCE_FLOATS,
  });
  assert.equal(drawCalls.find((d) => d.vao === brickOpaqueVao)?.instanceCount, 72);
  assert.equal(drawCalls.find((d) => d.vao === wedgeOpaqueVao)?.instanceCount, 5);

  // Frame 2b: Static camera, same version, zero dynamic tail (totalCount === staticCount) -> 0 uploads, still draws!
  batches.brickOpaqueCount = batches.staticBrickOpaqueCount;
  batches.wedgeOpaqueCount = batches.staticWedgeOpaqueCount;
  subDataCalls.length = 0;
  drawCalls.length = 0;
  renderer.render(cam1.vp, invVP, cam1.lvp, cam1.camX, cam1.camY, cam1.camZ, 0.2, batches);

  assert.equal(subDataCalls.filter((c) => c.buf === brickOpaqueBuf).length, 0, 'zero tail must skip brickOpaque upload');
  assert.equal(subDataCalls.filter((c) => c.buf === wedgeOpaqueBuf).length, 0, 'zero tail must skip wedgeOpaque upload');
  assert.equal(drawCalls.find((d) => d.vao === brickOpaqueVao)?.instanceCount, 70, 'must still draw static bricks');
  assert.equal(drawCalls.find((d) => d.vao === wedgeOpaqueVao)?.instanceCount, 4, 'must still draw static wedges');

  // Frame 3: Camera moves slightly while all static chunks stay resident -> ONLY dynamic tail uploaded (P1 #8)!
  batches.buildFromWorld(w, -1, cam2.vp, cam2.camX, cam2.camY, cam2.camZ, cam2.lvp);
  subDataCalls.length = 0;
  renderer.render(cam2.vp, invVP, cam2.lvp, cam2.camX, cam2.camY, cam2.camZ, 0.3, batches);

  const f3Brick = subDataCalls.filter((c) => c.buf === brickOpaqueBuf);
  const f3Wedge = subDataCalls.filter((c) => c.buf === wedgeOpaqueBuf);
  assert.equal(f3Brick.length, 1);
  assert.deepEqual(f3Brick[0], {
    buf: brickOpaqueBuf,
    dstByteOffset: 70 * INSTANCE_BYTES,
    srcOffset: 70 * INSTANCE_FLOATS,
    length: 2 * INSTANCE_FLOATS,
  });
  assert.equal(f3Wedge.length, 1);
  assert.deepEqual(f3Wedge[0], {
    buf: wedgeOpaqueBuf,
    dstByteOffset: 4 * INSTANCE_BYTES,
    srcOffset: 4 * INSTANCE_FLOATS,
    length: 1 * INSTANCE_FLOATS,
  });

  // Frame 4: Different RenderBatches instance -> forces full upload!
  const batches2 = new RenderBatches();
  batches2.buildFromWorld(w, -1, cam2.vp, cam2.camX, cam2.camY, cam2.camZ, cam2.lvp);
  // Even if version numbers happen to match, different object reference must force full upload
  batches2.staticBrickOpaqueVersion = batches.staticBrickOpaqueVersion;
  batches2.staticWedgeOpaqueVersion = batches.staticWedgeOpaqueVersion;
  subDataCalls.length = 0;
  renderer.render(cam2.vp, invVP, cam2.lvp, cam2.camX, cam2.camY, cam2.camZ, 0.4, batches2);

  const f4Brick = subDataCalls.filter((c) => c.buf === brickOpaqueBuf);
  const f4Wedge = subDataCalls.filter((c) => c.buf === wedgeOpaqueBuf);
  assert.equal(f4Brick.length, 1);
  assert.equal(f4Brick[0].dstByteOffset, 0);
  assert.equal(f4Brick[0].length, 72 * INSTANCE_FLOATS);
  assert.equal(f4Wedge.length, 1);
  assert.equal(f4Wedge[0].dstByteOffset, 0);
  assert.equal(f4Wedge[0].length, 5 * INSTANCE_FLOATS);

  // Zero-alloc getStats() reuses same object
  assert.strictEqual(renderer.getStats(), renderer.getStats());
});

test('6. WebGPU partial GPU upload: full -> partial tail -> zero-upload -> shadow/main parity & invalidation', async () => {
  interface WriteCall {
    bufId: number;
    bufferOffset: number;
    dataOffset: number;
    size: number;
  }
  interface GpuDrawCall {
    pass: 'shadow' | 'main';
    bgInstBufId: number;
    instanceCount: number;
  }

  let nextBufId = 1;
  const writeCalls: WriteCall[] = [];
  const gpuDraws: GpuDrawCall[] = [];

  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevBufUsage = (globalThis as Record<string, unknown>).GPUBufferUsage;
  const prevTexUsage = (globalThis as Record<string, unknown>).GPUTextureUsage;
  const prevMapMode = (globalThis as Record<string, unknown>).GPUMapMode;

  (globalThis as Record<string, unknown>).GPUBufferUsage = {
    UNIFORM: 0x40,
    STORAGE: 0x80,
    COPY_DST: 0x08,
    VERTEX: 0x20,
    INDEX: 0x10,
    QUERY_RESOLVE: 0x200,
    COPY_SRC: 0x04,
    MAP_READ: 0x01,
  };
  (globalThis as Record<string, unknown>).GPUTextureUsage = {
    RENDER_ATTACHMENT: 0x10,
    TEXTURE_BINDING: 0x04,
  };
  (globalThis as Record<string, unknown>).GPUMapMode = { READ: 0x01 };

  const mockDevice = {
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: (desc: { size: number; usage: number }) => ({ id: nextBufId++, size: desc.size, destroy: () => {} }),
    createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
    createSampler: () => ({}),
    createBindGroup: (desc: { entries: Array<{ binding: number; resource: { buffer?: { id: number } } }> }) => {
      const instEntry = desc.entries.find((e) => e.binding === 1);
      return { instBufId: instEntry?.resource?.buffer?.id ?? 0 };
    },
    createCommandEncoder: () => {
      let passIdx = 0;
      return {
        beginRenderPass: () => {
          const passKind: 'shadow' | 'main' = passIdx++ === 0 ? 'shadow' : 'main';
          let curBgBufId = 0;
          return {
            setPipeline: () => {},
            setBindGroup: (_slot: number, bg: { instBufId: number }) => { curBgBufId = bg.instBufId; },
            setVertexBuffer: () => {},
            setIndexBuffer: () => {},
            drawIndexed: (_idxCount: number, instCount: number) => {
              gpuDraws.push({ pass: passKind, bgInstBufId: curBgBufId, instanceCount: instCount });
            },
            draw: () => {},
            end: () => {},
          };
        },
        finish: () => ({}),
      };
    },
    queue: {
      writeBuffer: (buf: { id: number }, bufferOffset: number, _data: ArrayBufferLike | ArrayBufferView, dataOffset = 0, size = 0) => {
        writeCalls.push({ bufId: buf.id, bufferOffset, dataOffset, size });
      },
      submit: () => {},
    },
    destroy: () => {},
  };

  const mockAdapter = {
    isFallbackAdapter: false,
    features: { has: () => false },
    limits: { maxTextureDimension2D: 4096 },
    requestDevice: async () => mockDevice,
  };

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      gpu: {
        requestAdapter: async () => mockAdapter,
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    },
  });

  try {
    const mockCanvas = {
      width: 640,
      height: 360,
      getContext: (id: string) =>
        id === 'webgpu'
          ? {
              configure: () => {},
              unconfigure: () => {},
              getCurrentTexture: () => ({ width: 640, height: 360, createView: () => ({}) }),
            }
          : null,
    } as unknown as HTMLCanvasElement;

    const renderer = await WebGPURenderer.create(mockCanvas);
    assert.ok(renderer, 'WebGPURenderer.create should succeed with mock GPU');

    // Constructor buffer allocation order:
    // 1: frameUniformBuf, 2: instBrickOpaqueBuf, 3: instBrickTranspBuf, 4: instWedgeOpaqueBuf
    const instBrickOpaqueId = 2;
    const instWedgeOpaqueId = 4;

    const w = new WorldState();
    for (let i = 0; i < 70; i++) {
      w.addBrick((i % 10) * 3 - 15, 2, Math.floor(i / 10) * 3 - 10, 2, 2, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
    }
    const dynBrick = w.addBrick(0, 6, 0, 2, 2, 2, 1, 0, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
    w.setBrickMotion(dynBrick, 0, 2, 1, 0);
    for (let i = 0; i < 4; i++) {
      w.addWedge(i * 3 - 4, 4, 0, 2, 2, 2, 0.2, 0.8, 0.4, i % 4, MAT_SMOOTH, BF_SOLID, 1.0, 0);
    }
    const dynWedge = w.addWedge(8, 4, 0, 2, 2, 2, 0.2, 0.8, 0.4, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
    w.setBrickMotion(dynWedge, 0, 2, 1, 0);

    const cam1 = makeCamera(0, 25, 45, 0, 2, 0);
    const cam2 = makeCamera(6, 25, 45, 0, 2, 0);
    const invVP = new Float32Array(16);
    const batches = new RenderBatches();

    // Frame 1: Full upload
    batches.buildFromWorld(w, -1, cam1.vp, cam1.camX, cam1.camY, cam1.camZ, cam1.lvp);
    writeCalls.length = 0;
    gpuDraws.length = 0;
    renderer.render(cam1.vp, invVP, cam1.lvp, cam1.camX, cam1.camY, cam1.camZ, 0, batches);

    const f1Brick = writeCalls.filter((c) => c.bufId === instBrickOpaqueId);
    const f1Wedge = writeCalls.filter((c) => c.bufId === instWedgeOpaqueId);
    assert.equal(f1Brick.length, 1);
    assert.deepEqual(f1Brick[0], {
      bufId: instBrickOpaqueId,
      bufferOffset: 0,
      dataOffset: batches.brickOpaque.byteOffset,
      size: 71 * INSTANCE_BYTES,
    });
    assert.equal(f1Wedge.length, 1);
    assert.deepEqual(f1Wedge[0], {
      bufId: instWedgeOpaqueId,
      bufferOffset: 0,
      dataOffset: batches.wedgeOpaque.byteOffset,
      size: 5 * INSTANCE_BYTES,
    });

    // Frame 2a: Static camera, same version, dynamic tail present -> ONLY tail uploaded (in bytes!)
    batches.buildFromWorld(w, -1, cam1.vp, cam1.camX, cam1.camY, cam1.camZ, cam1.lvp);
    writeCalls.length = 0;
    gpuDraws.length = 0;
    renderer.render(cam1.vp, invVP, cam1.lvp, cam1.camX, cam1.camY, cam1.camZ, 0.1, batches);

    const f2aBrick = writeCalls.filter((c) => c.bufId === instBrickOpaqueId);
    const f2aWedge = writeCalls.filter((c) => c.bufId === instWedgeOpaqueId);
    assert.equal(f2aBrick.length, 1);
    assert.deepEqual(f2aBrick[0], {
      bufId: instBrickOpaqueId,
      bufferOffset: 70 * INSTANCE_BYTES,
      dataOffset: batches.brickOpaque.byteOffset + 70 * INSTANCE_BYTES,
      size: 1 * INSTANCE_BYTES,
    });
    assert.equal(f2aWedge.length, 1);
    assert.deepEqual(f2aWedge[0], {
      bufId: instWedgeOpaqueId,
      bufferOffset: 4 * INSTANCE_BYTES,
      dataOffset: batches.wedgeOpaque.byteOffset + 4 * INSTANCE_BYTES,
      size: 1 * INSTANCE_BYTES,
    });
    // Both Shadow Pass and Main Pass draw all 71 bricks and 5 wedges
    assert.equal(gpuDraws.find((d) => d.pass === 'shadow' && d.bgInstBufId === instBrickOpaqueId)?.instanceCount, 71);
    assert.equal(gpuDraws.find((d) => d.pass === 'main' && d.bgInstBufId === instBrickOpaqueId)?.instanceCount, 71);
    assert.equal(gpuDraws.find((d) => d.pass === 'shadow' && d.bgInstBufId === instWedgeOpaqueId)?.instanceCount, 5);
    assert.equal(gpuDraws.find((d) => d.pass === 'main' && d.bgInstBufId === instWedgeOpaqueId)?.instanceCount, 5);

    // Frame 2b: Static camera, zero dynamic tail -> 0 writeBuffer calls, Shadow + Main still draw!
    batches.brickOpaqueCount = batches.staticBrickOpaqueCount;
    batches.wedgeOpaqueCount = batches.staticWedgeOpaqueCount;
    writeCalls.length = 0;
    gpuDraws.length = 0;
    renderer.render(cam1.vp, invVP, cam1.lvp, cam1.camX, cam1.camY, cam1.camZ, 0.2, batches);

    assert.equal(writeCalls.filter((c) => c.bufId === instBrickOpaqueId).length, 0);
    assert.equal(writeCalls.filter((c) => c.bufId === instWedgeOpaqueId).length, 0);
    assert.equal(gpuDraws.find((d) => d.pass === 'shadow' && d.bgInstBufId === instBrickOpaqueId)?.instanceCount, 70);
    assert.equal(gpuDraws.find((d) => d.pass === 'main' && d.bgInstBufId === instBrickOpaqueId)?.instanceCount, 70);
    assert.equal(gpuDraws.find((d) => d.pass === 'shadow' && d.bgInstBufId === instWedgeOpaqueId)?.instanceCount, 4);
    assert.equal(gpuDraws.find((d) => d.pass === 'main' && d.bgInstBufId === instWedgeOpaqueId)?.instanceCount, 4);

    // Frame 3: Camera moves slightly while all static chunks stay resident -> ONLY dynamic tail uploaded (P1 #8)!
    batches.buildFromWorld(w, -1, cam2.vp, cam2.camX, cam2.camY, cam2.camZ, cam2.lvp);
    writeCalls.length = 0;
    renderer.render(cam2.vp, invVP, cam2.lvp, cam2.camX, cam2.camY, cam2.camZ, 0.3, batches);

    const f3Brick = writeCalls.filter((c) => c.bufId === instBrickOpaqueId);
    const f3Wedge = writeCalls.filter((c) => c.bufId === instWedgeOpaqueId);
    assert.equal(f3Brick.length, 1);
    assert.equal(f3Brick[0].bufferOffset, 70 * INSTANCE_BYTES);
    assert.equal(f3Brick[0].size, 1 * INSTANCE_BYTES);
    assert.equal(f3Wedge.length, 1);
    assert.equal(f3Wedge[0].bufferOffset, 4 * INSTANCE_BYTES);
    assert.equal(f3Wedge[0].size, 1 * INSTANCE_BYTES);

    // Frame 4: Different RenderBatches instance -> forces full upload!
    const batches2 = new RenderBatches();
    batches2.buildFromWorld(w, -1, cam2.vp, cam2.camX, cam2.camY, cam2.camZ, cam2.lvp);
    batches2.staticBrickOpaqueVersion = batches.staticBrickOpaqueVersion;
    batches2.staticWedgeOpaqueVersion = batches.staticWedgeOpaqueVersion;
    writeCalls.length = 0;
    renderer.render(cam2.vp, invVP, cam2.lvp, cam2.camX, cam2.camY, cam2.camZ, 0.4, batches2);

    const f4Brick = writeCalls.filter((c) => c.bufId === instBrickOpaqueId);
    const f4Wedge = writeCalls.filter((c) => c.bufId === instWedgeOpaqueId);
    assert.equal(f4Brick.length, 1);
    assert.equal(f4Brick[0].bufferOffset, 0);
    assert.equal(f4Brick[0].size, 71 * INSTANCE_BYTES);
    assert.equal(f4Wedge.length, 1);
    assert.equal(f4Wedge[0].bufferOffset, 0);
    assert.equal(f4Wedge[0].size, 5 * INSTANCE_BYTES);

    // Zero-alloc getStats() reuses same object
    assert.strictEqual(renderer.getStats(), renderer.getStats());

    renderer.dispose();
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete (globalThis as Record<string, unknown>).navigator;
    if (prevBufUsage === undefined) delete (globalThis as Record<string, unknown>).GPUBufferUsage;
    else (globalThis as Record<string, unknown>).GPUBufferUsage = prevBufUsage;
    if (prevTexUsage === undefined) delete (globalThis as Record<string, unknown>).GPUTextureUsage;
    else (globalThis as Record<string, unknown>).GPUTextureUsage = prevTexUsage;
    if (prevMapMode === undefined) delete (globalThis as Record<string, unknown>).GPUMapMode;
    else (globalThis as Record<string, unknown>).GPUMapMode = prevMapMode;
  }
});

test('7. WebGPU zeroToOneDepth near-plane culling (orthographic & perspective frustums)', () => {
  // Orthographic frustum looking down -Z from origin: visible z in [-100, -10]
  const orthoProj = new Float32Array(16);
  const orthoView = new Float32Array(16);
  const orthoVP = new Float32Array(16);
  mat4Ortho(orthoProj, -50, 50, -50, 50, 10, 100, true);
  mat4LookAt(orthoView, 0, 0, 0, 0, 0, -1, 0, 1, 0);
  mat4Multiply(orthoVP, orthoProj, orthoView);

  const wOrtho = new WorldState();
  // 65 bricks inside frustum (z = -50) so culling threshold (>64) activates
  for (let i = 0; i < 65; i++) {
    wOrtho.addBrick((i % 10) * 4 - 18, Math.floor(i / 10) * 4 - 12, -50, 1, 1, 1, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  // 1 brick in front of near plane (z = -2): outside [0, 1] NDC (zc < 0), but would pass OpenGL w+z >= 0!
  wOrtho.addBrick(0, 0, -2, 1, 1, 1, 1, 0, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);

  const batches = new RenderBatches();
  // With OpenGL [-1, 1] planes, the z=-2 brick is NOT culled; with zeroToOneDepth=true, it MUST be culled
  batches.buildFromWorld(wOrtho, -1, orthoVP, 0, 0, 0, undefined, false);
  assert.equal(batches.brickOpaqueCount, 66, 'OpenGL [-1,1] near plane would fail to cull z=-2 in [0,1] ortho');

  // Same matrix, toggling zeroToOneDepth=true must invalidate static cache and cull the near-clipped brick
  batches.buildFromWorld(wOrtho, -1, orthoVP, 0, 0, 0, undefined, true);
  assert.equal(batches.brickOpaqueCount, 65, 'WebGPU [0,1] ortho near plane must cull brick at z=-2');
  assert.equal(batches.lastCulledCount, 1);

  // Perspective frustum looking down -Z from origin: near=10, far=200
  const perspProj = new Float32Array(16);
  const perspView = new Float32Array(16);
  const perspVP = new Float32Array(16);
  mat4Perspective(perspProj, (60 * Math.PI) / 180, 16 / 9, 10, 200, true);
  mat4LookAt(perspView, 0, 0, 0, 0, 0, -1, 0, 1, 0);
  mat4Multiply(perspVP, perspProj, perspView);

  const wPersp = new WorldState();
  for (let i = 0; i < 65; i++) {
    wPersp.addBrick((i % 10) * 3 - 13.5, Math.floor(i / 10) * 3 - 9, -60, 1, 1, 1, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  // Brick at z = -4 (between camera at z=0 and near plane at z=-10): zc < 0 in [0, 1], but w+z > 0 in [-1, 1]!
  wPersp.addBrick(0, 0, -4, 1, 1, 1, 1, 0, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);

  const batchesPersp = new RenderBatches();
  batchesPersp.buildFromWorld(wPersp, -1, perspVP, 0, 0, 0, undefined, true);
  assert.equal(batchesPersp.brickOpaqueCount, 65, 'WebGPU [0,1] perspective near plane must cull brick at z=-4');
  assert.equal(batchesPersp.lastCulledCount, 1);
});

test('8. buildFromWorld without lightViewProj skips off-screen shadow casters (WebGL2 zero-waste)', () => {
  const w = new WorldState();
  // 66 bricks visible in front of camera
  for (let i = 0; i < 66; i++) {
    w.addBrick((i % 11) * 3 - 15, 2, Math.floor(i / 11) * 3 - 8, 1, 1, 1, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  // 1 opaque brick behind the camera (z = +55, camera at z = +45 looking toward z = 0)
  // Outside camera frustum, but inside the 160x160 shadow frustum centered on (0, 2, 0)
  w.addBrick(0, 2, 55, 2, 2, 2, 0.8, 0.2, 0.2, MAT_SMOOTH, BF_SOLID, 1.0, 0);

  const cam = makeCamera(0, 25, 45, 0, 2, 0);
  const batches = new RenderBatches();

  // With lightViewProj (WebGPU): off-screen shadow caster is retained
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp, false);
  assert.equal(batches.brickOpaqueCount, 67, 'with lightViewProj, off-screen shadow caster is retained');
  assert.equal(batches.lastCulledCount, 0);

  // Without lightViewProj (WebGL2): off-screen shadow caster is culled
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, undefined, false);
  assert.equal(batches.brickOpaqueCount, 66, 'without lightViewProj, off-screen shadow caster must be culled');
  assert.equal(batches.lastCulledCount, 1);
});

test('9. WebGPU device lost recovery preserves newly configured swapchain; normal dispose unconfigures', async () => {
  const ctxOps: string[] = [];
  let deviceIdx = 0;
  const lostResolvers: Array<(info: { message: string; reason: string }) => void> = [];

  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevBufUsage = (globalThis as Record<string, unknown>).GPUBufferUsage;
  const prevTexUsage = (globalThis as Record<string, unknown>).GPUTextureUsage;
  const prevMapMode = (globalThis as Record<string, unknown>).GPUMapMode;

  (globalThis as Record<string, unknown>).GPUBufferUsage = {
    VERTEX: 0x20, INDEX: 0x10, UNIFORM: 0x40, STORAGE: 0x80,
    COPY_DST: 0x08, COPY_SRC: 0x04, MAP_READ: 0x01, QUERY_RESOLVE: 0x200,
  };
  (globalThis as Record<string, unknown>).GPUTextureUsage = {
    RENDER_ATTACHMENT: 0x10, TEXTURE_BINDING: 0x04,
  };
  (globalThis as Record<string, unknown>).GPUMapMode = { READ: 0x01 };

  const makeMockDevice = () => {
    const id = ++deviceIdx;
    let resolveLost!: (info: { message: string; reason: string }) => void;
    const lost = new Promise<{ message: string; reason: string }>((r) => { resolveLost = r; });
    lostResolvers.push(resolveLost);
    return {
      __id: id,
      lost,
      features: new Set<string>(),
      queue: { writeBuffer: () => {}, submit: () => {} },
      pushErrorScope: () => {},
      popErrorScope: async () => null,
      createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
      createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createBuffer: () => ({ destroy: () => {} }),
      createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
      createSampler: () => ({}),
      createBindGroup: () => ({}),
      createCommandEncoder: () => ({
        beginRenderPass: () => ({
          setPipeline: () => {}, setBindGroup: () => {}, setVertexBuffer: () => {},
          setIndexBuffer: () => {}, draw: () => {}, drawIndexed: () => {}, end: () => {},
        }),
        finish: () => ({}),
      }),
      destroy: () => {},
    };
  };

  const mockGpuCtx = {
    configure: (cfg: { device: { __id: number } }) => { ctxOps.push(`configure:${cfg.device.__id}`); },
    unconfigure: () => { ctxOps.push('unconfigure'); },
    getCurrentTexture: () => ({ createView: () => ({}) }),
  };

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      gpu: {
        requestAdapter: async () => ({
          features: new Set<string>(),
          limits: { maxTextureDimension2D: 8192 },
          requestDevice: async () => makeMockDevice(),
        }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    },
  });

  try {
    const mockCanvas = {
      width: 640,
      height: 360,
      getContext: (id: string) => (id === 'webgpu' ? mockGpuCtx : null),
    } as unknown as HTMLCanvasElement;

    const layer = await GraphicsLayer.create(mockCanvas, 'webgpu');
    assert.ok(layer, 'GraphicsLayer.create should succeed with mock WebGPU');
    assert.deepEqual(ctxOps, ['configure:1']);

    // Simulate WebGPU device lost on device 1
    lostResolvers[0]({ message: 'simulated device lost', reason: 'unknown' });
    // Wait for async recovery microtasks to finish
    await new Promise((r) => setTimeout(r, 20));

    // The last operation on the shared GPUCanvasContext MUST be configure:2, NOT unconfigure!
    assert.equal(ctxOps[ctxOps.length - 1], 'configure:2', `expected canvas to remain configured by device 2, got: ${ctxOps.join(', ')}`);

    // Normal shutdown MUST still unconfigure the canvas
    layer.dispose();
    assert.equal(ctxOps[ctxOps.length - 1], 'unconfigure', `expected normal dispose() to unconfigure canvas, got: ${ctxOps.join(', ')}`);
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete (globalThis as Record<string, unknown>).navigator;
    if (prevBufUsage === undefined) delete (globalThis as Record<string, unknown>).GPUBufferUsage;
    else (globalThis as Record<string, unknown>).GPUBufferUsage = prevBufUsage;
    if (prevTexUsage === undefined) delete (globalThis as Record<string, unknown>).GPUTextureUsage;
    else (globalThis as Record<string, unknown>).GPUTextureUsage = prevTexUsage;
    if (prevMapMode === undefined) delete (globalThis as Record<string, unknown>).GPUMapMode;
    else (globalThis as Record<string, unknown>).GPUMapMode = prevMapMode;
  }
});

test('10. WebGL2 compile() checks COMPILE_STATUS and LINK_STATUS and throws with info log', () => {
  const makeBaseGl = (overrides: Record<string, unknown>) => ({
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteShader: () => {},
    deleteProgram: () => {},
    ...overrides,
  });

  const failCompileGl = makeBaseGl({
    getShaderParameter: () => false,
    getShaderInfoLog: () => 'ERROR: 0:1: syntax error in vertex shader',
  });
  const failCompileCanvas = {
    getContext: (id: string) => (id === 'webgl2' ? failCompileGl : null),
  } as unknown as HTMLCanvasElement;
  const compileFn = (WebGL2FallbackRenderer.prototype as unknown as {
    compile: (vs: string, fs: string) => WebGLProgram;
  }).compile;
  assert.throws(
    () => compileFn.call({ gl: failCompileGl }, 'vs', 'fs'),
    /syntax error in vertex shader/,
    'WebGL2FallbackRenderer.compile should throw with shader info log on compile failure'
  );
  assert.equal(
    WebGL2FallbackRenderer.create(failCompileCanvas),
    null,
    'WebGL2FallbackRenderer.create should catch compile failure and return null'
  );

  const failLinkGl = makeBaseGl({
    getProgramParameter: () => false,
    getProgramInfoLog: () => 'ERROR: varying mismatch at link time',
  });
  const failLinkCanvas = {
    getContext: (id: string) => (id === 'webgl2' ? failLinkGl : null),
  } as unknown as HTMLCanvasElement;
  assert.throws(
    () => compileFn.call({ gl: failLinkGl }, 'vs', 'fs'),
    /varying mismatch at link time/,
    'WebGL2FallbackRenderer.compile should throw with program info log on link failure'
  );
  assert.equal(
    WebGL2FallbackRenderer.create(failLinkCanvas),
    null,
    'WebGL2FallbackRenderer.create should catch link failure and return null'
  );
});

test('11. (#37) ATMOSPHERE_PRESETS have distinct normalized sunDir and lerpAtmosphereInPlace interpolates & normalizes in-place', () => {
  const keys = Object.keys(ATMOSPHERE_PRESETS) as (keyof typeof ATMOSPHERE_PRESETS)[];
  const seen = new Set<string>();
  for (const k of keys) {
    const preset = ATMOSPHERE_PRESETS[k];
    assert.ok(Array.isArray(preset.sunDir) && preset.sunDir.length === 3, `${k} must have 3-component sunDir`);
    const len = Math.hypot(preset.sunDir[0], preset.sunDir[1], preset.sunDir[2]);
    assert.ok(Math.abs(len - 1.0) < 1e-4, `${k} sunDir must be unit length, got ${len}`);
    const sig = preset.sunDir.map((v) => v.toFixed(3)).join(',');
    assert.ok(!seen.has(sig), `${k} sunDir must be distinct (${sig})`);
    seen.add(sig);
  }

  // Verify day, sunset, night directions match spec
  const dayLen = Math.hypot(0.45, 0.78, 0.42);
  assert.ok(Math.abs(ATMOSPHERE_PRESETS.day.sunDir[0] - 0.45 / dayLen) < 1e-4);
  assert.ok(Math.abs(ATMOSPHERE_PRESETS.day.sunDir[1] - 0.78 / dayLen) < 1e-4);
  assert.ok(Math.abs(ATMOSPHERE_PRESETS.day.sunDir[2] - 0.42 / dayLen) < 1e-4);

  const sunLen = Math.hypot(-0.82, 0.34, 0.46);
  assert.ok(Math.abs(ATMOSPHERE_PRESETS.sunset.sunDir[0] - (-0.82 / sunLen)) < 1e-4);
  assert.ok(Math.abs(ATMOSPHERE_PRESETS.sunset.sunDir[1] - (0.34 / sunLen)) < 1e-4);
  assert.ok(Math.abs(ATMOSPHERE_PRESETS.sunset.sunDir[2] - (0.46 / sunLen)) < 1e-4);

  const nightLen = Math.hypot(-0.32, 0.74, -0.59);
  assert.ok(Math.abs(ATMOSPHERE_PRESETS.night.sunDir[0] - (-0.32 / nightLen)) < 1e-4);
  assert.ok(Math.abs(ATMOSPHERE_PRESETS.night.sunDir[1] - (0.74 / nightLen)) < 1e-4);
  assert.ok(Math.abs(ATMOSPHERE_PRESETS.night.sunDir[2] - (-0.59 / nightLen)) < 1e-4);

  // In-place interpolation preserves array reference and normalizes unit length
  const cur = cloneAtmosphere(ATMOSPHERE_PRESETS.day);
  const origSunDirRef = cur.sunDir;
  lerpAtmosphereInPlace(cur, ATMOSPHERE_PRESETS.sunset, 0.5, 0);
  assert.strictEqual(cur.sunDir, origSunDirRef, 'lerpAtmosphereInPlace must not allocate a new sunDir array');
  const midLen = Math.hypot(cur.sunDir[0], cur.sunDir[1], cur.sunDir[2]);
  assert.ok(Math.abs(midLen - 1.0) < 1e-4, `interpolated sunDir must be unit length, got ${midLen}`);
  assert.ok(cur.sunDir[0] < ATMOSPHERE_PRESETS.day.sunDir[0] && cur.sunDir[0] > ATMOSPHERE_PRESETS.sunset.sunDir[0]);
});

test('12. (#12) Translucent spheres, cylinders & corner wedges route to translucent batches with real alpha and back-to-front sort', () => {
  const w = new WorldState();

  // Static translucent sphere (axis-aligned) + static translucent sphere (quaternion-rotated)
  const s1 = w.addBrick(0, 2, 10, 2, 2, 2, 0.2, 0.6, 1.0, MAT_SMOOTH, BF_SOLID, 0.4, 0);
  w.bShape[s1] = SHAPE_SPHERE;
  const s2 = w.addBrick(0, 2, -10, 2, 2, 2, 0.2, 0.6, 1.0, MAT_SMOOTH, BF_SOLID, 0.4, 0);
  w.bShape[s2] = SHAPE_SPHERE;
  w.setBrickQuat(s2, 0.3, 0.4, 0.5, Math.sqrt(1 - 0.09 - 0.16 - 0.25));

  // Static translucent cylinder + dynamic translucent cylinder
  const c1 = w.addBrick(4, 2, 8, 2, 4, 2, 0.9, 0.3, 0.2, MAT_SMOOTH, BF_SOLID, 0.4, 0);
  w.bShape[c1] = SHAPE_CYLINDER;
  const c2 = w.addBrick(4, 2, -8, 2, 4, 2, 0.9, 0.3, 0.2, MAT_SMOOTH, BF_SOLID, 0.4, 0);
  w.bShape[c2] = SHAPE_CYLINDER;
  w.setBrickMotion(c2, 0, 1, 1, 0);

  // Static translucent corner wedge + quaternion-rotated translucent corner wedge
  const cw1 = w.addBrick(-4, 2, 6, 2, 2, 2, 0.3, 0.9, 0.4, MAT_SMOOTH, BF_SOLID, 0.4, 0);
  w.bShape[cw1] = SHAPE_CORNER_WEDGE;
  const cw2 = w.addBrick(-4, 2, -6, 2, 2, 2, 0.3, 0.9, 0.4, MAT_SMOOTH, BF_SOLID, 0.4, 0);
  w.bShape[cw2] = SHAPE_CORNER_WEDGE;
  w.setBrickQuat(cw2, 0.2, 0.5, 0.1, Math.sqrt(1 - 0.04 - 0.25 - 0.01));

  const batches = new RenderBatches();
  const cam = makeCamera(0, 8, 30, 0, 2, 0);
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ);

  // Must NOT land in opaque buffers
  assert.equal(batches.sphereCount, 0, 'translucent spheres must not route to opaque spheres');
  assert.equal(batches.propCount[PROP_CYL], 0, 'translucent cylinders must not route to opaque props[PROP_CYL]');
  assert.equal(batches.propCount[PROP_CORNER_WEDGE], 0, 'translucent corner wedges must not route to opaque props[PROP_CORNER_WEDGE]');

  // Must land in translucent buffers with alpha = 0.4 and sorted back-to-front (farther z=-10/-8/-6 first)
  assert.equal(batches.sphereTranspCount, 2);
  assert.ok(Math.abs(batches.sphereTransp[19] - 0.4) < 1e-4, 'sphereTransp[0] alpha must be 0.4');
  assert.ok(Math.abs(batches.sphereTransp[INSTANCE_FLOATS + 19] - 0.4) < 1e-4, 'sphereTransp[1] alpha must be 0.4');
  assert.ok(batches.sphereTransp[14] < batches.sphereTransp[INSTANCE_FLOATS + 14], 'sphereTransp must sort back-to-front');

  assert.equal(batches.cylTranspCount, 2);
  assert.ok(Math.abs(batches.cylTransp[19] - 0.4) < 1e-4, 'cylTransp[0] alpha must be 0.4');
  assert.ok(Math.abs(batches.cylTransp[INSTANCE_FLOATS + 19] - 0.4) < 1e-4, 'cylTransp[1] alpha must be 0.4');
  assert.ok(batches.cylTransp[14] < batches.cylTransp[INSTANCE_FLOATS + 14], 'cylTransp must sort back-to-front');

  assert.equal(batches.cwTranspCount, 2);
  assert.ok(Math.abs(batches.cwTransp[19] - 0.4) < 1e-4, 'cwTransp[0] alpha must be 0.4');
  assert.ok(Math.abs(batches.cwTransp[INSTANCE_FLOATS + 19] - 0.4) < 1e-4, 'cwTransp[1] alpha must be 0.4');
  assert.ok(batches.cwTransp[14] < batches.cwTransp[INSTANCE_FLOATS + 14], 'cwTransp must sort back-to-front');
});

test('13. (#36) Static world sphere & prop caps reserve dynamic headroom for projectiles and hats', () => {
  const batches = new RenderBatches();

  // Fill world with 2,100 static opaque spheres + 1 active projectile
  const w = new WorldState();
  for (let i = 0; i < 2100; i++) {
    const idx = w.addBrick((i % 50) * 3, 2, Math.floor(i / 50) * 3, 2, 2, 2, 0.7, 0.3, 0.3, MAT_SMOOTH, BF_SOLID, 1.0, 0);
    w.bShape[idx] = SHAPE_SPHERE;
  }
  w.prActive[0] = 1;
  w.prType[0] = PROJ_ROCKET;
  w.prPosX[0] = 0; w.prPosY[0] = 10; w.prPosZ[0] = 0;

  batches.buildFromWorld(w, -1);
  assert.equal(batches.spheresStaticCount, MAX_SPHERE_INST - 256, 'static spheres must cap at MAX_SPHERE_INST - 256');
  assert.equal(batches.sphereCount, MAX_SPHERE_INST - 256 + 1, 'projectile must emit into reserved sphere headroom');

  // Fill world with 4,100 static opaque cylinders + 1 player with cylinder hat
  const w2 = new WorldState();
  for (let i = 0; i < 4100; i++) {
    const idx = w2.addBrick((i % 64) * 3, 2, Math.floor(i / 64) * 3, 2, 2, 2, 0.4, 0.7, 0.4, MAT_SMOOTH, BF_SOLID, 1.0, 0);
    w2.bShape[idx] = SHAPE_CYLINDER;
  }
  w2.pConnected[0] = 1;
  w2.pAlive[0] = 1;
  w2.pPosX[0] = 0; w2.pPosY[0] = 2; w2.pPosZ[0] = 0;
  w2.pAvatar[0 * AVATAR_BYTES + 7] = 6; // Golden Crown uses cylinder/prop parts

  batches.buildFromWorld(w2, -1);
  assert.equal(batches.propsStaticCount[PROP_CYL], MAX_PROP_INST - 512, 'static props must cap at MAX_PROP_INST - 512');
  assert.ok(batches.propCount[PROP_CYL] > batches.propsStaticCount[PROP_CYL], 'avatar hat props must emit into reserved prop headroom');
});

test('14. (#38) Static upload version tracking for spheres & props[]', () => {
  const w = new WorldState();
  for (let i = 0; i < 65; i++) {
    w.addBrick((i % 10) * 3 - 15, 2, Math.floor(i / 10) * 3 - 10, 2, 2, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  const sp = w.addBrick(0, 5, 0, 2, 2, 2, 0.9, 0.2, 0.2, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.bShape[sp] = SHAPE_SPHERE;
  const cy = w.addBrick(3, 5, 0, 2, 2, 2, 0.2, 0.9, 0.2, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.bShape[cy] = SHAPE_CYLINDER;

  const cam1 = makeCamera(0, 25, 45, 0, 2, 0);
  const cam2 = makeCamera(5, 25, 45, 0, 2, 0);
  const batches = new RenderBatches();

  batches.buildFromWorld(w, -1, cam1.vp, cam1.camX, cam1.camY, cam1.camZ, cam1.lvp);
  assert.equal(batches.spheresStaticCount, 1);
  assert.equal(batches.propsStaticCount[PROP_CYL], 1);
  const sVer1 = batches.spheresStaticVersion;
  const pVer1 = batches.propsStaticVersion[PROP_CYL];

  // Frame 2: same camera -> versions stay unchanged
  batches.buildFromWorld(w, -1, cam1.vp, cam1.camX, cam1.camY, cam1.camZ, cam1.lvp);
  assert.equal(batches.spheresStaticVersion, sVer1);
  assert.equal(batches.propsStaticVersion[PROP_CYL], pVer1);

  // Frame 3: small camera move with all chunks resident -> versions stay unchanged (P1 #8)
  batches.buildFromWorld(w, -1, cam2.vp, cam2.camX, cam2.camY, cam2.camZ, cam2.lvp);
  assert.equal(batches.spheresStaticVersion, sVer1);
  assert.equal(batches.propsStaticVersion[PROP_CYL], pVer1);

  // Frame 4: static world mutates -> versions increment
  w.setBrickActive(0, 0, true);
  batches.buildFromWorld(w, -1, cam2.vp, cam2.camX, cam2.camY, cam2.camZ, cam2.lvp);
  assert.notEqual(batches.spheresStaticVersion, sVer1);
  assert.notEqual(batches.propsStaticVersion[PROP_CYL], pVer1);
});

test('15. (#41) Frustum culling for off-screen dynamic entities (players, NPCs, debris, projectiles, particles)', () => {
  const w = new WorldState();
  // Camera at (0, 10, 40) looking toward (0, 2, 0) along -Z
  const cam = makeCamera(0, 10, 40, 0, 2, 0);

  // On-screen player (z = 0) and off-screen player behind camera (z = 80)
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0;
  w.pAvatar[0 * AVATAR_BYTES + 7] = 0; w.pToolSlot[0] = 0;
  w.pConnected[1] = 1; w.pAlive[1] = 1; w.pPosX[1] = 0; w.pPosY[1] = 2; w.pPosZ[1] = 80;
  w.pAvatar[1 * AVATAR_BYTES + 7] = 0; w.pToolSlot[1] = 0;

  // On-screen NPC (z = -5) and off-screen NPC behind camera (z = 90)
  w.npcCount = 2;
  w.nActive[0] = 1; w.nHp[0] = 100; w.nPosX[0] = 4; w.nPosY[0] = 2; w.nPosZ[0] = -5;
  w.nActive[1] = 1; w.nHp[1] = 100; w.nPosX[1] = 4; w.nPosY[1] = 2; w.nPosZ[1] = 90;

  // On-screen debris (z = 2) and off-screen debris behind camera (z = 85)
  w.dActive[0] = 1; w.dPosX[0] = -4; w.dPosY[0] = 3; w.dPosZ[0] = 2;
  w.dHalfX[0] = 0.5; w.dHalfY[0] = 0.5; w.dHalfZ[0] = 0.5; w.dQuat[3] = 1;
  w.dActive[1] = 1; w.dPosX[1] = -4; w.dPosY[1] = 3; w.dPosZ[1] = 85;
  w.dHalfX[1] = 0.5; w.dHalfY[1] = 0.5; w.dHalfZ[1] = 0.5; w.dQuat[7] = 1;

  // On-screen projectile (z = 5) and off-screen projectile behind camera (z = 85)
  w.prActive[0] = 1; w.prType[0] = PROJ_ROCKET; w.prPosX[0] = 0; w.prPosY[0] = 5; w.prPosZ[0] = 5;
  w.prActive[1] = 1; w.prType[1] = PROJ_ROCKET; w.prPosX[1] = 0; w.prPosY[1] = 5; w.prPosZ[1] = 85;

  // On-screen particle (z = 3) and off-screen particle behind camera (z = 85)
  w.ptActive[0] = 1; w.ptLife[0] = 0.5; w.ptMaxLife[0] = 1.0; w.ptSize[0] = 0.6;
  w.ptPosX[0] = 2; w.ptPosY[0] = 4; w.ptPosZ[0] = 3;
  w.ptActive[1] = 1; w.ptLife[1] = 0.5; w.ptMaxLife[1] = 1.0; w.ptSize[1] = 0.6;
  w.ptPosX[1] = 2; w.ptPosY[1] = 4; w.ptPosZ[1] = 85;

  const batches = new RenderBatches();
  // Unculled baseline (no viewProj)
  batches.buildFromWorld(w, -1);
  assert.equal(batches.headCount, 4, 'unculled: 2 players + 2 NPCs');
  assert.equal(batches.sphereCount, 2, 'unculled: 2 projectiles');
  assert.equal(batches.brickTranspCount, 2, 'unculled: 2 particles');
  const unculledOpaque = batches.brickOpaqueCount;

  // Culled with viewProj (even with 0 bricks!)
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ);
  assert.equal(batches.headCount, 2, 'culled: only 1 on-screen player + 1 on-screen NPC');
  assert.equal(batches.sphereCount, 1, 'culled: only 1 on-screen projectile');
  assert.equal(batches.brickTranspCount, 1, 'culled: only 1 on-screen particle');
  assert.ok(batches.brickOpaqueCount < unculledOpaque, 'culled: off-screen player/NPC limbs & debris must be skipped');
});

test('Wave 3 #41 regression: off-screen dynamic shadow caster inside lightViewProj is retained for shadow pass', () => {
  const w = new WorldState();
  // Projectile behind camera (z = 25) when camera is at (0, 10, 10) looking toward -Z (0, 5, -20)
  w.prActive[0] = 1;
  w.prType[0] = 1;
  w.prPosX[0] = 0;
  w.prPosY[0] = 6;
  w.prPosZ[0] = 25;

  const view = new Float32Array(16);
  const proj = new Float32Array(16);
  const vp = new Float32Array(16);
  mat4LookAt(view, 0, 10, 10, 0, 5, -20, 0, 1, 0);
  mat4Perspective(proj, Math.PI / 3, 16 / 9, 0.4, 200, false);
  mat4Multiply(vp, proj, view);

  // Without shadow frustum, behind-camera projectile is culled
  const bNoShadow = new RenderBatches();
  bNoShadow.buildFromWorld(w, -1, vp, 0, 10, 10, undefined, false);
  assert.equal(bNoShadow.sphereCount, 0, 'Off-screen projectile without shadow frustum should be culled');

  // With shadow frustum covering (0, 6, 25), projectile is retained so it casts a shadow
  const lView = new Float32Array(16);
  const lProj = new Float32Array(16);
  const lvp = new Float32Array(16);
  mat4LookAt(lView, 0, 60, 25, 0, 0, 25, 0, 0, -1);
  mat4Ortho(lProj, -40, 40, -40, 40, 5, 160, false);
  mat4Multiply(lvp, lProj, lView);

  const bWithShadow = new RenderBatches();
  bWithShadow.buildFromWorld(w, -1, vp, 0, 10, 10, lvp, false);
  assert.equal(bWithShadow.sphereCount, 1, 'Off-screen projectile inside shadow frustum must be retained');
});

test('16. (P1 #8) Moving camera across multi-chunk world does NOT bump static opaque versions every frame', () => {
  const w = new WorldState();
  // 400 bricks across a wide 16-chunk grid (-200..+200)
  for (let i = 0; i < 400; i++) {
    const gx = (i % 20) * 20 - 200;
    const gz = Math.floor(i / 20) * 20 - 200;
    w.addBrick(gx, 2, gz, 4, 2, 4, 0.5, 0.6, 0.7, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  const batches = new RenderBatches();
  let versionBumps = 0;
  let prevVer = -1;

  // Pan camera smoothly over 30 frames (1 stud per frame = 30 studs total, within +48 stud hysteresis!)
  for (let f = 0; f < 30; f++) {
    const cam = makeCamera(f * 1.0, 28, 80, f * 1.0, 2, 0);
    batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
    if (batches.staticBrickOpaqueVersion !== prevVer) {
      versionBumps++;
      prevVer = batches.staticBrickOpaqueVersion;
    }
  }
  // Frame 0 (initial exact cull) + at most 1 hysteresis upgrade on Frame 1 -> <= 2 bumps across 30 moving frames!
  assert.ok(versionBumps <= 2, `Expected <= 2 static opaque version bumps across 30 moving frames, got ${versionBumps}`);
});

test('17. (P1 #9) Grounded player/NPC contact shadows do NOT defeat static-camera transparent sort cache', () => {
  const w = new WorldState();
  for (let i = 0; i < 70; i++) {
    w.addBrick((i % 10) * 3 - 15, 0, Math.floor(i / 10) * 3 - 10, 2, 1, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  // 4 static transparent bricks
  w.addBrick(0, 3, 10, 2, 2, 2, 0.2, 0.7, 0.9, MAT_SMOOTH, BF_SOLID, 0.5, 0);
  w.addBrick(0, 3, 0, 2, 2, 2, 0.2, 0.7, 0.9, MAT_SMOOTH, BF_SOLID, 0.5, 0);
  w.addBrick(0, 3, -10, 2, 2, 2, 0.2, 0.7, 0.9, MAT_SMOOTH, BF_SOLID, 0.5, 0);
  w.addBrick(0, 3, -20, 2, 2, 2, 0.2, 0.7, 0.9, MAT_SMOOTH, BF_SOLID, 0.5, 0);

  // Grounded player + grounded NPC (both emit contact shadow discs)
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pGrounded[0] = 1;
  w.pPosX[0] = 2; w.pPosY[0] = 1; w.pPosZ[0] = 4;
  w.npcCount = 1; w.nActive[0] = 1; w.nHp[0] = 100; w.nGrounded[0] = 1;
  w.nPosX[0] = -2; w.nPosY[0] = 1; w.nPosZ[0] = 4;

  const cam = makeCamera(0, 12, 35, 0, 2, 0);
  const batches = new RenderBatches();

  // Frame 1: sorts the 4 static transparent bricks; 2 contact shadows route to dedicated contactShadowBuf
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.staticBrickTranspCount, 4);
  assert.equal(batches.brickTranspCount, 4);
  assert.equal(batches.contactShadowCount, 2);
  const ver1 = batches.staticBrickTranspVersion;

  // Frame 2: player moves slightly while grounded, camera stationary -> staticBrickTranspVersion MUST stay unchanged!
  w.pPosX[0] = 2.5;
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.staticBrickTranspCount, 4);
  assert.equal(batches.brickTranspCount, 4);
  assert.equal(batches.contactShadowCount, 2);
  assert.equal(batches.staticBrickTranspVersion, ver1, 'grounded avatar contact shadows must not invalidate static transparent sort prefix');

  // Verify the 4 static transparent bricks remain sorted back-to-front at [0..4)
  const zs = [0, 1, 2, 3].map((i) => batches.brickTransp[i * INSTANCE_FLOATS + 14]);
  assert.deepEqual(zs, [-20, -10, 0, 10]);
});

test('18. (P2 #21 & #22) cachedVisibleTransp geometric growth and translucent dirty-tracked GPU uploads', () => {
  const w = new WorldState();
  for (let i = 0; i < 70; i++) {
    w.addBrick((i % 10) * 3 - 15, 0, Math.floor(i / 10) * 3 - 10, 2, 1, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  // Static transparent bricks + wedges + spheres + cylinders + corner wedges
  for (let i = 0; i < 6; i++) {
    w.addBrick(i * 2 - 5, 3, 0, 1.5, 1.5, 1.5, 0.2, 0.6, 0.9, MAT_SMOOTH, BF_SOLID, 0.5, 0);
  }
  w.addWedge(0, 5, 0, 2, 2, 2, 0.3, 0.8, 0.4, 0, MAT_SMOOTH, BF_SOLID, 0.5, 0);
  const sp = w.addBrick(3, 5, 0, 2, 2, 2, 0.9, 0.3, 0.3, MAT_SMOOTH, BF_SOLID, 0.5, 0);
  w.bShape[sp] = SHAPE_SPHERE;
  const cy = w.addBrick(-3, 5, 0, 2, 2, 2, 0.9, 0.8, 0.2, MAT_SMOOTH, BF_SOLID, 0.5, 0);
  w.bShape[cy] = SHAPE_CYLINDER;
  const cw = w.addBrick(0, 7, 0, 2, 2, 2, 0.7, 0.3, 0.9, MAT_SMOOTH, BF_SOLID, 0.5, 0);
  w.bShape[cw] = SHAPE_CORNER_WEDGE;

  const cam = makeCamera(0, 14, 35, 0, 3, 0);
  const batches = new RenderBatches();

  // Frame 1: pure static transparents -> cachedVisibleTranspBrick should NOT even be allocated yet (zero wasted copy!)
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal((batches as unknown as { cachedVisibleTranspBrick: Float32Array | null }).cachedVisibleTranspBrick, null);
  const btVer1 = batches.staticBrickTranspVersion;
  const wtVer1 = batches.wedgeTranspVersion;
  const stVer1 = batches.sphereTranspVersion;
  const ctVer1 = batches.cylTranspVersion;
  const cwtVer1 = batches.cwTranspVersion;

  // Frame 2: identical static camera -> ALL 5 translucent versions remain unchanged!
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.staticBrickTranspVersion, btVer1);
  assert.equal(batches.wedgeTranspVersion, wtVer1);
  assert.equal(batches.sphereTranspVersion, stVer1);
  assert.equal(batches.cylTranspVersion, ctVer1);
  assert.equal(batches.cwTranspVersion, cwtVer1);

  // Frame 3: add dynamic particles -> global back-to-front sort interleaves dynamic particles with static transparents
  const btFullVer1 = batches.brickTranspVersion;
  w.ptActive[0] = 1; w.ptLife[0] = 0.5; w.ptMaxLife[0] = 1.0; w.ptSize[0] = 0.5;
  w.ptPosX[0] = 0; w.ptPosY[0] = 3; w.ptPosZ[0] = 2;
  w.ptActive[1] = 1; w.ptLife[1] = 0.5; w.ptMaxLife[1] = 1.0; w.ptSize[1] = 0.5;
  w.ptPosX[1] = 0; w.ptPosY[1] = 3; w.ptPosZ[1] = -8;
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.notEqual(batches.staticBrickTranspVersion, btVer1, 'global brickTransp sort bumps staticBrickTranspVersion for full upload');
  assert.notEqual(batches.brickTranspVersion, btFullVer1, 'brickTranspVersion must bump when dynamic particles are present');
  assert.equal(batches.brickTranspCount, batches.staticBrickTranspCount + 2, '2 particles emitted into brickTransp');
  // Global sort: farthest particle (z=-8) must be index 0 before z=0 static bricks, nearest (z=2) must be last!
  const firstZ = batches.brickTransp[14];
  const lastZ = batches.brickTransp[(batches.brickTranspCount - 1) * INSTANCE_FLOATS + 14];
  assert.equal(firstZ, -8, `farthest particle (z=-8) must sort before static bricks, got ${firstZ}`);
  assert.equal(lastZ, 2, `nearest particle (z=2) must sort after static bricks, got ${lastZ}`);
  // Other 4 translucent batches were unaffected -> versions stay unchanged!
  assert.equal(batches.wedgeTranspVersion, wtVer1);
  assert.equal(batches.sphereTranspVersion, stVer1);
  assert.equal(batches.cylTranspVersion, ctVer1);
  assert.equal(batches.cwTranspVersion, cwtVer1);
});

test('19. (P2 #20 & #23) Decoupled camera/shadow static opaque segments and renderer shadowRes', () => {
  const w = new WorldState();
  // 66 bricks in front of camera AND inside shadow frustum (around z = -20)
  for (let i = 0; i < 66; i++) {
    w.addBrick((i % 11) * 3 - 15, 2, -20 - Math.floor(i / 11) * 3, 2, 2, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  // 1 far brick inside camera frustum (z = -400) but FAR outside 160x160 shadow frustum -> Segment A (camOnly)
  w.addBrick(0, 10, -400, 6, 6, 6, 0.2, 0.8, 0.2, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  // 1 behind-camera brick (z = +55) outside camera frustum but inside shadow frustum -> Segment C (shadowOnly)
  w.addBrick(0, 2, 55, 2, 2, 2, 0.8, 0.2, 0.2, MAT_SMOOTH, BF_SOLID, 1.0, 0);

  const cam = makeCamera(0, 25, 45, 0, 2, 0);
  const batches = new RenderBatches();
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);

  assert.equal(batches.staticBrickOpaqueCount, 68);
  assert.equal(batches.staticBrickShadowStart, 1, 'far camera-only brick must be in Segment A [0..1), skipped by shadow pass');
  assert.equal(batches.staticBrickMainEnd, 67, 'behind-camera shadow-only brick must be in Segment C [67..68), skipped by main pass');
});

test('20. (P1 #6) Inactive STATIC_EXCL_FLAGS brick stays tracked in dynamicBrickIds and respawns without static rebuild', () => {
  const w = new WorldState();
  for (let i = 0; i < 70; i++) {
    w.addBrick((i % 10) * 3 - 15, 0, Math.floor(i / 10) * 3 - 10, 2, 1, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  const spleefIdx = w.addBrick(0, 4, 0, 2, 1, 2, 1, 0.2, 0.2, MAT_SMOOTH, BF_SOLID | BF_SPLEEF, 1.0, 0);
  // Deactivate spleef brick BEFORE first buildFromWorld / rebuildStaticCache
  w.bActive[spleefIdx] = 0;

  const cam = makeCamera(0, 25, 45, 0, 2, 0);
  const batches = new RenderBatches();
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.staticBrickOpaqueCount, 70);
  assert.equal(batches.brickOpaqueCount, 70);
  const ver1 = batches.staticBrickOpaqueVersion;

  // Re-activate spleef brick WITHOUT bumping renderStaticVersion -> must appear in dynamic tail with 0 static rebuild!
  w.bActive[spleefIdx] = 1;
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.staticBrickOpaqueCount, 70);
  assert.equal(batches.brickOpaqueCount, 71, 'respawned spleef brick must render in dynamic tail');
  assert.equal(batches.staticBrickOpaqueVersion, ver1, 'spleef toggle must not invalidate static opaque cache');
});

test('skyboxId reflects WorldState.skyboxPreset and R6 swimming animates limbs', () => {
  const w = new WorldState();
  w.skyboxPreset = 'aurora';
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 4; w.pPosZ[0] = 0;
  w.pSwimming[0] = 1;
  w.simTime = 1.25;
  const batches = new RenderBatches();
  batches.buildFromWorld(w, -1);
  assert.equal(batches.skyboxId, 7);
  assert.ok(batches.brickOpaqueCount >= 5, 'Swimming R6 player emits limbs');
  assert.equal(batches.headCount, 1);
});

test('Track A #10 & #11: WebGL2 onContextRestored resets liveDecalVer, static spheres skip shadow pass, and shadow caster helpers are hoisted', async () => {
  // Verify shadow caster helpers are hoisted prototype methods (zero per-frame closures)
  assert.equal(typeof (WebGL2FallbackRenderer.prototype as unknown as { drawShadowCasters?: unknown }).drawShadowCasters, 'function');
  assert.equal(typeof (WebGPURenderer.prototype as unknown as { drawGpuShadowCasters?: unknown }).drawGpuShadowCasters, 'function');

  // Test WebGL2 onContextRestored liveDecalVer reset + static-sphere shadow dirty skip
  const glShadowFboBinds: number[] = [];
  const fakeFbo = { __fbo: 1 };
  const fakeTex = { __tex: 1 };
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const mockGl: Record<string, unknown> = {
    VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, COMPILE_STATUS: 0x8b81, LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, STATIC_DRAW: 0x88e4, DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406, UNSIGNED_SHORT: 0x1403, UNSIGNED_BYTE: 0x1401, TRIANGLES: 0x0004,
    DEPTH_TEST: 0x0b71, CULL_FACE: 0x0b44, BACK: 0x0405, LEQUAL: 0x0203, BLEND: 0x0be2,
    SRC_ALPHA: 0x0302, ONE_MINUS_SRC_ALPHA: 0x0303, POLYGON_OFFSET_FILL: 0x8037,
    COLOR_BUFFER_BIT: 0x4000, DEPTH_BUFFER_BIT: 0x0100, TEXTURE_2D: 0x0de1, TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1, TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, CLAMP_TO_EDGE: 0x812f, NEAREST: 0x2600,
    LINEAR: 0x2601, DEPTH_COMPONENT24: 0x81a6, DEPTH_COMPONENT: 0x1902, UNSIGNED_INT: 0x1405,
    FRAMEBUFFER: 0x8d40, DEPTH_ATTACHMENT: 0x8d00, NONE: 0, RGBA: 0x1908,
    TEXTURE_COMPARE_MODE: 0x884c, COMPARE_REF_TO_TEXTURE: 0x884e, TEXTURE_COMPARE_FUNC: 0x884d,
    FRAMEBUFFER_COMPLETE: 0x8cd5, checkFramebufferStatus: () => 0x8cd5,
    drawingBufferWidth: 800, drawingBufferHeight: 600,
    createShader: () => ({}), shaderSource: () => {}, compileShader: () => {},
    getShaderParameter: () => true, getShaderInfoLog: () => '',
    createProgram: () => ({}), attachShader: () => {}, linkProgram: () => {},
    getProgramParameter: () => true, getProgramInfoLog: () => '', deleteShader: () => {},
    getUniformLocation: () => ({}), createVertexArray: () => ({}), bindVertexArray: () => {},
    createBuffer: () => ({}), bindBuffer: () => {}, bufferData: () => {}, bufferSubData: () => {},
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {},
    createTexture: () => fakeTex, bindTexture: () => {}, texImage2D: () => {}, texParameteri: () => {},
    createFramebuffer: () => fakeFbo,
    bindFramebuffer: (_t: number, fb: unknown) => { if (fb === fakeFbo) glShadowFboBinds.push(1); },
    framebufferTexture2D: () => {}, drawBuffers: () => {}, readBuffer: () => {},
    enable: () => {}, disable: () => {}, depthFunc: () => {}, cullFace: () => {},
    blendFunc: () => {}, viewport: () => {}, colorMask: () => {}, depthMask: () => {},
    clear: () => {}, clearColor: () => {}, polygonOffset: () => {}, useProgram: () => {},
    uniformMatrix4fv: () => {}, uniform4f: () => {}, uniform4fv: () => {}, uniform1f: () => {},
    uniform1i: () => {}, activeTexture: () => {}, drawElementsInstanced: () => {}, drawArrays: () => {}, getExtension: () => null,
    deleteProgram: () => {}, deleteBuffer: () => {}, deleteVertexArray: () => {},
    deleteTexture: () => {}, deleteFramebuffer: () => {},
  };
  const mockCanvas = {
    width: 800, height: 600,
    getContext: () => mockGl,
    addEventListener: (ev: string, fn: (...args: unknown[]) => void) => listeners.set(ev, fn),
    removeEventListener: () => {},
  } as unknown as HTMLCanvasElement;

  const glRenderer = WebGL2FallbackRenderer.create(mockCanvas);
  assert.ok(glRenderer);

  // #10: simulate liveDecalVer set, then context restored -> liveDecalVer must reset to -1
  (glRenderer as unknown as { liveDecalVer: number }).liveDecalVer = 42;
  listeners.get('webglcontextrestored')?.();
  assert.equal((glRenderer as unknown as { liveDecalVer: number }).liveDecalVer, -1, 'onContextRestored must reset liveDecalVer to -1');

  // #11: scene with ONLY static spheres (0 dynamic instances) -> frame 2 must skip shadow pass
  const w = new WorldState();
  const sp = w.addBrick(0, 2, 0, 2, 2, 2, 1, 0, 0, MAT_SMOOTH, BF_SOLID);
  w.bShape[sp] = SHAPE_SPHERE;
  const batches = new RenderBatches();
  const cam = makeCamera(0, 10, 20, 0, 2, 0);
  batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(batches.sphereCount, 1);
  assert.equal(batches.spheresStaticCount, 1);

  glShadowFboBinds.length = 0;
  glRenderer.render(cam.vp, cam.vp, cam.lvp, cam.camX, cam.camY, cam.camZ, 0, batches);
  assert.equal(glShadowFboBinds.length, 1, 'frame 1 should render shadow map once');
  glRenderer.render(cam.vp, cam.vp, cam.lvp, cam.camX, cam.camY, cam.camZ, 0.016, batches);
  assert.equal(glShadowFboBinds.length, 1, 'frame 2 with only static spheres must skip shadow pass');
});

test('Playtest Audit #1/#4/#8/#13/#14/#3/#25: contact shadows on wedges/swim/seat, ragdoll hat & custom shirt, 1st-person viewmodel, and shader parity', async () => {
  const fs = await import('node:fs');
  const gl2 = fs.readFileSync(new URL('./rendererWebGL2.ts', import.meta.url), 'utf8');
  const gpu = fs.readFileSync(new URL('./rendererWebGPU.ts', import.meta.url), 'utf8');
  // #1: Cascade 0 sampled without borderFade and blended smoothly into Cascade 1
  assert.ok(gl2.includes('sampleShadowTile(p0, vec2(0.0, 0.0), vec2(0.5, 0.5), texel, 0.0010, false)'), 'WebGL2 Cascade 0 must skip borderFade');
  assert.ok(gpu.includes('sampleShadowTile(uv0, p0.z, vec2<f32>(0.0, 0.0), vec2<f32>(0.5, 0.5), texel, 0.0010, false)'), 'WebGPU Cascade 0 must skip borderFade');
  // #4: Smooth shadow distance fade instead of hard 170-stud cutoff
  assert.ok(gl2.includes('smoothstep(185.0, 215.0, dist)') && !gl2.includes('dist > 170.0'), 'WebGL2 must smooth-fade shadows');
  assert.ok(gpu.includes('smoothstep(185.0, 215.0, dist)') && !gpu.includes('dist <= 170.0'), 'WebGPU must smooth-fade shadows');
  // #8: Skybox at z = 1.0 (not 0.9999)
  assert.ok(gl2.includes('gl_Position = vec4(vNdc, 1.0, 1.0);') && gpu.includes('out.pos = vec4<f32>(p, 1.0, 1.0);'), 'Skybox z must be 1.0 in both backends');
  // #13: Backface culling disabled for translucent pass + front-facing normal flip
  assert.ok(gl2.includes('gl.disable(gl.CULL_FACE)') && gl2.includes('if (!gl_FrontFacing) N = -N;'), 'WebGL2 must render underwater water surface');
  assert.ok(gpu.includes("cullMode: 'none'") && gpu.includes('if (!isFront) { N = -N; }'), 'WebGPU must render underwater water surface');

  // #14: Contact shadow aligns to wedge ramp, respects scale, suppresses when swimming/seated
  const w = new WorldState();
  const wedgeIdx = w.addBrick(0, 2, 0, 6, 4, 8, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.bShape[wedgeIdx] = SHAPE_WEDGE;
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pGrounded[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 4; w.pPosZ[0] = 0;
  w.pStandingBrick[0] = wedgeIdx;
  const cam = makeCamera(0, 10, 20, 0, 4, 0);
  const b = new RenderBatches();
  b.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(b.contactShadowCount, 1);
  assert.equal(b.contactShadowBuf[20], 12, 'contact shadow must use MAT_CONTACT_SHADOW (12)');
  assert.ok(Math.abs(b.contactShadowBuf[9]) > 0.1, 'contact shadow on wedge must be tilted along ramp slope');

  // Suppress when swimming or seated
  w.pSwimming[0] = 1;
  b.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(b.contactShadowCount, 0, 'no contact shadow while swimming');
  w.pSwimming[0] = 0;
  w.pSeatedBrick[0] = wedgeIdx;
  b.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(b.contactShadowCount, 0, 'no contact shadow while seated');
  w.pSeatedBrick[0] = -1;

  // #25: First-person viewmodel renders equipped tool when hideLocalSlot === 0
  w.pToolSlot[0] = 1; // Sword
  const bEmpty = new RenderBatches();
  w.pToolSlot[0] = 0;
  bEmpty.buildFromWorld(w, 0, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  const baseOpaque = bEmpty.brickOpaqueCount;
  w.pToolSlot[0] = 1;
  const bFp = new RenderBatches();
  bFp.buildFromWorld(w, 0, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.ok(bFp.brickOpaqueCount > baseOpaque, '1st-person viewmodel must emit equipped tool geometry');

  // #3: Ragdoll head debris with owner hat + torso debris with custom 16x16 shirt
  w.pAlive[0] = 0;
  w.pAvatar[7] = 1; // Crown / hat id 1
  w.pHasCustomTShirt[0] = 1;
  w.pCustomTShirt.fill(2); // solid non-transparent pixel color
  const hIdx = w.spawnDebris(0, 5, 0, 0, 0, 0, 0.62, 0.62, 0.62, 1, 0.85, 0.2, 3 /* MAT_HEAD */, 3.0, 2);
  w.dOwnerSlot[hIdx] = 0;
  const tIdx = w.spawnDebris(0, 3, 0, 0, 0, 0, 1.0, 1.0, 0.5, 0.2, 0.4, 0.8, MAT_SMOOTH, 3.0, 255);
  w.dOwnerSlot[tIdx] = 0;
  const bRag = new RenderBatches();
  bRag.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(bRag.headCount, 1, 'ragdoll head must route to head mesh');
  assert.ok(bRag.brickOpaqueCount > 5, 'ragdoll hat and custom 16x16 shirt pixels must render');
});

test('Bloco 1 #14: WebGL2 and WebGPU shadow dirty checks track propsStaticVersion and quakeOffset, and WebGPU clears liveDecalTex on null', async () => {
  const { readFileSync } = await import('node:fs');
  const glSrc = readFileSync(new URL('./rendererWebGL2.ts', import.meta.url), 'utf8');
  const gpuSrc = readFileSync(new URL('./rendererWebGPU.ts', import.meta.url), 'utf8');
  assert.ok(glSrc.includes('batches.propsStaticVersion[k] !== this.lastShadowPropVer[k]'), 'WebGL2 shadow check must track propsStaticVersion');
  assert.ok(gpuSrc.includes('batches.propsStaticVersion[k] !== this.lastShadowPropVer[k]'), 'WebGPU shadow check must track propsStaticVersion');
  assert.ok(glSrc.includes('batches.quakeOffsetX !== this.lastShadowQuakeX'), 'WebGL2 shadow check must track quakeOffset');
  assert.ok(gpuSrc.includes('batches.quakeOffsetX !== this.lastShadowQuakeX'), 'WebGPU shadow check must track quakeOffset');
  assert.ok(gpuSrc.includes('this.emptyDecalPixel'), 'WebGPU syncLiveDecalAtlas must clear liveDecalTex with 1x1 transparent pixel when null');
});

test('Camera flicker fix: MAT_NEON point lights are frustum-independent (0 flips on 360° sweep, incl. translucent & dynamic behind camera)', () => {
  const w = new WorldState();
  // > 64 bricks so frustum culling (doCull) is active
  for (let x = -40; x <= 40; x += 10) {
    for (let z = -40; z <= 40; z += 10) {
      w.addBrick(x, 0, z, 10, 1, 10, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID, 1.0);
    }
  }
  // 4 opaque neon lamps in 4 separate chunks
  w.addBrick(-22, 14, -22, 4, 1, 4, 1.0, 0.9, 0.5, MAT_NEON, BF_SOLID, 1.0);
  w.addBrick(22, 14, -22, 4, 1, 4, 0.3, 0.9, 1.0, MAT_NEON, BF_SOLID, 1.0);
  w.addBrick(-22, 14, 22, 4, 1, 4, 1.0, 0.4, 0.8, MAT_NEON, BF_SOLID, 1.0);
  w.addBrick(22, 14, 22, 4, 1, 4, 0.5, 1.0, 0.4, MAT_NEON, BF_SOLID, 1.0);
  // Translucent neon sconce behind camera at z = +24
  w.addBrick(0, 10, 24, 3, 4, 0.6, 1.0, 0.55, 0.15, MAT_NEON, BF_SOLID, 0.7);
  // Dynamic neon brick behind camera at z = +28
  w.addBrick(4, 6, 28, 2, 2, 2, 0.9, 0.2, 1.0, MAT_NEON, BF_SOLID | BF_DYNAMIC, 1.0);

  const batches = new RenderBatches();
  const proj = new Float32Array(16);
  const view = new Float32Array(16);
  const vp = new Float32Array(16);
  mat4Perspective(proj, (65 * Math.PI) / 180, 16 / 9, 0.45, 2400, false);

  let prevSig = '';
  for (let deg = 0; deg < 360; deg += 15) {
    const yaw = (deg * Math.PI) / 180;
    mat4LookAt(view, 0, 6, 0, -Math.sin(yaw) * 10, 5, -Math.cos(yaw) * 10, 0, 1, 0);
    mat4Multiply(vp, proj, view);
    // Intentionally omit lightViewProj (Studio-like / no shadow frustum) to prove full frustum independence
    batches.buildFromWorld(w, -1, vp, 0, 6, 0, undefined, false);
    assert.equal(batches.pointLightCount, 6, `Expected all 6 nearby neon lights at yaw=${deg}°, got ${batches.pointLightCount}`);
    const keys: string[] = [];
    for (let i = 0; i < batches.pointLightCount; i++) {
      const o = i * 4;
      keys.push(`${Math.round(batches.pointLightPos[o])},${Math.round(batches.pointLightPos[o + 1])},${Math.round(batches.pointLightPos[o + 2])}`);
    }
    keys.sort();
    const sig = keys.join('|');
    if (prevSig) assert.equal(sig, prevSig, `Point light set flipped at yaw=${deg}°`);
    prevSig = sig;
  }

  // Smooth distance rolloff in outer 25 studs before maxDist (radius + 140)
  const wFade = new WorldState();
  // Small neon brick: maxH = 1, radius = 13.5, maxDist = 153.5, fadeStart = 128.5
  wFade.addBrick(0, 6, -141, 2, 2, 2, 1.0, 0.8, 0.2, MAT_NEON, BF_SOLID, 1.0);
  const bNear = new RenderBatches();
  bNear.buildFromWorld(wFade, -1, undefined, 0, 6, -141);
  const fullIntensity = bNear.pointLightCol[3];
  const bFade = new RenderBatches();
  bFade.buildFromWorld(wFade, -1, undefined, 0, 6, 0);
  assert.equal(bFade.pointLightCount, 1);
  assert.ok(
    bFade.pointLightCol[3] > 0 && bFade.pointLightCol[3] < fullIntensity * 0.75,
    `Expected smooth distance rolloff at d=141 (fadeStart=128.5, maxDist=153.5), got ${bFade.pointLightCol[3]} vs full ${fullIntensity}`
  );
});

test('Mega Fun Obby fix: >16 MAT_NEON bricks produce 0 flips when orbiting camera around player anchor and smooth fade across 16th/17th crossover', () => {
  const w = new WorldState();
  // > 64 bricks + 40 MAT_NEON bricks scattered around player (simulating neon-dense Obby)
  for (let i = 0; i < 70; i++) {
    w.addBrick((i % 10) * 8 - 36, 0, Math.floor(i / 10) * 8 - 28, 6, 1, 6, 0.5, 0.5, 0.5, MAT_STUDDED, BF_SOLID, 1.0);
  }
  for (let i = 0; i < 40; i++) {
    const ang = (i / 40) * Math.PI * 2;
    const rad = 12 + (i % 7) * 5;
    w.addBrick(Math.cos(ang) * rad, 4 + (i % 3) * 2, Math.sin(ang) * rad, 3, 3, 3, 0.0, 0.95, 1.0, MAT_NEON, BF_SOLID, 1.0);
  }

  const batches = new RenderBatches();
  const proj = new Float32Array(16);
  const view = new Float32Array(16);
  const vp = new Float32Array(16);
  mat4Perspective(proj, (65 * Math.PI) / 180, 16 / 9, 0.45, 2400, false);

  // Orbit 3rd-person camera (camDist = 14) 360 deg around stationary player at (0, 2.5, 0)
  let baseSnapshot = '';
  for (let deg = 0; deg < 360; deg += 15) {
    const yaw = (deg * Math.PI) / 180;
    const camX = Math.sin(yaw) * 14;
    const camY = 7;
    const camZ = Math.cos(yaw) * 14;
    mat4LookAt(view, camX, camY, camZ, 0, 2.5, 0, 0, 1, 0);
    mat4Multiply(vp, proj, view);
    batches.buildFromWorld(w, -1, vp, camX, camY, camZ, undefined, false, 0, 2.5, 0);
    assert.equal(batches.pointLightCount, MAX_POINT_LIGHTS);
    const entries: string[] = [];
    for (let k = 0; k < batches.pointLightCount; k++) {
      const o = k * 4;
      entries.push(`${batches.pointLightPos[o].toFixed(2)},${batches.pointLightPos[o + 2].toFixed(2)}:${batches.pointLightCol[o + 3].toFixed(4)}`);
    }
    entries.sort();
    const sig = entries.join('|');
    if (deg === 0) baseSnapshot = sig;
    else assert.equal(sig, baseSnapshot, `Point lights changed while orbiting camera at yaw=${deg}°`);
  }

  // Verify 17th-light boundary fade: a 16th light right next to the 17th evicted light fades near 0
  const wCross = new WorldState();
  for (let i = 0; i < 15; i++) {
    wCross.addBrick(i * 0.5, 2, 0, 2, 2, 2, 1, 1, 1, MAT_NEON, BF_SOLID, 1.0);
  }
  // 16th light at x = 29.8, 17th light at x = 30.0 (player at origin)
  wCross.addBrick(29.8, 2, 0, 2, 2, 2, 0, 1, 1, MAT_NEON, BF_SOLID, 1.0);
  wCross.addBrick(30.0, 2, 0, 2, 2, 2, 1, 0, 1, MAT_NEON, BF_SOLID, 1.0);
  const bCross = new RenderBatches();
  bCross.buildFromWorld(wCross, -1, undefined, 0, 2, 0, undefined, false, 0, 2, 0);
  let idx16 = -1;
  for (let k = 0; k < bCross.pointLightCount; k++) {
    if (Math.abs(bCross.pointLightPos[k * 4] - 29.8) < 0.05) idx16 = k;
  }
  assert.ok(idx16 >= 0, 'Expected 16th light at x=29.8 to be selected');
  assert.ok(
    bCross.pointLightCol[idx16 * 4 + 3] < 0.05,
    `Expected 16th light near 17th evicted distance (29.8 vs 30.0) to fade near 0, got ${bCross.pointLightCol[idx16 * 4 + 3]}`
  );
});

test('Bloco 1 #3/#12/#21: 1st-person viewmodel projects in front & right of camera, ForceField renders translucent sphere, and emotes pose limbs', async () => {
  const { EMOTE_WAVE, EMOTE_DANCE } = await import('./physics.ts');
  const w = new WorldState();
  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pGrounded[0] = 1;
  w.pPosX[0] = 0;
  w.pPosY[0] = 0;
  w.pPosZ[0] = 0;
  w.pYaw[0] = 0; // facing +Z, right is -X
  w.pPitch[0] = 0;
  w.pToolSlot[0] = 1; // Sword

  // 1. First-person viewmodel must appear strictly in front (+Z) and to the right (-X) of the eye
  const bFlat = new RenderBatches();
  bFlat.buildFromWorld(w, 0);
  assert.ok(bFlat.brickOpaqueCount > 0, '1st-person viewmodel must emit sword geometry');
  // First brick emitted by pushToolSword is the blade at (0, 0, 3.25) in tool frame
  const bladeX = bFlat.brickOpaque[12];
  const bladeY = bFlat.brickOpaque[13];
  const bladeZ = bFlat.brickOpaque[14];
  assert.ok(bladeZ > 3.5, `1st-person blade must be strictly in front of eye (+Z), got z=${bladeZ}`);
  assert.ok(bladeX < -0.3, `1st-person blade must be on the right (-X when yaw=0), got x=${bladeX}`);

  // Looking upward (pPitch = +0.5) must raise the viewmodel in +Y (not invert downward!)
  w.pPitch[0] = 0.5;
  const bUp = new RenderBatches();
  bUp.buildFromWorld(w, 0);
  const bladeYUp = bUp.brickOpaque[13];
  assert.ok(bladeYUp > bladeY + 1.0, `Looking up must raise 1st-person blade (+Y): flat=${bladeY}, up=${bladeYUp}`);

  // 2. ForceField renders discrete translucent sphere in sphereTransp (WebGL2 + WebGPU parity) and hides in 1st-person
  w.pPitch[0] = 0;
  w.pSpawnProtect[0] = 2.5;
  const bTp = new RenderBatches();
  bTp.buildFromWorld(w, -1);
  assert.equal(bTp.sphereTranspCount, 1, '3rd-person ForceField must emit 1 translucent sphere');
  assert.ok(bTp.sphereTransp[19] > 0.05 && bTp.sphereTransp[19] < 0.35, `ForceField alpha must be subtle, got ${bTp.sphereTransp[19]}`);
  assert.equal(bTp.sphereTransp[20], MAT_NEON, 'ForceField sphere must use MAT_NEON');

  const bFpShield = new RenderBatches();
  bFpShield.buildFromWorld(w, 0);
  assert.equal(bFpShield.sphereTranspCount, 0, '1st-person hideLocalSlot must not emit self-obscuring ForceField sphere');

  // 3. Emotes pose limbs visibly in 3rd-person
  w.pSpawnProtect[0] = 0;
  w.pToolSlot[0] = 0;
  w.simTime = 1.2;
  const bIdle = new RenderBatches();
  bIdle.buildFromWorld(w, -1);
  const idleSnapshot = Array.from(bIdle.brickOpaque.subarray(0, bIdle.brickOpaqueCount * 24));

  w.pEmote[0] = EMOTE_WAVE;
  w.pEmoteTimer[0] = 2.5;
  const bWave = new RenderBatches();
  bWave.buildFromWorld(w, -1);
  const waveSnapshot = Array.from(bWave.brickOpaque.subarray(0, bWave.brickOpaqueCount * 24));
  assert.notDeepEqual(waveSnapshot, idleSnapshot, 'EMOTE_WAVE must animate avatar pose');

  w.pEmote[0] = EMOTE_DANCE;
  const bDance = new RenderBatches();
  bDance.buildFromWorld(w, -1);
  const danceSnapshot = Array.from(bDance.brickOpaque.subarray(0, bDance.brickOpaqueCount * 24));
  assert.notDeepEqual(danceSnapshot, idleSnapshot, 'EMOTE_DANCE must animate avatar pose');
});

test('CSM cascade culling: separates Near (42 studs) vs Far (165 studs) segments for static bricks & wedges, including Near-only, Far-only, both, and outside-both', () => {
  const makeOrthoLight = (cx: number, cy: number, cz: number, halfExtent: number, farPlane: number) => {
    const lProj = new Float32Array(16);
    const lView = new Float32Array(16);
    const lvp = new Float32Array(16);
    mat4LookAt(lView, cx + 60, cy + 160, cz + 40, cx, cy, cz, 0, 1, 0);
    mat4Ortho(lProj, -halfExtent, halfExtent, -halfExtent, halfExtent, 4, farPlane, false);
    mat4Multiply(lvp, lProj, lView);
    return lvp;
  };

  // Camera at (0, 22, 10) looking toward -Z (0, 2, -60)
  const proj = new Float32Array(16);
  const view = new Float32Array(16);
  const vp = new Float32Array(16);
  mat4Perspective(proj, (65 * Math.PI) / 180, 16 / 9, 0.25, 1800, false);
  mat4LookAt(view, 0, 22, 10, 0, 2, -60, 0, 1, 0);
  mat4Multiply(vp, proj, view);

  // Near cascade: 42 studs centered at (0, 2, 0); Far cascade: 165 studs centered at (0, 2, 0)
  const lvpNear = makeOrthoLight(0, 2, 0, 42, 480);
  const lvpFar = makeOrthoLight(0, 2, 0, 165, 540);

  const w = new WorldState();
  // > 64 bricks so doCull is active:
  // Zone 1 (cam=1, far=1, near=1): 60 bricks + 2 wedges around (0, 2, -16)
  for (let i = 0; i < 60; i++) {
    w.addBrick((i % 10) * 1.5 - 7, 2, -12 - Math.floor(i / 10) * 1.5, 1, 1, 1, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  w.addWedge(-2, 4, -16, 2, 2, 2, 0.2, 0.8, 0.3, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.addWedge(2, 4, -16, 2, 2, 2, 0.2, 0.8, 0.3, 1, MAT_SMOOTH, BF_SOLID, 1.0, 0);

  // Zone 2 (cam=0, far=1, near=1): behind camera at z = +24 (inside Near 42 and Far 165)
  w.addBrick(0, 2, 24, 2, 2, 2, 0.9, 0.2, 0.2, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.addWedge(4, 2, 24, 2, 2, 2, 0.9, 0.2, 0.2, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);

  // Zone 3 (cam=1, far=1, near=0): in front of camera at z = -100 (outside Near 42, inside Far 165)
  w.addBrick(0, 2, -100, 2, 2, 2, 0.2, 0.4, 0.9, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.addBrick(4, 2, -100, 2, 2, 2, 0.2, 0.4, 0.9, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.addWedge(-4, 2, -100, 2, 2, 2, 0.2, 0.4, 0.9, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);

  // Zone 4 (cam=0, far=1, near=0): behind camera at z = +105 (outside Near 42, inside Far 165)
  w.addBrick(0, 2, 105, 2, 2, 2, 0.9, 0.6, 0.1, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.addWedge(4, 2, 105, 2, 2, 2, 0.9, 0.6, 0.1, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);

  // Zone 5 (cam=1, far=0, near=0): far in front of camera at z = -340 (outside both cascades)
  w.addBrick(0, 10, -340, 4, 4, 4, 0.1, 0.9, 0.8, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.addWedge(6, 10, -340, 4, 4, 4, 0.1, 0.9, 0.8, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);

  // Zone 6 (cam=0, far=0, near=0): far behind camera at z = +340 (culled completely)
  w.addBrick(0, 2, 340, 2, 2, 2, 0.1, 0.1, 0.1, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.addWedge(4, 2, 340, 2, 2, 2, 0.1, 0.1, 0.1, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);

  const batches = new RenderBatches();
  batches.buildFromWorld(w, -1, vp, 0, 22, 10, lvpFar, false, 0, 22, 10, lvpNear);

  // Bricks: Seg0=1 (z=-340), Seg1=2 (z=-100), Seg2=60 (z=-12..-20), Seg3=1 (z=+24), Seg4=1 (z=+105), Culled=1 (z=+340)
  assert.equal(batches.staticBrickShadowStart, 1, 'Seg0 [0..1): cam-only brick outside both cascades');
  assert.equal(batches.staticBrickNearShadowStart, 3, 'Seg1 [1..3): cam+Far bricks outside Near');
  assert.equal(batches.staticBrickMainEnd, 63, 'Seg2 [3..63): cam+Near+Far bricks');
  assert.equal(batches.staticBrickNearShadowEnd, 64, 'Seg3 [63..64): off-cam+Near+Far brick');
  assert.equal(batches.staticBrickOpaqueCount, 65, 'Seg4 [64..65): off-cam+Far-only brick');

  // Wedges: Seg0=1 (z=-340), Seg1=1 (z=-100), Seg2=2 (z=-16), Seg3=1 (z=+24), Seg4=1 (z=+105), Culled=1 (z=+340)
  assert.equal(batches.staticWedgeShadowStart, 1, 'Wedge Seg0 [0..1): cam-only wedge');
  assert.equal(batches.staticWedgeNearShadowStart, 2, 'Wedge Seg1 [1..2): cam+Far wedge outside Near');
  assert.equal(batches.staticWedgeMainEnd, 4, 'Wedge Seg2 [2..4): cam+Near+Far wedges');
  assert.equal(batches.staticWedgeNearShadowEnd, 5, 'Wedge Seg3 [4..5): off-cam+Near+Far wedge');
  assert.equal(batches.staticWedgeOpaqueCount, 6, 'Wedge Seg4 [5..6): off-cam+Far-only wedge');

  // Verify actual Z coordinates in each brick segment
  const zAt = (buf: Float32Array, idx: number) => buf[idx * INSTANCE_FLOATS + 14];
  assert.equal(zAt(batches.brickOpaque, 0), -340);
  assert.equal(zAt(batches.brickOpaque, 1), -100);
  assert.equal(zAt(batches.brickOpaque, 2), -100);
  assert.equal(zAt(batches.brickOpaque, 63), 24);
  assert.equal(zAt(batches.brickOpaque, 64), 105);

  // Verify Near-only chunks (chunk inside Near, strictly OUTSIDE Far) for both cam-visible and off-cam
  const lvpNearDisjoint = makeOrthoLight(0, 2, -340, 42, 480); // covers Zone 5 (z=-340) which is OUTSIDE Far (165)!
  const bDisjoint = new RenderBatches();
  bDisjoint.buildFromWorld(w, -1, vp, 0, 22, 10, lvpFar, false, 0, 22, 10, lvpNearDisjoint);
  // Zone 5 (z=-340, cam=1, far=0, near=1) MUST be inside [staticBrickNearShadowStart .. staticBrickNearShadowEnd)
  let foundNearOnlyBrick = false;
  for (let i = bDisjoint.staticBrickNearShadowStart; i < bDisjoint.staticBrickNearShadowEnd; i++) {
    if (Math.abs(zAt(bDisjoint.brickOpaque, i) - (-340)) < 0.1) foundNearOnlyBrick = true;
  }
  assert.ok(foundNearOnlyBrick, 'Near-only brick (outside Far) must be inside [staticBrickNearShadowStart..staticBrickNearShadowEnd)');
  let foundNearOnlyWedge = false;
  for (let i = bDisjoint.staticWedgeNearShadowStart; i < bDisjoint.staticWedgeNearShadowEnd; i++) {
    if (Math.abs(zAt(bDisjoint.wedgeOpaque, i) - (-340)) < 0.1) foundNearOnlyWedge = true;
  }
  assert.ok(foundNearOnlyWedge, 'Near-only wedge (outside Far) must be inside [staticWedgeNearShadowStart..staticWedgeNearShadowEnd)');

  // Off-camera Near-only chunk (z = +340, cam=0, far=0, near=1)
  const lvpNearBehindDisjoint = makeOrthoLight(0, 2, 340, 42, 480);
  const bBehindNearOnly = new RenderBatches();
  bBehindNearOnly.buildFromWorld(w, -1, vp, 0, 22, 10, lvpFar, false, 0, 22, 10, lvpNearBehindDisjoint);
  let foundOffCamNearOnly = false;
  for (let i = bBehindNearOnly.staticBrickNearShadowStart; i < bBehindNearOnly.staticBrickNearShadowEnd; i++) {
    if (Math.abs(zAt(bBehindNearOnly.brickOpaque, i) - 340) < 0.1) foundOffCamNearOnly = true;
  }
  assert.ok(foundOffCamNearOnly, 'Off-camera Near-only brick (outside cam & Far) must be emitted in Near shadow segment');
  assert.ok(
    bBehindNearOnly.staticBrickMainEnd <= bBehindNearOnly.staticBrickNearShadowEnd,
    'Off-camera Near-only brick must remain after staticBrickMainEnd'
  );

  // Backward compatibility: omitting lightViewProjNear falls back Near range to Far range
  const bCompat = new RenderBatches();
  bCompat.buildFromWorld(w, -1, vp, 0, 22, 10, lvpFar, false, 0, 22, 10);
  assert.equal(bCompat.staticBrickNearShadowStart, bCompat.staticBrickShadowStart);
  assert.equal(bCompat.staticBrickNearShadowEnd, bCompat.staticBrickOpaqueCount);
  assert.equal(bCompat.staticWedgeNearShadowStart, bCompat.staticWedgeShadowStart);
  assert.equal(bCompat.staticWedgeNearShadowEnd, bCompat.staticWedgeOpaqueCount);
});

test('CSM cascade culling: chunk hysteresis avoids per-frame re-packs and re-packs when Near cascade moves outside envelope', async () => {
  const makeOrthoLight = (cx: number, cy: number, cz: number, halfExtent: number, farPlane: number) => {
    const lProj = new Float32Array(16);
    const lView = new Float32Array(16);
    const lvp = new Float32Array(16);
    mat4LookAt(lView, cx + 60, cy + 160, cz + 40, cx, cy, cz, 0, 1, 0);
    mat4Ortho(lProj, -halfExtent, halfExtent, -halfExtent, halfExtent, 4, farPlane, false);
    mat4Multiply(lvp, lProj, lView);
    return lvp;
  };

  const w = new WorldState();
  // 400 bricks + 40 wedges across a wide multi-chunk grid (-200..+200)
  for (let i = 0; i < 400; i++) {
    const gx = (i % 20) * 20 - 200;
    const gz = Math.floor(i / 20) * 20 - 200;
    w.addBrick(gx, 2, gz, 4, 2, 4, 0.5, 0.6, 0.7, MAT_SMOOTH, BF_SOLID, 1.0, 0);
    if (i % 10 === 0) {
      w.addWedge(gx, 4, gz, 4, 2, 4, 0.3, 0.8, 0.4, i % 4, MAT_SMOOTH, BF_SOLID, 1.0, 0);
    }
  }

  const batches = new RenderBatches();
  let versionBumps = 0;
  let prevVer = -1;

  // Smooth pan 24 frames (1 stud/frame = 24 studs, within Near +32 stud hysteresis & Far +48 stud hysteresis)
  for (let f = 0; f < 24; f++) {
    const cx = f * 1.0;
    const cam = makeCamera(cx, 28, 80, cx, 2, 0);
    const lvpNear = makeOrthoLight(cx, 2, 0, 42, 480);
    const lvpFar = makeOrthoLight(cx, 2, 0, 165, 540);
    batches.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, lvpFar, false, cx, 2, 0, lvpNear);
    if (batches.staticBrickOpaqueVersion !== prevVer) {
      versionBumps++;
      prevVer = batches.staticBrickOpaqueVersion;
    }
    const nearCount = batches.staticBrickNearShadowEnd - batches.staticBrickNearShadowStart;
    const farCount = batches.staticBrickOpaqueCount - batches.staticBrickShadowStart;
    assert.ok(nearCount > 0 && nearCount < farCount, `frame ${f}: expected 0 < nearCount (${nearCount}) < farCount (${farCount})`);
    const nearWedgeCount = batches.staticWedgeNearShadowEnd - batches.staticWedgeNearShadowStart;
    const farWedgeCount = batches.staticWedgeOpaqueCount - batches.staticWedgeShadowStart;
    assert.ok(nearWedgeCount > 0 && nearWedgeCount < farWedgeCount, `frame ${f}: expected 0 < nearWedgeCount (${nearWedgeCount}) < farWedgeCount (${farWedgeCount})`);
  }
  assert.ok(versionBumps <= 2, `Expected <= 2 static opaque version bumps across 24 moving frames with CSM, got ${versionBumps}`);

  // Static-camera fast-path: changing ONLY lightViewProjNear by +110 studs must invalidate fast-path & re-pack
  const camStatic = makeCamera(0, 28, 80, 0, 2, 0);
  const lvpFarStatic = makeOrthoLight(0, 2, 0, 165, 540);
  const lvpNearA = makeOrthoLight(0, 2, 0, 42, 480);
  const lvpNearB = makeOrthoLight(110, 2, 0, 42, 480);
  batches.buildFromWorld(w, -1, camStatic.vp, camStatic.camX, camStatic.camY, camStatic.camZ, lvpFarStatic, false, 0, 2, 0, lvpNearA);
  const verA = batches.staticBrickOpaqueVersion;
  // Identical repeat -> zero bump
  batches.buildFromWorld(w, -1, camStatic.vp, camStatic.camX, camStatic.camY, camStatic.camZ, lvpFarStatic, false, 0, 2, 0, lvpNearA);
  assert.equal(batches.staticBrickOpaqueVersion, verA, 'Identical static frame with Near cascade must not bump version');
  // Move ONLY Near cascade outside hysteresis -> MUST bump and include x=100..120 bricks in Near segment
  batches.buildFromWorld(w, -1, camStatic.vp, camStatic.camX, camStatic.camY, camStatic.camZ, lvpFarStatic, false, 0, 2, 0, lvpNearB);
  assert.notEqual(batches.staticBrickOpaqueVersion, verA, 'Moving Near cascade outside hysteresis must re-pack static opaque batches');
  let foundNearB = false;
  for (let i = batches.staticBrickNearShadowStart; i < batches.staticBrickNearShadowEnd; i++) {
    const x = batches.brickOpaque[i * INSTANCE_FLOATS + 12];
    const z = batches.brickOpaque[i * INSTANCE_FLOATS + 14];
    if (Math.abs(x - 100) < 1 && Math.abs(z) < 1) foundNearB = true;
  }
  assert.ok(foundNearB, 'Brick at (100, 2, 0) must enter Near shadow segment after moving Near cascade to x=110');

  const { readFileSync } = await import('node:fs');
  const gameSrc = readFileSync(new URL('./game.ts', import.meta.url), 'utf8');
  // Small world (!doCull, <= 64 bricks) exposes full static range for Near cascade too
  const wSmall = new WorldState();
  wSmall.addBrick(0, 2, 0, 2, 2, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  wSmall.addWedge(4, 2, 0, 2, 2, 2, 0.2, 0.8, 0.3, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  const bSmall = new RenderBatches();
  bSmall.buildFromWorld(wSmall, -1, camStatic.vp, camStatic.camX, camStatic.camY, camStatic.camZ, lvpFarStatic, false, 0, 2, 0, lvpNearA);
  assert.equal(bSmall.staticBrickNearShadowStart, 0);
  assert.equal(bSmall.staticBrickNearShadowEnd, 1);
  assert.equal(bSmall.staticWedgeNearShadowStart, 0);
  assert.equal(bSmall.staticWedgeNearShadowEnd, 1);

  // Off-screen dynamic brick & projectile inside Near-only cascade are retained
  const wDyn = new WorldState();
  for (let i = 0; i < 66; i++) {
    wDyn.addBrick((i % 11) * 2 - 10, 2, -15 - Math.floor(i / 11) * 2, 1.5, 1.5, 1.5, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  const dynIdx = wDyn.addBrick(0, 4, 220, 2, 2, 2, 1, 0.2, 0.2, MAT_SMOOTH, BF_SOLID | BF_DYNAMIC, 1.0, 0);
  assert.ok(dynIdx >= 0);
  wDyn.prActive[0] = 1;
  wDyn.prType[0] = PROJ_ROCKET;
  wDyn.prPosX[0] = 0; wDyn.prPosY[0] = 6; wDyn.prPosZ[0] = 220;
  const lvpNearDyn = makeOrthoLight(0, 4, 220, 42, 480);
  const bDyn = new RenderBatches();
  bDyn.buildFromWorld(wDyn, -1, camStatic.vp, camStatic.camX, camStatic.camY, camStatic.camZ, lvpFarStatic, false, 0, 2, 0, lvpNearDyn);
  assert.equal(bDyn.brickOpaqueCount, bDyn.staticBrickOpaqueCount + 1, 'Off-screen dynamic brick in Near-only cascade must be retained');
  assert.equal(bDyn.sphereCount, 1, 'Off-screen projectile in Near-only cascade must be retained');

  // Verify game.ts passes both lightViewProjFarMat (Far) and lightViewProjMat (Near) to buildFromWorld
  assert.match(
    gameSrc,
    /this\.batches\.buildFromWorld\(\s*this\.world,[\s\S]*?this\.lightViewProjFarMat[\s\S]*?this\.lightViewProjMat[\s\S]*?\)/,
    'game.ts must pass both lightViewProjFarMat (Far) and lightViewProjMat (Near) to buildFromWorld'
  );
});

test('32×32 custom T-shirt: stores native res, renders one run per row, round-trips the packet', async () => {
  const { encodeCustomTShirtPacket } = await import('./netcode');
  const w = new WorldState();
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pGrounded[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0;
  const cam = makeCamera(0, 4, 12, 0, 3, 0);
  const count = () => {
    const b = new RenderBatches();
    b.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
    return b.brickOpaqueCount;
  };
  const bare = count();
  w.setPlayerCustomTShirt(0, new Array(1024).fill(3));
  assert.equal(w.pShirtRes[0], 32);
  assert.equal(w.getPlayerCustomTShirt(0).length, 1024);
  assert.equal(count() - bare, 32, 'solid 32×32 shirt = one merged run per row');
  const pkt = encodeCustomTShirtPacket(0, w.getPlayerCustomTShirt(0));
  assert.equal(pkt.length, 2 + 1024);
  w.setPlayerCustomTShirt(0, new Array(256).fill(5));
  assert.equal(w.pShirtRes[0], 16, 'legacy 16×16 still accepted');
  assert.equal(count() - bare, 16);
  assert.equal(encodeCustomTShirtPacket(0, w.getPlayerCustomTShirt(0)).length, 258);
  w.setPlayerCustomTShirt(0, new Array(300).fill(1));
  assert.equal(w.pHasCustomTShirt[0], 0, 'bad sizes are rejected');
});

test('32×32 shirt LOD: far camera samples at 16×16', () => {
  const w = new WorldState();
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pGrounded[0] = 1;
  w.pPosX[0] = 0; w.pPosY[0] = 2; w.pPosZ[0] = 0;
  const px = new Array(1024).fill(0);
  for (let i = 0; i < 1024; i++) px[i] = (i % 32) % 4 < 2 ? 3 : 0; // 8 runs per row at 32 and at 16
  const count = (z: number, shirt: boolean) => {
    w.setPlayerCustomTShirt(0, shirt ? px : null);
    const cam = makeCamera(0, 4, z, 0, 3, 0);
    const b = new RenderBatches();
    b.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
    return b.brickOpaqueCount;
  };
  assert.equal(count(12, true) - count(12, false), 32 * 8, 'near: full 32 rows');
  assert.equal(count(60, true) - count(60, false), 16 * 8, 'far: 16 rows of every-other-column samples');
});

test('Block 2 P1/P2: projectWorldToScreen zeroToOneDepth, sanitizeAvatar live fallback, dedupe & rotated LIVE_HAT_TOP, zero degenerate mesh triangles', async () => {
  // 1. projectWorldToScreen zeroToOneDepth
  const { projectWorldToScreen } = await import('./math');
  const out = new Float32Array(3);
  const vp = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -0.5, 1]); // maps (0,0,0) -> ndcZ = -0.5
  assert.equal(projectWorldToScreen(out, vp, 0, 0, 0, 800, 600, false), true, 'OpenGL [-1,1] accepts ndcZ=-0.5');
  assert.equal(projectWorldToScreen(out, vp, 0, 0, 0, 800, 600, true), false, 'WebGPU [0,1] rejects ndcZ=-0.5');

  // 2. sanitizeAvatar safe fallback for unregistered live IDs >= 200
  const av = await import('./avatar');
  const san = av.sanitizeAvatar({ face: 205, hat: 210, tshirt: 220 });
  assert.equal(san.face, 0, 'unregistered live face >= 200 must fall back to 0, not modulo');
  assert.equal(san.hat, 0, 'unregistered live hat >= 200 must fall back to 0, not modulo');
  assert.equal(san.tshirt, 0, 'unregistered live tshirt >= 200 must fall back to 0, not modulo');

  // 3. registerLiveHats dedupe & rotation-aware LIVE_HAT_TOP
  try {
    const hatCountBefore = av.HAT_DEFS.filter((h) => h.id === 240).length;
    assert.equal(hatCountBefore, 0);
    av.registerLiveHats([
      { id: 240, name: 'First', desc: '', currency: 'free', price: 0, creator: 'Klautthe', previewHex: '#ff0000', parts: [{ s: 'cyl', p: [0, 0.5, 0], d: [0.2, 0.2, 2.0], c: '#ff0000' }] },
      { id: 240, name: 'Rotated', desc: '', currency: 'free', price: 0, creator: 'Klautthe', previewHex: '#00ff00', parts: [{ s: 'cyl', p: [0, 0.5, 0], d: [0.2, 0.2, 2.0], c: '#00ff00', r: [Math.PI / 2, 0, 0] }] },
    ]);
    assert.equal(av.HAT_DEFS.filter((h) => h.id === 240).length, 1, 'duplicate live hat IDs must be deduped');
    assert.ok(av.liveHatTop(240) > 1.4, `rotated live hat top should include rotated depth (~1.5), got ${av.liveHatTop(240)}`);
  } finally {
    av.registerLiveHats([]);
  }

  // 4. Zero degenerate (0-area) triangles in lathe & sphere meshes
  const meshes = await import('./meshes');
  for (const [name, m] of [
    ['R6Head', meshes.buildR6HeadMesh()],
    ['Sphere', meshes.buildSphereMesh()],
    ['Cylinder', meshes.buildCylinderMesh()],
    ['Cone', meshes.buildConeMesh()],
    ['Frustum', meshes.buildFrustumMesh()],
  ] as const) {
    let degen = 0;
    for (let t = 0; t < m.indexCount; t += 3) {
      const a = m.indices[t] * 8, b = m.indices[t + 1] * 8, c = m.indices[t + 2] * 8;
      const abx = m.vertices[b] - m.vertices[a], aby = m.vertices[b + 1] - m.vertices[a + 1], abz = m.vertices[b + 2] - m.vertices[a + 2];
      const acx = m.vertices[c] - m.vertices[a], acy = m.vertices[c + 1] - m.vertices[a + 1], acz = m.vertices[c + 2] - m.vertices[a + 2];
      const cx = aby * acz - abz * acy, cy = abz * acx - abx * acz, cz = abx * acy - aby * acx;
      if (Math.hypot(cx, cy, cz) < 1e-10) degen++;
    }
    assert.equal(degen, 0, `${name} mesh must have 0 degenerate triangles, found ${degen}`);
  }
});

test('Block 2 P1/P2: bQuat 90deg Y preserved, MAX_HEAD_INST overflow safe, 5-segment static spheres/props, lightweight caps', () => {
  // 1. 90-degree Y bQuat preserved even when bRotY === 0
  const w = new WorldState();
  const idx = w.addBrick(0, 2, 0, 4, 1, 2, 0.8, 0.2, 0.2, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.bRotY[idx] = 0;
  w.bQuat[idx * 4] = 0;
  w.bQuat[idx * 4 + 1] = Math.SQRT1_2;
  w.bQuat[idx * 4 + 2] = 0;
  w.bQuat[idx * 4 + 3] = Math.SQRT1_2;
  w.renderStaticVersion++;

  const batches = new RenderBatches();
  batches.buildFromWorld(w, -1);
  // 90 deg Y rotation puts column 0 along -Z (m[0] ~= 0, m[2] ~= -4)
  assert.ok(Math.abs(batches.brickOpaque[0]) < 1e-4, `m[0] should be ~0 for 90deg Y quat, got ${batches.brickOpaque[0]}`);
  assert.ok(Math.abs(Math.abs(batches.brickOpaque[2]) - 4) < 1e-3, `|m[2]| should be ~4 for 90deg Y quat, got ${batches.brickOpaque[2]}`);

  // 2. MAX_HEAD_INST overflow in debris must NOT leak MAT_HEAD into brickOpaque
  const w2 = new WorldState();
  for (let i = 0; i < 60; i++) {
    w2.dActive[i] = 1;
    w2.dMat[i] = 3; // MAT_HEAD
    w2.dPosX[i] = i * 2; w2.dPosY[i] = 2; w2.dPosZ[i] = 0;
    w2.dHalfX[i] = 0.59; w2.dHalfY[i] = 0.59; w2.dHalfZ[i] = 0.59;
    w2.dQuat[i * 4 + 3] = 1;
  }
  const smallBatches = new RenderBatches({ head: 8, brickOpaque: 64, brickTransp: 32, wedgeOpaque: 16, wedgeTransp: 16, sphere: 32, prop: 32 });
  assert.equal(smallBatches.brickOpaque.length, 64 * INSTANCE_FLOATS, 'lightweight RenderBatches caps honored');
  smallBatches.buildFromWorld(w2, -1);
  assert.equal(smallBatches.headCount, 8, 'headCount capped at maxHeadInst');
  assert.equal(smallBatches.brickOpaqueCount, 0, 'overflowed MAT_HEAD debris must NOT fall through to brickOpaque');

  // 3. 5-segment static spheres & props
  const w3 = new WorldState();
  for (let i = 0; i < 66; i++) {
    w3.addBrick((i % 11) * 3 - 15, 2, -20 - Math.floor(i / 11) * 3, 2, 2, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  const farSp = w3.addBrick(0, 10, -400, 4, 4, 4, 0.2, 0.8, 0.2, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w3.bShape[farSp] = SHAPE_SPHERE;
  const nearSp = w3.addBrick(0, 2, -20, 2, 2, 2, 0.8, 0.2, 0.2, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w3.bShape[nearSp] = SHAPE_SPHERE;
  const backSp = w3.addBrick(0, 2, 55, 2, 2, 2, 0.2, 0.2, 0.8, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w3.bShape[backSp] = SHAPE_SPHERE;

  const cam = makeCamera(0, 25, 45, 0, 2, 0);
  const segBatches = new RenderBatches();
  segBatches.buildFromWorld(w3, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);
  assert.equal(segBatches.spheresStaticCount, 3);
  assert.equal(segBatches.staticSphereShadowStart, 1, 'far cam-only sphere in Seg0 [0..1)');
  assert.equal(segBatches.staticSphereMainEnd, 2, 'behind-cam shadow-only sphere in Seg3/4 [2..3)');
});

test('Block 2 P1/P2: WebGL2 FBO status check + leak prevention, MAX_TEXTURE_SIZE shadowRes clamp, idempotent dispose & baseInstance', () => {
  let deletedFbos = 0;
  let deletedTexs = 0;
  let baseInstCalls = 0;
  const baseInstExt = {
    drawElementsInstancedBaseVertexBaseInstanceWEBGL: () => { baseInstCalls++; },
  };
  const mockGl: Record<string, unknown> = {
    VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, COMPILE_STATUS: 0x8b81, LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, UNIFORM_BUFFER: 0x8a11,
    STATIC_DRAW: 0x88e4, DYNAMIC_DRAW: 0x88e8, INVALID_INDEX: 0xffffffff,
    MAX_TEXTURE_SIZE: 0x0d33,
    FLOAT: 0x1406, UNSIGNED_SHORT: 0x1403, UNSIGNED_BYTE: 0x1401, TRIANGLES: 0x0004,
    DEPTH_TEST: 0x0b71, CULL_FACE: 0x0b44, BACK: 0x0405, LEQUAL: 0x0203, LESS: 0x0201, BLEND: 0x0be2,
    SRC_ALPHA: 0x0302, ONE_MINUS_SRC_ALPHA: 0x0303, POLYGON_OFFSET_FILL: 0x8037,
    COLOR_BUFFER_BIT: 0x4000, DEPTH_BUFFER_BIT: 0x0100, TEXTURE_2D: 0x0de1, TEXTURE1: 0x84c1, TEXTURE2: 0x84c2,
    TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, CLAMP_TO_EDGE: 0x812f, NEAREST: 0x2600,
    LINEAR: 0x2601, DEPTH_COMPONENT24: 0x81a6, DEPTH_COMPONENT: 0x1902, UNSIGNED_INT: 0x1405,
    FRAMEBUFFER: 0x8d40, DEPTH_ATTACHMENT: 0x8d00, NONE: 0, RGBA: 0x1908,
    TEXTURE_COMPARE_MODE: 0x884c, COMPARE_REF_TO_TEXTURE: 0x884e, TEXTURE_COMPARE_FUNC: 0x884d,
    FRAMEBUFFER_COMPLETE: 0x8cd5, FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 0x8cd6,
    drawingBufferWidth: 800, drawingBufferHeight: 600,
    getParameter: (p: number) => (p === 0x0d33 ? 1024 : 0),
    getExtension: (name: string) => (name === 'WEBGL_draw_instanced_base_vertex_base_instance' ? baseInstExt : null),
    createShader: () => ({}), shaderSource: () => {}, compileShader: () => {},
    getShaderParameter: () => true, getShaderInfoLog: () => '',
    createProgram: () => ({}), attachShader: () => {}, linkProgram: () => {},
    getProgramParameter: () => true, getProgramInfoLog: () => '', deleteShader: () => {}, deleteProgram: () => {},
    getUniformLocation: () => ({}), getUniformBlockIndex: () => 0, uniformBlockBinding: () => {},
    createVertexArray: () => ({}), bindVertexArray: () => {}, deleteVertexArray: () => {},
    createBuffer: () => ({}), bindBuffer: () => {}, bindBufferBase: () => {}, bufferData: () => {}, bufferSubData: () => {}, deleteBuffer: () => {},
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {},
    createFramebuffer: () => ({}), bindFramebuffer: () => {}, framebufferTexture2D: () => {},
    deleteFramebuffer: () => { deletedFbos++; },
    createTexture: () => ({}), bindTexture: () => {}, texImage2D: () => {}, texParameteri: () => {},
    deleteTexture: () => { deletedTexs++; },
    checkFramebufferStatus: () => 0x8cd6, // force incomplete FBO -> must delete both FBO & tex!
    drawBuffers: () => {}, readBuffer: () => {},
    enable: () => {}, disable: () => {}, cullFace: () => {}, depthMask: () => {}, depthFunc: () => {},
    blendFunc: () => {}, colorMask: () => {}, clearColor: () => {}, clear: () => {}, viewport: () => {},
    useProgram: () => {}, uniform1i: () => {}, uniform2f: () => {}, uniformMatrix4fv: () => {},
    activeTexture: () => {}, drawArrays: () => {}, drawElementsInstanced: () => {},
  };
  const mockCanvas = {
    width: 800, height: 600,
    getContext: (id: string) => (id === 'webgl2' ? mockGl : null),
    addEventListener: () => {}, removeEventListener: () => {},
  } as unknown as HTMLCanvasElement;

  const r = WebGL2FallbackRenderer.create(mockCanvas);
  assert.ok(r, 'WebGL2FallbackRenderer.create succeeds even with incomplete shadow FBO');
  assert.equal(r.shadowRes, 1024, 'shadowRes clamped to MAX_TEXTURE_SIZE (1024)');
  assert.equal(deletedFbos, 1, 'incomplete shadow FBO deleted without leak');
  assert.equal(deletedTexs, 1, 'incomplete shadow texture deleted without leak');

  // Verify baseInstance extension path
  (r as unknown as { drawUploadedMeshRange: (m: unknown, first: number, count: number) => void }).drawUploadedMeshRange(
    (r as unknown as { meshBrickOpaque: unknown }).meshBrickOpaque,
    5,
    3
  );
  assert.equal(baseInstCalls, 1, 'WEBGL_draw_instanced_base_vertex_base_instance used when available');

  // Idempotent dispose sets contextLost = true and does not double-delete
  r.dispose();
  const delTexAfterFirst = deletedTexs;
  r.dispose();
  assert.equal(deletedTexs, delTexAfterFirst, 'second dispose() must be a no-op');
  assert.equal((r as unknown as { contextLost: boolean }).contextLost, true, 'dispose() must set contextLost=true');
});

test('Block 2 #7: MAT_WATER bricks with alpha >= 0.99 route to translucent water pass and keep WebGL2/WebGPU shader parity', async () => {
  const w = new WorldState();
  // Add >64 opaque bricks so spatial chunk culling + shadow frustum culling are active
  for (let i = 0; i < 68; i++) {
    w.addBrick((i % 10) * 4 - 18, 0, Math.floor(i / 10) * 4 - 12, 2, 1, 2, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  // Static MAT_WATER bricks with alpha = 1.0 across all 5 shapes
  w.addBrick(0, 3, 0, 8, 2, 8, 0.1, 0.5, 0.85, MAT_WATER, BF_SOLID, 1.0, 0);
  const wWedge = w.addWedge(8, 3, 0, 4, 2, 4, 0.1, 0.5, 0.85, 0, MAT_WATER, BF_SOLID, 1.0, 0);
  const wSphere = w.addBrick(-8, 3, 0, 3, 3, 3, 0.1, 0.5, 0.85, MAT_WATER, BF_SOLID, 1.0, 0);
  w.bShape[wSphere] = SHAPE_SPHERE;
  const wCyl = w.addBrick(-4, 3, 6, 3, 3, 3, 0.1, 0.5, 0.85, MAT_WATER, BF_SOLID, 1.0, 0);
  w.bShape[wCyl] = SHAPE_CYLINDER;
  const wCw = w.addBrick(4, 3, 6, 3, 3, 3, 0.1, 0.5, 0.85, MAT_WATER, BF_SOLID, 1.0, 0);
  w.bShape[wCw] = SHAPE_CORNER_WEDGE;
  // Dynamic MAT_WATER brick with alpha = 1.0
  w.addBrick(0, 6, 4, 2, 2, 2, 0.1, 0.5, 0.85, MAT_WATER, BF_SOLID | BF_DYNAMIC, 1.0, 0);
  assert.ok(wWedge >= 0);

  const cam = makeCamera(0, 22, 36, 0, 2, 0);
  const b = new RenderBatches();
  b.buildFromWorld(w, -1, cam.vp, cam.camX, cam.camY, cam.camZ, cam.lvp);

  // None of the MAT_WATER bricks (alpha = 1.0) should land in opaque batches
  assert.equal(b.brickOpaqueCount, 68, 'opaque brick count must exclude MAT_WATER alpha=1.0 bricks');
  assert.equal(b.wedgeOpaqueCount, 0, 'opaque wedge count must exclude MAT_WATER alpha=1.0 wedge');
  assert.equal(b.sphereCount, 0, 'opaque sphere count must exclude MAT_WATER alpha=1.0 sphere');
  assert.equal(b.propCount[PROP_CYL], 0, 'opaque cylinder count must exclude MAT_WATER alpha=1.0 cylinder');
  assert.equal(b.propCount[PROP_CORNER_WEDGE], 0, 'opaque corner wedge count must exclude MAT_WATER alpha=1.0 corner wedge');

  // All 6 MAT_WATER bricks (1 static box + 1 dynamic box, plus wedge/sphere/cyl/cw) route to translucent batches
  assert.equal(b.brickTranspCount, 2, 'static + dynamic MAT_WATER alpha=1.0 boxes must route to brickTransp');
  assert.equal(b.wedgeTranspCount, 1, 'MAT_WATER alpha=1.0 wedge must route to wedgeTransp');
  assert.equal(b.sphereTranspCount, 1, 'MAT_WATER alpha=1.0 sphere must route to sphereTransp');
  assert.equal(b.cylTranspCount, 1, 'MAT_WATER alpha=1.0 cylinder must route to cylTransp');
  assert.equal(b.cwTranspCount, 1, 'MAT_WATER alpha=1.0 corner wedge must route to cwTransp');

  // Verify shader-level parity: both WebGL2 and WebGPU evaluate MAT_WATER (11) in opaque and translucent shaders
  // without introducing discard into the opaque pass (preserving Hardware Early-Z).
  const { readFileSync } = await import('node:fs');
  const glSrc = readFileSync(new URL('./rendererWebGL2.ts', import.meta.url), 'utf8');
  const gpuSrc = readFileSync(new URL('./rendererWebGPU.ts', import.meta.url), 'utf8');

  assert.ok(glSrc.includes('} else if (matType == 11) {${isTransp ?'), 'WebGL2 must evaluate MAT_WATER in both opaque and translucent shaders with discard only in transp');
  assert.ok(gpuSrc.includes('fn applyWaterSurface('), 'WebGPU must share applyWaterSurface helper');
  const fsOpaqueStart = gpuSrc.indexOf('fn fs_opaque(');
  const fsAvatarStart = gpuSrc.indexOf('fn fs_avatar(');
  const fsOpaqueBody = gpuSrc.slice(fsOpaqueStart, fsAvatarStart);
  assert.ok(fsOpaqueBody.includes('applyWaterSurface(') && fsOpaqueBody.includes('matType == 11, false'), 'WebGPU fs_opaque must apply water surface and Fresnel without transp alpha clamp');
  assert.ok(!fsOpaqueBody.includes('discard;'), 'WebGPU fs_opaque must keep zero discard for Hardware Early-Z');
});

test('Sub-block A: atmosphere prototype-key guard, charLook loop interpolation, liveDecals integer/alloc guard, avatar getBrickRGB & live hat validation', async () => {
  const { resolveSkyboxId, resolveAtmospherePresetName } = await import('./atmosphere');
  const { sampleAnimation, ANIM_CH_COUNT } = await import('./charLook');
  const { rebuildLiveDecalAtlas, getLiveDecalAtlasVersion, getLiveDecalAtlasPixels } = await import('./liveDecals');
  const { getBrickRGB, registerLiveHats, LIVE_HAT_PARTS, liveHatTop } = await import('./avatar');

  // RB-010: Object.prototype keys must not pass preset checks
  const w = new WorldState();
  w.skyboxPreset = 'toString';
  w.atmospherePreset = 'constructor';
  assert.equal(resolveSkyboxId(w), 0, 'toString must fall back to classic skyboxId 0');
  assert.equal(resolveAtmospherePresetName(w), 'day', 'constructor/toString must fall back to day atmosphere');

  // RB-104: looping animation interpolates across boundary when last keyframe precedes duration
  const out = new Float32Array(ANIM_CH_COUNT);
  const k0 = new Array<number>(ANIM_CH_COUNT).fill(0);
  const k1 = new Array<number>(ANIM_CH_COUNT).fill(0);
  k0[0] = 0; k1[0] = 10;
  const anim = { id: 'loop1', name: 'loop1', duration: 2.0, loop: true, keys: [{ t: 0, p: k0 }, { t: 1.0, p: k1 }] };
  assert.equal(sampleAnimation(anim, 1.5, out), true);
  assert.ok(Math.abs(out[0] - 5.0) < 1e-4, `expected midpoint 5.0 across loop wrap, got ${out[0]}`);

  // RB-280 & RB-281: invalid/fractional IDs do not allocate atlasPixels or bump atlasVersion
  rebuildLiveDecalAtlas(new Map(), new Map());
  const verBefore = getLiveDecalAtlasVersion();
  const badFaces = new Map<number, { s: 'rect'; p: [number, number]; d: [number, number]; c: string }[]>([
    [999, [{ s: 'rect', p: [0, 0], d: [1, 1], c: '#ff0000' }]],
    [200.5, [{ s: 'rect', p: [0, 0], d: [1, 1], c: '#00ff00' }]],
  ]);
  rebuildLiveDecalAtlas(badFaces, new Map());
  assert.equal(getLiveDecalAtlasPixels(), null, 'out-of-range/non-integer IDs must not allocate atlasPixels');
  assert.equal(getLiveDecalAtlasVersion(), verBefore, 'out-of-range/non-integer IDs must not bump atlasVersion');

  // RB-102: getBrickRGB handles NaN, Infinity, and fractional indices safely
  assert.ok(Array.isArray(getBrickRGB(NaN)) && getBrickRGB(NaN).length === 3);
  assert.ok(Array.isArray(getBrickRGB(Infinity)) && getBrickRGB(Infinity).length === 3);
  assert.deepEqual(getBrickRGB(1.7), getBrickRGB(1));

  // RB-101 & RB-275: registerLiveHats filters unknown shapes and uses torus rt=0.08 for liveHatTop
  registerLiveHats([
    {
      id: 210, name: 'TorusAndBad', desc: 'test', currency: 'tix', price: 1, creator: 'Klautthe', previewHex: '#ffffff',
      parts: [
        { s: 'bogus_shape' as unknown as 'sphere', p: [0, 0, 0], d: [1, 1, 1], c: '#ff0000' },
        { s: 'torus', p: [0, 0.5, 0], d: [1.0, 2.0, 1.0], c: '#00ff00' },
      ],
    },
  ], false);
  const compiled = LIVE_HAT_PARTS.get(210)!;
  assert.equal(compiled.length, 1, 'unknown shape string must be filtered out');
  assert.ok(compiled[0].k >= 0, 'compiled prop index must be >= 0');
  const top = liveHatTop(210);
  assert.ok(Math.abs(top - (0.5 + 0.08 * 2.0)) < 1e-4, `torus liveHatTop should use 0.08*h (0.66), got ${top}`);
  registerLiveHats([], false);
});

test('Sub-block A: instanceBuilder non-uniform scale, accessory active/bRotY, sphere bRotY, viewmodel look.h & shaders parity', async () => {
  const { readFileSync } = await import('node:fs');

  // RB-114: 90deg-rotated non-uniform ellipsoid sphere preserves bRotY
  const w = new WorldState();
  const sIdx = w.addBrick(0, 2, 0, 4, 1, 1, 1, 0, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.bShape[sIdx] = SHAPE_SPHERE;
  w.bRotY[sIdx] = 1;
  const b = new RenderBatches();
  b.buildFromWorld(w, -1);
  assert.equal(b.sphereCount, 1);
  // With rotY = 1 (90 deg), local X (sx=8) maps to world -Z (m[2] = -8)
  assert.ok(Math.abs(b.spheres[0]) < 1e-4 && Math.abs(Math.abs(b.spheres[2]) - 4) < 1e-3, 'linear sphere must apply bRotY=1');

  // RB-013 & RB-112: pushAccessory skips inactive bricks and respects bRotY on static bricks
  const wAcc = new WorldState();
  const accActive = wAcc.addBrick(0, 0, 0, 2, 1, 0.5, 1, 0, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  wAcc.bRotY[accActive] = 1;
  wAcc.setBrickTag(accActive, 'wing');
  const accInactive = wAcc.addBrick(50, 50, 50, 1, 1, 1, 0, 1, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  wAcc.setBrickTag(accInactive, 'wing');
  wAcc.bActive[accInactive] = 0;
  wAcc.pConnected[0] = 1;
  wAcc.pAlive[0] = 1;
  wAcc.pPosX[0] = 0; wAcc.pPosY[0] = 0; wAcc.pPosZ[0] = 0;
  wAcc.pLook[0] = { colors: [-1, -1, -1, -1, -1, -1], w: 1, h: 1, hideHat: false, hideShirt: false, anim: '', animSeq: 0, acc: [{ tag: 'wing', part: 'torso', x: 0, y: 0, z: 0 }] };
  const bAcc = new RenderBatches();
  bAcc.buildFromWorld(wAcc, -1);
  // 1 static brick (accActive) + 5 R6 body bricks + 1 accessory brick (accInactive skipped) = 7 opaque bricks
  assert.equal(bAcc.brickOpaqueCount, 7, 'inactive tagged accessory brick must not be rendered');
  // Torso accessory is emitted right after static brick (0) + torso (1), at index 2 (rotated 90 deg Y: m[0] ~ 0, |m[2]| ~ 2)
  const ao = 2 * INSTANCE_FLOATS;
  assert.ok(Math.abs(bAcc.brickOpaque[ao]) < 1e-3 && Math.abs(Math.abs(bAcc.brickOpaque[ao + 2]) - 2) < 1e-2, 'static accessory brick must preserve bRotY=1');

  // RB-012 & RB-279: non-uniform scale (w=1, h=2) keeps viewmodel aligned with sy
  const wScale = new WorldState();
  wScale.pConnected[0] = 1;
  wScale.pAlive[0] = 1;
  wScale.pPosX[0] = 0; wScale.pPosY[0] = 0; wScale.pPosZ[0] = 0;
  wScale.pToolSlot[0] = 1;
  wScale.customTools = [TOOL_SWORD];
  wScale.pLook[0] = { colors: [-1, -1, -1, -1, -1, -1], w: 1, h: 2, hideHat: false, hideShirt: false, anim: '', animSeq: 0, acc: [] };
  const bFp = new RenderBatches();
  bFp.buildFromWorld(wScale, 0); // hideLocalSlot = 0 -> first-person viewmodel
  assert.ok(bFp.brickOpaqueCount > 0, 'first-person sword must emit bricks');
  // At h=2, eyeY = 4.45 * 2 = 8.9, vy = 8.9 - 0.52 = 8.38 (vs unscaled 3.93)
  assert.ok(bFp.brickOpaque[13] > 7.5, `first-person viewmodel Y should reflect look.h=2, got ${bFp.brickOpaque[13]}`);

  // RB-032, RB-033, RB-137, RB-140: shader parity checks (smoothstep order & normalize(L + V) guard)
  const glSrc = readFileSync(new URL('./rendererWebGL2.ts', import.meta.url), 'utf8');
  const gpuSrc = readFileSync(new URL('./rendererWebGPU.ts', import.meta.url), 'utf8');
  assert.ok(!glSrc.includes('smoothstep(0.28, 0.04,'), 'WebGL2 skybox must not use reversed smoothstep');
  assert.ok(!gpuSrc.includes('smoothstep(0.28, 0.04,'), 'WebGPU skybox must not use reversed smoothstep');
  assert.ok(glSrc.includes('1.0 - smoothstep(0.04, 0.28, length(sf))'), 'WebGL2 skybox must use monotonic smoothstep');
  assert.ok(gpuSrc.includes('1.0 - smoothstep(0.04, 0.28, length(sf))'), 'WebGPU skybox must use monotonic smoothstep');
  assert.ok(glSrc.includes('halfLen > 1e-4'), 'WebGL2 specular must guard normalize(L + V)');
  assert.ok(gpuSrc.includes('halfLen > 1e-4'), 'WebGPU specular must guard normalize(L + V)');
});
