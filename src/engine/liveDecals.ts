// Pure-TS 2D SDF vector decal rasterizer & RGBA texture atlas for Live JSON Faces & T-Shirts (IDs 200..255).
// Zero DOM dependency: runs identically in Node tests, WebGL2, and WebGPU.

export const LIVE_DECAL_MIN_ID = 200;
export const LIVE_DECAL_MAX_ID = 255;
export const LIVE_DECAL_MAX_LAYERS = 48;

export const LIVE_DECAL_TILE = 128;
export const LIVE_DECAL_COLS = 16;
export const LIVE_DECAL_ROWS = 7;
export const LIVE_DECAL_ATLAS_W = LIVE_DECAL_COLS * LIVE_DECAL_TILE; // 2048
export const LIVE_DECAL_ATLAS_H = LIVE_DECAL_ROWS * LIVE_DECAL_TILE; // 896
export const LIVE_DECAL_TSHIRT_OFFSET = 56; // slots 0..55 = faces 200..255; slots 56..111 = tshirts 200..255
export const LIVE_DECAL_FACE_RANGE = 0.35;
export const LIVE_DECAL_TSHIRT_RANGE = 0.50;

export const LIVE_DECAL_SHAPES = ['ellipse', 'rect', 'line', 'arc', 'tri'] as const;
export type LiveDecalShape = (typeof LIVE_DECAL_SHAPES)[number];
export type Vec2 = [number, number];

export interface LiveDecalLayer {
  s: LiveDecalShape;
  p: Vec2;
  d?: Vec2;
  p2?: Vec2;
  p3?: Vec2;
  c2?: Vec2;
  r?: number;
  rad?: number;
  t?: number;
  c: string;
  a?: number;
}

const HEX_RE = /^#[0-9a-f]{6}$/i;

const vec2 = (v: unknown, lo: number, hi: number): Vec2 | null =>
  Array.isArray(v) && v.length === 2 &&
  typeof v[0] === 'number' && Number.isFinite(v[0]) && v[0] >= lo && v[0] <= hi &&
  typeof v[1] === 'number' && Number.isFinite(v[1]) && v[1] >= lo && v[1] <= hi
    ? [v[0], v[1]]
    : null;

const numIn = (v: unknown, lo: number, hi: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null;

export function sanitizeLiveDecalLayers(raw: unknown): LiveDecalLayer[] | string {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > LIVE_DECAL_MAX_LAYERS) {
    return `layers must be an array of 1..${LIVE_DECAL_MAX_LAYERS} shapes.`;
  }
  const out: LiveDecalLayer[] = [];
  for (let i = 0; i < raw.length; i++) {
    const q = raw[i] as Record<string, unknown> | null;
    if (!q || typeof q !== 'object') return `layers[${i}] must be an object.`;
    const s = q.s as LiveDecalShape;
    if (!LIVE_DECAL_SHAPES.includes(s)) return `layers[${i}].s must be one of ${LIVE_DECAL_SHAPES.join(', ')}.`;
    const p = vec2(q.p, -0.5, 0.5);
    if (!p) return `layers[${i}].p must be [x,y] within -0.5..0.5.`;
    if (typeof q.c !== 'string' || !HEX_RE.test(q.c)) return `layers[${i}].c must be a #rrggbb color.`;
    const a = q.a === undefined ? undefined : numIn(q.a, 0, 1);
    if (a === null) return `layers[${i}].a must be a number 0..1.`;

    const layer: LiveDecalLayer = { s, p, c: q.c.toLowerCase() };
    if (a !== undefined && a !== 1) layer.a = a;

    if (s === 'ellipse' || s === 'rect') {
      const d = vec2(q.d, 0.002, 1.0);
      if (!d) return `layers[${i}].d must be [rx,ry] within 0.002..1.`;
      layer.d = d;
      if (q.r !== undefined) {
        const r = numIn(q.r, -7, 7);
        if (r === null) return `layers[${i}].r must be radians within -7..7.`;
        if (r !== 0) layer.r = r;
      }
      if (s === 'rect' && q.rad !== undefined) {
        const rad = numIn(q.rad, 0, 0.5);
        if (rad === null) return `layers[${i}].rad must be within 0..0.5.`;
        if (rad > 0) layer.rad = rad;
      }
      if (q.t !== undefined) {
        const t = numIn(q.t, 0.002, 0.5);
        if (t === null) return `layers[${i}].t must be within 0.002..0.5.`;
        layer.t = t;
      }
    } else if (s === 'line') {
      const p2 = vec2(q.p2, -0.5, 0.5);
      if (!p2) return `layers[${i}].p2 must be [x,y] within -0.5..0.5.`;
      const t = numIn(q.t, 0.002, 0.5);
      if (t === null) return `layers[${i}].t is required for line (0.002..0.5).`;
      layer.p2 = p2;
      layer.t = t;
    } else if (s === 'arc') {
      const c2 = vec2(q.c2, -0.5, 0.5);
      if (!c2) return `layers[${i}].c2 must be [x,y] within -0.5..0.5.`;
      const p2 = vec2(q.p2, -0.5, 0.5);
      if (!p2) return `layers[${i}].p2 must be [x,y] within -0.5..0.5.`;
      const t = numIn(q.t, 0.002, 0.5);
      if (t === null) return `layers[${i}].t is required for arc (0.002..0.5).`;
      layer.c2 = c2;
      layer.p2 = p2;
      layer.t = t;
    } else if (s === 'tri') {
      const p2 = vec2(q.p2, -0.5, 0.5);
      if (!p2) return `layers[${i}].p2 must be [x,y] within -0.5..0.5.`;
      const p3 = vec2(q.p3, -0.5, 0.5);
      if (!p3) return `layers[${i}].p3 must be [x,y] within -0.5..0.5.`;
      layer.p2 = p2;
      layer.p3 = p3;
      if (q.t !== undefined) {
        const t = numIn(q.t, 0.002, 0.5);
        if (t === null) return `layers[${i}].t must be within 0.002..0.5.`;
        layer.t = t;
      }
    }
    out.push(layer);
  }
  return out;
}

