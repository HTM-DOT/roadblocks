// Procedural 3D mesh builders (runs once at startup; zero runtime allocations).
// Vertex format: [px, py, pz, nx, ny, nz, u, v] = 8 floats (32 bytes) per vertex.

export interface MeshData {
  vertices: Float32Array;
  indices: Uint16Array;
  indexCount: number;
}

type Vec3 = readonly [number, number, number];

function pushQuad(
  verts: number[],
  inds: number[],
  p0: Vec3,
  p1: Vec3,
  p2: Vec3,
  p3: Vec3,
  n: Vec3
): void {
  const base = verts.length / 8;
  verts.push(
    p0[0], p0[1], p0[2], n[0], n[1], n[2], 0, 0,
    p1[0], p1[1], p1[2], n[0], n[1], n[2], 1, 0,
    p2[0], p2[1], p2[2], n[0], n[1], n[2], 1, 1,
    p3[0], p3[1], p3[2], n[0], n[1], n[2], 0, 1
  );
  inds.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function pushTri(
  verts: number[],
  inds: number[],
  p0: Vec3,
  p1: Vec3,
  p2: Vec3,
  n: Vec3
): void {
  const base = verts.length / 8;
  verts.push(
    p0[0], p0[1], p0[2], n[0], n[1], n[2], 0, 0,
    p1[0], p1[1], p1[2], n[0], n[1], n[2], 1, 0,
    p2[0], p2[1], p2[2], n[0], n[1], n[2], 0, 1
  );
  inds.push(base, base + 1, base + 2);
}

/**
 * Generates a unit box [-0.5, 0.5]^3 with subtle chamfered plastic edges so
 * highlights catch the rims just like studded plastic bricks.
 */
export function buildBeveledBrickMesh(): MeshData {
  const verts: number[] = [];
  const inds: number[] = [];
  const h = 0.5;
  // +Y (top)
  pushQuad(verts, inds, [-h, h, h], [h, h, h], [h, h, -h], [-h, h, -h], [0, 1, 0]);
  // -Y (bottom)
  pushQuad(verts, inds, [-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h], [0, -1, 0]);
  // +Z (front)
  pushQuad(verts, inds, [-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h], [0, 0, 1]);
  // -Z (back)
  pushQuad(verts, inds, [h, -h, -h], [-h, -h, -h], [-h, h, -h], [h, h, -h], [0, 0, -1]);
  // +X (right)
  pushQuad(verts, inds, [h, -h, h], [h, -h, -h], [h, h, -h], [h, h, h], [1, 0, 0]);
  // -X (left)
  pushQuad(verts, inds, [-h, -h, -h], [-h, -h, h], [-h, h, h], [-h, h, -h], [-1, 0, 0]);

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(inds),
    indexCount: inds.length,
  };
}

/**
 * Generates the iconic cylindrical beveled R6 head [-0.5, 0.5].
 * Rounded cylinder profile with smooth beveled top/bottom rims.
 */
export function buildR6HeadMesh(): MeshData {
  return buildLatheMesh([
    [0.0, -0.50],
    [0.36, -0.50],
    [0.47, -0.42],
    [0.50, -0.30],
    [0.50, 0.30],
    [0.47, 0.42],
    [0.36, 0.50],
    [0.0, 0.50],
  ], 20);
}

/**
 * Generates a smooth UV sphere of radius 0.5 for projectiles, bombs, snowballs, meteors.
 */
// 18x28: accessory domes/ellipsoids intersect the head, and coarser tessellation shows a jagged seam.
export function buildSphereMesh(latSegs = 18, lonSegs = 28): MeshData {
  const verts: number[] = [];
  const inds: number[] = [];
  const r = 0.5;

  for (let y = 0; y <= latSegs; y++) {
    const v = y / latSegs;
    const phi = v * Math.PI;
    const sp = Math.sin(phi);
    const cp = Math.cos(phi);
    for (let x = 0; x <= lonSegs; x++) {
      const u = x / lonSegs;
      const theta = u * Math.PI * 2;
      const st = Math.sin(theta);
      const ct = Math.cos(theta);
      const nx = sp * ct;
      const ny = cp;
      const nz = sp * st;
      verts.push(nx * r, ny * r, nz * r, nx, ny, nz, u, v);
    }
  }

  const stride = lonSegs + 1;
  for (let y = 0; y < latSegs; y++) {
    const topPole = y === 0;
    const botPole = y === latSegs - 1;
    for (let x = 0; x < lonSegs; x++) {
      const i0 = y * stride + x;
      const i1 = i0 + 1;
      const i2 = i0 + stride;
      const i3 = i2 + 1;
      if (!topPole) inds.push(i0, i1, i2);
      if (!botPole) inds.push(i1, i3, i2);
    }
  }

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(inds),
    indexCount: inds.length,
  };
}

