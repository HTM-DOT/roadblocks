// Zero-allocation AI Bot controller for Hub + all 5 playable minigames.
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
  BF_FINISH,
} from './physics';
import { DISASTER_MAPS } from './maps';
import { BOT_CHAT_LINES } from './colors';

export class BotController {
  private readonly goalX = new Float32Array(MAX_PLAYERS);
  private readonly goalZ = new Float32Array(MAX_PLAYERS);
  private readonly retargetTimer = new Float32Array(MAX_PLAYERS);
  private readonly chatCooldown = new Float32Array(MAX_PLAYERS);

  constructor() {
    for (let i = 0; i < MAX_PLAYERS; i++) {
      this.chatCooldown[i] = 6 + i * 3.5;
    }
  }

  public update(
    world: WorldState,
    dt: number,
    onBotChat?: (slot: number, text: string) => void
  ): void {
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

      if (world.mode === MODE_HUB) {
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
        // Advance forward along -Z toward finish trophy pad
        let targetX = 0;
        let targetZ = -180;
        for (let b = 0; b < world.brickCount; b++) {
          if (world.bActive[b] && (world.bFlags[b] & BF_FINISH)) {
            targetX = world.bPosX[b];
            targetZ = world.bPosZ[b];
            break;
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
        // Alternate Rocket Launcher (1) and Timebomb (3) at opposing towers
        const target = this.findNearestEnemy(world, i, true);
        if (this.retargetTimer[i] <= 0) {
          this.retargetTimer[i] = 2.5 + world.rand() * 2.5;
          world.pToolSlot[i] = world.rand() < 0.72 ? 1 : world.rand() < 0.5 ? 2 : 3;
          // Aim toward an opposing alive tower
          const towerCoords: Array<[number, number]> = [[0, -28], [0, 28], [-28, 0], [28, 0]];
          let pick = (world.pTeam[i] + 1 + (i % 3)) % 4;
          for (let t = 0; t < 4; t++) {
            if (t !== world.pTeam[i] && world.teamSpawnAlive[t]) {
              pick = t;
              break;
            }
          }
          this.goalX[i] = towerCoords[pick][0];
          this.goalZ[i] = towerCoords[pick][1];
        }
        const tx = target >= 0 && Math.hypot(world.pPosX[target] - px, world.pPosZ[target] - pz) < 28
          ? world.pPosX[target]
          : this.goalX[i];
        const tz = target >= 0 && Math.hypot(world.pPosX[target] - px, world.pPosZ[target] - pz) < 28
          ? world.pPosZ[target]
          : this.goalZ[i];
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
            const [gx, gz] = pts[i % pts.length];
            const dx = gx - px;
            const dz = gz - pz;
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
            const [gx, gz] = pts[i % pts.length];
            const dx = gx - px;
            const dz = gz - pz;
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
        // Keep moving across intact tiles & shoot snowballs at rivals
        world.pToolSlot[i] = 1;
        if (this.retargetTimer[i] <= 0) {
          this.retargetTimer[i] = 0.8 + world.rand() * 1.1;
          const a = world.rand() * Math.PI * 2;
          const r = 4 + world.rand() * 13;
          this.goalX[i] = Math.cos(a) * r;
          this.goalZ[i] = Math.sin(a) * r;
        }
        const dx = this.goalX[i] - px;
        const dz = this.goalZ[i] - pz;
        const d = Math.hypot(dx, dz) || 1;
        mx = dx / d;
        mz = dz / d;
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

      // Suppress unused py lint while keeping ready for height-aware jumps
      if (py < -10 && world.pGrounded[i]) btns |= BTN_JUMP;

      world.inMoveX[i] = mx;
      world.inMoveZ[i] = mz;
      world.inButtons[i] = btns;
    }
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
