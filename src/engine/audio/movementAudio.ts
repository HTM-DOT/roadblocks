// Derives footstep / landing / respawn sound events from replicated player state.
// Runs every frame: preallocated typed arrays only, no allocation inside detectMovementSounds.

export const MOVE_STEP = 0;
export const MOVE_LAND = 1;
export const MOVE_RESPAWN = 2;

const STEP_MIN_SPEED = 2;
// Above JUMP_VEL (25.5) so ordinary jumps land silently; only real drops thud.
export const LAND_MIN_FALL = 32;

export interface MovementAudioWorld {
  pConnected: Uint8Array;
  pAlive: Uint8Array;
  pGrounded: Uint8Array;
  pVelX: Float32Array;
  pVelY: Float32Array;
  pVelZ: Float32Array;
  pAnimPhase: Float32Array;
  pStandingBrick: Int32Array;
  bMat: Uint8Array;
  pClimbing?: Uint8Array;
  pHitFlash?: Float32Array;
}

export class MovementAudioState {
  readonly seen: Uint8Array;
  readonly prevGrounded: Uint8Array;
  readonly prevAlive: Uint8Array;
  readonly prevVelY: Float32Array;
  readonly stepIndex: Int32Array;
  constructor(maxPlayers: number) {
    this.seen = new Uint8Array(maxPlayers);
    this.prevGrounded = new Uint8Array(maxPlayers);
    this.prevAlive = new Uint8Array(maxPlayers);
    this.prevVelY = new Float32Array(maxPlayers);
    this.stepIndex = new Int32Array(maxPlayers);
  }
}

/**
 * Emits (kind, slot, value): step → floor material (0 = studded when airborne/unknown), land → fall speed, respawn → 0.
 * pGrounded is replicated for remote players (netcode flag bit 128), so it is trusted for everyone.
 */
export function detectMovementSounds(
  w: MovementAudioWorld,
  s: MovementAudioState,
  count: number,
  emit: (kind: number, slot: number, value: number) => void,
): void {
  for (let i = 0; i < count; i++) {
    if (!w.pConnected[i]) {
      s.seen[i] = 0;
      continue;
    }
    const alive = w.pAlive[i];
    const grounded = w.pGrounded[i];
    const stride = Math.floor(w.pAnimPhase[i] / Math.PI);

    if (s.seen[i]) {
      if (alive && !s.prevAlive[i]) {
        emit(MOVE_RESPAWN, i, 0);
      } else if (alive) {
        const tookFallDamage = !!(w.pHitFlash && w.pHitFlash[i] > 0.18);
        if (grounded && !s.prevGrounded[i] && -s.prevVelY[i] > LAND_MIN_FALL && !tookFallDamage) {
          emit(MOVE_LAND, i, -s.prevVelY[i]);
        }
        const speed = Math.hypot(w.pVelX[i], w.pVelZ[i]);
        if (grounded && speed > STEP_MIN_SPEED && stride !== s.stepIndex[i]) {
          const b = w.pStandingBrick[i];
          emit(MOVE_STEP, i, b >= 0 ? w.bMat[b] : 0);
        } else if (!grounded && w.pClimbing && w.pClimbing[i] && Math.abs(w.pVelY[i]) > 0.5 && stride !== s.stepIndex[i]) {
          emit(MOVE_STEP, i, 4);
        }
      }
    }

    s.seen[i] = 1;
    s.prevAlive[i] = alive;
    s.prevGrounded[i] = grounded;
    s.prevVelY[i] = w.pVelY[i];
    s.stepIndex[i] = stride;
  }
}