// --- SDF Primitives ---

function sdSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const pax = px - ax, pay = py - ay;
  const bax = bx - ax, bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 1e-10 ? Math.max(0, Math.min(1, (pax * bax + pay * bay) / denom)) : 0;
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function sdEllipse(lx: number, ly: number, rx: number, ry: number): number {
  const nx = lx / rx, ny = ly / ry;
  const k0 = Math.hypot(nx, ny);
  if (k0 < 1e-6) return -Math.min(rx, ry);
  const k1 = Math.hypot(lx / (rx * rx), ly / (ry * ry));
  return (k0 * (k0 - 1)) / Math.max(k1, 1e-6);
}

function sdRoundRect(lx: number, ly: number, hx: number, hy: number, rad: number): number {
  const r = Math.min(rad, hx, hy);
  const qx = Math.abs(lx) - hx + r;
  const qy = Math.abs(ly) - hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdTriangle(
  px: number, py: number,
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number,
): number {
  const e0x = x1 - x0, e0y = y1 - y0;
  const e1x = x2 - x1, e1y = y2 - y1;
  const e2x = x0 - x2, e2y = y0 - y2;
  const v0x = px - x0, v0y = py - y0;
  const v1x = px - x1, v1y = py - y1;
  const v2x = px - x2, v2y = py - y2;

  const t0 = Math.max(0, Math.min(1, (v0x * e0x + v0y * e0y) / Math.max(e0x * e0x + e0y * e0y, 1e-10)));
  const t1 = Math.max(0, Math.min(1, (v1x * e1x + v1y * e1y) / Math.max(e1x * e1x + e1y * e1y, 1e-10)));
  const t2 = Math.max(0, Math.min(1, (v2x * e2x + v2y * e2y) / Math.max(e2x * e2x + e2y * e2y, 1e-10)));

  const d0 = (v0x - e0x * t0) ** 2 + (v0y - e0y * t0) ** 2;
  const d1 = (v1x - e1x * t1) ** 2 + (v1y - e1y * t1) ** 2;
  const d2 = (v2x - e2x * t2) ** 2 + (v2y - e2y * t2) ** 2;

  const cross = e0x * e2y - e0y * e2x;
  const dist = Math.sqrt(Math.min(d0, d1, d2));
  if (Math.abs(cross) <= 1e-12) return dist;
  const s = cross > 0 ? 1 : -1;
  const c0 = s * (v0x * e0y - v0y * e0x);
  const c1 = s * (v1x * e1y - v1y * e1x);
  const c2 = s * (v2x * e2y - v2y * e2x);
  const inside = Math.min(c0, c1, c2) >= 0;
  return inside ? -dist : dist;
}

const ARC_STEPS = 16;

interface PreparedLayer {
  layer: LiveDecalLayer;
  r: number; g: number; b: number; a: number;
  cosR: number; sinR: number;
  arcPts?: Float32Array; // (ARC_STEPS + 1) * 2
}

function prepareLayers(layers: readonly LiveDecalLayer[]): PreparedLayer[] {
  return layers.map((layer) => {
    const r = parseInt(layer.c.slice(1, 3), 16) / 255;
    const g = parseInt(layer.c.slice(3, 5), 16) / 255;
    const b = parseInt(layer.c.slice(5, 7), 16) / 255;
    const a = layer.a ?? 1;
    const ang = -(layer.r ?? 0);
    const cosR = Math.cos(ang), sinR = Math.sin(ang);
    let arcPts: Float32Array | undefined;
    if (layer.s === 'arc' && layer.c2 && layer.p2) {
      arcPts = new Float32Array((ARC_STEPS + 1) * 2);
      const [x0, y0] = layer.p;
      const [cx, cy] = layer.c2;
      const [x1, y1] = layer.p2;
      for (let i = 0; i <= ARC_STEPS; i++) {
        const t = i / ARC_STEPS;
        const mt = 1 - t;
        arcPts[i * 2] = mt * mt * x0 + 2 * mt * t * cx + t * t * x1;
        arcPts[i * 2 + 1] = mt * mt * y0 + 2 * mt * t * cy + t * t * y1;
      }
    }
    return { layer, r, g, b, a, cosR, sinR, arcPts };
  });
}

/**
 * Rasterizes 2D SDF vector layers into a premultiplied-alpha RGBA tile (`size * size * 4`).
 * Convention: pixel row `py = 0` maps to `y = -range` (Y-up matches WebGL2/WebGPU `uv.y = 0` with no Y-flip).
 */
export function rasterizeLiveDecal(
  layers: readonly LiveDecalLayer[],
  range: number,
  size = LIVE_DECAL_TILE,
): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const prepared = prepareLayers(layers);
  const invSize = (2 * range) / size;
  const aa = invSize;

  for (let py = 0; py < size; py++) {
    const y = -range + (py + 0.5) * invSize;
    const rowOff = py * size * 4;
    for (let px = 0; px < size; px++) {
      const x = -range + (px + 0.5) * invSize;
      let dr = 0, dg = 0, db = 0, da = 0;

      for (let li = 0; li < prepared.length; li++) {
        const pl = prepared[li];
        const q = pl.layer;
        let d = 1e9;
        if (q.s === 'ellipse' && q.d) {
          const dx = x - q.p[0], dy = y - q.p[1];
          const lx = dx * pl.cosR - dy * pl.sinR;
          const ly = dx * pl.sinR + dy * pl.cosR;
          d = sdEllipse(lx, ly, q.d[0], q.d[1]);
          if (q.t !== undefined) d = Math.abs(d) - q.t * 0.5;
        } else if (q.s === 'rect' && q.d) {
          const dx = x - q.p[0], dy = y - q.p[1];
          const lx = dx * pl.cosR - dy * pl.sinR;
          const ly = dx * pl.sinR + dy * pl.cosR;
          d = sdRoundRect(lx, ly, q.d[0] * 0.5, q.d[1] * 0.5, q.rad ?? 0);
          if (q.t !== undefined) d = Math.abs(d) - q.t * 0.5;
        } else if (q.s === 'line' && q.p2 && q.t !== undefined) {
          d = sdSegment(x, y, q.p[0], q.p[1], q.p2[0], q.p2[1]) - q.t * 0.5;
        } else if (q.s === 'arc' && pl.arcPts && q.t !== undefined) {
          let minD = 1e9;
          const pts = pl.arcPts;
          for (let k = 0; k < ARC_STEPS; k++) {
            const sd = sdSegment(x, y, pts[k * 2], pts[k * 2 + 1], pts[(k + 1) * 2], pts[(k + 1) * 2 + 1]);
            if (sd < minD) minD = sd;
          }
          d = minD - q.t * 0.5;
        } else if (q.s === 'tri' && q.p2 && q.p3) {
          d = sdTriangle(x, y, q.p[0], q.p[1], q.p2[0], q.p2[1], q.p3[0], q.p3[1]);
          if (q.t !== undefined) d = Math.abs(d) - q.t * 0.5;
        }

        const cov = Math.max(0, Math.min(1, 0.5 - d / aa));
        const sa = cov * pl.a;
        if (sa > 0) {
          const inv = 1 - sa;
          dr = pl.r * sa + dr * inv;
          dg = pl.g * sa + dg * inv;
          db = pl.b * sa + db * inv;
          da = sa + da * inv;
        }
      }

      const idx = rowOff + px * 4;
      out[idx] = Math.round(Math.max(0, Math.min(1, dr)) * 255);
      out[idx + 1] = Math.round(Math.max(0, Math.min(1, dg)) * 255);
      out[idx + 2] = Math.round(Math.max(0, Math.min(1, db)) * 255);
      out[idx + 3] = Math.round(Math.max(0, Math.min(1, da)) * 255);
    }
  }
  return out;
}

