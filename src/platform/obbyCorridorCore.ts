// Corridor of Hell: session geometry contract, jump model and link/completion validators.
// Pure geometry, no engine imports, so the generator, the tests and the runtime share one definition.
//
// Geometry contract: every session starts on an entry pad centred at local (0, top 0, 0) and every
// session is SESSION_LENGTH long along +z. A session is completable when its entry pad reaches a
// virtual exit pad at (0, top 0, SESSION_LENGTH). Sessions are linkable when, placed back to back, the
// exit pad of one session is the entry pad of the next, so any ordering of sessions is a valid round.

export const CORRIDOR_SESSION_LENGTH = 40;
export const CORRIDOR_SESSIONS_PER_ROUND = 9;
export const CORRIDOR_HALF_WIDTH = 12;
export const CORRIDOR_LAVA_TOP = -4;

// Entry/exit pad: 4x4 footprint, top at y = 0.
export const PAD_HALF = 2;
// Smallest footprint side a walkable platform may have (player half-width is 0.72).
export const MIN_LANDING = 1.5;

// Jump model. Engine: JUMP_VEL 25.5, GRAVITY 56 gives ~5.8 peak height and ~15 flat reach at full
// sprint. These limits are deliberately below that so a real player has margin for imprecise input.
export const JUMP_MAX_RISE = 4.5;
export const JUMP_MAX_DROP = 10;
export const JUMP_MAX_GAP = 9;
export const JUMP_RISE_GAP_COST = 1; // each unit of rise removes one unit of reachable flat gap

export const KIND_SOLID = 0;
export const KIND_LAVA = 1;

/** [x, y, z, sx, sy, sz, kind, colorIdx]; y/z are the box centre. */
export type CorridorBox = readonly [number, number, number, number, number, number, number, number];
/** Box 0 is the entry pad; other solid boxes are walkable platforms or pillars; lava boxes are kill volumes. */
export type CorridorSession = readonly CorridorBox[];

export interface JumpNode {
  x: number;
  z: number;
  top: number;
  hx: number;
  hz: number;
}

/** Whether a standing jump can carry the player from a's top to b's top. Conservative. */
export function canJump(a: JumpNode, b: JumpNode): boolean {
  const rise = b.top - a.top;
  if (rise > JUMP_MAX_RISE || rise < -JUMP_MAX_DROP) return false;
  const gx = Math.max(0, Math.abs(b.x - a.x) - a.hx - b.hx);
  const gz = Math.max(0, Math.abs(b.z - a.z) - a.hz - b.hz);
  const gap = Math.hypot(gx, gz);
  return gap + Math.max(0, rise) * JUMP_RISE_GAP_COST <= JUMP_MAX_GAP;
}

export function sessionShapeErrors(s: CorridorSession): string[] {
  const errors: string[] = [];
  if (s.length < 2) return ['session has no content besides the entry pad'];
  const [x0, y0, z0, sx0, sy0, sz0, k0] = s[0];
  if (k0 !== KIND_SOLID || x0 !== 0 || z0 !== 0) errors.push('entry pad must be solid at (0, *, 0)');
  if (Math.abs(y0 + sy0 / 2) > 1e-6) errors.push('entry pad top must be y = 0');
  if (sx0 !== PAD_HALF * 2 || sz0 !== PAD_HALF * 2) errors.push('entry pad must be 4x4');
  for (let j = 1; j < s.length; j++) {
    const [x, y, z, sx, sy, sz, kind] = s[j];
    if (kind === KIND_LAVA) {
      if (y + sy / 2 > CORRIDOR_LAVA_TOP + 1e-6) errors.push(`lava box ${j} rises above the lava top`);
      continue;
    }
    if (kind !== KIND_SOLID) { errors.push(`box ${j} has unknown kind ${kind}`); continue; }
    if (sx < MIN_LANDING || sz < MIN_LANDING) errors.push(`box ${j} footprint below MIN_LANDING`);
    if (y + sy / 2 < -2 || y + sy / 2 > 14) errors.push(`box ${j} top outside [-2, 14]`);
    if (Math.abs(x) + sx / 2 > CORRIDOR_HALF_WIDTH) errors.push(`box ${j} outside corridor width`);
    if (z - sz / 2 < PAD_HALF + 0.5 || z + sz / 2 > CORRIDOR_SESSION_LENGTH - PAD_HALF - 0.5) {
      errors.push(`box ${j} crosses a session boundary`);
    }
  }
  return errors;
}

/**
 * Completability over a chain of sessions laid back to back. Returns true when a jump path leads from
 * the first session's entry pad to the virtual exit pad after the last session.
 */
export function chainCompletable(sessions: readonly CorridorSession[]): boolean {
  const n = sessions.length;
  if (n === 0) return false;
  const nodes: JumpNode[] = [];
  let start = -1;
  for (let s = 0; s < n; s++) {
    const zOff = s * CORRIDOR_SESSION_LENGTH;
    const session = sessions[s];
    for (let j = 0; j < session.length; j++) {
      const [x, y, z, sx, sy, sz, kind] = session[j];
      if (kind !== KIND_SOLID) continue;
      if (s === 0 && j === 0) start = nodes.length;
      nodes.push({ x, z: z + zOff, top: y + sy / 2, hx: sx / 2, hz: sz / 2 });
    }
  }
  if (start < 0) return false;
  const goal = nodes.length;
  nodes.push({ x: 0, z: n * CORRIDOR_SESSION_LENGTH, top: 0, hx: PAD_HALF, hz: PAD_HALF });

  const seen = new Uint8Array(nodes.length);
  const queue: number[] = [start];
  seen[start] = 1;
  for (let q = 0; q < queue.length; q++) {
    const from = nodes[queue[q]];
    for (let to = 0; to < nodes.length; to++) {
      if (seen[to]) continue;
      if (!canJump(from, nodes[to])) continue;
      if (to === goal) return true;
      seen[to] = 1;
      queue.push(to);
    }
  }
  return false;
}

/** Ordered pair check: can session b follow session a in a round. */
export function sessionsLinkable(a: CorridorSession, b: CorridorSession): boolean {
  return chainCompletable([a, b]);
}

/** Deterministic PRNG (mulberry32). Same seed, same sequence, on server and client. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Distinct indices in [0, n), in random order. */
export function pickDistinct(n: number, k: number, rng: () => number): number[] {
  const idx = Array.from({ length: n }, (_, i) => i);
  const count = Math.min(k, n);
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(rng() * (n - i));
    const t = idx[i];
    idx[i] = idx[j];
    idx[j] = t;
  }
  return idx.slice(0, count);
}
