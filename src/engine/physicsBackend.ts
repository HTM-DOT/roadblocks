// Rapier3D WASM Rigid-Body Physics Backend for Roadblocks.
// Encapsulates @dimforge/rapier3d-compat behind PhysicsBackendLike so WorldState SoA arrays
// remain the single source of truth for rendering, scripting, and netcode.
// Supports:
//  - Lazy dynamic import of @dimforge/rapier3d-compat (kept off portal startup path)
//  - Static (Fixed, lazily streamed around active dynamics), Kinematic (Moving), and Dynamic (BF_DYNAMIC) rigid bodies
//  - Exact Box, Wedge (convex hull), Cylinder, Sphere, and CornerWedge colliders (zero-alloc scratch buffers)
//  - WeldConstraint (with breakForce), HingeConstraint (with motor), SpringConstraint, RopeConstraint
//  - Water Buoyancy & Fluid Drag (BF_WATER volumes)
//  - Controlled Player <-> Dynamic Body impulses + Impact Foley telemetry (onBrickImpact)

import type RAPIER_NS from '@dimforge/rapier3d-compat';
import { AVATAR_BYTES, getBrickRGB } from './avatar';
import {
  WorldState,
  MAT_SMOOTH,
  MAT_HEAD,
  MAT_TSHIRT,
  MAX_BRICKS,
  MAX_PLAYERS,
  PLAYER_HALF_W,
  PLAYER_HEIGHT,
  BF_SOLID,
  BF_MOVING,
  BF_DESTRUCTIBLE,
  BF_TEAM_SPAWN,
  BF_DYNAMIC,
  BF_WATER,
  BF_SEAT,
  SHAPE_WEDGE,
  SHAPE_CYLINDER,
  SHAPE_SPHERE,
  SHAPE_CORNER_WEDGE,
  type PhysicsBackendLike,
  type SimCallbacks,
  type JointRecord,
} from './physics';

let RAPIER: typeof RAPIER_NS | null = null;
let rapierInitPromise: Promise<boolean> | null = null;
let rapierReady = false;

const STATIC_STREAM_PAD = 24.0;
const STATIC_STREAM_MOVE_THRESH = 8.0;

// Reusable scratch vertex buffers for convex hull collider creation (P3 #34)
const SCRATCH_WEDGE_PTS = new Float32Array(18);
const SCRATCH_CORNER_WEDGE_PTS = new Float32Array(15);

export function isRapierReady(): boolean {
  return rapierReady && RAPIER !== null;
}

export async function initRapierPhysics(): Promise<boolean> {
  if (rapierReady && RAPIER !== null) return true;
  if (!rapierInitPromise) {
    rapierInitPromise = (async () => {
      try {
        const mod = await import('@dimforge/rapier3d-compat');
        const rapier = (mod as unknown as { default?: typeof RAPIER_NS }).default ?? (mod as unknown as typeof RAPIER_NS);
        await rapier.init();
        RAPIER = rapier;
        rapierReady = true;
        return true;
      } catch (err) {
        console.warn('[RapierPhysics] WASM init failed, staying on kinematic fallback:', err);
        rapierInitPromise = null;
        return false;
      }
    })();
  }
  return rapierInitPromise;
}

/**
 * Idempotently starts downloading and initializing @dimforge/rapier3d-compat in the background
 * using the shared singleton init promise without blocking the caller or rejecting.
 */
export function prefetchRapier(): void {
  if (rapierReady && RAPIER !== null) return;
  void initRapierPhysics();
}

interface JointHandleEntry {
  record: JointRecord;
  handle: RAPIER_NS.ImpulseJoint;
}

interface RagdollEntry {
  bodies: RAPIER_NS.RigidBody[];
  debrisSlots: number[];
  life: number;
  streamX: number;
  streamY: number;
  streamZ: number;
}

export class RapierPhysicsBackend implements PhysicsBackendLike {
  private rWorld: RAPIER_NS.World | null = null;
  private bodyByBrick = new Map<number, RAPIER_NS.RigidBody>();
  private dynamicBrickList: number[] = [];
  private kinematicBrickList: number[] = [];
  private waterBrickList: number[] = [];
  private jointEntries: JointHandleEntry[] = [];
  private jointBrickSet = new Set<number>();
  private ragdolls: RagdollEntry[] = [];
  private prevSpeedByBrick = new Float32Array(MAX_BRICKS);
  private staticColliderPresent = new Uint8Array(MAX_BRICKS);
  private hasStreamed = new Uint8Array(MAX_BRICKS);
  private streamPosX = new Float32Array(MAX_BRICKS);
  private streamPosY = new Float32Array(MAX_BRICKS);
  private streamPosZ = new Float32Array(MAX_BRICKS);
  private syncedBrickCount = -1;
  private lastWorld: WorldState | null = null;
  private syncedJointCount = 0;
  private lastGravity = Number.NaN;

  // Water volume union AABB for O(1) fast-reject in buoyancy loop
  private waterMinX = Infinity;
  private waterMinY = Infinity;
  private waterMinZ = Infinity;
  private waterMaxX = -Infinity;
  private waterMaxY = -Infinity;
  private waterMaxZ = -Infinity;

  // Dedicated gravity vector (Rapier World holds a JS reference to gravity) + scratch vectors/quats (P1 #12)
  private readonly gravityVec = { x: 0, y: -56, z: 0 };
  private readonly scratchVec = { x: 0, y: 0, z: 0 };
  private readonly scratchVec2 = { x: 0, y: 0, z: 0 };
  private readonly scratchQuat = { x: 0, y: 0, z: 0, w: 1 };
  private readonly drivenSeats = new Int32Array(MAX_PLAYERS);
  private activeDriveMotors = new Set<JointHandleEntry>();
  private prevDriveMotors = new Set<JointHandleEntry>();
  private readonly vehicleChassisSet = new Set<number>();
  private readonly vehicleBfsQueue: number[] = [];

  public isReady(): boolean {
    return rapierReady && RAPIER !== null;
  }

  public getBodyCount(): number {
    return this.bodyByBrick.size;
  }

  public dispose(): void {
    if (this.rWorld) {
      try {
        this.rWorld.free();
      } catch {
        // ignore double free
      }
      this.rWorld = null;
    }
    this.bodyByBrick.clear();
    this.dynamicBrickList.length = 0;
    this.kinematicBrickList.length = 0;
    this.waterBrickList.length = 0;
    this.jointEntries.length = 0;
    this.activeDriveMotors.clear();
    this.prevDriveMotors.clear();
    this.jointBrickSet.clear();
    if (this.lastWorld && this.ragdolls.length > 0) {
      const lw = this.lastWorld;
      for (let r = 0; r < this.ragdolls.length; r++) {
        const slots = this.ragdolls[r].debrisSlots;
        for (let k = 0; k < slots.length; k++) {
          const dIdx = slots[k];
          lw.dRagdollMask[dIdx] = 0;
          lw.dOwnerSlot[dIdx] = -1;
          if (lw.dActive[dIdx]) {
            lw.dActive[dIdx] = 0;
            if (lw.debrisActiveCount > 0) lw.debrisActiveCount--;
          }
        }
      }
    }
    this.ragdolls.length = 0;
    this.staticColliderPresent.fill(0);
    this.hasStreamed.fill(0);
    this.syncedBrickCount = -1;
    this.syncedJointCount = 0;
    this.lastGravity = Number.NaN;
    this.waterMinX = Infinity;
    this.waterMinY = Infinity;
    this.waterMinZ = Infinity;
    this.waterMaxX = -Infinity;
    this.waterMaxY = -Infinity;
    this.waterMaxZ = -Infinity;
  }

  private expandWaterBounds(world: WorldState, wb: number): void {
    const whx = world.brickWorldHalfX(wb);
    const why = world.bHalfY[wb];
    const whz = world.brickWorldHalfZ(wb);
    const x0 = world.bPosX[wb] - whx, x1 = world.bPosX[wb] + whx;
    const y0 = world.bPosY[wb] - why, y1 = world.bPosY[wb] + why;
    const z0 = world.bPosZ[wb] - whz, z1 = world.bPosZ[wb] + whz;
    if (x0 < this.waterMinX) this.waterMinX = x0;
    if (y0 < this.waterMinY) this.waterMinY = y0;
    if (z0 < this.waterMinZ) this.waterMinZ = z0;
    if (x1 > this.waterMaxX) this.waterMaxX = x1;
    if (y1 > this.waterMaxY) this.waterMaxY = y1;
    if (z1 > this.waterMaxZ) this.waterMaxZ = z1;
  }