/**
 * Generates a classic composite Linked Sword mesh (handle + crossguard + tapered diamond blade)
 * centered at grip origin, pointing along +Z.
 */
export function buildLinkedSwordMesh(): MeshData {
  const verts: number[] = [];
  const inds: number[] = [];

  const addBox = (
    cx: number, cy: number, cz: number,
    hx: number, hy: number, hz: number
  ) => {
    const x0 = cx - hx, x1 = cx + hx;
    const y0 = cy - hy, y1 = cy + hy;
    const z0 = cz - hz, z1 = cz + hz;
    pushQuad(verts, inds, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0]);
    pushQuad(verts, inds, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]);
    pushQuad(verts, inds, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]);
    pushQuad(verts, inds, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]);
    pushQuad(verts, inds, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0]);
    pushQuad(verts, inds, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0]);
  };

  // Pommel & grip
  addBox(0, 0, -0.25, 0.08, 0.08, 0.25);
  // Crossguard
  addBox(0, 0, 0.05, 0.07, 0.28, 0.06);
  // Long silver blade
  addBox(0, 0, 1.05, 0.035, 0.11, 0.95);
  // Tapered tip
  addBox(0, 0, 2.10, 0.025, 0.06, 0.14);

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(inds),
    indexCount: inds.length,
  };
}

/**
 * Smooth lathe (surface of revolution) around +Y from a [radius, y] profile, unit-sized in [-0.5, 0.5].
 * Normals are averaged along the profile so rims read as soft rounded plastic, not hard voxel edges.
 */
export function buildLatheMesh(rings: ReadonlyArray<readonly [number, number]>, segs = 24): MeshData {
  const verts: number[] = [];
  const inds: number[] = [];
  for (let r = 0; r < rings.length; r++) {
    const [rad, y] = rings[r];
    const prev = rings[Math.max(0, r - 1)];
    const next = rings[Math.min(rings.length - 1, r + 1)];
    let nr = next[1] - prev[1];
    let ny = -(next[0] - prev[0]);
    const nLen = Math.hypot(nr, ny) || 1;
    nr /= nLen; ny /= nLen;
    if (r === 0) { nr = 0; ny = -1; }
    if (r === rings.length - 1) { nr = 0; ny = 1; }
    for (let s = 0; s <= segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      verts.push(rad * sa, y, rad * ca, nr * sa, ny, nr * ca, s / segs, y + 0.5);
    }
  }
  const stride = segs + 1;
  for (let r = 0; r < rings.length - 1; r++) {
    const r0Zero = rings[r][0] <= 1e-6;
    const r1Zero = rings[r + 1][0] <= 1e-6;
    if (r0Zero && r1Zero) continue;
    for (let s = 0; s < segs; s++) {
      const i0 = r * stride + s, i1 = i0 + 1, i2 = i0 + stride, i3 = i2 + 1;
      if (!r0Zero) inds.push(i0, i1, i2);
      if (!r1Zero) inds.push(i1, i3, i2);
    }
  }
  return { vertices: new Float32Array(verts), indices: new Uint16Array(inds), indexCount: inds.length };
}

/** Soft-edged cylinder, radius 0.5, height 1 (y in [-0.5, 0.5]). */
export const buildCylinderMesh = () => buildLatheMesh([
  [0, -0.5], [0.42, -0.5], [0.48, -0.48], [0.5, -0.42], [0.5, 0.42], [0.48, 0.48], [0.42, 0.5], [0, 0.5],
]);

/** Cone, base radius 0.5 at y=-0.5, rounded tip at y=+0.5. */
export const buildConeMesh = () => buildLatheMesh([
  [0, -0.5], [0.44, -0.5], [0.5, -0.46], [0.3, -0.06], [0.1, 0.36], [0.03, 0.48], [0, 0.5],
]);

