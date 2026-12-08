// Zero-allocation AI Bot controller for Hub + all 5 playable minigames + standalone roadblocks-place-v1 maps.
// Gives solo players lively 8-avatar arenas and realistic stress-test activity.

import {
  WorldState,
  MAX_PLAYERS,
  MODE_HUB,
  MODE_OBBY,
  MODE_SFOTH,
  MODE_DOOMSPIRE,
  MODE_DISASTER,
  MODE_SPLEEF,
  BTN_JUMP,
  BTN_USE,
  BTN_LUNGE,
  BTN_SHIFTLOCK,
  DISASTER_ACID,
  DISASTER_TORNADO,
  DISASTER_TSUNAMI,
  DISASTER_BLIZZARD,
  DISASTER_LIGHTNING,
  DISASTER_PHASE_ACTIVE,
  BF_SOLID,
  BF_KILL,
  BF_SPLEEF,
  BF_VANISHING,
  BF_FINISH,
} from './physics';
import { DISASTER_MAPS } from './maps';
import { BOT_CHAT_LINES } from './colors';

const DOOMSPIRE_TOWERS: readonly (readonly [number, number])[] = [
  [0, -28],
  [0, 28],
  [-28, 0],
  [28, 0],
];

const COS45 = 0.70710678;
const SIN45 = 0.70710678;

export class BotController {
  private readonly goalX = new Float32Array(MAX_PLAYERS);
  private readonly goalZ = new Float32Array(MAX_PLAYERS);
  private readonly goalBrick = new Int32Array(MAX_PLAYERS).fill(-1);
  private readonly retargetTimer = new Float32Array(MAX_PLAYERS);
  private readonly chatCooldown = new Float32Array(MAX_PLAYERS);
  private readonly lastPosX = new Float32Array(MAX_PLAYERS);
  private readonly lastPosZ = new Float32Array(MAX_PLAYERS);
  private readonly hasLastPos = new Uint8Array(MAX_PLAYERS);
  private readonly stuckTimer = new Float32Array(MAX_PLAYERS);
  private readonly unstuckTimer = new Float32Array(MAX_PLAYERS);
  private readonly unstuckDirX = new Float32Array(MAX_PLAYERS);
  private readonly unstuckDirZ = new Float32Array(MAX_PLAYERS);
  private readonly steerOut = new Float32Array(3);
  private readonly steerCacheX = new Float32Array(MAX_PLAYERS);
  private readonly steerCacheZ = new Float32Array(MAX_PLAYERS);
  private readonly steerCacheBtns = new Uint8Array(MAX_PLAYERS);
  private readonly steerCacheInX = new Float32Array(MAX_PLAYERS);
  private readonly steerCacheInZ = new Float32Array(MAX_PLAYERS);
  private readonly steerCacheTick = new Int32Array(MAX_PLAYERS).fill(-100);

  constructor() {
    for (let i = 0; i < MAX_PLAYERS; i++) {
      this.chatCooldown[i] = 6 + i * 3.5;
    }
  }