  /** Spawns a 6-limb R6 Ragdoll connected with Rapier SphericalJoints, rendered via the debris pool. */
  public spawnPlayerRagdoll(world: WorldState, slot: number): boolean {
    const R = RAPIER;
    if (!R || slot < 0 || slot >= MAX_PLAYERS) return false;
    this.lastWorld = world;
    if (!this.rWorld) {
      this.syncWorld(world);
    }
    if (!this.rWorld) {
      this.gravityVec.x = 0;
      this.gravityVec.y = -Math.abs(world.gravity || 38);
      this.gravityVec.z = 0;
      this.rWorld = new R.World(this.gravityVec);
      this.lastGravity = world.gravity;
      for (let i = 0; i < world.movingBricks.length; i++) {
        const mb = world.movingBricks[i];
        if (world.bActive[mb] && (world.bFlags[mb] & BF_MOVING)) {
          this.insertBrickBody(world, mb);
        }
      }
      this.syncedBrickCount = world.brickCount;
      this.syncedJointCount = world.joints.length;
      world.physicsDirty = false;
    }
    const px = world.pPosX[slot];
    const py = world.pPosY[slot];
    const pz = world.pPosZ[slot];
    const vx = world.pVelX[slot];
    const vy = world.pVelY[slot];
    const vz = world.pVelZ[slot];
    const yaw = world.pYaw[slot] || 0;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const qy = Math.sin(yaw * 0.5), qw = Math.cos(yaw * 0.5);

    this.streamStaticCollidersInAABB(
      world,
      px - STATIC_STREAM_PAD, py - STATIC_STREAM_PAD, pz - STATIC_STREAM_PAD,
      px + STATIC_STREAM_PAD, py + STATIC_STREAM_PAD, pz + STATIC_STREAM_PAD
    );

    const avOff = slot * AVATAR_BYTES;
    const look = world.pLook[slot];
    const lc = look ? look.colors : null;
    const ws = look ? look.w : 1;
    const hs = look ? look.h : 1;
    const headCol = getBrickRGB(lc && lc[0] >= 0 ? lc[0] : world.pAvatar[avOff + 0]);
    const torsoCol = getBrickRGB(lc && lc[1] >= 0 ? lc[1] : world.pAvatar[avOff + 1]);
    const lArmCol = getBrickRGB(lc && lc[2] >= 0 ? lc[2] : world.pAvatar[avOff + 2]);
    const rArmCol = getBrickRGB(lc && lc[3] >= 0 ? lc[3] : world.pAvatar[avOff + 3]);
    const lLegCol = getBrickRGB(lc && lc[4] >= 0 ? lc[4] : world.pAvatar[avOff + 4]);
    const rLegCol = getBrickRGB(lc && lc[5] >= 0 ? lc[5] : world.pAvatar[avOff + 5]);
    const faceId = world.pAvatar[avOff + 6] || 0;
    const showCustomShirt = world.pHasCustomTShirt[slot] && !(look && look.hideShirt);
    const tshirtId = world.pHasCustomTShirt[slot] || (look && look.hideShirt) ? 0 : (world.pAvatar[avOff + 8] || 0);

    const specs: Array<{
      ox: number; oy: number; hx: number; hy: number; hz: number;
      col: readonly [number, number, number]; mat: number; param: number;
      joint?: [number, number, number, number, number, number];
      limits?: [number, number];
    }> = [
      { ox: 0, oy: 3.0 * hs, hx: 1.0 * ws, hy: 1.0 * hs, hz: 0.5 * ws, col: torsoCol, mat: (showCustomShirt || tshirtId > 0) ? MAT_TSHIRT : MAT_SMOOTH, param: showCustomShirt ? 255 : tshirtId },
      { ox: 0, oy: 4.55 * hs, hx: 0.62 * ws, hy: 0.62 * hs, hz: 0.62 * ws, col: headCol, mat: MAT_HEAD, param: faceId, joint: [0, 1.0 * hs, 0, 0, -0.62 * hs, 0], limits: [-0.55, 0.55] },
      { ox: -1.5 * ws, oy: 3.0 * hs, hx: 0.48 * ws, hy: 0.98 * hs, hz: 0.48 * ws, col: lArmCol, mat: MAT_SMOOTH, param: 0, joint: [-1.0 * ws, 0.85 * hs, 0, 0.48 * ws, 0.85 * hs, 0], limits: [-2.1, 1.2] },
      { ox: 1.5 * ws, oy: 3.0 * hs, hx: 0.48 * ws, hy: 0.98 * hs, hz: 0.48 * ws, col: rArmCol, mat: MAT_SMOOTH, param: 0, joint: [1.0 * ws, 0.85 * hs, 0, -0.48 * ws, 0.85 * hs, 0], limits: [-2.1, 1.2] },
      { ox: -0.52 * ws, oy: 1.0 * hs, hx: 0.48 * ws, hy: 0.98 * hs, hz: 0.48 * ws, col: lLegCol, mat: MAT_SMOOTH, param: 0, joint: [-0.52 * ws, -1.0 * hs, 0, 0, 0.98 * hs, 0], limits: [-1.1, 0.95] },
      { ox: 0.52 * ws, oy: 1.0 * hs, hx: 0.48 * ws, hy: 0.98 * hs, hz: 0.48 * ws, col: rLegCol, mat: MAT_SMOOTH, param: 0, joint: [0.52 * ws, -1.0 * hs, 0, 0, 0.98 * hs, 0], limits: [-1.1, 0.95] },
    ];

    const tipDir = world.rand() * Math.PI * 2;
    const baseTipX = Math.cos(tipDir) * 3.5;
    const baseTipZ = Math.sin(tipDir) * 3.5;
    const bodies: RAPIER_NS.RigidBody[] = [];
    const debrisSlots: number[] = [];
    for (let k = 0; k < specs.length; k++) {
      const sp = specs[k];
      const wx = px + sp.ox * cy;
      const wz = pz - sp.ox * sy;
      const rbDesc = R.RigidBodyDesc.dynamic()
        .setTranslation(wx, py + sp.oy, wz)
        .setRotation({ x: 0, y: qy, z: 0, w: qw })
        .setLinearDamping(0.30)
        .setAngularDamping(0.75);
      const rb = this.rWorld.createRigidBody(rbDesc);
      this.scratchVec.x = vx + (k === 0 ? baseTipX * 0.45 : (world.rand() - 0.5) * 2.5);
      this.scratchVec.y = vy + 2.4 + (k === 1 ? 1.2 : 0);
      this.scratchVec.z = vz + (k === 0 ? baseTipZ * 0.45 : (world.rand() - 0.5) * 2.5);
      rb.setLinvel(this.scratchVec, true);
      this.scratchVec.x = baseTipX + (world.rand() - 0.5) * 3.2;
      this.scratchVec.y = (world.rand() - 0.5) * 2.8;
      this.scratchVec.z = baseTipZ + (world.rand() - 0.5) * 3.2;
      rb.setAngvel(this.scratchVec, true);
      const col = R.ColliderDesc.cuboid(sp.hx, sp.hy, sp.hz).setDensity(1.0).setFriction(0.6);
      this.rWorld.createCollider(col, rb);
      bodies.push(rb);

      if (sp.joint && bodies[0]) {
        this.scratchVec.x = sp.joint[0];
        this.scratchVec.y = sp.joint[1];
        this.scratchVec.z = sp.joint[2];
        this.scratchVec2.x = sp.joint[3];
        this.scratchVec2.y = sp.joint[4];
        this.scratchVec2.z = sp.joint[5];
        if (sp.limits && typeof R.JointData.revolute === 'function') {
          const jData = R.JointData.revolute(this.scratchVec, this.scratchVec2, { x: 1, y: 0, z: 0 });
          const h = this.rWorld.createImpulseJoint(jData, bodies[0], rb, true) as RAPIER_NS.RevoluteImpulseJoint;
          h.setLimits?.(sp.limits[0], sp.limits[1]);
          h.setContactsEnabled(false);
        } else {
          const jData = R.JointData.spherical(this.scratchVec, this.scratchVec2);
          const h = this.rWorld.createImpulseJoint(jData, bodies[0], rb, true);
          h.setContactsEnabled(false);
        }
      }

      const dIdx = world.spawnDebris(wx, py + sp.oy, wz, vx, vy, vz, sp.hx, sp.hy, sp.hz, sp.col[0], sp.col[1], sp.col[2], sp.mat, 3.0, sp.param);
      const qo = dIdx * 4;
      world.dQuat[qo] = 0; world.dQuat[qo + 1] = qy; world.dQuat[qo + 2] = 0; world.dQuat[qo + 3] = qw;
      world.dRagdollMask[dIdx] = 1;
      if (k === 0 || k === 1) world.dOwnerSlot[dIdx] = slot;
      debrisSlots.push(dIdx);
    }
    this.ragdolls.push({ bodies, debrisSlots, life: 3.0, streamX: px, streamY: py, streamZ: pz });
    return true;
  }

  private hasActiveRigidSimulation(world: WorldState): boolean {
    if (world.joints.length > 0 || world.dynamicBrickCount > 0) return true;
    for (let i = 0; i < world.brickCount; i++) {
      if (world.bActive[i] && (world.bFlags[i] & (BF_DYNAMIC | BF_WATER | BF_SEAT))) {
        return true;
      }
    }
    return false;
  }

  private buildColliderDesc(world: WorldState, i: number): RAPIER_NS.ColliderDesc {
    const R = RAPIER!;
    const hx = Math.max(0.05, world.bHalfX[i]);
    const hy = Math.max(0.05, world.bHalfY[i]);
    const hz = Math.max(0.05, world.bHalfZ[i]);
    const shape = world.bShape[i];

    let desc: RAPIER_NS.ColliderDesc | null = null;
    if (shape === SHAPE_SPHERE) {
      desc = R.ColliderDesc.ball(Math.max(0.1, Math.min(hx, hy, hz)));
    } else if (shape === SHAPE_CYLINDER) {
      desc = R.ColliderDesc.cylinder(hy, Math.max(0.1, Math.min(hx, hz)));
    } else if (shape === SHAPE_WEDGE) {
      // Exact 6-vertex wedge prism matching getWedgeSurfaceY (rot=0 slopes upward toward +Z)
      const p = SCRATCH_WEDGE_PTS;
      p[0] = -hx; p[1] = -hy; p[2] = -hz;
      p[3] =  hx; p[4] = -hy; p[5] = -hz;
      p[6] = -hx; p[7] = -hy; p[8] =  hz;
      p[9] =  hx; p[10] = -hy; p[11] = hz;
      p[12] = -hx; p[13] = hy; p[14] = hz;
      p[15] =  hx; p[16] = hy; p[17] = hz;
      desc = R.ColliderDesc.convexHull(p);
    } else if (shape === SHAPE_CORNER_WEDGE) {
      const p = SCRATCH_CORNER_WEDGE_PTS;
      p[0] = -hx; p[1] = -hy; p[2] = -hz;
      p[3] =  hx; p[4] = -hy; p[5] = -hz;
      p[6] = -hx; p[7] = -hy; p[8] =  hz;
      p[9] =  hx; p[10] = -hy; p[11] = hz;
      p[12] = -hx; p[13] = hy; p[14] = hz;
      desc = R.ColliderDesc.convexHull(p);
    }
    if (!desc) {
      desc = R.ColliderDesc.cuboid(hx, hy, hz);
    }
    if ((world.bFlags[i] & BF_SOLID) === 0) {
      desc.setSensor(true);
    }
    desc.setDensity(Math.max(0.1, world.bDensity[i] || 1.0));
    desc.setFriction(Math.max(0.02, Math.min(1.5, world.bFriction[i] || 0.55)));
    const rawRest = world.bRestitution[i];
    desc.setRestitution(Math.max(0.0, Math.min(0.95, Number.isFinite(rawRest) ? rawRest : 0.12)));
    return desc;
  }