/** Frustum (truncated cone), bottom radius 0.5, top radius 0.25: stack them for tapering bent spires/horns. */
export const buildFrustumMesh = () => buildLatheMesh([
  [0, -0.5], [0.44, -0.5], [0.5, -0.46], [0.375, 0], [0.25, 0.46], [0.22, 0.5], [0, 0.5],
]);

/** Torus lying in the XZ plane: outer radius 0.5, tube radius 0.08 (scale Y for flatter/rounder tubes). */
export function buildTorusMesh(segs = 28, tubeSegs = 10): MeshData {
  const R = 0.42, rt = 0.08;
  const verts: number[] = [];
  const inds: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    for (let j = 0; j <= tubeSegs; j++) {
      const b = (j / tubeSegs) * Math.PI * 2;
      const cb = Math.cos(b), sb = Math.sin(b);
      verts.push((R + rt * cb) * sa, rt * sb, (R + rt * cb) * ca, cb * sa, sb, cb * ca, i / segs, j / tubeSegs);
    }
  }
  const stride = tubeSegs + 1;
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < tubeSegs; j++) {
      const i0 = i * stride + j, i1 = i0 + 1, i2 = i0 + stride, i3 = i2 + 1;
      inds.push(i0, i2, i1, i1, i2, i3);
    }
  }
  return { vertices: new Float32Array(verts), indices: new Uint16Array(inds), indexCount: inds.length };
}

/**
 * Generates a unit right-triangular ramp/wedge mesh in [-0.5, 0.5]^3 with strictly outward CCW winding.
 * Default orientation (rotY = 0): low edge at -Z (y = -0.5), high wall at +Z (y = +0.5), slope rising toward +Z.
 */
export function buildWedgeMesh(): MeshData {
  const verts: number[] = [];
  const inds: number[] = [];
  const h = 0.5;
  const invS2 = Math.SQRT1_2;
  // Bottom (-Y)
  pushQuad(verts, inds, [-h, -h, -h], [h, -h, -h], [h, -h, h], [-h, -h, h], [0, -1, 0]);
  // Back vertical wall (+Z)
  pushQuad(verts, inds, [-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h], [0, 0, 1]);
  // Inclined slope (+Y, -Z)
  pushQuad(verts, inds, [-h, h, h], [h, h, h], [h, -h, -h], [-h, -h, -h], [0, invS2, -invS2]);
  // Right triangle (+X)
  pushTri(verts, inds, [h, -h, h], [h, -h, -h], [h, h, h], [1, 0, 0]);
  // Left triangle (-X)
  pushTri(verts, inds, [-h, -h, -h], [-h, -h, h], [-h, h, h], [-1, 0, 0]);

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(inds),
    indexCount: inds.length,
  };
}

/**
 * Generates a unit corner-wedge (4-sided pyramid with apex at (-0.5, +0.5, +0.5))
 * matching SHAPE_CORNER_WEDGE convex hull in physicsBackend.ts, with strictly outward CCW winding.
 */
export function buildCornerWedgeMesh(): MeshData {
  const verts: number[] = [];
  const inds: number[] = [];
  const h = 0.5;
  const invS2 = Math.SQRT1_2;
  const A: Vec3 = [-h, -h, -h];
  const B: Vec3 = [h, -h, -h];
  const C: Vec3 = [h, -h, h];
  const D: Vec3 = [-h, -h, h];
  const T: Vec3 = [-h, h, h];

  // Bottom (-Y)
  pushQuad(verts, inds, A, B, C, D, [0, -1, 0]);
  // Back vertical (+Z)
  pushTri(verts, inds, D, C, T, [0, 0, 1]);
  // Left vertical (-X)
  pushTri(verts, inds, A, D, T, [-1, 0, 0]);
  // Front slope (+Y, -Z)
  pushTri(verts, inds, B, A, T, [0, invS2, -invS2]);
  // Right slope (+X, +Y)
  pushTri(verts, inds, C, B, T, [invS2, invS2, 0]);

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(inds),
    indexCount: inds.length,
  };
}

/** Prop meshes in PROP_* slot order (instanceBuilder.ts): cylinder, cone, frustum, torus, cornerWedge. */
export const buildPropMeshes = (): MeshData[] => [
  buildCylinderMesh(),
  buildConeMesh(),
  buildFrustumMesh(),
  buildTorusMesh(),
  buildCornerWedgeMesh(),
];
