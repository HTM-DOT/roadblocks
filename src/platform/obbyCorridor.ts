// Corridor of Hell runtime: composes one round from the official base (spawns + finish) and 9 sessions
// picked from the bank by round id. Server and clients call this with the same round id, so every
// side builds identical geometry without any extra network data.
import type { SerializedBrick } from '../../server/types';
import { BF_CHECKPOINT, BF_KILL, BF_SOLID, MAT_NEON, MAT_SPAWN, MAT_STUDDED } from '../engine/physics';
import { CORRIDOR_BANK } from './obbyCorridorBank';
import {
  CORRIDOR_SESSIONS_PER_ROUND,
  CORRIDOR_SESSION_LENGTH,
  KIND_LAVA,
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
    session.forEach(([x, y, z, sx, sy, sz, kind, color], j) => {
      const common = { x, y, z: z + zOff, sx, sy, sz, alpha: 1 };
      if (kind === KIND_LAVA) {
        out.push({ ...common, colorIdx: LAVA_COLOR, mat: MAT_NEON, flags: BF_SOLID | BF_KILL });
      } else if (j === 0) {
        out.push({ ...common, colorIdx: CHECKPOINT_COLOR, mat: MAT_SPAWN, flags: BF_SOLID | BF_CHECKPOINT, param: i, tag: `cp_${i}` });
      } else {
        out.push({ ...common, colorIdx: color, mat: MAT_STUDDED, flags: BF_SOLID });
      }
    });
  });
  return out;
}