  /** Inserts a single brick's RigidBody + Collider into this.rWorld (Fixed, Kinematic, or Dynamic). */
  private insertBrickBody(world: WorldState, i: number): RAPIER_NS.RigidBody | null {
    const R = RAPIER;
    if (!R || !this.rWorld || !world.bActive[i]) return null;
    const existing = this.bodyByBrick.get(i);
    if (existing) return existing;

    const flags = world.bFlags[i];
    if (flags & BF_WATER) return null;
    if (!(flags & (BF_SOLID | BF_DYNAMIC | BF_SEAT))) return null;

    const isDynamic = (flags & BF_DYNAMIC) !== 0;
    const isMoving = !isDynamic && (flags & BF_MOVING) !== 0;

    const rbDesc = isDynamic
      ? R.RigidBodyDesc.dynamic()
      : isMoving
        ? R.RigidBodyDesc.kinematicPositionBased()
        : R.RigidBodyDesc.fixed();

    const qo = i * 4;
    const qx = world.bQuat[qo];
    const qy = world.bQuat[qo + 1];
    const qz = world.bQuat[qo + 2];
    const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];
    rbDesc.setTranslation(world.bPosX[i], world.bPosY[i], world.bPosZ[i]);
    this.scratchQuat.x = qx;
    this.scratchQuat.y = qy;
    this.scratchQuat.z = qz;
    this.scratchQuat.w = qw;
    rbDesc.setRotation(this.scratchQuat);

    if (isDynamic) {
      rbDesc.setLinearDamping(0.12);
      rbDesc.setAngularDamping(0.18);
      rbDesc.setCanSleep(true);
      rbDesc.setCcdEnabled(true);
    }

    const rb = this.rWorld.createRigidBody(rbDesc);
    if (isDynamic) {
      this.scratchVec.x = world.bVelX[i];
      this.scratchVec.y = world.bVelY[i];
      this.scratchVec.z = world.bVelZ[i];
      rb.setLinvel(this.scratchVec, true);
      this.dynamicBrickList.push(i);
      this.hasStreamed[i] = 0;
      world.updateBrickInGrid(i);
    } else if (isMoving) {
      this.kinematicBrickList.push(i);
    } else {
      this.staticColliderPresent[i] = 1;
    }