  public reset(): void {
    this.goalX.fill(0);
    this.goalZ.fill(0);
    this.goalBrick.fill(-1);
    this.retargetTimer.fill(0);
    this.lastPosX.fill(0);
    this.lastPosZ.fill(0);
    this.hasLastPos.fill(0);
    this.stuckTimer.fill(0);
    this.unstuckTimer.fill(0);
    this.unstuckDirX.fill(0);
    this.unstuckDirZ.fill(0);
    this.steerOut.fill(0);
    this.steerCacheX.fill(0);
    this.steerCacheZ.fill(0);
    this.steerCacheBtns.fill(0);
    this.steerCacheInX.fill(0);
    this.steerCacheInZ.fill(0);
    this.steerCacheTick.fill(-100);
    this.patrolOut[0] = 0;
    this.patrolOut[1] = 0;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      this.chatCooldown[i] = 6 + i * 3.5;
    }
  }

  public update(
    world: WorldState,
    dt: number,
    onBotChat?: (slot: number, text: string) => void
  ): void {
    // Quick check if any bot is active
    let hasActiveBot = false;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (world.pConnected[i] && world.pIsBot[i]) {
        if (world.pAlive[i]) {
          hasActiveBot = true;
        } else {
          this.hasLastPos[i] = 0;
          this.stuckTimer[i] = 0;
          this.unstuckTimer[i] = 0;
          this.goalBrick[i] = -1;
          this.steerCacheTick[i] = -100;
        }
      }
    }
    if (!hasActiveBot) return;

    // Query compact spleef/finish lists once per tick (zero allocation, no O(brickCount) scan)
    let standaloneHasSpleef = false;
    let standaloneFinishIdx = -1;
    if (world.mode === MODE_HUB && world.standalonePlace) {
      const spleefList = world.spleefBricks;
      for (let k = 0; k < spleefList.length; k++) {
        const b = spleefList[k];
        if (world.bActive[b] && (world.bFlags[b] & BF_SPLEEF)) {
          standaloneHasSpleef = true;
          break;
        }
      }
      const finishList = world.finishBricks;
      for (let k = 0; k < finishList.length; k++) {
        const b = finishList[k];
        if (world.bActive[b] && (world.bFlags[b] & BF_FINISH)) {
          standaloneFinishIdx = b;
          break;
        }
      }
    }

    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (!world.pConnected[i] || !world.pIsBot[i] || !world.pAlive[i]) continue;

      this.retargetTimer[i] -= dt;
      this.chatCooldown[i] -= dt;
      if (this.chatCooldown[i] <= 0 && onBotChat) {
        this.chatCooldown[i] = 14 + world.rand() * 20;
        if (world.rand() < 0.35) {
          const line = BOT_CHAT_LINES[Math.floor(world.rand() * BOT_CHAT_LINES.length)];
          onBotChat(i, line);
        }
      }

      const px = world.pPosX[i];
      const py = world.pPosY[i];
      const pz = world.pPosZ[i];
      let mx = 0;
      let mz = 0;
      let btns = 0;
      let allowJumpGap = false;
      let useFeelerSteering = false;

      if (world.mode === MODE_HUB && world.standalonePlace) {
        useFeelerSteering = true;
        if (standaloneHasSpleef) {
          allowJumpGap = true;
          // Spleef standalonePlace: stay on active BF_SPLEEF tiles & shoot rivals
          if (world.customTools && world.customTools.length > 0 && world.pToolSlot[i] <= 0) {
            world.pToolSlot[i] = 1;
          }
          const tileIdx = this.findNearestSpleefTile(world, px, py, pz);
          if (tileIdx >= 0) {
            const dx = world.bPosX[tileIdx] - px;
            const dz = world.bPosZ[tileIdx] - pz;
            const d = Math.hypot(dx, dz) || 1;
            if (d > 1.2) {
              mx = dx / d;
              mz = dz / d;
            }
          }
          if (world.pGrounded[i] && world.rand() < dt * 2.2) btns |= BTN_JUMP;
          const rival = this.findNearestEnemy(world, i, false);
          if (rival >= 0 && world.customTools && world.customTools.length > 0) {
            const rx = world.pPosX[rival] - px;
            const rz = world.pPosZ[rival] - pz;
            world.inYaw[i] = Math.atan2(rx, rz);
            world.inPitch[i] = -0.22;
            btns |= BTN_SHIFTLOCK;
            if (world.pCooldown[i] <= 0 && world.rand() < dt * 3.0) {
              btns |= BTN_USE;
            }
          }
        } else if (world.cpCount > 0 || standaloneFinishIdx >= 0) {
          allowJumpGap = true;
          // Obby standalonePlace: walk toward next checkpoint or finish pad
          let tx = 0;
          let tz = 0;
          let hasTarget = false;
          const nextCp = world.pCheckpoint[i] + 1;
          if (nextCp >= 0 && nextCp < world.cpCount) {
            tx = world.cpX[nextCp];
            tz = world.cpZ[nextCp];
            hasTarget = true;
          } else if (standaloneFinishIdx >= 0) {
            tx = world.bPosX[standaloneFinishIdx];
            tz = world.bPosZ[standaloneFinishIdx];
            hasTarget = true;
          }
          if (hasTarget) {
            const dx = tx - px;
            const dz = tz - pz;
            const d = Math.hypot(dx, dz) || 1;
            mx = (dx / d) * 0.9;
            mz = (dz / d) * 0.9;
            if (world.pGrounded[i] && (!this.isSafeGroundAt(world, px + mx * 2.4, py, pz + mz * 2.4) || world.rand() < dt * 1.8)) {
              btns |= BTN_JUMP;
            }
          }
        } else if (world.disasterModeEnabled) {
          // Disaster standalonePlace: stay safe in Lobby Tower when inactive/eliminated, else dodge hazards on solid ground
          if (world.pEliminated[i] === 1 || world.disasterPhase !== DISASTER_PHASE_ACTIVE || world.isInDisasterLobby(px, py, pz)) {
            const useLobbySpawns = world.lobbySpawnCount > 0;
            const anchorCount = useLobbySpawns ? world.lobbySpawnCount : world.spawnCount;
            if (anchorCount > 0) {
              let cx = 0;
              let cz = 0;
              const ax = useLobbySpawns ? world.lobbySpawnX : world.spawnX;
              const az = useLobbySpawns ? world.lobbySpawnZ : world.spawnZ;
              for (let k = 0; k < anchorCount; k++) {
                cx += ax[k];
                cz += az[k];
              }
              cx /= anchorCount;
              cz /= anchorCount;
              const halfSpanX = useLobbySpawns ? 7 : 8;
              const halfSpanZ = useLobbySpawns ? 5 : 8;
              if (this.retargetTimer[i] <= 0) {
                this.retargetTimer[i] = 2.0 + world.rand() * 2.5;
                this.goalX[i] = cx + (world.rand() - 0.5) * halfSpanX * 2;
                this.goalZ[i] = cz + (world.rand() - 0.5) * halfSpanZ * 2;
              }
              const dx = this.goalX[i] - px;
              const dz = this.goalZ[i] - pz;
              const d = Math.hypot(dx, dz) || 1;
              if (d > 1.8) { mx = (dx / d) * 0.6; mz = (dz / d) * 0.6; }
              const boundX = halfSpanX + 2.5;
              const boundZ = halfSpanZ + 1.5;
              if (px < cx - boundX) mx = 0.8;
              if (px > cx + boundX) mx = -0.8;
              if (pz < cz - boundZ) mz = 0.8;
              if (pz > cz + boundZ) mz = -0.8;
            } else {
              const res = this.patrolSolidBrick(world, i, px, py, pz);
              mx = res[0];
              mz = res[1];
            }
          } else if (world.isActiveDisaster(DISASTER_LIGHTNING) && world.lightningWarnTimer > 0) {
            const dx = px - world.lightningX;
            const dz = pz - world.lightningZ;
            const d = Math.hypot(dx, dz) || 1;
            if (d < 14) { mx = dx / d; mz = dz / d; }
          } else if (world.isActiveDisaster(DISASTER_TORNADO)) {
            const dx = px - world.tornadoX;
            const dz = pz - world.tornadoZ;
            const d = Math.hypot(dx, dz) || 1;
            mx = dx / d;
            mz = dz / d;
          } else {
            const res = this.patrolSolidBrick(world, i, px, py, pz);
            mx = res[0];
            mz = res[1];
          }
        } else if (!world.pvpDisabled && world.customTools && world.customTools.length > 0) {
          // Combat standalonePlace (SFOTH, Doomspire, Crossroads armed)
          if (world.pToolSlot[i] <= 0) world.pToolSlot[i] = 1;
          const target = this.findNearestEnemy(world, i, world.teamDamageDisabled);
          if (target >= 0) {
            const dx = world.pPosX[target] - px;
            const dz = world.pPosZ[target] - pz;
            const d = Math.hypot(dx, dz) || 1;
            const toolId = world.getEquippedToolId(i);
            const ranged = world.isRangedTool(toolId);
            world.inYaw[i] = Math.atan2(dx, dz);
            world.inPitch[i] = ranged && d > 24 ? 0.12 : -0.02;
            btns |= BTN_SHIFTLOCK;
            if (ranged) {
              if (d > 16) {
                mx = (dx / d) * 0.7;
                mz = (dz / d) * 0.7;
              } else {
                mx = -(dz / d) * 0.55;
                mz = (dx / d) * 0.55;
              }
              if (world.pCooldown[i] <= 0 && world.rand() < dt * 2.4) btns |= BTN_USE;
            } else {
              const strafe = (i & 1 ? 1 : -1) * 0.3;
              mx = (dx / d) - (dz / d) * strafe;
              mz = (dz / d) + (dx / d) * strafe;
              if (d < 6.2) {
                btns |= world.rand() < 0.35 ? BTN_LUNGE : BTN_USE;
              }
              if (d > 7 && world.pGrounded[i] && world.rand() < dt * 1.3) {
                btns |= BTN_JUMP;
              }
            }
          } else {
            const res = this.patrolSolidBrick(world, i, px, py, pz);
            mx = res[0];
            mz = res[1];
          }
        } else {
          // Safe patrol over solid bricks
          const res = this.patrolSolidBrick(world, i, px, py, pz);
          mx = res[0];
          mz = res[1];
          if (world.rand() < dt * 0.5) btns |= BTN_JUMP;
        }
      } else if (world.mode === MODE_HUB) {
        useFeelerSteering = true;
        if (this.retargetTimer[i] <= 0) {
          this.retargetTimer[i] = 2.0 + world.rand() * 3.0;
          const ang = world.rand() * Math.PI * 2;
          const rad = 8 + world.rand() * 24;
          this.goalX[i] = Math.cos(ang) * rad;
          this.goalZ[i] = Math.sin(ang) * rad;
        }
        const dx = this.goalX[i] - px;
        const dz = this.goalZ[i] - pz;
        const d = Math.hypot(dx, dz);
        if (d > 2.2) {
          mx = dx / d;
          mz = dz / d;
        }
        if (world.rand() < dt * 0.65) btns |= BTN_JUMP;
      } else if (world.mode === MODE_OBBY) {
        useFeelerSteering = true;
        allowJumpGap = true;
        // Advance forward along -Z toward finish trophy pad
        let targetX = 0;
        let targetZ = -180;
        const finishList = world.finishBricks;
        if (finishList.length > 0) {
          for (let k = 0; k < finishList.length; k++) {
            const b = finishList[k];
            if (world.bActive[b] && (world.bFlags[b] & BF_FINISH)) {
              targetX = world.bPosX[b];
              targetZ = world.bPosZ[b];
              break;
            }
          }
        }
        const dx = targetX - px + Math.sin(world.simTime * 1.3 + i) * 3.2;
        const dz = targetZ - pz;
        const d = Math.hypot(dx, dz) || 1;
        mx = (dx / d) * 0.85;
        mz = (dz / d) * 0.95;
        if (world.pGrounded[i] && (world.rand() < dt * 2.2 || (Math.abs(pz) % 8.5) > 5.0)) {
          btns |= BTN_JUMP;
        }
      } else if (world.mode === MODE_SFOTH) {
        useFeelerSteering = true;
        // Seek nearest rival & engage in sword slashes/lunges
        world.pToolSlot[i] = 1;
        const target = this.findNearestEnemy(world, i, false);
        if (target >= 0) {
          const dx = world.pPosX[target] - px;
          const dz = world.pPosZ[target] - pz;
          const d = Math.hypot(dx, dz) || 1;
          // Orbit slightly while closing in
          const strafe = (i & 1 ? 1 : -1) * 0.35;
          mx = (dx / d) - (dz / d) * strafe;
          mz = (dz / d) + (dx / d) * strafe;
          world.inYaw[i] = Math.atan2(dx, dz);
          btns |= BTN_SHIFTLOCK;
          if (d < 6.2) {
            btns |= world.rand() < 0.35 ? BTN_LUNGE : BTN_USE;
          }
          if (d > 7 && world.pGrounded[i] && world.rand() < dt * 1.4) {
            btns |= BTN_JUMP;
          }
        }
        // Stay inside arena radius
        const r = Math.hypot(px, pz);
        if (r > 24) {
          mx = -px / r;
          mz = -pz / r;
        }
      } else if (world.mode === MODE_DOOMSPIRE) {
        useFeelerSteering = true;
        // Alternate Rocket Launcher (1) and Timebomb (3) at opposing towers
        const target = this.findNearestEnemy(world, i, true);
        if (this.retargetTimer[i] <= 0) {
          this.retargetTimer[i] = 2.5 + world.rand() * 2.5;
          world.pToolSlot[i] = world.rand() < 0.72 ? 1 : world.rand() < 0.5 ? 2 : 3;
          // Aim toward an opposing alive tower
          let pick = (world.pTeam[i] + 1 + (i % 3)) % 4;
          for (let t = 0; t < 4; t++) {
            if (t !== world.pTeam[i] && world.teamSpawnAlive[t]) {
              pick = t;
              break;
            }
          }
          this.goalX[i] = DOOMSPIRE_TOWERS[pick][0];
          this.goalZ[i] = DOOMSPIRE_TOWERS[pick][1];
        }
        const targetDist = target >= 0 ? Math.hypot(world.pPosX[target] - px, world.pPosZ[target] - pz) : 1e9;
        const tx = target >= 0 && targetDist < 28 ? world.pPosX[target] : this.goalX[i];
        const tz = target >= 0 && targetDist < 28 ? world.pPosZ[target] : this.goalZ[i];
        const dx = tx - px;
        const dz = tz - pz;
        const d = Math.hypot(dx, dz) || 1;
        world.inYaw[i] = Math.atan2(dx, dz);
        world.inPitch[i] = d > 25 ? 0.14 : -0.04;
        btns |= BTN_SHIFTLOCK;
        if (d > 14) {
          mx = (dx / d) * 0.7;
          mz = (dz / d) * 0.7;
        } else {
          mx = -(dz / d) * 0.6;
          mz = (dx / d) * 0.6;
        }
        if (world.pCooldown[i] <= 0 && world.rand() < dt * 2.2) {
          btns |= BTN_USE;
        }
        if (world.pGrounded[i] && world.rand() < dt * 0.8) btns |= BTN_JUMP;
      } else if (world.mode === MODE_DISASTER) {
        // If in Lobby (intermission, recap, or eliminated spectator), wander safely on the Lobby deck
        if (world.roundPhase !== 'active' || world.pEliminated[i] === 1 || world.isInDisasterLobby(px, py, pz)) {
          if (this.retargetTimer[i] <= 0) {
            this.retargetTimer[i] = 2.0 + world.rand() * 2.5;
            this.goalX[i] = (world.rand() - 0.5) * 16;
            this.goalZ[i] = 57 + world.rand() * 10;
          }
          const dx = this.goalX[i] - px;
          const dz = this.goalZ[i] - pz;
          const d = Math.hypot(dx, dz) || 1;
          if (d > 1.8) { mx = (dx / d) * 0.6; mz = (dz / d) * 0.6; }
          if (px < -9.5) mx = 0.8;
          if (px > 9.5) mx = -0.8;
          if (pz < 55.5) mz = 0.8;
          if (pz > 68.5) mz = -0.8;
        } else {
          const mapMeta = DISASTER_MAPS[world.disasterMapId] || DISASTER_MAPS[0];
          const active = world.disasterPhase === DISASTER_PHASE_ACTIVE;
          if (active && (world.isActiveDisaster(DISASTER_ACID) || world.isActiveDisaster(DISASTER_TSUNAMI))) {
            // Path to nearest truss until high enough (py >= 12.5), then move onto highGround
            const pts = py < 12.5 && mapMeta.trusses.length > 0 ? mapMeta.trusses : mapMeta.highGround;
            const pt = pts[i % pts.length];
            const dx = pt[0] - px;
            const dz = pt[1] - pz;
            const d = Math.hypot(dx, dz) || 1;
            if (d > 1.2) {
              mx = dx / d;
              mz = dz / d;
              if (world.pGrounded[i] && world.rand() < dt * 2.2) btns |= BTN_JUMP;
            } else if (py < 12.5) {
              btns |= BTN_JUMP;
            }
          } else if (active && world.isActiveDisaster(DISASTER_BLIZZARD)) {
            const pts = mapMeta.shelters;
            const pt = pts[i % pts.length];
            const dx = pt[0] - px;
            const dz = pt[1] - pz;
            const d = Math.hypot(dx, dz) || 1;
            if (d > 3.0) {
              mx = dx / d;
              mz = dz / d;
            }
          } else if (active && world.isActiveDisaster(DISASTER_LIGHTNING) && world.lightningWarnTimer > 0) {
            const dx = px - world.lightningX;
            const dz = pz - world.lightningZ;
            const d = Math.hypot(dx, dz) || 1;
            if (d < 12) { mx = dx / d; mz = dz / d; }
          } else if (active && world.isActiveDisaster(DISASTER_TORNADO)) {
            const dx = px - world.tornadoX;
            const dz = pz - world.tornadoZ;
            const d = Math.hypot(dx, dz) || 1;
            mx = dx / d;
            mz = dz / d;
          } else {
            if (this.retargetTimer[i] <= 0) {
              this.retargetTimer[i] = 1.6 + world.rand() * 2.2;
              this.goalX[i] = (world.rand() - 0.5) * 34;
              this.goalZ[i] = (world.rand() - 0.5) * 34;
            }
            const dx = this.goalX[i] - px;
            const dz = this.goalZ[i] - pz;
            const d = Math.hypot(dx, dz) || 1;
            if (d > 2.0) { mx = dx / d; mz = dz / d; }
          }
          if (Math.abs(px) > 26) mx = -Math.sign(px);
          if (Math.abs(pz) > 26) mz = -Math.sign(pz);
        }
      } else if (world.mode === MODE_SPLEEF) {
        useFeelerSteering = true;
        allowJumpGap = true;
        // Keep moving across intact spleefBricks tiles & shoot snowballs at rivals
        world.pToolSlot[i] = 1;
        const tileIdx = this.pickIntactSpleefTile(world, i, px, py, pz);
        if (tileIdx >= 0) {
          const dx = world.bPosX[tileIdx] - px;
          const dz = world.bPosZ[tileIdx] - pz;
          const d = Math.hypot(dx, dz) || 1;
          if (d > 1.2) {
            mx = dx / d;
            mz = dz / d;
          }
        }
        if (world.pGrounded[i] && world.rand() < dt * 2.4) btns |= BTN_JUMP;
        const rival = this.findNearestEnemy(world, i, false);
        if (rival >= 0) {
          const rx = world.pPosX[rival] - px;
          const rz = world.pPosZ[rival] - pz;
          world.inYaw[i] = Math.atan2(rx, rz);
          world.inPitch[i] = -0.22;
          btns |= BTN_SHIFTLOCK;
          if (world.pCooldown[i] <= 0 && world.rand() < dt * 3.0) {
            btns |= BTN_USE;
          }
        }
      }

      // Active unstuck recovery overrides desired movement before safety feelers validate it
      if (this.unstuckTimer[i] > 0) {
        this.unstuckTimer[i] -= dt;
        mx = this.unstuckDirX[i];
        mz = this.unstuckDirZ[i];
        if (world.pGrounded[i] && this.unstuckTimer[i] > 0.35) {
          btns |= BTN_JUMP;
        }
      }

      // Preserve intended move vector before feeler steering so feeler halts still trigger stuck recovery
      const wantMoveX = mx;
      const wantMoveZ = mz;
      const wantedMove = wantMoveX !== 0 || wantMoveZ !== 0;

      // 3-ray obstacle & hazard/cliff feeler steering (zero allocations)
      if (useFeelerSteering && wantedMove) {
        this.applyObstacleAndHazardSteering(world, i, px, py, pz, mx, mz, btns, allowJumpGap);
        mx = this.steerOut[0];
        mz = this.steerOut[1];
        btns = this.steerOut[2] | 0;
      }

      // Stuck detection (>0.6s with negligible horizontal progress while trying to move)
      if (this.hasLastPos[i]) {
        const moved = Math.hypot(px - this.lastPosX[i], pz - this.lastPosZ[i]);
        if (wantedMove && this.unstuckTimer[i] <= 0 && moved < 1.5 * dt) {
          this.stuckTimer[i] += dt;
          if (this.stuckTimer[i] > 0.6) {
            this.stuckTimer[i] = 0;
            this.unstuckTimer[i] = 0.55;
            this.retargetTimer[i] = 0;
            this.steerCacheTick[i] = -999;
            this.goalBrick[i] = -1;
            this.chooseUnstuckDirection(world, i, px, py, pz, wantMoveX, wantMoveZ);
          }
        } else if (!wantedMove || moved >= 1.5 * dt) {
          this.stuckTimer[i] = 0;
        }
      }
      this.lastPosX[i] = px;
      this.lastPosZ[i] = pz;
      this.hasLastPos[i] = 1;

      // Suppress unused py lint while keeping ready for height-aware jumps
      if (py < -10 && world.pGrounded[i]) btns |= BTN_JUMP;

      world.inMoveX[i] = mx;
      world.inMoveZ[i] = mz;
      world.inButtons[i] = btns;
    }
  }

  /**
   * Single-query ground & BF_KILL probe (zero duplicate spatial queries).
   * Returns bitmask: bit 0 (1) = safe solid floor without kill hazard; bit 1 (2) = BF_KILL hazard present.
   */
  private probeGroundAt(world: WorldState, x: number, y: number, z: number): number {
    const count = world.querySpatialAABB(x - 0.8, y - 6.0, z - 0.8, x + 0.8, y + 2.5, z + 0.8);
    let hasSafeFloor = false;
    let hasKill = false;
    let highestFloorTop = -1e9;
    let highestKillTop = -1e9;
    for (let c = 0; c < count; c++) {
      const b = world.queryOut[c];
      if (!world.bActive[b]) continue;
      const fl = world.bFlags[b];
      const hx = world.brickWorldHalfX(b);
      const hz = world.brickWorldHalfZ(b);
      const dxB = Math.abs(x - world.bPosX[b]);
      const dzB = Math.abs(z - world.bPosZ[b]);
      const top = world.bPosY[b] + world.bHalfY[b];
      const bot = world.bPosY[b] - world.bHalfY[b];
      if (fl & BF_KILL) {
        // Conservative PLAYER_HALF_W margin so bot AABB never grazes BF_KILL
        if (dxB <= hx + 0.75 && dzB <= hz + 0.75 && top >= y - 6.0 && bot <= y + 2.5) {
          hasKill = true;
          if (top > highestKillTop) highestKillTop = top;
        }
        continue;
      }
      if (dxB > hx + 0.15 || dzB > hz + 0.15) continue;
      if (!(fl & BF_SOLID)) continue;
      if ((fl & (BF_SPLEEF | BF_VANISHING)) && world.bTimer[b] > 0) continue;
      if (top <= y + 2.0 && top >= y - 6.0) {
        hasSafeFloor = true;
        if (top > highestFloorTop) highestFloorTop = top;
      }
    }
    const safe = hasSafeFloor && highestKillTop < highestFloorTop - 0.5;
    return (safe ? 1 : 0) | (hasKill ? 2 : 0);
  }

  /**
   * Checks that (x, y, z) has a solid, non-kill, non-crumbling landing surface below it,
   * and that no BF_KILL hazard sits at or above the landing floor.
   */
  private isSafeGroundAt(world: WorldState, x: number, y: number, z: number): boolean {
    return (this.probeGroundAt(world, x, y, z) & 1) !== 0;
  }

  /**
   * Lightweight 3-ray forward/left/right obstacle & hazard feeler using zero-alloc raycastBrickHit + probeGroundAt.
   * Staggers probes every 2 ticks per bot when moving steadily along a clear path.
   * Writes result into this.steerOut = [mx, mz, btns].
   */
  private applyObstacleAndHazardSteering(
    world: WorldState,
    slot: number,
    px: number,
    py: number,
    pz: number,
    mx: number,
    mz: number,
    btns: number,
    allowJumpGap: boolean
  ): void {
    const mag = Math.hypot(mx, mz);
    if (mag < 0.05) {
      this.steerOut[0] = mx;
      this.steerOut[1] = mz;
      this.steerOut[2] = btns;
      return;
    }

    // Reuse cached steering decision on alternating ticks if direction is steady and bot was not halted
    const tickAge = world.tick - this.steerCacheTick[slot];
    if (
      tickAge === 1 &&
      ((world.tick + slot) & 1) !== 0 &&
      (this.steerCacheX[slot] !== 0 || this.steerCacheZ[slot] !== 0) &&
      Math.abs(mx - this.steerCacheInX[slot]) + Math.abs(mz - this.steerCacheInZ[slot]) < 0.25 &&
      (btns & BTN_JUMP) === (this.steerCacheBtns[slot] & BTN_JUMP)
    ) {
      this.steerOut[0] = this.steerCacheX[slot];
      this.steerOut[1] = this.steerCacheZ[slot];
      this.steerOut[2] = (btns & ~BTN_JUMP) | (this.steerCacheBtns[slot] & BTN_JUMP);
      return;
    }

    this.steerCacheTick[slot] = world.tick;
    this.steerCacheInX[slot] = mx;
    this.steerCacheInZ[slot] = mz;

    const fx = mx / mag;
    const fz = mz / mag;
    const grounded = world.pGrounded[slot] === 1;
    const feelerDist = 2.5;
    const probeDist = 2.2;

    const fwdWall = world.raycastBrickHit(px, py + 1.4, pz, fx, 0, fz, feelerDist, false);
    const fwdProbe = this.probeGroundAt(world, px + fx * probeDist, py, pz + fz * probeDist);
    const fwdKill = (fwdProbe & 2) !== 0;
    const fwdSafe = grounded ? (fwdProbe & 1) !== 0 : !fwdKill;

    if (fwdWall < 0 && fwdSafe) {
      // Prevent random combat/patrol hops from launching the bot onto a hazard or off a cliff
      let outBtns = btns;
      if (grounded && (outBtns & BTN_JUMP) && !allowJumpGap) {
        if (!this.isSafeGroundAt(world, px + fx * 4.5, py, pz + fz * 4.5)) {
          outBtns &= ~BTN_JUMP;
        }
      }
      this.steerOut[0] = mx;
      this.steerOut[1] = mz;
      this.steerOut[2] = outBtns;
      this.steerCacheX[slot] = mx;
      this.steerCacheZ[slot] = mz;
      this.steerCacheBtns[slot] = outBtns;
      return;
    }

    // Climbable low wall (not a kill brick) with safe ground behind it -> jump over it
    if (fwdWall >= 0 && grounded && !(world.bFlags[fwdWall] & BF_KILL) && !fwdKill) {
      const highClear = world.raycastBrickHit(px, py + 4.2, pz, fx, 0, fz, feelerDist, false) < 0;
      if (highClear && this.isSafeGroundAt(world, px + fx * 3.0, py + 2.0, pz + fz * 3.0)) {
        const outBtns = btns | BTN_JUMP;
        this.steerOut[0] = mx;
        this.steerOut[1] = mz;
        this.steerOut[2] = outBtns;
        this.steerCacheX[slot] = mx;
        this.steerCacheZ[slot] = mz;
        this.steerCacheBtns[slot] = outBtns;
        return;
      }
    }

    // Jumpable gap in Obby/Spleef: only jump forward if there is a safe landing platform ahead
    if (allowJumpGap && fwdWall < 0 && !fwdSafe && !fwdKill && grounded) {
      if (
        this.isSafeGroundAt(world, px + fx * 5.0, py, pz + fz * 5.0) ||
        this.isSafeGroundAt(world, px + fx * 7.2, py, pz + fz * 7.2)
      ) {
        const outBtns = btns | BTN_JUMP;
        this.steerOut[0] = mx;
        this.steerOut[1] = mz;
        this.steerOut[2] = outBtns;
        this.steerCacheX[slot] = mx;
        this.steerCacheZ[slot] = mz;
        this.steerCacheBtns[slot] = outBtns;
        return;
      }
    }

    // 3-ray left/right feelers (45 deg then 90 deg), alternating preferred side per bot slot
    const preferRight = (slot & 1) !== 0;
    for (let pass = 0; pass < 4; pass++) {
      const right = preferRight ? (pass & 1) === 0 : (pass & 1) !== 0;
      const wide = pass >= 2;
      let cx: number;
      let cz: number;
      if (wide) {
        cx = right ? fz : -fz;
        cz = right ? -fx : fx;
      } else if (right) {
        cx = fx * COS45 + fz * SIN45;
        cz = -fx * SIN45 + fz * COS45;
      } else {
        cx = fx * COS45 - fz * SIN45;
        cz = fx * SIN45 + fz * COS45;
      }
      const hit = world.raycastBrickHit(px, py + 1.4, pz, cx, 0, cz, feelerDist, false);
      if (hit >= 0) continue;
      const pMask = this.probeGroundAt(world, px + cx * probeDist, py, pz + cz * probeDist);
      const safe = grounded ? (pMask & 1) !== 0 : (pMask & 2) === 0;
      if (safe) {
        let outBtns = btns;
        if (!allowJumpGap) outBtns &= ~BTN_JUMP;
        this.steerOut[0] = cx * mag;
        this.steerOut[1] = cz * mag;
        this.steerOut[2] = outBtns;
        this.steerCacheX[slot] = cx * mag;
        this.steerCacheZ[slot] = cz * mag;
        this.steerCacheBtns[slot] = outBtns;
        return;
      }
    }

    // No safe forward or lateral path -> halt safely at the ledge/hazard instead of walking into death
    const outBtns = btns & ~BTN_JUMP;
    this.steerOut[0] = 0;
    this.steerOut[1] = 0;
    this.steerOut[2] = outBtns;
    this.steerCacheX[slot] = 0;
    this.steerCacheZ[slot] = 0;
    this.steerCacheBtns[slot] = outBtns;
  }

  private chooseUnstuckDirection(
    world: WorldState,
    slot: number,
    px: number,
    py: number,
    pz: number,
    mx: number,
    mz: number
  ): void {
    const mag = Math.hypot(mx, mz) || 1;
    const fx = mx / mag;
    const fz = mz / mag;
    const sign = (slot & 1) ? 1 : -1;
    // Try perpendicular left/right, then reverse
    for (let k = 0; k < 3; k++) {
      let cx: number;
      let cz: number;
      if (k === 0) { cx = -fz * sign; cz = fx * sign; }
      else if (k === 1) { cx = fz * sign; cz = -fx * sign; }
      else { cx = -fx; cz = -fz; }
      if (
        world.raycastBrickHit(px, py + 1.4, pz, cx, 0, cz, 2.5, false) < 0 &&
        this.isSafeGroundAt(world, px + cx * 2.2, py, pz + cz * 2.2)
      ) {
        this.unstuckDirX[slot] = cx * 0.85;
        this.unstuckDirZ[slot] = cz * 0.85;
        return;
      }
    }
    this.unstuckDirX[slot] = -fz * sign * 0.85;
    this.unstuckDirZ[slot] = fx * sign * 0.85;
  }

  /** Picks an intact BF_SPLEEF tile from world.spleefBricks for MODE_SPLEEF bots (zero allocations). */
  private pickIntactSpleefTile(world: WorldState, slot: number, px: number, py: number, pz: number): number {
    const cur = this.goalBrick[slot];
    if (
      cur >= 0 &&
      cur < world.brickCount &&
      this.retargetTimer[slot] > 0 &&
      world.bActive[cur] &&
      (world.bFlags[cur] & BF_SPLEEF) &&
      world.bTimer[cur] <= 0
    ) {
      const dx = world.bPosX[cur] - px;
      const dz = world.bPosZ[cur] - pz;
      if (dx * dx + dz * dz > 2.25) return cur;
    }

    this.retargetTimer[slot] = 0.8 + world.rand() * 1.1;
    const spleefList = world.spleefBricks;
    const len = spleefList.length;
    if (len > 0) {
      // Sample intact tiles from world.spleefBricks to keep bots moving across intact areas
      let picked = -1;
      for (let tries = 0; tries < 16; tries++) {
        const b = spleefList[Math.floor(world.rand() * len)];
        if (!world.bActive[b] || !(world.bFlags[b] & BF_SPLEEF) || world.bTimer[b] > 0) continue;
        if (Math.abs(world.bPosY[b] - py) > 6.0) continue;
        const dx = world.bPosX[b] - px;
        const dz = world.bPosZ[b] - pz;
        const d2 = dx * dx + dz * dz;
        if (d2 > 4.0 && d2 < 576.0) {
          picked = b;
          break;
        }
      }
      if (picked < 0) {
        picked = this.findNearestSpleefTile(world, px, py, pz, true);
      }
      this.goalBrick[slot] = picked;
      if (picked >= 0) {
        this.goalX[slot] = world.bPosX[picked];
        this.goalZ[slot] = world.bPosZ[picked];
      }
      return picked;
    }

    const fallback = this.findNearestSpleefTile(world, px, py, pz, true);
    this.goalBrick[slot] = fallback;
    return fallback;
  }

  private findNearestSpleefTile(world: WorldState, px: number, py: number, pz: number, skipCurrent = false): number {
    let best = -1;
    let bestScore = 1e9;
    let fallbackBest = -1;
    let fallbackScore = 1e9;
    const spleefList = world.spleefBricks;
    if (spleefList.length > 0) {
      for (let k = 0; k < spleefList.length; k++) {
        const b = spleefList[k];
        if (!world.bActive[b] || !(world.bFlags[b] & BF_SPLEEF)) continue;
        if (world.bTimer[b] > 0) continue; // avoid crumbling tile
        const dx = world.bPosX[b] - px;
        const dy = (world.bPosY[b] - py) * 2.5;
        const dz = world.bPosZ[b] - pz;
        const d2 = dx * dx + dz * dz;
        const score = d2 + dy * dy;
        if (score < fallbackScore) {
          fallbackScore = score;
          fallbackBest = b;
        }
        if (skipCurrent && d2 <= 2.25) continue;
        if (score < bestScore) {
          bestScore = score;
          best = b;
        }
      }
      return best >= 0 ? best : fallbackBest;
    }
    return -1;
  }

  private readonly patrolOut: [number, number] = [0, 0];

  private patrolSolidBrick(world: WorldState, slot: number, px: number, py: number, pz: number): [number, number] {
    if (this.retargetTimer[slot] <= 0 && world.brickCount > 0) {
      this.retargetTimer[slot] = 2.0 + world.rand() * 2.5;
      let picked = false;
      for (let tries = 0; tries < 12; tries++) {
        const idx = Math.floor(world.rand() * world.brickCount);
        if (!world.bActive[idx]) continue;
        const fl = world.bFlags[idx];
        if (!(fl & BF_SOLID) || (fl & BF_KILL)) continue;
        if ((fl & (BF_SPLEEF | BF_VANISHING)) && world.bTimer[idx] > 0) continue;
        if (Math.abs(world.bPosY[idx] + world.bHalfY[idx] - py) > 6) continue;
        this.goalX[slot] = world.bPosX[idx];
        this.goalZ[slot] = world.bPosZ[idx];
        picked = true;
        break;
      }
      if (!picked && world.spawnCount > 0) {
        const sp = slot % world.spawnCount;
        this.goalX[slot] = world.spawnX[sp];
        this.goalZ[slot] = world.spawnZ[sp];
      }
    }
    const dx = this.goalX[slot] - px;
    const dz = this.goalZ[slot] - pz;
    const d = Math.hypot(dx, dz);
    if (d > 2.0) {
      const mx = (dx / d) * 0.7;
      const mz = (dz / d) * 0.7;
      if (this.isSafeGroundAt(world, px + mx * 2.5, py, pz + mz * 2.5)) {
        this.patrolOut[0] = mx;
        this.patrolOut[1] = mz;
        return this.patrolOut;
      }
      this.retargetTimer[slot] = 0;
    }
    this.patrolOut[0] = 0;
    this.patrolOut[1] = 0;
    return this.patrolOut;
  }

  private findNearestEnemy(world: WorldState, self: number, checkTeam: boolean): number {
    let best = -1;
    let bestD2 = 1e9;
    const sx = world.pPosX[self];
    const sz = world.pPosZ[self];
    for (let j = 0; j < MAX_PLAYERS; j++) {
      if (j === self || !world.pConnected[j] || !world.pAlive[j]) continue;
      if (checkTeam && world.pTeam[j] === world.pTeam[self]) continue;
      const dx = world.pPosX[j] - sx;
      const dz = world.pPosZ[j] - sz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = j;
      }
    }
    return best;
  }
}