// --- Shared Atlas State (lazily allocated only when live faces or T-shirts exist) ---

let atlasPixels: Uint8Array | null = null;
let atlasVersion = 0;
const slotSignatures = new Map<number, string>();

export function getLiveDecalAtlasVersion(): number {
  return atlasVersion;
}

export function getLiveDecalAtlasPixels(): Uint8Array | null {
  return atlasPixels;
}

function writeTileToAtlas(slot: number, tile: Uint8Array): void {
  if (!atlasPixels) {
    atlasPixels = new Uint8Array(LIVE_DECAL_ATLAS_W * LIVE_DECAL_ATLAS_H * 4);
  }
  const col = slot % LIVE_DECAL_COLS;
  const row = Math.floor(slot / LIVE_DECAL_COLS);
  const dstX = col * LIVE_DECAL_TILE;
  const dstY = row * LIVE_DECAL_TILE;
  const rowBytes = LIVE_DECAL_TILE * 4;
  for (let py = 0; py < LIVE_DECAL_TILE; py++) {
    const srcStart = py * rowBytes;
    const dstStart = ((dstY + py) * LIVE_DECAL_ATLAS_W + dstX) * 4;
    atlasPixels.set(tile.subarray(srcStart, srcStart + rowBytes), dstStart);
  }
}