    const colDesc = this.buildColliderDesc(world, i);
    this.rWorld.createCollider(colDesc, rb);
    this.bodyByBrick.set(i, rb);
    this.prevSpeedByBrick[i] = Math.hypot(world.bVelX[i], world.bVelY[i], world.bVelZ[i]);
    return rb;
  }

  /** Lazily inserts a single static solid brick into Rapier if not already present. */
  private addStaticBrickCollider(world: WorldState, idx: number): void {
    if (this.staticColliderPresent[idx] || !world.bActive[idx]) return;
    const flags = world.bFlags[idx];
    if (!(flags & BF_SOLID) || (flags & (BF_WATER | BF_DYNAMIC | BF_MOVING))) return;
    if (this.bodyByBrick.has(idx)) {
      this.staticColliderPresent[idx] = 1;
      return;
    }
    this.insertBrickBody(world, idx);
  }

  /** Lazily streams all static solid bricks overlapping the given AABB into Rapier. */
  private streamStaticCollidersInAABB(
    world: WorldState,
    minX: number, minY: number, minZ: number,
    maxX: number, maxY: number, maxZ: number
  ): void {
    if (!this.rWorld) return;
    const count = world.querySpatialAABB(minX, minY, minZ, maxX, maxY, maxZ);
    for (let c = 0; c < count; c++) {
      const b = world.queryOut[c];
      if (this.staticColliderPresent[b]) continue;
      this.addStaticBrickCollider(world, b);
    }
  }

  /** Streams local static colliders around any awake or unstreamed dynamic bodies & active ragdolls. */
  private streamStaticCollidersAroundActiveBodies(world: WorldState): void {
    if (!this.rWorld) return;
    for (let i = 0; i < this.dynamicBrickList.length; i++) {
      const b = this.dynamicBrickList[i];
      if (!world.bActive[b]) continue;
      const px = world.bPosX[b];
      const py = world.bPosY[b];
      const pz = world.bPosZ[b];
      if (
        this.hasStreamed[b] &&
        Math.abs(px - this.streamPosX[b]) < STATIC_STREAM_MOVE_THRESH &&
        Math.abs(py - this.streamPosY[b]) < STATIC_STREAM_MOVE_THRESH &&
        Math.abs(pz - this.streamPosZ[b]) < STATIC_STREAM_MOVE_THRESH
      ) {
        continue;
      }
      this.hasStreamed[b] = 1;
      this.streamPosX[b] = px;
      this.streamPosY[b] = py;
      this.streamPosZ[b] = pz;

      const hx = world.brickWorldHalfX(b) + STATIC_STREAM_PAD;
      const hy = world.bHalfY[b] + STATIC_STREAM_PAD;
      const hz = world.brickWorldHalfZ(b) + STATIC_STREAM_PAD;
      const vx = world.bVelX[b] * 0.35;
      const vy = world.bVelY[b] * 0.35;
      const vz = world.bVelZ[b] * 0.35;
      const minX = px - hx + (vx < 0 ? vx : 0);
      const maxX = px + hx + (vx > 0 ? vx : 0);
      const minY = py - hy + (vy < 0 ? vy : 0);
      const maxY = py + hy + (vy > 0 ? vy : 0);
      const minZ = pz - hz + (vz < 0 ? vz : 0);
      const maxZ = pz + hz + (vz > 0 ? vz : 0);
      this.streamStaticCollidersInAABB(world, minX, minY, minZ, maxX, maxY, maxZ);
    }

    for (let r = 0; r < this.ragdolls.length; r++) {
      const rd = this.ragdolls[r];
      if (rd.bodies.length === 0) continue;
      const dIdx = rd.debrisSlots[0];
      const px = world.dPosX[dIdx];
      const py = world.dPosY[dIdx];
      const pz = world.dPosZ[dIdx];
      if (
        Math.abs(px - rd.streamX) < STATIC_STREAM_MOVE_THRESH &&
        Math.abs(py - rd.streamY) < STATIC_STREAM_MOVE_THRESH &&
        Math.abs(pz - rd.streamZ) < STATIC_STREAM_MOVE_THRESH
      ) {
        continue;
      }
      rd.streamX = px;
      rd.streamY = py;
      rd.streamZ = pz;
      this.streamStaticCollidersInAABB(
        world,
        px - STATIC_STREAM_PAD, py - STATIC_STREAM_PAD, pz - STATIC_STREAM_PAD,
        px + STATIC_STREAM_PAD, py + STATIC_STREAM_PAD, pz + STATIC_STREAM_PAD
      );
    }
  }

  public syncWorld(world: WorldState): void {
    const R = RAPIER;
    if (!rapierReady || !R) return;
    this.lastWorld = world;
    this.dispose();
    this.lastWorld = world;
    world.physicsDirty = false;
    this.syncedBrickCount = world.brickCount;

    if (!this.hasActiveRigidSimulation(world)) {
      return;
    }

    this.gravityVec.x = 0;
    this.gravityVec.y = -world.gravity;
    this.gravityVec.z = 0;
    const rWorld = new R.World(this.gravityVec);
    this.rWorld = rWorld;
    this.lastGravity = world.gravity;

    // Collect joint-referenced bricks so even fixed anchor bricks are inserted upfront
    this.jointBrickSet.clear();
    for (let j = 0; j < world.joints.length; j++) {
      const rec = world.joints[j];
      if (!rec.broken) {
        this.jointBrickSet.add(rec.brickA);
        this.jointBrickSet.add(rec.brickB);
      }
    }

    // Stream local static neighborhoods around initial dynamic bodies FIRST so static floors/walls
    // precede dynamic bodies in Rapier's solver (matching full-sync solver determinism).
    for (let i = 0; i < world.brickCount; i++) {
      if (!world.bActive[i]) continue;
      const flags = world.bFlags[i];
      if (flags & BF_WATER) {
        this.waterBrickList.push(i);
        this.expandWaterBounds(world, i);
        continue;
      }
      if (flags & BF_DYNAMIC) {
        const px = world.bPosX[i], py = world.bPosY[i], pz = world.bPosZ[i];
        const hx = world.brickWorldHalfX(i) + STATIC_STREAM_PAD;
        const hy = world.bHalfY[i] + STATIC_STREAM_PAD;
        const hz = world.brickWorldHalfZ(i) + STATIC_STREAM_PAD;
        this.streamStaticCollidersInAABB(world, px - hx, py - hy, pz - hz, px + hx, py + hy, pz + hz);
        this.hasStreamed[i] = 1;
        this.streamPosX[i] = px;
        this.streamPosY[i] = py;
        this.streamPosZ[i] = pz;
      }
      if ((flags & (BF_DYNAMIC | BF_MOVING | BF_SEAT)) || this.jointBrickSet.has(i)) {
        this.insertBrickBody(world, i);
      }
    }

    // Create Joints / Constraints (Weld, Hinge, Spring, Rope)
    for (let j = 0; j < world.joints.length; j++) {
      this.createJointInWorld(rWorld, world.joints[j]);
    }
    this.syncedJointCount = world.joints.length;
  }

  private createJointInWorld(rWorld: RAPIER_NS.World, rec: JointRecord): void {
    const R = RAPIER;
    if (!R || rec.broken) return;
    let rbA = this.bodyByBrick.get(rec.brickA);
    let rbB = this.bodyByBrick.get(rec.brickB);
    if (!rbA && this.lastWorld) {
      rbA = this.insertBrickBody(this.lastWorld, rec.brickA) ?? undefined;
    }
    if (!rbB && this.lastWorld) {
      rbB = this.insertBrickBody(this.lastWorld, rec.brickB) ?? undefined;
    }
    if (!rbA || !rbB) return;

    const tA = rbA.translation();
    const tB = rbB.translation();
    const rA = rbA.rotation();
    const rB = rbB.rotation();
    const rotByInvQuat = (vx: number, vy: number, vz: number, q: { x: number; y: number; z: number; w: number }) => {
      // Conjugate of unit quaternion: (-x, -y, -z, w)
      const qx = -q.x, qy = -q.y, qz = -q.z, qw = q.w;
      const tx = 2 * (qy * vz - qz * vy);
      const ty = 2 * (qz * vx - qx * vz);
      const tz = 2 * (qx * vy - qy * vx);
      return {
        x: vx + qw * tx + (qy * tz - qz * ty),
        y: vy + qw * ty + (qz * tx - qx * tz),
        z: vz + qw * tz + (qx * ty - qy * tx),
      };
    };
    // Default anchors sit at the midpoint between A and B rotated into each body's local frame,
    // except wheel hinges/motors on cylinder/sphere brickB which pivot at brickB's center so wheels spin in place.
    const isRevolute = rec.type === 'hinge' || rec.type === 'motor';
    const bShape = this.lastWorld ? this.lastWorld.bShape[rec.brickB] : 0;
    const useWheelCenter = isRevolute && !rec.anchorA && !rec.anchorB && (bShape === SHAPE_CYLINDER || bShape === SHAPE_SPHERE);

    const midX = (tA.x + tB.x) * 0.5;
    const midY = (tA.y + tB.y) * 0.5;
    const midZ = (tA.z + tB.z) * 0.5;
    const aA = useWheelCenter
      ? rotByInvQuat(tB.x - tA.x, tB.y - tA.y, tB.z - tA.z, rA)
      : rec.anchorA
        ? { x: rec.anchorA[0], y: rec.anchorA[1], z: rec.anchorA[2] }
        : rotByInvQuat(midX - tA.x, midY - tA.y, midZ - tA.z, rA);
    const aB = useWheelCenter
      ? { x: 0, y: 0, z: 0 }
      : rec.anchorB
        ? { x: rec.anchorB[0], y: rec.anchorB[1], z: rec.anchorB[2] }
        : rotByInvQuat(midX - tB.x, midY - tB.y, midZ - tB.z, rB);

    let jData: RAPIER_NS.JointData;
    if (isRevolute) {
      const ax = rec.axis || [0, 1, 0];
      const axLen = Math.hypot(ax[0], ax[1], ax[2]) || 1;
      const ax1 = { x: ax[0] / axLen, y: ax[1] / axLen, z: ax[2] / axLen };
      const rotByQuat = (v: { x: number; y: number; z: number }, q: { x: number; y: number; z: number; w: number }) => {
        const tx = 2 * (q.y * v.z - q.z * v.y);
        const ty = 2 * (q.z * v.x - q.x * v.z);
        const tz = 2 * (q.x * v.y - q.y * v.x);
        return {
          x: v.x + q.w * tx + (q.y * tz - q.z * ty),
          y: v.y + q.w * ty + (q.z * tx - q.x * tz),
          z: v.z + q.w * tz + (q.x * ty - q.y * tx),
        };
      };
      const axWorld = rotByQuat(ax1, rA);
      const ax2 = rotByQuat(axWorld, { x: -rB.x, y: -rB.y, z: -rB.z, w: rB.w });
      jData = typeof (R.JointData as any).revoluteWithAxes === 'function'
        ? (R.JointData as any).revoluteWithAxes(aA, aB, ax1, ax2)
        : R.JointData.revolute(aA, aB, ax1);
    } else if (rec.type === 'spring') {
      const rest = rec.restLength ?? Math.max(0.5, Math.hypot(tB.x - tA.x, tB.y - tA.y, tB.z - tA.z));
      jData = R.JointData.spring(rest, rec.stiffness ?? 60, rec.damping ?? 6, aA, aB);
    } else if (rec.type === 'rope') {
      const maxLen = rec.restLength ?? Math.max(1.0, Math.hypot(tB.x - tA.x, tB.y - tA.y, tB.z - tA.z));
      jData = R.JointData.rope(maxLen, aA, aB);
    } else {
      // Default: WeldConstraint (FixedJoint) preserving relative orientation: relFrameB = conj(rB) * rA
      const bx = -rB.x, by = -rB.y, bz = -rB.z, bw = rB.w;
      const ax = rA.x, ay = rA.y, az = rA.z, aw = rA.w;
      const rx = bw * ax + bx * aw + by * az - bz * ay;
      const ry = bw * ay - bx * az + by * aw + bz * ax;
      const rz = bw * az + bx * ay - by * ax + bz * aw;
      const rw = bw * aw - bx * ax - by * ay - bz * az;
      const rLen = Math.hypot(rx, ry, rz, rw) || 1;
      const relFrameB = { x: rx / rLen, y: ry / rLen, z: rz / rLen, w: rw / rLen };
      jData = R.JointData.fixed(
        aA, { x: 0, y: 0, z: 0, w: 1 },
        aB, relFrameB
      );
    }

    const handle = rWorld.createImpulseJoint(jData, rbA, rbB, true);
    handle.setContactsEnabled(false);
    if (isRevolute && typeof rec.motorSpeed === 'number' && Math.abs(rec.motorSpeed) > 0.001) {
      (handle as RAPIER_NS.RevoluteImpulseJoint).configureMotorVelocity(rec.motorSpeed, rec.motorMaxTorque ?? 24.0);
    }
    this.jointEntries.push({ record: rec, handle });
  }

  public setBrickAnchored(world: WorldState, idx: number, anchored: boolean): void {
    const R = RAPIER;
    if (!R || !this.rWorld) {
      if (!anchored) world.physicsDirty = true;
      return;
    }
    const rb = this.bodyByBrick.get(idx);
    if (!rb) {
      if (anchored) return; // Already fixed and not streamed yet
      // Incrementally create the newly unanchored dynamic body + stream its local static neighborhood
      const created = this.insertBrickBody(world, idx);
      if (created) {
        const px = world.bPosX[idx];
        const py = world.bPosY[idx];
        const pz = world.bPosZ[idx];
        this.hasStreamed[idx] = 1;
        this.streamPosX[idx] = px;
        this.streamPosY[idx] = py;
        this.streamPosZ[idx] = pz;
        const hx = world.brickWorldHalfX(idx) + STATIC_STREAM_PAD;
        const hy = world.bHalfY[idx] + STATIC_STREAM_PAD;
        const hz = world.brickWorldHalfZ(idx) + STATIC_STREAM_PAD;
        this.streamStaticCollidersInAABB(world, px - hx, py - hy, pz - hz, px + hx, py + hy, pz + hz);
      }
      return;
    }
    if (anchored) {
      const isMoving = (world.bFlags[idx] & BF_MOVING) !== 0;
      rb.setBodyType(isMoving ? R.RigidBodyType.KinematicPositionBased : R.RigidBodyType.Fixed, true);
      this.scratchVec.x = 0;
      this.scratchVec.y = 0;
      this.scratchVec.z = 0;
      rb.setLinvel(this.scratchVec, true);
      rb.setAngvel(this.scratchVec, true);
      this.staticColliderPresent[idx] = isMoving ? 0 : 1;
      const pos = this.dynamicBrickList.indexOf(idx);
      if (pos >= 0) this.dynamicBrickList.splice(pos, 1);
      if (isMoving && !this.kinematicBrickList.includes(idx)) {
        this.kinematicBrickList.push(idx);
      }
    } else {
      rb.setBodyType(R.RigidBodyType.Dynamic, true);
      rb.setLinearDamping(0.12);
      rb.setAngularDamping(0.18);
      rb.enableCcd(true);
      rb.wakeUp();
      this.staticColliderPresent[idx] = 0;
      this.hasStreamed[idx] = 0;
      const kPos = this.kinematicBrickList.indexOf(idx);
      if (kPos >= 0) this.kinematicBrickList.splice(kPos, 1);
      if (!this.dynamicBrickList.includes(idx)) this.dynamicBrickList.push(idx);
      const px = world.bPosX[idx];
      const py = world.bPosY[idx];
      const pz = world.bPosZ[idx];
      const hx = world.brickWorldHalfX(idx) + STATIC_STREAM_PAD;
      const hy = world.bHalfY[idx] + STATIC_STREAM_PAD;
      const hz = world.brickWorldHalfZ(idx) + STATIC_STREAM_PAD;
      this.streamStaticCollidersInAABB(world, px - hx, py - hy, pz - hz, px + hx, py + hy, pz + hz);
    }
  }

  public setBrickTransform(idx: number, x: number, y: number, z: number): void {
    const rb = this.bodyByBrick.get(idx);
    if (!rb) return;
    this.scratchVec.x = x;
    this.scratchVec.y = y;
    this.scratchVec.z = z;
    rb.setTranslation(this.scratchVec, true);
  }

  public updateBrickTransform(world: WorldState, idx: number): void {
    if (!this.rWorld) return;
    const rb = this.bodyByBrick.get(idx);
    if (!rb) return;
    const qo = idx * 4;
    const qx = world.bQuat[qo];
    const qy = world.bQuat[qo + 1];
    const qz = world.bQuat[qo + 2];
    const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];
    this.scratchVec.x = world.bPosX[idx];
    this.scratchVec.y = world.bPosY[idx];
    this.scratchVec.z = world.bPosZ[idx];
    this.scratchQuat.x = qx;
    this.scratchQuat.y = qy;
    this.scratchQuat.z = qz;
    this.scratchQuat.w = qw;
    rb.setTranslation(this.scratchVec, true);
    rb.setRotation(this.scratchQuat, true);
  }

  public updateBrickSize(world: WorldState, idx: number): void {
    if (!this.rWorld) return;
    const rb = this.bodyByBrick.get(idx);
    if (!rb) return;
    while (rb.numColliders() > 0) {
      this.rWorld.removeCollider(rb.collider(0), true);
    }
    const colDesc = this.buildColliderDesc(world, idx);
    this.rWorld.createCollider(colDesc, rb);
    rb.wakeUp();
  }

  public setBrickActive(idx: number, active: boolean): void {
    const rb = this.bodyByBrick.get(idx);
    if (!rb) {
      if (active && this.rWorld && this.lastWorld && idx >= 0 && idx < this.lastWorld.brickCount) {
        this.addBrickToBackend(this.lastWorld, idx);
      }
      return;
    }
    const wasEnabled = rb.isEnabled();
    if (wasEnabled !== active) rb.setEnabled(active);
    if (!active && wasEnabled && !rb.isDynamic()) {
      const lw = this.lastWorld;
      for (let i = 0; i < this.dynamicBrickList.length; i++) {
        const db = this.dynamicBrickList[i];
        if (lw && !lw.bActive[db]) continue;
        const drb = this.bodyByBrick.get(db);
        if (drb && drb.isDynamic()) drb.wakeUp();
      }
    }
    if (active && rb.isDynamic() && !this.dynamicBrickList.includes(idx)) {
      this.dynamicBrickList.push(idx);
    }
  }

  public setBrickKinematic(idx: number, isKinematic: boolean): void {
    const R = RAPIER;
    if (!R || !this.rWorld) return;
    let rb = this.bodyByBrick.get(idx);
    if (!rb && isKinematic && this.lastWorld) {
      rb = this.insertBrickBody(this.lastWorld, idx) ?? undefined;
    }
    if (!rb || rb.isDynamic()) return;
    if (isKinematic) {
      if (!rb.isKinematic()) {
        rb.setBodyType(R.RigidBodyType.KinematicPositionBased, true);
      }
      this.staticColliderPresent[idx] = 0;
      if (!this.kinematicBrickList.includes(idx)) {
        this.kinematicBrickList.push(idx);
      }
    } else {
      if (rb.isKinematic()) {
        rb.setBodyType(R.RigidBodyType.Fixed, true);
      }
      this.staticColliderPresent[idx] = 1;
      const pos = this.kinematicBrickList.indexOf(idx);
      if (pos >= 0) this.kinematicBrickList.splice(pos, 1);
    }
  }

  public setBrickSolid(idx: number, solid: boolean): void {
    const rb = this.bodyByBrick.get(idx);
    if (!rb) return;
    const count = rb.numColliders();
    for (let i = 0; i < count; i++) {
      rb.collider(i).setSensor(!solid);
    }
  }

  public addJointToBackend(world: WorldState, rec: JointRecord): void {
    if (!this.rWorld) {
      world.physicsDirty = true;
      return;
    }
    this.lastWorld = world;
    this.createJointInWorld(this.rWorld, rec);
    this.syncedJointCount = world.joints.length;
  }

  public addBrickToBackend(world: WorldState, i: number): void {
    if (!this.rWorld) {
      if (world.bActive[i] && (world.bFlags[i] & (BF_DYNAMIC | BF_WATER | BF_SEAT))) {
        world.physicsDirty = true;
      } else {
        this.syncedBrickCount = Math.max(this.syncedBrickCount, i + 1);
      }
      return;
    }
    if (this.bodyByBrick.has(i)) return;
    if (!world.bActive[i]) {
      this.syncedBrickCount = Math.max(this.syncedBrickCount, i + 1);
      return;
    }
    const flags = world.bFlags[i];
    if (flags & BF_WATER) {
      this.waterBrickList.push(i);
      this.expandWaterBounds(world, i);
      this.syncedBrickCount = Math.max(this.syncedBrickCount, i + 1);
      return;
    }
    if (!(flags & (BF_SOLID | BF_DYNAMIC | BF_SEAT))) {
      this.syncedBrickCount = Math.max(this.syncedBrickCount, i + 1);
      return;
    }
    if (flags & (BF_DYNAMIC | BF_MOVING | BF_SEAT)) {
      this.insertBrickBody(world, i);
      if (flags & BF_DYNAMIC) {
        const px = world.bPosX[i], py = world.bPosY[i], pz = world.bPosZ[i];
        const hx = world.brickWorldHalfX(i) + STATIC_STREAM_PAD;
        const hy = world.bHalfY[i] + STATIC_STREAM_PAD;
        const hz = world.brickWorldHalfZ(i) + STATIC_STREAM_PAD;
        this.streamStaticCollidersInAABB(world, px - hx, py - hy, pz - hz, px + hx, py + hy, pz + hz);
        this.hasStreamed[i] = 1;
        this.streamPosX[i] = px;
        this.streamPosY[i] = py;
        this.streamPosZ[i] = pz;
      }
    } else {
      // Plain static brick added at runtime: only insert immediately if near an active dynamic body
      const px = world.bPosX[i], py = world.bPosY[i], pz = world.bPosZ[i];
      const hx = world.brickWorldHalfX(i) + STATIC_STREAM_PAD;
      const hy = world.bHalfY[i] + STATIC_STREAM_PAD;
      const hz = world.brickWorldHalfZ(i) + STATIC_STREAM_PAD;
      for (let d = 0; d < this.dynamicBrickList.length; d++) {
        const db = this.dynamicBrickList[d];
        if (!world.bActive[db]) continue;
        if (
          Math.abs(world.bPosX[db] - px) <= hx + world.brickWorldHalfX(db) &&
          Math.abs(world.bPosY[db] - py) <= hy + world.bHalfY[db] &&
          Math.abs(world.bPosZ[db] - pz) <= hz + world.brickWorldHalfZ(db)
        ) {
          this.addStaticBrickCollider(world, i);
          break;
        }
      }
    }
    this.syncedBrickCount = Math.max(this.syncedBrickCount, i + 1);
  }

  public applyImpulse(brickIdx: number, ix: number, iy: number, iz: number): void {
    const rb = this.bodyByBrick.get(brickIdx);
    if (!rb || !rb.isDynamic()) return;
    rb.wakeUp();
    this.scratchVec.x = ix;
    this.scratchVec.y = iy;
    this.scratchVec.z = iz;
    rb.applyImpulse(this.scratchVec, true);
  }

  public applyTorqueImpulse(brickIdx: number, tx: number, ty: number, tz: number): void {
    const rb = this.bodyByBrick.get(brickIdx);
    if (!rb || !rb.isDynamic()) return;
    rb.wakeUp();
    this.scratchVec.x = tx;
    this.scratchVec.y = ty;
    this.scratchVec.z = tz;
    rb.applyTorqueImpulse(this.scratchVec, true);
  }

  public ensureSynced(world: WorldState): void {
    if (!rapierReady || !RAPIER) return;
    this.lastWorld = world;
    if (
      !this.rWorld ||
      world.physicsDirty ||
      this.syncedBrickCount < 0 ||
      world.brickCount < this.syncedBrickCount ||
      world.joints.length < this.syncedJointCount
    ) {
      this.syncWorld(world);
    } else if (this.syncedBrickCount < world.brickCount) {
      const startIdx = this.syncedBrickCount;
      for (let i = startIdx; i < world.brickCount; i++) {
        this.addBrickToBackend(world, i);
        if (world.physicsDirty) break;
      }
      if (world.physicsDirty) {
        this.syncWorld(world);
      }
    }
  }

  public breakJointsForBrick(world: WorldState, brickIdx: number): number {
    let broken = 0;
    for (let i = this.jointEntries.length - 1; i >= 0; i--) {
      const entry = this.jointEntries[i];
      if (entry.record.brickA === brickIdx || entry.record.brickB === brickIdx) {
        entry.record.broken = true;
        if (this.rWorld) {
          this.rWorld.removeImpulseJoint(entry.handle, true);
        }
        this.bodyByBrick.get(entry.record.brickA)?.wakeUp();
        this.bodyByBrick.get(entry.record.brickB)?.wakeUp();
        this.jointEntries.splice(i, 1);
        broken++;
      }
    }
    for (let i = 0; i < world.joints.length; i++) {
      const j = world.joints[i];
      if (!j.broken && (j.brickA === brickIdx || j.brickB === brickIdx)) {
        j.broken = true;
        broken++;
      }
    }
    return broken;
  }

  public applyExplosion(
    world: WorldState,
    ex: number, ey: number, ez: number,
    radius: number,
    force: number,
    _cb?: SimCallbacks
  ): number {
    if (!this.rWorld) return 0;
    const r2 = radius * radius;
    let brokenCount = 0;

    // Ensure nearby static colliders exist around the blast zone for flying debris collisions
    const streamRad = radius + STATIC_STREAM_PAD;
    this.streamStaticCollidersInAABB(
      world,
      ex - streamRad, ey - streamRad, ez - streamRad,
      ex + streamRad, ey + streamRad, ez + streamRad
    );

    // 1. Evaluate breakForce on welds within blast radius
    for (let i = this.jointEntries.length - 1; i >= 0; i--) {
      const entry = this.jointEntries[i];
      const rec = entry.record;
      if (rec.broken || rec.type !== 'weld') continue;
      const bf = rec.breakForce ?? 0;
      if (bf <= 0) continue; // unbreakable weld if breakForce <= 0

      const mx = (world.bPosX[rec.brickA] + world.bPosX[rec.brickB]) * 0.5;
      const my = (world.bPosY[rec.brickA] + world.bPosY[rec.brickB]) * 0.5;
      const mz = (world.bPosZ[rec.brickA] + world.bPosZ[rec.brickB]) * 0.5;
      const d2 = (mx - ex) * (mx - ex) + (my - ey) * (my - ey) + (mz - ez) * (mz - ez);
      if (d2 > r2) continue;

      const dist = Math.sqrt(d2);
      const falloff = Math.max(0, 1 - dist / radius);
      const blastLoad = force * falloff;
      if (blastLoad >= bf) {
        rec.broken = true;
        this.rWorld.removeImpulseJoint(entry.handle, true);
        this.jointEntries.splice(i, 1);
        this.bodyByBrick.get(rec.brickA)?.wakeUp();
        this.bodyByBrick.get(rec.brickB)?.wakeUp();
        brokenCount++;
      }
    }

    // 2. Apply radial blast linear + angular torque impulse to dynamic bodies in radius
    for (let i = 0; i < this.dynamicBrickList.length; i++) {
      const b = this.dynamicBrickList[i];
      if (!world.bActive[b]) continue;
      const rb = this.bodyByBrick.get(b);
      if (!rb || !rb.isDynamic()) continue;
      const tx = world.bPosX[b];
      const ty = world.bPosY[b];
      const tz = world.bPosZ[b];
      const qo = b * 4;
      const isTilted = Math.abs(world.bQuat[qo]) > 0.01 || Math.abs(world.bQuat[qo + 2]) > 0.01;
      let hx = world.brickWorldHalfX(b);
      let hy = world.bHalfY[b];
      let hz = world.brickWorldHalfZ(b);
      if (isTilted) {
        const rad = Math.hypot(world.bHalfX[b], hy, world.bHalfZ[b]);
        hx = rad; hy = rad; hz = rad;
      }
      const nearX = Math.max(tx - hx, Math.min(tx + hx, ex));
      const nearY = Math.max(ty - hy, Math.min(ty + hy, ey));
      const nearZ = Math.max(tz - hz, Math.min(tz + hz, ez));
      const ndx = ex - nearX;
      const ndy = ey - nearY;
      const ndz = ez - nearZ;
      const surfD2 = ndx * ndx + ndy * ndy + ndz * ndz;
      if (surfD2 > r2) continue;
      let dx = tx - ex;
      const dy = ty - ey + 1.2;
      let dz = tz - ez;
      // Deterministic horizontal outward kick if explosion is dead-center on brick
      if (dx * dx + dz * dz < 0.09) {
        const ang = ((b * 2654435761) >>> 0) * (Math.PI * 2 / 4294967296);
        dx += Math.cos(ang) * 1.4;
        dz += Math.sin(ang) * 1.4;
      }
      const dist = Math.hypot(dx, dy, dz) || 0.5;
      const surfDist = Math.sqrt(surfD2);
      const falloff = Math.max(0.18, 1 - surfDist / (radius + 0.5));
      const mass = Math.max(0.5, rb.mass());
      const effMass = Math.min(mass, 140);
      const imp = (force * 0.038 * falloff) * effMass;
      const nx = dx / dist;
      const ny = dy / dist;
      const nz = dz / dist;
      rb.wakeUp();
      this.scratchVec.x = nx * imp;
      this.scratchVec.y = (ny * 0.68 + 0.42) * imp;
      this.scratchVec.z = nz * imp;
      rb.applyImpulse(this.scratchVec, true);
      // Lever-arm tumble torque so blasted slabs & columns spin convincingly
      const torqueScale = imp * 0.32;
      this.scratchVec.x = (nz * 0.85 - ny * 0.25) * torqueScale;
      this.scratchVec.y = ((nx - nz) * 0.45) * torqueScale;
      this.scratchVec.z = (-nx * 0.85 + ny * 0.25) * torqueScale;
      rb.applyTorqueImpulse(this.scratchVec, true);
    }

    return brokenCount;
  }

  public step(world: WorldState, dt: number, cb?: SimCallbacks, _isClient = false): void {
    if (!rapierReady || !RAPIER) return;
    this.lastWorld = world;
    if (
      world.physicsDirty ||
      this.syncedBrickCount < 0 ||
      world.brickCount < this.syncedBrickCount ||
      world.joints.length < this.syncedJointCount
    ) {
      this.syncWorld(world);
    } else {
      if (this.syncedBrickCount < world.brickCount) {
        const startIdx = this.syncedBrickCount;
        for (let i = startIdx; i < world.brickCount; i++) {
          this.addBrickToBackend(world, i);
          if (world.physicsDirty) break;
        }
        if (world.physicsDirty) {
          this.syncWorld(world);
        }
      }
      if (!world.physicsDirty && this.syncedJointCount < world.joints.length) {
        if (!this.rWorld) {
          this.syncWorld(world);
        } else {
          for (let j = this.syncedJointCount; j < world.joints.length; j++) {
            this.createJointInWorld(this.rWorld, world.joints[j]);
          }
          this.syncedJointCount = world.joints.length;
        }
      }
    }
    if (!this.rWorld) return;

    if (world.gravity !== this.lastGravity) {
      this.gravityVec.x = 0;
      this.gravityVec.y = -world.gravity;
      this.gravityVec.z = 0;
      this.rWorld.gravity = this.gravityVec;
      this.lastGravity = world.gravity;
      for (let i = 0; i < this.dynamicBrickList.length; i++) {
        const db = this.dynamicBrickList[i];
        if (!world.bActive[db]) continue;
        const drb = this.bodyByBrick.get(db);
        if (drb && drb.isDynamic()) drb.wakeUp();
      }
    }

    // 1. Sync kinematic moving bricks & dynamic active flags -> Rapier (skips fixed bodies)
    let hasActiveKinematic = false;
    for (let i = 0; i < this.kinematicBrickList.length; i++) {
      const b = this.kinematicBrickList[i];
      const rb = this.bodyByBrick.get(b);
      if (!rb) continue;
      if (!world.bActive[b]) {
        if (rb.isEnabled()) rb.setEnabled(false);
        continue;
      }
      if (!rb.isEnabled()) rb.setEnabled(true);
      hasActiveKinematic = true;
      this.scratchVec.x = world.bPosX[b];
      this.scratchVec.y = world.bPosY[b];
      this.scratchVec.z = world.bPosZ[b];
      rb.setNextKinematicTranslation(this.scratchVec);
    }
    for (let i = 0; i < this.dynamicBrickList.length; i++) {
      const b = this.dynamicBrickList[i];
      const rb = this.bodyByBrick.get(b);
      if (!rb) continue;
      if (!world.bActive[b]) {
        if (rb.isEnabled()) rb.setEnabled(false);
      } else if (!rb.isEnabled()) {
        rb.setEnabled(true);
      }
    }

    // 2. Water Buoyancy (Archimedes upward force + water drag for BF_WATER volumes)
    if (this.waterBrickList.length > 0 && this.dynamicBrickList.length > 0) {
      // Recompute active water union AABB so moved/deactivated water bricks never leave stale bounds
      let wMinX = Infinity, wMinY = Infinity, wMinZ = Infinity;
      let wMaxX = -Infinity, wMaxY = -Infinity, wMaxZ = -Infinity;
      let activeWaterCount = 0;
      for (let w = 0; w < this.waterBrickList.length; w++) {
        const wb = this.waterBrickList[w];
        if (!world.bActive[wb] || !(world.bFlags[wb] & BF_WATER)) continue;
        activeWaterCount++;
        const wqo = wb * 4;
        const wqx = world.bQuat[wqo], wqy = world.bQuat[wqo + 1], wqz = world.bQuat[wqo + 2];
        const wqw = (wqx === 0 && wqy === 0 && wqz === 0 && world.bQuat[wqo + 3] === 0) ? 1 : world.bQuat[wqo + 3];
        const lhx = world.bHalfX[wb], lhy = world.bHalfY[wb], lhz = world.bHalfZ[wb];
        const wxx = wqx * wqx, wyy = wqy * wqy, wzz = wqz * wqz;
        const wxy = wqx * wqy, wxz = wqx * wqz, wyz = wqy * wqz;
        const wwx = wqw * wqx, wwy = wqw * wqy, wwz = wqw * wqz;
        const whx = Math.abs(1 - 2 * (wyy + wzz)) * lhx + Math.abs(2 * (wxy - wwz)) * lhy + Math.abs(2 * (wxz + wwy)) * lhz;
        const why = Math.abs(2 * (wxy + wwz)) * lhx + Math.abs(1 - 2 * (wxx + wzz)) * lhy + Math.abs(2 * (wyz - wwx)) * lhz;
        const whz = Math.abs(2 * (wxz - wwy)) * lhx + Math.abs(2 * (wyz + wwx)) * lhy + Math.abs(1 - 2 * (wxx + wyy)) * lhz;
        const x0 = world.bPosX[wb] - whx, x1 = world.bPosX[wb] + whx;
        const y0 = world.bPosY[wb] - why, y1 = world.bPosY[wb] + why;
        const z0 = world.bPosZ[wb] - whz, z1 = world.bPosZ[wb] + whz;
        if (x0 < wMinX) wMinX = x0;
        if (y0 < wMinY) wMinY = y0;
        if (z0 < wMinZ) wMinZ = z0;
        if (x1 > wMaxX) wMaxX = x1;
        if (y1 > wMaxY) wMaxY = y1;
        if (z1 > wMaxZ) wMaxZ = z1;
      }
      this.waterMinX = wMinX; this.waterMinY = wMinY; this.waterMinZ = wMinZ;
      this.waterMaxX = wMaxX; this.waterMaxY = wMaxY; this.waterMaxZ = wMaxZ;

      if (activeWaterCount > 0) {
        for (let i = 0; i < this.dynamicBrickList.length; i++) {
          const b = this.dynamicBrickList[i];
          if (!world.bActive[b]) continue;
          const bx = world.bPosX[b];
          const by = world.bPosY[b];
          const bz = world.bPosZ[b];
          const qo = b * 4;
          const qx = world.bQuat[qo], qy = world.bQuat[qo + 1], qz = world.bQuat[qo + 2];
          const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];
          const bhx = world.bHalfX[b], bhy = world.bHalfY[b], bhz = world.bHalfZ[b];
          const xx = qx * qx, yy = qy * qy, zz = qz * qz;
          const xy = qx * qy, xz = qx * qz, yz = qy * qz;
          const wx = qw * qx, wy = qw * qy, wz = qw * qz;
          const hx = Math.abs(1 - 2 * (yy + zz)) * bhx + Math.abs(2 * (xy - wz)) * bhy + Math.abs(2 * (xz + wy)) * bhz;
          const hy = Math.abs(2 * (xy + wz)) * bhx + Math.abs(1 - 2 * (xx + zz)) * bhy + Math.abs(2 * (yz - wx)) * bhz;
          const hz = Math.abs(2 * (xz - wy)) * bhx + Math.abs(2 * (yz + wx)) * bhy + Math.abs(1 - 2 * (xx + yy)) * bhz;
          // O(1) union-AABB fast-reject before touching WASM or scanning waterBrickList
          if (
            bx + hx < wMinX || bx - hx > wMaxX ||
            by + hy < wMinY || by - hy > wMaxY ||
            bz + hz < wMinZ || bz - hz > wMaxZ
          ) continue;

          const rb = this.bodyByBrick.get(b);
          if (!rb || !rb.isDynamic()) continue;
          const bMinY = by - hy;
          const bMaxY = by + hy;

          let maxSubmerged = 0;
          for (let w = 0; w < this.waterBrickList.length; w++) {
            const wb = this.waterBrickList[w];
            if (!world.bActive[wb] || !(world.bFlags[wb] & BF_WATER)) continue;
            const wqo = wb * 4;
            const wqx = world.bQuat[wqo], wqy = world.bQuat[wqo + 1], wqz = world.bQuat[wqo + 2];
            const wqw = (wqx === 0 && wqy === 0 && wqz === 0 && world.bQuat[wqo + 3] === 0) ? 1 : world.bQuat[wqo + 3];
            const lhx = world.bHalfX[wb], lhy = world.bHalfY[wb], lhz = world.bHalfZ[wb];
            const wxx = wqx * wqx, wyy = wqy * wqy, wzz = wqz * wqz;
            const wxy = wqx * wqy, wxz = wqx * wqz, wyz = wqy * wqz;
            const wwx = wqw * wqx, wwy = wqw * wqy, wwz = wqw * wqz;
            const whx = Math.abs(1 - 2 * (wyy + wzz)) * lhx + Math.abs(2 * (wxy - wwz)) * lhy + Math.abs(2 * (wxz + wwy)) * lhz;
            const why = Math.abs(2 * (wxy + wwz)) * lhx + Math.abs(1 - 2 * (wxx + wzz)) * lhy + Math.abs(2 * (wyz - wwx)) * lhz;
            const whz = Math.abs(2 * (wxz - wwy)) * lhx + Math.abs(2 * (wyz + wwx)) * lhy + Math.abs(1 - 2 * (wxx + wyy)) * lhz;
            const wTop = world.bPosY[wb] + why;
            const wBot = world.bPosY[wb] - why;
            if (
              Math.abs(bx - world.bPosX[wb]) > whx + hx ||
              Math.abs(bz - world.bPosZ[wb]) > whz + hz ||
              bMinY >= wTop || bMaxY <= wBot
            ) continue;

            const submerged = Math.max(0, Math.min(1, (wTop - bMinY) / Math.max(0.1, hy * 2)));
            if (submerged > maxSubmerged) maxSubmerged = submerged;
          }

          if (maxSubmerged > 0.01) {
            const mass = rb.mass();
            // Buoyancy > gravity when density < waterDensity (1.45), so wood/plastic floats!
            const waterDensity = 1.65;
            const bodyDensity = Math.max(0.2, world.bDensity[b] || 1.0);
            const buoyForce = mass * world.gravity * (waterDensity / bodyDensity) * maxSubmerged;
            const lv = rb.linvel();
            const av = rb.angvel();
            const drag = 2.6 * maxSubmerged * mass;
            rb.wakeUp();
            this.scratchVec.x = -lv.x * drag * dt;
            this.scratchVec.y = (buoyForce - lv.y * drag * 1.4) * dt;
            this.scratchVec.z = -lv.z * drag * dt;
            rb.applyImpulse(this.scratchVec, true);
            const angDamp = Math.max(0, 1 - 2.2 * maxSubmerged * dt);
            this.scratchVec.x = av.x * angDamp;
            this.scratchVec.y = av.y * angDamp;
            this.scratchVec.z = av.z * angDamp;
            rb.setAngvel(this.scratchVec, true);

            // Hydrostatic roll/pitch restoring torque so boats & rafts stabilize upright on water
            const r = rb.rotation();
            const upX = 2 * (r.x * r.y - r.w * r.z);
            const upZ = 2 * (r.y * r.z + r.w * r.x);
            const restore = mass * maxSubmerged * Math.max(1.5, (hx + hz) * 0.5) * 4.5 * dt;
            this.scratchVec.x = -upZ * restore;
            this.scratchVec.y = 0;
            this.scratchVec.z = upX * restore;
            rb.applyTorqueImpulse(this.scratchVec, true);
          }
        }
      }
    }

    // 3. Controlled Player <-> Dynamic Body push interaction (reads WorldState SoA, zero WASM allocs on non-hit)
    if (this.dynamicBrickList.length > 0) {
      for (let p = 0; p < MAX_PLAYERS; p++) {
        if (!world.pConnected[p] || !world.pAlive[p]) continue;
        const pvx = world.pVelX[p];
        const pvz = world.pVelZ[p];
        if (pvx * pvx + pvz * pvz < 0.64) continue;
        const px = world.pPosX[p];
        const py = world.pPosY[p];
        const pz = world.pPosZ[p];

        for (let i = 0; i < this.dynamicBrickList.length; i++) {
          const b = this.dynamicBrickList[i];
          if (!world.bActive[b]) continue;
          const qo = b * 4;
          const qx = world.bQuat[qo], qy = world.bQuat[qo + 1], qz = world.bQuat[qo + 2];
          const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];
          const bhx = world.bHalfX[b], bhy = world.bHalfY[b], bhz = world.bHalfZ[b];
          const xx = qx * qx, yy = qy * qy, zz = qz * qz;
          const xy = qx * qy, xz = qx * qz, yz = qy * qz;
          const wx = qw * qx, wy = qw * qy, wz = qw * qz;
          const hx = Math.abs(1 - 2 * (yy + zz)) * bhx + Math.abs(2 * (xy - wz)) * bhy + Math.abs(2 * (xz + wy)) * bhz + PLAYER_HALF_W + 0.25;
          const hy = Math.abs(2 * (xy + wz)) * bhx + Math.abs(1 - 2 * (xx + zz)) * bhy + Math.abs(2 * (yz - wx)) * bhz;
          const hz = Math.abs(2 * (xz - wy)) * bhx + Math.abs(2 * (yz + wx)) * bhy + Math.abs(1 - 2 * (xx + yy)) * bhz + PLAYER_HALF_W + 0.25;
          const tx = world.bPosX[b];
          const ty = world.bPosY[b];
          const tz = world.bPosZ[b];
          if (
            Math.abs(px - tx) < hx &&
            Math.abs(pz - tz) < hz &&
            py < ty + hy - 0.25 &&
            py + PLAYER_HEIGHT > ty - hy + 0.25
          ) {
            const rb = this.bodyByBrick.get(b);
            if (!rb || !rb.isDynamic()) continue;
            const pushScale = Math.min(rb.mass(), 12) * 0.45 * dt;
            rb.wakeUp();
            this.scratchVec.x = pvx * pushScale;
            this.scratchVec.y = 0;
            this.scratchVec.z = pvz * pushScale;
            rb.applyImpulse(this.scratchVec, true);
          }
        }
      }
    }

    // 3b. VehicleSeat driving: traverse weld graph via BFS from seatB to drive coupled hinge/motor wheels & steer chassis
    this.activeDriveMotors.clear();
    let drivenCount = 0;
    for (let p = 0; p < MAX_PLAYERS; p++) {
      if (!world.pConnected[p] || !world.pAlive[p]) continue;
      const seatB = world.pSeatedBrick[p];
      if (seatB < 0) continue;
      let alreadyDriven = false;
      for (let d = 0; d < drivenCount; d++) {
        if (this.drivenSeats[d] === seatB) { alreadyDriven = true; break; }
      }
      if (alreadyDriven) continue;
      this.drivenSeats[drivenCount++] = seatB;

      // BFS over active weld joints connected to seatB
      const chassisSet = this.vehicleChassisSet;
      const queue = this.vehicleBfsQueue;
      chassisSet.clear();
      queue.length = 0;
      chassisSet.add(seatB);
      queue.push(seatB);
      let qHead = 0;
      while (qHead < queue.length) {
        const cur = queue[qHead++];
        for (let j = 0; j < world.joints.length; j++) {
          const jrec = world.joints[j];
          if (jrec.broken || jrec.type !== 'weld') continue;
          if (jrec.brickA === cur && !chassisSet.has(jrec.brickB)) {
            chassisSet.add(jrec.brickB);
            queue.push(jrec.brickB);
          } else if (jrec.brickB === cur && !chassisSet.has(jrec.brickA)) {
            chassisSet.add(jrec.brickA);
            queue.push(jrec.brickA);
          }
        }
      }

      let totalMass = 0;
      let chassisRb: RAPIER_NS.RigidBody | null = null;
      let heaviestMass = -1;
      for (let q = 0; q < queue.length; q++) {
        const cbIdx = queue[q];
        const crb = this.bodyByBrick.get(cbIdx);
        if (crb && crb.isDynamic()) {
          const m = Math.max(0.1, crb.mass());
          totalMass += m;
          if (m > heaviestMass) {
            heaviestMass = m;
            chassisRb = crb;
          }
        }
      }
      if (!chassisRb || totalMass <= 0) continue;

      const throttle = -world.inMoveZ[p]; // W = forward (+1), S = reverse (-1)
      const steer = -world.inMoveX[p];    // A = left (+1), D = right (-1)
      const hasInput = Math.abs(throttle) > 0.05 || Math.abs(steer) > 0.05;

      const qo = seatB * 4;
      const qx = world.bQuat[qo];
      const qy = world.bQuat[qo + 1];
      const qz = world.bQuat[qo + 2];
      const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];
      // Forward (0, 0, -1) & Right (1, 0, 0) axes rotated by seat quaternion
      const fx = -2 * (qx * qz + qw * qy);
      const fz = -(1 - 2 * (qx * qx + qy * qy));
      const rx = 1 - 2 * (qy * qy + qz * qz);
      const rz = 2 * (qx * qz - qw * qy);
      const seatPosX = world.bPosX[seatB];
      const seatPosZ = world.bPosZ[seatB];

      // Drive all hinge/motor joints coupled to any brick in the welded chassis (with differential steering!)
      let hasDriveMotor = false;
      for (let j = 0; j < this.jointEntries.length; j++) {
        const je = this.jointEntries[j];
        const rec = je.record;
        if (rec.broken || (rec.type !== 'hinge' && rec.type !== 'motor')) continue;
        if (!chassisSet.has(rec.brickA) && !chassisSet.has(rec.brickB)) continue;
        if (hasInput) {
          this.bodyByBrick.get(rec.brickA)?.wakeUp();
          this.bodyByBrick.get(rec.brickB)?.wakeUp();
        }
        if (rec.driveRole !== 'steer') {
          const wheelIdx = chassisSet.has(rec.brickA) ? rec.brickB : rec.brickA;
          const sideDot = (world.bPosX[wheelIdx] - seatPosX) * rx + (world.bPosZ[wheelIdx] - seatPosZ) * rz;
          const sideSign = sideDot >= 0 ? 1 : -1; // +1 right wheel, -1 left wheel
          const dir = rec.invertDrive ? -1 : 1;
          const maxSpeed = (typeof rec.motorSpeed === 'number' && Math.abs(rec.motorSpeed) > 0.001)
            ? Math.abs(rec.motorSpeed)
            : 18.0;
          const maxTorque = rec.motorMaxTorque ?? 24.0;
          const diffDrive = throttle + steer * sideSign * 0.65;
          const revHandle = je.handle as RAPIER_NS.RevoluteImpulseJoint;
          revHandle.configureMotorVelocity(-diffDrive * maxSpeed * dir, maxTorque);
          this.activeDriveMotors.add(je);
          hasDriveMotor = true;
        }
      }

      if (hasInput) {
        for (let q = 0; q < queue.length; q++) {
          this.bodyByBrick.get(queue[q])?.wakeUp();
        }
        const mass = Math.max(1, totalMass);
        if (!hasDriveMotor) {
          const driveImp = throttle * mass * 26.0 * dt;
          this.scratchVec.x = fx * driveImp;
          this.scratchVec.y = 0;
          this.scratchVec.z = fz * driveImp;
          chassisRb.applyImpulse(this.scratchVec, true);
        }
        if (Math.abs(steer) > 0.05) {
          this.scratchVec.x = 0;
          this.scratchVec.y = steer * mass * 48.0 * dt;
          this.scratchVec.z = 0;
          chassisRb.applyTorqueImpulse(this.scratchVec, true);
        }
      }
    }

    // Zero vehicle drive motors whose seat was vacated this tick, while restoring pre-configured continuous motor hinges
    if (this.prevDriveMotors.size > 0) {
      for (const prevEntry of this.prevDriveMotors) {
        if (!this.activeDriveMotors.has(prevEntry)) {
          const rec = prevEntry.record;
          const revHandle = prevEntry.handle as RAPIER_NS.RevoluteImpulseJoint;
          try {
            if (!rec.broken && rec.driveRole !== 'drive' && typeof rec.motorSpeed === 'number' && Math.abs(rec.motorSpeed) > 0.001) {
              revHandle.configureMotorVelocity(rec.motorSpeed, rec.motorMaxTorque ?? 24.0);
            } else {
              revHandle.configureMotorVelocity(0, 0);
            }
          } catch { /* joint removed */ }
        }
      }
    }
    const tmpMotors = this.prevDriveMotors;
    this.prevDriveMotors = this.activeDriveMotors;
    this.activeDriveMotors = tmpMotors;

    // 4. Sleeping Fast-Path: skip 2 Rapier fixed substeps when all dynamic bodies are asleep and no ragdolls/kinematics/motors are active!
    let anyAwake = this.ragdolls.length > 0 || hasActiveKinematic;
    let anySleepFlush = false;
    if (!anyAwake) {
      for (let j = 0; j < this.jointEntries.length; j++) {
        const rec = this.jointEntries[j].record;
        if (!rec.broken && (rec.type === 'hinge' || rec.type === 'motor') && typeof rec.motorSpeed === 'number' && Math.abs(rec.motorSpeed) > 0.001) {
          anyAwake = true;
          break;
        }
      }
    }
    if (!anyAwake) {
      for (let i = 0; i < this.dynamicBrickList.length; i++) {
        const b = this.dynamicBrickList[i];
        if (!world.bActive[b]) continue;
        const rb = this.bodyByBrick.get(b);
        if (!rb || !rb.isDynamic()) continue;
        if (!rb.isSleeping()) {
          anyAwake = true;
          break;
        }
        if (world.bSleepSync[b] > 0) {
          anySleepFlush = true;
        }
      }
    }

    if (anyAwake) {
      // Lazily stream static colliders around awake dynamic bodies & active ragdolls before stepping
      this.streamStaticCollidersAroundActiveBodies(world);

      // Step Rapier3D with 2 fixed substeps per 30 Hz tick (= 60 Hz internal solver for rock-solid stacking!)
      const subSteps = 2;
      this.rWorld.timestep = dt / subSteps;
      for (let s = 0; s < subSteps; s++) {
        this.rWorld.step();
      }
    } else if (!anySleepFlush) {
      // Entire rigid-body world is asleep and flushed — ~0 ms/tick!
      return;
    }

    // 4b. Sync active R6 Ragdolls -> debris visual pool
    for (let r = this.ragdolls.length - 1; r >= 0; r--) {
      const rd = this.ragdolls[r];
      rd.life -= dt;
      if (rd.life <= 0) {
        for (let k = 0; k < rd.bodies.length; k++) this.rWorld.removeRigidBody(rd.bodies[k]);
        for (let k = 0; k < rd.debrisSlots.length; k++) {
          const dIdx = rd.debrisSlots[k];
          world.dRagdollMask[dIdx] = 0;
          world.dOwnerSlot[dIdx] = -1;
          if (world.dActive[dIdx]) {
            world.dActive[dIdx] = 0;
            if (world.debrisActiveCount > 0) world.debrisActiveCount--;
          }
        }
        this.ragdolls.splice(r, 1);
        continue;
      }
      for (let k = 0; k < rd.bodies.length; k++) {
        const dIdx = rd.debrisSlots[k];
        if (!world.dActive[dIdx]) continue;
        world.dLife[dIdx] = rd.life;
        const t = rd.bodies[k].translation();
        const q = rd.bodies[k].rotation();
        world.dPosX[dIdx] = t.x;
        world.dPosY[dIdx] = t.y;
        world.dPosZ[dIdx] = t.z;
        const qo = dIdx * 4;
        world.dQuat[qo] = q.x;
        world.dQuat[qo + 1] = q.y;
        world.dQuat[qo + 2] = q.z;
        world.dQuat[qo + 3] = q.w;
      }
    }

    // 5. Sync awake dynamic bodies back -> WorldState SoA arrays + impact foley detection
    for (let i = 0; i < this.dynamicBrickList.length; i++) {
      const b = this.dynamicBrickList[i];
      if (!world.bActive[b]) continue;
      const rb = this.bodyByBrick.get(b);
      if (!rb || !rb.isDynamic()) continue;

      const awake = !rb.isSleeping();
      world.bAwake[b] = awake ? 1 : 0;
      if (awake) {
        world.bSleepSync[b] = 3;
      } else if (world.bSleepSync[b] > 0) {
        world.bSleepSync[b]--;
        const t = rb.translation();
        const r = rb.rotation();
        world.bPosX[b] = t.x;
        world.bPosY[b] = t.y;
        world.bPosZ[b] = t.z;
        world.bVelX[b] = 0;
        world.bVelY[b] = 0;
        world.bVelZ[b] = 0;
        const qo = b * 4;
        world.bQuat[qo] = r.x;
        world.bQuat[qo + 1] = r.y;
        world.bQuat[qo + 2] = r.z;
        world.bQuat[qo + 3] = r.w;
        continue;
      } else {
        continue;
      }

      const t = rb.translation();
      const r = rb.rotation();
      const v = rb.linvel();
      world.bPosX[b] = t.x;
      world.bPosY[b] = t.y;
      world.bPosZ[b] = t.z;
      world.bVelX[b] = v.x;
      world.bVelY[b] = v.y;
      world.bVelZ[b] = v.z;
      const qo = b * 4;
      world.bQuat[qo] = r.x;
      world.bQuat[qo + 1] = r.y;
      world.bQuat[qo + 2] = r.z;
      world.bQuat[qo + 3] = r.w;

      // Team spawn falls into the void -> eliminate team respawn immediately
      if ((world.bFlags[b] & BF_TEAM_SPAWN) && t.y < world.killPlaneY) {
        world.markTeamSpawnDestroyed(b, cb);
      }

      // Void cleanup for fallen dynamic bricks (immediately remove Rapier body & joints to prevent leaks)
      if (t.y < world.killPlaneY - 30) {
        if (world.bFlags[b] & BF_TEAM_SPAWN) {
          world.markTeamSpawnDestroyed(b, cb);
        }
        this.rWorld.removeRigidBody(rb);
        this.bodyByBrick.delete(b);
        this.staticColliderPresent[b] = 0;
        this.hasStreamed[b] = 0;
        if (this.jointEntries.length > 0) {
          for (let j = this.jointEntries.length - 1; j >= 0; j--) {
            const rec = this.jointEntries[j].record;
            if (rec.brickA === b || rec.brickB === b) {
              rec.broken = true;
              this.jointEntries.splice(j, 1);
            }
          }
        }
        world.setBrickActive(b, 0);
        world.bAwake[b] = 0;
        const lastIdx = this.dynamicBrickList.length - 1;
        this.dynamicBrickList[i] = this.dynamicBrickList[lastIdx];
        this.dynamicBrickList.length = lastIdx;
        i--;
        continue;
      }

      // Impact detection (sudden deceleration -> physical foley & ev_brick_impact)
      const speed = Math.hypot(v.x, v.y, v.z);
      const prevSpeed = this.prevSpeedByBrick[b];
      this.prevSpeedByBrick[b] = speed;
      const deltaV = prevSpeed - speed;
      if (deltaV > 7.5) {
        cb?.onBrickImpact?.(b, deltaV, t.x, t.y, t.z, world.bMat[b]);
      }
    }

    // 6. Compact deactivated entries & enforce soft cap (220) on sleeping destructible rubble
    // so massive Studio maps with thousands of destructible bricks never stall the solver.
    const MAX_EXPLODED_DYNAMIC_BRICKS = 220;
    if (this.dynamicBrickList.length > MAX_EXPLODED_DYNAMIC_BRICKS) {
      let write = 0;
      for (let i = 0; i < this.dynamicBrickList.length; i++) {
        const b = this.dynamicBrickList[i];
        if (world.bActive[b] && (world.bFlags[b] & BF_DYNAMIC)) {
          this.dynamicBrickList[write++] = b;
        } else if (!world.bActive[b]) {
          const rb = this.bodyByBrick.get(b);
          if (rb) {
            this.rWorld.removeRigidBody(rb);
            this.bodyByBrick.delete(b);
          }
          this.staticColliderPresent[b] = 0;
          this.hasStreamed[b] = 0;
          if (this.jointEntries.length > 0) {
            for (let j = this.jointEntries.length - 1; j >= 0; j--) {
              const rec = this.jointEntries[j].record;
              if (rec.brickA === b || rec.brickB === b) {
                rec.broken = true;
                this.jointEntries.splice(j, 1);
              }
            }
          }
        }
      }
      this.dynamicBrickList.length = write;

      let excess = this.dynamicBrickList.length - MAX_EXPLODED_DYNAMIC_BRICKS;
      if (excess > 0) {
        let w2 = 0;
        for (let i = 0; i < this.dynamicBrickList.length; i++) {
          const b = this.dynamicBrickList[i];
          const fl = world.bFlags[b];
          if (
            excess > 0 &&
            (fl & BF_DESTRUCTIBLE) &&
            !(fl & (BF_SEAT | BF_TEAM_SPAWN)) &&
            world.bAwake[b] === 0
          ) {
            const rb = this.bodyByBrick.get(b);
            if (rb) {
              this.rWorld.removeRigidBody(rb);
              this.bodyByBrick.delete(b);
            }
            this.staticColliderPresent[b] = 0;
            this.hasStreamed[b] = 0;
            if (this.jointEntries.length > 0) {
              for (let j = this.jointEntries.length - 1; j >= 0; j--) {
                const rec = this.jointEntries[j].record;
                if (rec.brickA === b || rec.brickB === b) {
                  rec.broken = true;
                  this.jointEntries.splice(j, 1);
                }
              }
            }
            world.setBrickActive(b, 0);
            excess--;
            continue;
          }
          this.dynamicBrickList[w2++] = b;
        }
        this.dynamicBrickList.length = w2;
      }
    }
  }
}
