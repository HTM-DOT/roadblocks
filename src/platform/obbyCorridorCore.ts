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

// Bounce pad launch model (engine bounce pad launches to ~14 studs).
export const BOUNCE_MAX_RISE = 10.5;
export const BOUNCE_MAX_GAP = 11;

export const KIND_SOLID = 0;
export const KIND_LAVA = 1;
export const KIND_KILLBAR = 2;
export const KIND_MOVING = 3;
export const KIND_VANISHING = 4;
export const KIND_BOUNCE = 5;
export const KIND_TRUSS = 6;
export const KIND_WALL = 7;
export const KIND_DECO = 8;

/**
 * [x, y, z, sx, sy, sz, kind, colorIdx, mat?, shape?, rotY?, moveAxis?, moveAmp?, moveFreq?, movePhase?, alpha?]
 * y/z are the box centre.
 */
export type CorridorBox = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number?,
  number?,
  number?,
  number?,
  number?,
  number?,
  number?,
  number?,
];

/** Box 0 is the entry pad; walkable platforms, hazards, trusses, walls, and deco compose the session. */
export type CorridorSession = readonly CorridorBox[];

export interface JumpNode {
  x: number;
  z: number;
  top: number;
  hx: number;
  hz: number;
  kind?: number;
  bottom?: number;
}

function isWalkablePlatformKind(kind: number): boolean {
  return kind === KIND_SOLID || kind === KIND_MOVING || kind === KIND_VANISHING || kind === KIND_BOUNCE;
}

function isJumpNodeKind(kind: number): boolean {
  return isWalkablePlatformKind(kind) || kind === KIND_TRUSS;
}

/** Whether a jump (or truss climb / bounce launch) can carry the player from a to b. Conservative. */
export function canJump(a: JumpNode, b: JumpNode): boolean {
  const gx = Math.max(0, Math.abs(b.x - a.x) - a.hx - b.hx);
  const gz = Math.max(0, Math.abs(b.z - a.z) - a.hz - b.hz);
  const gap = Math.hypot(gx, gz);

  if (b.kind === KIND_TRUSS) {
    const trussBottom = b.bottom ?? b.top - 4;
    return a.top >= trussBottom - 2 && a.top <= b.top && gap <= 4.5;
  }
  if (a.kind === KIND_TRUSS) {
    const rise = b.top - a.top;
    return rise <= 2.5 && rise >= -JUMP_MAX_DROP && gap <= 5.5;
  }
  if (a.kind === KIND_BOUNCE) {
    const rise = b.top - a.top;
    return rise <= BOUNCE_MAX_RISE && rise >= -JUMP_MAX_DROP && gap <= BOUNCE_MAX_GAP;
  }

  const rise = b.top - a.top;
  if (rise > JUMP_MAX_RISE || rise < -JUMP_MAX_DROP) return false;
  return gap + Math.max(0, rise) * JUMP_RISE_GAP_COST <= JUMP_MAX_GAP;
}