function clearTileInAtlas(slot: number): void {
  if (!atlasPixels) return;
  const col = slot % LIVE_DECAL_COLS;
  const row = Math.floor(slot / LIVE_DECAL_COLS);
  const dstX = col * LIVE_DECAL_TILE;
  const dstY = row * LIVE_DECAL_TILE;
  const rowBytes = LIVE_DECAL_TILE * 4;
  for (let py = 0; py < LIVE_DECAL_TILE; py++) {
    const dstStart = ((dstY + py) * LIVE_DECAL_ATLAS_W + dstX) * 4;
    atlasPixels.fill(0, dstStart, dstStart + rowBytes);
  }
}

export function rebuildLiveDecalAtlas(
  faces: ReadonlyMap<number, readonly LiveDecalLayer[]>,
  tshirts: ReadonlyMap<number, readonly LiveDecalLayer[]>,
): void {
  if (faces.size === 0 && tshirts.size === 0) {
    if (atlasPixels !== null || slotSignatures.size > 0) {
      atlasPixels = null;
      slotSignatures.clear();
      atlasVersion++;
    }
    return;
  }

  let changed = false;
  if (!atlasPixels && slotSignatures.size > 0) {
    slotSignatures.clear();
  }

  const activeSlots = new Set<number>();

  for (const [id, layers] of faces) {
    if (!Number.isInteger(id) || id < LIVE_DECAL_MIN_ID || id > LIVE_DECAL_MAX_ID) continue;
    const slot = id - LIVE_DECAL_MIN_ID;
    activeSlots.add(slot);
    const sig = JSON.stringify(layers);
    if (slotSignatures.get(slot) !== sig) {
      writeTileToAtlas(slot, rasterizeLiveDecal(layers, LIVE_DECAL_FACE_RANGE));
      slotSignatures.set(slot, sig);
      changed = true;
    }
  }

  for (const [id, layers] of tshirts) {
    if (!Number.isInteger(id) || id < LIVE_DECAL_MIN_ID || id > LIVE_DECAL_MAX_ID) continue;
    const slot = LIVE_DECAL_TSHIRT_OFFSET + (id - LIVE_DECAL_MIN_ID);
    activeSlots.add(slot);
    const sig = JSON.stringify(layers);
    if (slotSignatures.get(slot) !== sig) {
      writeTileToAtlas(slot, rasterizeLiveDecal(layers, LIVE_DECAL_TSHIRT_RANGE));
      slotSignatures.set(slot, sig);
      changed = true;
    }
  }

  for (const prevSlot of Array.from(slotSignatures.keys())) {
    if (!activeSlots.has(prevSlot)) {
      clearTileInAtlas(prevSlot);
      slotSignatures.delete(prevSlot);
      changed = true;
    }
  }

  if (activeSlots.size === 0) {
    if (atlasPixels !== null || slotSignatures.size > 0) {
      atlasPixels = null;
      slotSignatures.clear();
      changed = true;
    }
  }

  if (changed) {
    atlasVersion++;
  }
}
