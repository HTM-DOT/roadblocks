// Rapier3D WASM Rigid-Body Physics Backend for Roadblocks.
// Encapsulates @dimforge/rapier3d-compat behind PhysicsBackendLike so WorldState SoA arrays
// remain the single source of truth for rendering, scripting, and netcode.
// Supports:
//  - Static (Fixed), Kinematic (Moving), and Dynamic (Unanchored BF_DYNAMIC) rigid bodies
//  - Exact Box, Wedge (convex hull), Cylinder, Sphere, and CornerWedge colliders
//  - WeldConstraint (with breakForce), HingeConstraint (with motor), SpringConstraint, RopeConstraint
//  - Water Buoyancy & Fluid Drag (BF_WATER volumes)
//  - Controlled Player <-> Dynamic Body impulses + Impact Foley telemetry (onBrickImpact)

import RAPIER from '@dimforge/rapier3d-compat';
import {
  WorldState,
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

let rapierInitPromise: Promise<boolean> | null = null;
let rapierReady = false;

export function isRapierReady(): boolean {
  return rapierReady;
}

export async function initRapierPhysics(): Promise<boolean> {
  if (rapierReady) return true;
  if (!rapierInitPromise) {
    rapierInitPromise = RAPIER.init()
      .then(() => {
        rapierReady = true;
        return true;
      })
      .catch((err) => {
        console.warn('[RapierPhysics] WASM init failed, staying on kinematic fallback:', err);
        rapierInitPromise = null;
        return false;
      });
  }
  return rapierInitPromise;
}

interface JointHandleEntry {
  record: JointRecord;
  handle: RAPIER.ImpulseJoint;
}

export class RapierPhysicsBackend implements PhysicsBackendLike {
  private rWorld: RAPIER.World | null = null;
  private bodyByBrick = new Map<number, RAPIER.RigidBody>();
  private dynamicBrickList: number[] = [];
  private kinematicBrickList: number[] = [];
  private waterBrickList: number[] = [];
  private jointEntries: JointHandleEntry[] = [];
  private ragdolls: Array<{ bodies: RAPIER.RigidBody[]; debrisSlots: number[]; life: number }> = [];
  private prevSpeedByBrick = new Float32Array(MAX_BRICKS);
  private syncedBrickCount = -1;
  private lastWorld: WorldState | null = null;
  private syncedJointCount = 0;

  public isReady(): boolean {
    return rapierReady;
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
    this.ragdolls.length = 0;
    this.syncedBrickCount = -1;
    this.syncedJointCount = 0;
  }

  /** Spawns a 6-limb R6 Ragdoll connected with Rapier SphericalJoints, rendered via the debris pool. */
  public spawnPlayerRagdoll(world: WorldState, slot: number): boolean {
    if (!this.rWorld || slot < 0 || slot >= MAX_PLAYERS) return false;
    const px = world.pPosX[slot];
    const py = world.pPosY[slot];
    const pz = world.pPosZ[slot];
    const vx = world.pVelX[slot];
    const vy = world.pVelY[slot];
    const vz = world.pVelZ[slot];

    const specs: Array<{ ox: number; oy: number; hx: number; hy: number; hz: number; joint?: [number, number, number, number, number, number] }> = [
      { ox: 0, oy: 3.0, hx: 1.0, hy: 1.0, hz: 0.5 }, // 0: Torso
      { ox: 0, oy: 4.55, hx: 0.55, hy: 0.55, hz: 0.55, joint: [0, 1.0, 0, 0, -0.55, 0] }, // 1: Head
      { ox: -1.5, oy: 3.0, hx: 0.48, hy: 0.98, hz: 0.48, joint: [-1.0, 0.85, 0, 0.48, 0.85, 0] }, // 2: LArm
      { ox: 1.5, oy: 3.0, hx: 0.48, hy: 0.98, hz: 0.48, joint: [1.0, 0.85, 0, -0.48, 0.85, 0] }, // 3: RArm
      { ox: -0.52, oy: 1.0, hx: 0.48, hy: 0.98, hz: 0.48, joint: [-0.52, -1.0, 0, 0, 0.98, 0] }, // 4: LLeg
      { ox: 0.52, oy: 1.0, hx: 0.48, hy: 0.98, hz: 0.48, joint: [0.52, -1.0, 0, 0, 0.98, 0] }, // 5: RLeg
    ];

    const bodies: RAPIER.RigidBody[] = [];
    const debrisSlots: number[] = [];
    for (let k = 0; k < specs.length; k++) {
      const sp = specs[k];
      const rbDesc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(px + sp.ox, py + sp.oy, pz)
        .setLinearDamping(0.25)
        .setAngularDamping(0.35);
      const rb = this.rWorld.createRigidBody(rbDesc);
      rb.setLinvel({ x: vx, y: vy + 3, z: vz }, true);
      const col = RAPIER.ColliderDesc.cuboid(sp.hx, sp.hy, sp.hz).setDensity(1.0).setFriction(0.6);
      this.rWorld.createCollider(col, rb);
      bodies.push(rb);

      if (sp.joint && bodies[0]) {
        const jData = RAPIER.JointData.spherical(
          { x: sp.joint[0], y: sp.joint[1], z: sp.joint[2] },
          { x: sp.joint[3], y: sp.joint[4], z: sp.joint[5] }
        );
        const h = this.rWorld.createImpulseJoint(jData, bodies[0], rb, true);
        h.setContactsEnabled(false);
      }

      const dIdx = world.spawnDebris(px + sp.ox, py + sp.oy, pz, vx, vy, vz, sp.hx, sp.hy, sp.hz, 0.85, 0.72, 0.25, 0, 3.0);
      world.dRagdollMask[dIdx] = 1;
      debrisSlots.push(dIdx);
    }
    this.ragdolls.push({ bodies, debrisSlots, life: 3.0 });
    return true;
  }

  private hasActiveRigidSimulation(world: WorldState): boolean {
    if (world.joints.length > 0) return true;
    for (let i = 0; i < world.brickCount; i++) {
      if (world.bActive[i] && (world.bFlags[i] & (BF_DYNAMIC | BF_WATER | BF_SEAT))) {
        return true;
      }
    }
    return false;
  }

  private buildColliderDesc(world: WorldState, i: number): RAPIER.ColliderDesc {
    const hx = Math.max(0.05, world.bHalfX[i]);
    const hy = Math.max(0.05, world.bHalfY[i]);
    const hz = Math.max(0.05, world.bHalfZ[i]);
    const shape = world.bShape[i];

    let desc: RAPIER.ColliderDesc | null = null;
    if (shape === SHAPE_SPHERE) {
      desc = RAPIER.ColliderDesc.ball(Math.max(0.1, Math.min(hx, hy, hz)));
    } else if (shape === SHAPE_CYLINDER) {
      desc = RAPIER.ColliderDesc.cylinder(hy, Math.max(0.1, Math.min(hx, hz)));
    } else if (shape === SHAPE_WEDGE) {
      // Exact 6-vertex wedge prism matching getWedgeSurfaceY (rot=0 slopes upward toward +Z)
      const pts = new Float32Array([
        -hx, -hy, -hz,
         hx, -hy, -hz,
        -hx, -hy,  hz,
         hx, -hy,  hz,
        -hx,  hy,  hz,
         hx,  hy,  hz,
      ]);
      desc = RAPIER.ColliderDesc.convexHull(pts);
    } else if (shape === SHAPE_CORNER_WEDGE) {
      const pts = new Float32Array([
        -hx, -hy, -hz,
         hx, -hy, -hz,
        -hx, -hy,  hz,
         hx, -hy,  hz,
        -hx,  hy, -hz,
      ]);
      desc = RAPIER.ColliderDesc.convexHull(pts);
    }
    if (!desc) {
      desc = RAPIER.ColliderDesc.cuboid(hx, hy, hz);
    }
    desc.setDensity(Math.max(0.1, world.bDensity[i] || 1.0));
    desc.setFriction(Math.max(0.02, Math.min(1.5, world.bFriction[i] || 0.55)));
    desc.setRestitution(Math.max(0.0, Math.min(0.95, world.bRestitution[i] || 0.12)));
    return desc;
  }

  public syncWorld(world: WorldState): void {
    if (!rapierReady) return;
    this.dispose();
    this.lastWorld = world;
    world.physicsDirty = false;
    this.syncedBrickCount = world.brickCount;

    if (!this.hasActiveRigidSimulation(world)) {
      return;
    }

    const rWorld = new RAPIER.World({ x: 0, y: -world.gravity, z: 0 });
    this.rWorld = rWorld;

    for (let i = 0; i < world.brickCount; i++) {
      if (!world.bActive[i]) continue;
      const flags = world.bFlags[i];
      if (flags & BF_WATER) {
        this.waterBrickList.push(i);
        continue;
      }
      if (!(flags & (BF_SOLID | BF_DYNAMIC | BF_SEAT))) continue;

      const isDynamic = (flags & BF_DYNAMIC) !== 0;
      const isMoving = !isDynamic && (flags & BF_MOVING) !== 0;

      const rbDesc = isDynamic
        ? RAPIER.RigidBodyDesc.dynamic()
        : isMoving
          ? RAPIER.RigidBodyDesc.kinematicPositionBased()
          : RAPIER.RigidBodyDesc.fixed();

      const qo = i * 4;
      const qx = world.bQuat[qo];
      const qy = world.bQuat[qo + 1];
      const qz = world.bQuat[qo + 2];
      const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];
      rbDesc.setTranslation(world.bPosX[i], world.bPosY[i], world.bPosZ[i]);
      rbDesc.setRotation({ x: qx, y: qy, z: qz, w: qw });

      if (isDynamic) {
        rbDesc.setLinearDamping(0.12);
        rbDesc.setAngularDamping(0.18);
        rbDesc.setCanSleep(true);
        rbDesc.setCcdEnabled(true);
      }

      const rb = rWorld.createRigidBody(rbDesc);
      if (isDynamic) {
        rb.setLinvel({ x: world.bVelX[i], y: world.bVelY[i], z: world.bVelZ[i] }, true);
        this.dynamicBrickList.push(i);
        world.updateBrickInGrid(i);
      } else if (isMoving) {
        this.kinematicBrickList.push(i);
      }

      const colDesc = this.buildColliderDesc(world, i);
      rWorld.createCollider(colDesc, rb);
      this.bodyByBrick.set(i, rb);
      this.prevSpeedByBrick[i] = Math.hypot(world.bVelX[i], world.bVelY[i], world.bVelZ[i]);
    }

    // Create Joints / Constraints (Weld, Hinge, Spring, Rope)
    for (let j = 0; j < world.joints.length; j++) {
      this.createJointInWorld(rWorld, world.joints[j]);
    }
    this.syncedJointCount = world.joints.length;
  }

  private createJointInWorld(rWorld: RAPIER.World, rec: JointRecord): void {
    if (rec.broken) return;
    const rbA = this.bodyByBrick.get(rec.brickA);
    const rbB = this.bodyByBrick.get(rec.brickB);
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
    // Default anchors sit at the midpoint between A and B rotated into each body's local frame
    const midX = (tA.x + tB.x) * 0.5;
    const midY = (tA.y + tB.y) * 0.5;
    const midZ = (tA.z + tB.z) * 0.5;
    const aA = rec.anchorA
      ? { x: rec.anchorA[0], y: rec.anchorA[1], z: rec.anchorA[2] }
      : rotByInvQuat(midX - tA.x, midY - tA.y, midZ - tA.z, rA);
    const aB = rec.anchorB
      ? { x: rec.anchorB[0], y: rec.anchorB[1], z: rec.anchorB[2] }
      : rotByInvQuat(midX - tB.x, midY - tB.y, midZ - tB.z, rB);

    let jData: RAPIER.JointData;
    if (rec.type === 'hinge') {
      const ax = rec.axis || [0, 1, 0];
      jData = RAPIER.JointData.revolute(aA, aB, { x: ax[0], y: ax[1], z: ax[2] });
    } else if (rec.type === 'spring') {
      const rest = rec.restLength ?? Math.max(0.5, Math.hypot(tB.x - tA.x, tB.y - tA.y, tB.z - tA.z));
      jData = RAPIER.JointData.spring(rest, rec.stiffness ?? 60, rec.damping ?? 6, aA, aB);
    } else if (rec.type === 'rope') {
      const maxLen = rec.restLength ?? Math.max(1.0, Math.hypot(tB.x - tA.x, tB.y - tA.y, tB.z - tA.z));
      jData = RAPIER.JointData.rope(maxLen, aA, aB);
    } else {
      // Default: WeldConstraint (FixedJoint)
      jData = RAPIER.JointData.fixed(
        aA, { x: 0, y: 0, z: 0, w: 1 },
        aB, { x: 0, y: 0, z: 0, w: 1 }
      );
    }

    const handle = rWorld.createImpulseJoint(jData, rbA, rbB, true);
    handle.setContactsEnabled(false);
    if (rec.type === 'hinge' && typeof rec.motorSpeed === 'number' && Math.abs(rec.motorSpeed) > 0.001) {
      (handle as RAPIER.RevoluteImpulseJoint).configureMotorVelocity(rec.motorSpeed, 20.0);
    }
    this.jointEntries.push({ record: rec, handle });
  }

  public setBrickAnchored(world: WorldState, idx: number, anchored: boolean): void {
    if (!this.rWorld) {
      world.physicsDirty = true;
      return;
    }
    const rb = this.bodyByBrick.get(idx);
    if (!rb) {
      world.physicsDirty = true;
      return;
    }
    if (anchored) {
      rb.setBodyType(RAPIER.RigidBodyType.Fixed, true);
      rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
      const pos = this.dynamicBrickList.indexOf(idx);
      if (pos >= 0) this.dynamicBrickList.splice(pos, 1);
    } else {
      rb.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      rb.setLinearDamping(0.12);
      rb.setAngularDamping(0.18);
      rb.enableCcd(true);
      rb.wakeUp();
      const kPos = this.kinematicBrickList.indexOf(idx);
      if (kPos >= 0) this.kinematicBrickList.splice(kPos, 1);
      if (!this.dynamicBrickList.includes(idx)) this.dynamicBrickList.push(idx);
    }
  }

  public setBrickTransform(idx: number, x: number, y: number, z: number): void {
    const rb = this.bodyByBrick.get(idx);
    if (!rb) return;
    rb.setTranslation({ x, y, z }, true);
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
    rb.setTranslation({ x: world.bPosX[idx], y: world.bPosY[idx], z: world.bPosZ[idx] }, true);
    rb.setRotation({ x: qx, y: qy, z: qz, w: qw }, true);
  }

  public setBrickActive(idx: number, active: boolean): void {
    const rb = this.bodyByBrick.get(idx);
    if (!rb) {
      if (active && this.rWorld && this.lastWorld && idx >= 0 && idx < this.lastWorld.brickCount) {
        this.addBrickToBackend(this.lastWorld, idx);
      }
      return;
    }
    if (rb.isEnabled() !== active) rb.setEnabled(active);
  }

  public setBrickKinematic(idx: number, isKinematic: boolean): void {
    if (!this.rWorld) return;
    const rb = this.bodyByBrick.get(idx);
    if (!rb || rb.isDynamic()) return;
    if (isKinematic) {
      if (!rb.isKinematic()) {
        rb.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
      }
      if (!this.kinematicBrickList.includes(idx)) {
        this.kinematicBrickList.push(idx);
      }
    } else {
      if (rb.isKinematic()) {
        rb.setBodyType(RAPIER.RigidBodyType.Fixed, true);
      }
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
      this.syncedBrickCount = Math.max(this.syncedBrickCount, i + 1);
      return;
    }
    if (!(flags & (BF_SOLID | BF_DYNAMIC | BF_SEAT))) {
      this.syncedBrickCount = Math.max(this.syncedBrickCount, i + 1);
      return;
    }
    const isDynamic = (flags & BF_DYNAMIC) !== 0;
    const isMoving = !isDynamic && (flags & BF_MOVING) !== 0;
    const rbDesc = isDynamic
      ? RAPIER.RigidBodyDesc.dynamic()
      : isMoving
        ? RAPIER.RigidBodyDesc.kinematicPositionBased()
        : RAPIER.RigidBodyDesc.fixed();
    const qo = i * 4;
    const qx = world.bQuat[qo], qy = world.bQuat[qo + 1], qz = world.bQuat[qo + 2];
    const qw = (qx === 0 && qy === 0 && qz === 0 && world.bQuat[qo + 3] === 0) ? 1 : world.bQuat[qo + 3];
    rbDesc.setTranslation(world.bPosX[i], world.bPosY[i], world.bPosZ[i]);
    rbDesc.setRotation({ x: qx, y: qy, z: qz, w: qw });
    if (isDynamic) {
      rbDesc.setLinearDamping(0.12);
      rbDesc.setAngularDamping(0.18);
      rbDesc.setCanSleep(true);
      rbDesc.setCcdEnabled(true);
    }
    const rb = this.rWorld.createRigidBody(rbDesc);
    if (isDynamic) {
      rb.setLinvel({ x: world.bVelX[i], y: world.bVelY[i], z: world.bVelZ[i] }, true);
      this.dynamicBrickList.push(i);
      world.updateBrickInGrid(i);
    } else if (isMoving) {
      this.kinematicBrickList.push(i);
    }
    this.rWorld.createCollider(this.buildColliderDesc(world, i), rb);
    this.bodyByBrick.set(i, rb);
    this.prevSpeedByBrick[i] = Math.hypot(world.bVelX[i], world.bVelY[i], world.bVelZ[i]);
    this.syncedBrickCount = Math.max(this.syncedBrickCount, i + 1);
  }

  public applyImpulse(brickIdx: number, ix: number, iy: number, iz: number): void {
    const rb = this.bodyByBrick.get(brickIdx);
    if (!rb || !rb.isDynamic()) return;
    rb.wakeUp();
    rb.applyImpulse({ x: ix, y: iy, z: iz }, true);
  }

  public applyTorqueImpulse(brickIdx: number, tx: number, ty: number, tz: number): void {
    const rb = this.bodyByBrick.get(brickIdx);
    if (!rb || !rb.isDynamic()) return;
    rb.wakeUp();
    rb.applyTorqueImpulse({ x: tx, y: ty, z: tz }, true);
  }

  public ensureSynced(world: WorldState): void {
    if (!rapierReady) return;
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
      const t = rb.translation();
      const qo = b * 4;
      const isTilted = Math.abs(world.bQuat[qo]) > 0.01 || Math.abs(world.bQuat[qo + 2]) > 0.01;
      let hx = world.brickWorldHalfX(b);
      let hy = world.bHalfY[b];
      let hz = world.brickWorldHalfZ(b);
      if (isTilted) {
        const rad = Math.hypot(world.bHalfX[b], hy, world.bHalfZ[b]);
        hx = rad; hy = rad; hz = rad;
      }
      const nearX = Math.max(t.x - hx, Math.min(t.x + hx, ex));
      const nearY = Math.max(t.y - hy, Math.min(t.y + hy, ey));
      const nearZ = Math.max(t.z - hz, Math.min(t.z + hz, ez));
      const ndx = ex - nearX;
      const ndy = ey - nearY;
      const ndz = ez - nearZ;
      const surfD2 = ndx * ndx + ndy * ndy + ndz * ndz;
      if (surfD2 > r2) continue;
      let dx = t.x - ex;
      const dy = t.y - ey + 1.2;
      let dz = t.z - ez;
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
      rb.applyImpulse({ x: nx * imp, y: (ny * 0.68 + 0.42) * imp, z: nz * imp }, true);
      // Lever-arm tumble torque so blasted slabs & columns spin convincingly
      const torqueScale = imp * 0.32;
      rb.applyTorqueImpulse(
        {
          x: (nz * 0.85 - ny * 0.25) * torqueScale,
          y: ((nx - nz) * 0.45) * torqueScale,
          z: (-nx * 0.85 + ny * 0.25) * torqueScale,
        },
        true
      );
    }

    return brokenCount;
  }

  public step(world: WorldState, dt: number, cb?: SimCallbacks, _isClient = false): void {
    if (!rapierReady) return;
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

    this.rWorld.gravity = { x: 0, y: -world.gravity, z: 0 };

    // 1. Sync kinematic moving bricks & dynamic active flags -> Rapier (skips fixed bodies)
    for (let i = 0; i < this.kinematicBrickList.length; i++) {
      const b = this.kinematicBrickList[i];
      const rb = this.bodyByBrick.get(b);
      if (!rb) continue;
      if (!world.bActive[b]) {
        if (rb.isEnabled()) rb.setEnabled(false);
        continue;
      }
      if (!rb.isEnabled()) rb.setEnabled(true);
      rb.setNextKinematicTranslation({ x: world.bPosX[b], y: world.bPosY[b], z: world.bPosZ[b] });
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
    if (this.waterBrickList.length > 0) {
      for (let i = 0; i < this.dynamicBrickList.length; i++) {
        const b = this.dynamicBrickList[i];
        if (!world.bActive[b]) continue;
        const rb = this.bodyByBrick.get(b);
        if (!rb || !rb.isDynamic()) continue;
        const t = rb.translation();
        const hy = world.bHalfY[b];
        const bMinY = t.y - hy;
        const bMaxY = t.y + hy;

        for (let w = 0; w < this.waterBrickList.length; w++) {
          const wb = this.waterBrickList[w];
          if (!world.bActive[wb]) continue;
          const whx = world.brickWorldHalfX(wb);
          const why = world.bHalfY[wb];
          const whz = world.brickWorldHalfZ(wb);
          const wTop = world.bPosY[wb] + why;
          const wBot = world.bPosY[wb] - why;
          if (
            Math.abs(t.x - world.bPosX[wb]) > whx + world.bHalfX[b] ||
            Math.abs(t.z - world.bPosZ[wb]) > whz + world.bHalfZ[b] ||
            bMinY >= wTop || bMaxY <= wBot
          ) continue;

          const submerged = Math.max(0, Math.min(1, (wTop - bMinY) / Math.max(0.1, hy * 2)));
          if (submerged > 0.01) {
            const mass = rb.mass();
            // Buoyancy > gravity when density < waterDensity (1.45), so wood/plastic floats!
            const waterDensity = 1.65;
            const bodyDensity = Math.max(0.2, world.bDensity[b] || 1.0);
            const buoyForce = mass * world.gravity * (waterDensity / bodyDensity) * submerged;
            const lv = rb.linvel();
            const av = rb.angvel();
            const drag = 2.6 * submerged * mass;
            rb.wakeUp();
            rb.applyImpulse(
              {
                x: -lv.x * drag * dt,
                y: (buoyForce - lv.y * drag * 1.4) * dt,
                z: -lv.z * drag * dt,
              },
              true
            );
            const angDamp = Math.max(0, 1 - 2.2 * submerged * dt);
            rb.setAngvel(
              { x: av.x * angDamp, y: av.y * angDamp, z: av.z * angDamp },
              true
            );
          }
        }
      }

      // Gentle player swimming buoyancy inside BF_WATER volumes
      for (let p = 0; p < MAX_PLAYERS; p++) {
        if (!world.pConnected[p] || !world.pAlive[p]) continue;
        const px = world.pPosX[p];
        const py = world.pPosY[p];
        const pz = world.pPosZ[p];
        for (let w = 0; w < this.waterBrickList.length; w++) {
          const wb = this.waterBrickList[w];
          if (!world.bActive[wb]) continue;
          const whx = world.brickWorldHalfX(wb);
          const why = world.bHalfY[wb];
          const whz = world.brickWorldHalfZ(wb);
          const wTop = world.bPosY[wb] + why;
          const wBot = world.bPosY[wb] - why;
          if (
            Math.abs(px - world.bPosX[wb]) <= whx &&
            Math.abs(pz - world.bPosZ[wb]) <= whz &&
            py < wTop - 0.5 && py + PLAYER_HEIGHT > wBot
          ) {
            world.pVelY[p] += world.gravity * 1.18 * dt;
            world.pVelY[p] *= Math.max(0.82, 1 - 3.0 * dt);
            world.pVelX[p] *= Math.max(0.88, 1 - 1.5 * dt);
            world.pVelZ[p] *= Math.max(0.88, 1 - 1.5 * dt);
            break;
          }
        }
      }
    }

    // 3. Controlled Player <-> Dynamic Body push interaction (avoids infinite-mass rocketing)
    for (let p = 0; p < MAX_PLAYERS; p++) {
      if (!world.pConnected[p] || !world.pAlive[p]) continue;
      const px = world.pPosX[p];
      const py = world.pPosY[p];
      const pz = world.pPosZ[p];
      const pvx = world.pVelX[p];
      const pvz = world.pVelZ[p];
      const pSpeed = Math.hypot(pvx, pvz);
      if (pSpeed < 0.8) continue;

      for (let i = 0; i < this.dynamicBrickList.length; i++) {
        const b = this.dynamicBrickList[i];
        if (!world.bActive[b]) continue;
        const rb = this.bodyByBrick.get(b);
        if (!rb || !rb.isDynamic()) continue;
        const t = rb.translation();
        const hx = world.bHalfX[b] + PLAYER_HALF_W + 0.25;
        const hy = world.bHalfY[b];
        const hz = world.bHalfZ[b] + PLAYER_HALF_W + 0.25;
        if (
          Math.abs(px - t.x) < hx &&
          Math.abs(pz - t.z) < hz &&
          py < t.y + hy - 0.25 &&
          py + PLAYER_HEIGHT > t.y - hy + 0.25
        ) {
          const pushScale = Math.min(rb.mass(), 12) * 0.45 * dt;
          rb.wakeUp();
          rb.applyImpulse({ x: pvx * pushScale, y: 0, z: pvz * pushScale }, true);
        }
      }
    }

    // 3b. VehicleSeat driving: convert seated player WASD into chassis thrust, steering torque & hinge wheel motors
    for (let p = 0; p < MAX_PLAYERS; p++) {
      if (!world.pConnected[p] || !world.pAlive[p]) continue;
      const seatB = world.pSeatedBrick[p];
      if (seatB < 0) continue;
      const rb = this.bodyByBrick.get(seatB);
      if (!rb || !rb.isDynamic()) continue;

      const throttle = -world.inMoveZ[p]; // W = forward (+1), S = reverse (-1)
      const steer = -world.inMoveX[p];    // A = left (+1), D = right (-1)
      if (Math.abs(throttle) > 0.05 || Math.abs(steer) > 0.05) {
        rb.wakeUp();
        const q = rb.rotation();
        // Forward axis (0, 0, -1) rotated by chassis quaternion
        const fx = -2 * (q.x * q.z + q.w * q.y);
        const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
        const mass = Math.max(1, rb.mass());
        const driveImp = throttle * mass * 26.0 * dt;
        rb.applyImpulse({ x: fx * driveImp, y: 0, z: fz * driveImp }, true);
        rb.applyTorqueImpulse({ x: 0, y: steer * mass * 9.0 * dt, z: 0 }, true);
      }

      // Drive any hinge wheel motors attached to this VehicleSeat chassis
      for (let j = 0; j < this.jointEntries.length; j++) {
        const je = this.jointEntries[j];
        if (je.record.type === 'hinge' && (je.record.brickA === seatB || je.record.brickB === seatB)) {
          (je.handle as RAPIER.RevoluteImpulseJoint).configureMotorVelocity(throttle * 18.0, 24.0);
        }
      }
    }

    // 4. Step Rapier3D with 2 fixed substeps per 30 Hz tick (= 60 Hz internal solver for rock-solid stacking!)
    const subSteps = 2;
    this.rWorld.timestep = dt / subSteps;
    for (let s = 0; s < subSteps; s++) {
      this.rWorld.step();
    }

    // 4b. Sync active R6 Ragdolls -> debris visual pool
    for (let r = this.ragdolls.length - 1; r >= 0; r--) {
      const rd = this.ragdolls[r];
      rd.life -= dt;
      if (rd.life <= 0) {
        for (const rb of rd.bodies) this.rWorld.removeRigidBody(rb);
        for (let k = 0; k < rd.debrisSlots.length; k++) {
          const dIdx = rd.debrisSlots[k];
          world.dRagdollMask[dIdx] = 0;
          world.dActive[dIdx] = 0;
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

      // Void cleanup for fallen dynamic bricks
      if (t.y < world.killPlaneY - 30) {
        if (world.bFlags[b] & BF_TEAM_SPAWN) {
          world.markTeamSpawnDestroyed(b, cb);
        }
        world.setBrickActive(b, 0);
        rb.setEnabled(false);
        world.bAwake[b] = 0;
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
            if (rb) rb.setEnabled(false);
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