export function sessionShapeErrors(s: CorridorSession): string[] {
  const errors: string[] = [];
  if (s.length < 2) return ['session has no content besides the entry pad'];
  const [x0, y0, z0, sx0, sy0, sz0, k0] = s[0];
  if (k0 !== KIND_SOLID || x0 !== 0 || z0 !== 0) errors.push('entry pad must be solid at (0, *, 0)');
  if (Math.abs(y0 + sy0 / 2) > 1e-6) errors.push('entry pad top must be y = 0');
  if (sx0 !== PAD_HALF * 2 || sz0 !== PAD_HALF * 2) errors.push('entry pad must be 4x4');

  const walkableIndices: number[] = [0];

  for (let j = 1; j < s.length; j++) {
    const [x, y, z, sx, sy, sz, kind] = s[j];
    if (kind === KIND_LAVA) {
      if (y + sy / 2 > CORRIDOR_LAVA_TOP + 1e-6) errors.push(`lava box ${j} rises above the lava top`);
      continue;
    }
    if (isWalkablePlatformKind(kind)) {
      walkableIndices.push(j);
      if (sx < MIN_LANDING || sz < MIN_LANDING) errors.push(`box ${j} footprint below MIN_LANDING`);
      const ampX = kind === KIND_MOVING && (s[j][11] ?? 0) === 1 ? Math.abs(s[j][12] ?? 0) : 0;
      const ampY = kind === KIND_MOVING && (s[j][11] ?? 0) === 2 ? Math.abs(s[j][12] ?? 0) : 0;
      const ampZ = kind === KIND_MOVING && (s[j][11] ?? 0) === 3 ? Math.abs(s[j][12] ?? 0) : 0;
      if (y + sy / 2 - ampY < -2 || y + sy / 2 + ampY > 14) errors.push(`box ${j} top outside [-2, 14]`);
      if (y - sy / 2 - ampY < CORRIDOR_LAVA_TOP) errors.push(`box ${j} sweeps below lava top`);
      if (Math.abs(x) + sx / 2 + ampX > CORRIDOR_HALF_WIDTH) errors.push(`box ${j} outside corridor width`);
      if (z - sz / 2 - ampZ < PAD_HALF + 0.5 || z + sz / 2 + ampZ > CORRIDOR_SESSION_LENGTH - PAD_HALF - 0.5) {
        errors.push(`box ${j} crosses a session boundary`);
      }
      continue;
    }
    if (kind === KIND_TRUSS) {
      if (sy < 3) errors.push(`truss box ${j} height below 3`);
      if (Math.abs(x) + sx / 2 > CORRIDOR_HALF_WIDTH) errors.push(`box ${j} outside corridor width`);
      if (z - sz / 2 < PAD_HALF + 0.5 || z + sz / 2 > CORRIDOR_SESSION_LENGTH - PAD_HALF - 0.5) {
        errors.push(`box ${j} crosses a session boundary`);
      }
      continue;
    }
    if (kind === KIND_KILLBAR) {
      if (Math.abs(x) + sx / 2 > CORRIDOR_HALF_WIDTH) errors.push(`box ${j} outside corridor width`);
      if (z - sz / 2 < PAD_HALF + 0.5 || z + sz / 2 > CORRIDOR_SESSION_LENGTH - PAD_HALF - 0.5) {
        errors.push(`box ${j} crosses a session boundary`);
      }
      continue;
    }
    if (kind === KIND_WALL) {
      if (Math.abs(x) - sx / 2 < CORRIDOR_HALF_WIDTH - 1e-6) errors.push(`wall box ${j} inside corridor width`);
      if (z - sz / 2 < -1e-6 || z + sz / 2 > CORRIDOR_SESSION_LENGTH + 1e-6) {
        errors.push(`wall box ${j} crosses a session boundary`);
      }
      continue;
    }
    if (kind === KIND_DECO) {
      if (z - sz / 2 < -1e-6 || z + sz / 2 > CORRIDOR_SESSION_LENGTH + 1e-6) {
        errors.push(`deco box ${j} outside session Z range`);
      }
      continue;
    }
    errors.push(`box ${j} has unknown kind ${kind}`);
  }

  // Ensure no two walkable solid/moving/vanishing/bounce/entry boxes overlap in 3D (including moving swept volumes).
  const eps = 1e-4;
  for (let a = 0; a < walkableIndices.length; a++) {
    const ia = walkableIndices[a];
    const [ax, ay, az, asx, asy, asz, akind] = s[ia];
    const aAmpX = akind === KIND_MOVING && (s[ia][11] ?? 0) === 1 ? Math.abs(s[ia][12] ?? 0) : 0;
    const aAmpY = akind === KIND_MOVING && (s[ia][11] ?? 0) === 2 ? Math.abs(s[ia][12] ?? 0) : 0;
    const aAmpZ = akind === KIND_MOVING && (s[ia][11] ?? 0) === 3 ? Math.abs(s[ia][12] ?? 0) : 0;
    for (let b = a + 1; b < walkableIndices.length; b++) {
      const ib = walkableIndices[b];
      const [bx, by, bz, bsx, bsy, bsz, bkind] = s[ib];
      const bAmpX = bkind === KIND_MOVING && (s[ib][11] ?? 0) === 1 ? Math.abs(s[ib][12] ?? 0) : 0;
      const bAmpY = bkind === KIND_MOVING && (s[ib][11] ?? 0) === 2 ? Math.abs(s[ib][12] ?? 0) : 0;
      const bAmpZ = bkind === KIND_MOVING && (s[ib][11] ?? 0) === 3 ? Math.abs(s[ib][12] ?? 0) : 0;
      if (
        Math.abs(ax - bx) < (asx + bsx) / 2 + aAmpX + bAmpX - eps &&
        Math.abs(ay - by) < (asy + bsy) / 2 + aAmpY + bAmpY - eps &&
        Math.abs(az - bz) < (asz + bsz) / 2 + aAmpZ + bAmpZ - eps
      ) {
        errors.push(`walkable boxes ${ia} and ${ib} overlap in 3D`);
      }
    }
  }

  let maxBounceTop = -Infinity;
  let minWallTop = Infinity;
  for (let j = 1; j < s.length; j++) {
    const [, y, , , sy, , kind] = s[j];
    if (kind === KIND_BOUNCE) maxBounceTop = Math.max(maxBounceTop, y + sy / 2);
    if (kind === KIND_WALL) minWallTop = Math.min(minWallTop, y + sy / 2);
  }
  if (maxBounceTop > -Infinity && minWallTop < Infinity && minWallTop <= maxBounceTop + 17.5) {
    errors.push(`containment wall top ${minWallTop} must exceed max bounce apex ${maxBounceTop + 17.5}`);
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
      if (!isJumpNodeKind(kind)) continue;
      if (s === 0 && j === 0) start = nodes.length;
      nodes.push({
        x,
        z: z + zOff,
        top: y + sy / 2,
        hx: sx / 2,
        hz: sz / 2,
        kind,
        bottom: y - sy / 2,
      });
    }
  }
  if (start < 0) return false;
  const goal = nodes.length;
  nodes.push({ x: 0, z: n * CORRIDOR_SESSION_LENGTH, top: 0, hx: PAD_HALF, hz: PAD_HALF, kind: KIND_SOLID });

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
