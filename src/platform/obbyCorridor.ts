// Corridor of Hell runtime: composes one round from the official base (spawns + finish) and 9 sessions
// picked from the bank by round id. Server and clients call this with the same round id, so every
// side builds identical geometry without any extra network data.
import type { SerializedBrick } from '../../server/types';
import {
  BF_BOUNCE,
  BF_CHECKPOINT,
  BF_KILL,
  BF_MOVING,
  BF_SOLID,
  BF_TRUSS,
  BF_VANISHING,
  MAT_NEON,
  MAT_SMOOTH,
  MAT_SPAWN,
  MAT_STUDDED,
  MAT_TRUSS,
} from '../engine/physics';
import { CORRIDOR_BANK } from './obbyCorridorBank';
import {
  CORRIDOR_SESSIONS_PER_ROUND,
  CORRIDOR_SESSION_LENGTH,
  KIND_BOUNCE,
  KIND_DECO,
  KIND_KILLBAR,
  KIND_LAVA,
  KIND_MOVING,
  KIND_TRUSS,
  KIND_VANISHING,
  KIND_WALL,
  mulberry32,
  pickDistinct,
  type CorridorSession,
} from './obbyCorridorCore';

export { CORRIDOR_BANK };

const CHECKPOINT_COLOR = 21;
const LAVA_COLOR = 3;

/** Seed for one round. Round ids wrap at 256 on the wire, so the seed mixes the id, not the sequence. */
export function corridorSeedForRound(roundId: number): number {
  return (Math.imul((roundId >>> 0) + 1, 0x9e3779b1) ^ 0x5bd1e995) >>> 0;
}

export function pickCorridorSessions(roundId: number, count = CORRIDOR_SESSIONS_PER_ROUND): CorridorSession[] {
  const rng = mulberry32(corridorSeedForRound(roundId));
  return pickDistinct(CORRIDOR_BANK.length, count, rng).map((i) => CORRIDOR_BANK[i]);
}

/**
 * Base bricks (spawn pads, finish pad) plus the round's sessions. Session i sits at z = i * SESSION_LENGTH;
 * its entry pad is checkpoint cp_i. Stage advances in the script when each checkpoint is touched in order.
 */
export function buildCorridorRound(base: readonly SerializedBrick[], roundId: number): SerializedBrick[] {
  const out: SerializedBrick[] = base.map((b) => ({ ...b }));
  pickCorridorSessions(roundId).forEach((session, i) => {
    const zOff = i * CORRIDOR_SESSION_LENGTH;
    session.forEach((box, j) => {
      const [
        x, y, z, sx, sy, sz, kind, color,
        matOpt, shapeOpt, rotYOpt,
        moveAxisOpt, moveAmpOpt, moveFreqOpt, movePhaseOpt,
        alphaOpt,
      ] = box;

      let colorIdx = color;
      let mat = matOpt ?? MAT_STUDDED;
      let flags = BF_SOLID;
      let param: number | undefined;
      let tag: string | undefined;

      if (j === 0) {
        colorIdx = CHECKPOINT_COLOR;
        mat = MAT_SPAWN;
        flags = BF_SOLID | BF_CHECKPOINT;
        param = i;
        tag = `cp_${i}`;
      } else if (kind === KIND_LAVA) {
        colorIdx = LAVA_COLOR;
        mat = matOpt ?? MAT_NEON;
        flags = BF_SOLID | BF_KILL;
      } else if (kind === KIND_KILLBAR) {
        mat = matOpt ?? MAT_NEON;
        flags = BF_SOLID | BF_KILL;
      } else if (kind === KIND_MOVING) {
        mat = matOpt ?? MAT_STUDDED;
        flags = BF_SOLID | BF_MOVING;
      } else if (kind === KIND_VANISHING) {
        mat = matOpt ?? MAT_NEON;
        flags = BF_SOLID | BF_VANISHING;
      } else if (kind === KIND_BOUNCE) {
        mat = matOpt ?? MAT_NEON;
        flags = BF_SOLID | BF_BOUNCE;
      } else if (kind === KIND_TRUSS) {
        mat = matOpt ?? MAT_TRUSS;
        flags = BF_TRUSS;
      } else if (kind === KIND_WALL) {
        mat = matOpt ?? MAT_SMOOTH;
        flags = BF_SOLID;
      } else if (kind === KIND_DECO) {
        mat = matOpt ?? MAT_SMOOTH;
        flags = 0;
      }

      const brick: SerializedBrick = {
        x,
        y,
        z: z + zOff,
        sx,
        sy,
        sz,
        colorIdx,
        mat,
        flags,
        alpha: alphaOpt ?? 1,
      };
      if (param !== undefined) brick.param = param;
      if (tag !== undefined) brick.tag = tag;
      if (shapeOpt !== undefined && shapeOpt !== 0) brick.shape = shapeOpt;
      if (rotYOpt !== undefined && rotYOpt !== 0) brick.rotY = rotYOpt;
      if (moveAxisOpt !== undefined && moveAxisOpt > 0) {
        brick.moveAxis = moveAxisOpt;
        if (moveAmpOpt !== undefined) brick.moveAmp = moveAmpOpt;
        if (moveFreqOpt !== undefined) brick.moveFreq = moveFreqOpt;
        if (movePhaseOpt !== undefined) brick.movePhase = movePhaseOpt;
      }

      out.push(brick);
    });
  });
  return out;
}
