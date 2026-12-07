// Zero-allocation 3D math utilities operating on preallocated Float32Arrays.
// Column-major 4x4 matrices matching WGSL & WebGL2 conventions.

export function mat4Identity(out: Float32Array, o = 0): void {
  out[o + 0] = 1; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 0;
  out[o + 4] = 0; out[o + 5] = 1; out[o + 6] = 0; out[o + 7] = 0;
  out[o + 8] = 0; out[o + 9] = 0; out[o + 10] = 1; out[o + 11] = 0;
  out[o + 12] = 0; out[o + 13] = 0; out[o + 14] = 0; out[o + 15] = 1;
}

export function mat4Multiply(
  out: Float32Array,
  a: Float32Array,
  b: Float32Array,
  oo = 0,
  ao = 0,
  bo = 0
): void {
  const a00 = a[ao + 0], a01 = a[ao + 1], a02 = a[ao + 2], a03 = a[ao + 3];
  const a10 = a[ao + 4], a11 = a[ao + 5], a12 = a[ao + 6], a13 = a[ao + 7];
  const a20 = a[ao + 8], a21 = a[ao + 9], a22 = a[ao + 10], a23 = a[ao + 11];
  const a30 = a[ao + 12], a31 = a[ao + 13], a32 = a[ao + 14], a33 = a[ao + 15];

  let b0 = b[bo + 0], b1 = b[bo + 1], b2 = b[bo + 2], b3 = b[bo + 3];
  out[oo + 0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[oo + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[oo + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[oo + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[bo + 4]; b1 = b[bo + 5]; b2 = b[bo + 6]; b3 = b[bo + 7];
  out[oo + 4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[oo + 5] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[oo + 6] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[oo + 7] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[bo + 8]; b1 = b[bo + 9]; b2 = b[bo + 10]; b3 = b[bo + 11];
  out[oo + 8] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[oo + 9] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[oo + 10] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[oo + 11] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[bo + 12]; b1 = b[bo + 13]; b2 = b[bo + 14]; b3 = b[bo + 15];
  out[oo + 12] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[oo + 13] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[oo + 14] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[oo + 15] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
}

/**
 * Right-handed perspective matrix with z in [0, 1] (WebGPU NDC) or [-1, 1] (WebGL2 NDC).
 */
export function mat4Perspective(
  out: Float32Array,
  fovyRad: number,
  aspect: number,
  near: number,
  far: number,
  zeroToOne = true
): void {
  const f = 1.0 / Math.tan(fovyRad * 0.5);
  out[0] = f / aspect; out[1] = 0; out[2] = 0; out[3] = 0;
  out[4] = 0; out[5] = f; out[6] = 0; out[7] = 0;
  out[8] = 0; out[9] = 0; out[11] = -1;
  out[12] = 0; out[13] = 0; out[15] = 0;
  if (zeroToOne) {
    const nf = 1.0 / (near - far);
    out[10] = far * nf;
    out[14] = far * near * nf;
  } else {
    const nf = 1.0 / (near - far);
    out[10] = (far + near) * nf;
    out[14] = 2 * far * near * nf;
  }
}

export function mat4Ortho(
  out: Float32Array,
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
  zeroToOne = true
): void {
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  const nf = 1 / (near - far);
  out[0] = -2 * lr; out[1] = 0; out[2] = 0; out[3] = 0;
  out[4] = 0; out[5] = -2 * bt; out[6] = 0; out[7] = 0;
  out[8] = 0; out[9] = 0; out[11] = 0;
  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[15] = 1;
  if (zeroToOne) {
    out[10] = nf;
    out[14] = near * nf;
  } else {
    out[10] = 2 * nf;
    out[14] = (far + near) * nf;
  }
}

export function mat4LookAt(
  out: Float32Array,
  ex: number, ey: number, ez: number,
  tx: number, ty: number, tz: number,
  ux: number, uy: number, uz: number
): void {
  let zx = ex - tx, zy = ey - ty, zz = ez - tz;
  let len = Math.hypot(zx, zy, zz);
  if (len < 1e-6) {
    zz = 1;
  } else {
    zx /= len; zy /= len; zz /= len;
  }
  let xx = uy * zz - uz * zy;
  let xy = uz * zx - ux * zz;
  let xz = ux * zy - uy * zx;
  len = Math.hypot(xx, xy, xz);
  if (len < 1e-6) {
    xx = 1; xy = 0; xz = 0;
  } else {
    xx /= len; xy /= len; xz /= len;
  }
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
  out[12] = -(xx * ex + xy * ey + xz * ez);
  out[13] = -(yx * ex + yy * ey + yz * ez);
  out[14] = -(zx * ex + zy * ey + zz * ez);
  out[15] = 1;
}

export function mat4Invert(out: Float32Array, m: Float32Array): boolean {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-10) return false;
  det = 1.0 / det;

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return true;
}

/**
 * Writes a column-major TRS matrix from position, unit quaternion (qx,qy,qz,qw), and scale.
 */
export function mat4FromPosQuatScale(
  out: Float32Array,
  o: number,
  px: number, py: number, pz: number,
  qx: number, qy: number, qz: number, qw: number,
  sx: number, sy: number, sz: number
): void {
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;

  out[o + 0] = (1 - (yy + zz)) * sx;
  out[o + 1] = (xy + wz) * sx;
  out[o + 2] = (xz - wy) * sx;
  out[o + 3] = 0;

  out[o + 4] = (xy - wz) * sy;
  out[o + 5] = (1 - (xx + zz)) * sy;
  out[o + 6] = (yz + wx) * sy;
  out[o + 7] = 0;

  out[o + 8] = (xz + wy) * sz;
  out[o + 9] = (yz - wx) * sz;
  out[o + 10] = (1 - (xx + yy)) * sz;
  out[o + 11] = 0;

  out[o + 12] = px;
  out[o + 13] = py;
  out[o + 14] = pz;
  out[o + 15] = 1;
}

/**
 * Writes a column-major TRS matrix from position, Euler Y-X-Z angles, and scale.
 */
export function mat4FromPosEulerScale(
  out: Float32Array,
  o: number,
  px: number, py: number, pz: number,
  rx: number, ry: number, rz: number,
  sx: number, sy: number, sz: number
): void {
  const cx = Math.cos(rx), sxr = Math.sin(rx);
  const cy = Math.cos(ry), syr = Math.sin(ry);
  const cz = Math.cos(rz), szr = Math.sin(rz);

  // R = Ry * Rx * Rz
  const m00 = cy * cz + syr * sxr * szr;
  const m01 = cx * szr;
  const m02 = -syr * cz + cy * sxr * szr;

  const m10 = -cy * szr + syr * sxr * cz;
  const m11 = cx * cz;
  const m12 = syr * szr + cy * sxr * cz;

  const m20 = syr * cx;
  const m21 = -sxr;
  const m22 = cy * cx;

  out[o + 0] = m00 * sx;
  out[o + 1] = m01 * sx;
  out[o + 2] = m02 * sx;
  out[o + 3] = 0;

  out[o + 4] = m10 * sy;
  out[o + 5] = m11 * sy;
  out[o + 6] = m12 * sy;
  out[o + 7] = 0;

  out[o + 8] = m20 * sz;
  out[o + 9] = m21 * sz;
  out[o + 10] = m22 * sz;
  out[o + 11] = 0;

  out[o + 12] = px;
  out[o + 13] = py;
  out[o + 14] = pz;
  out[o + 15] = 1;
}

/**
 * Integrates quaternion in-place by angular velocity (wx, wy, wz) over dt.
 */
export function quatIntegrate(
  buf: Float32Array,
  o: number,
  wx: number, wy: number, wz: number,
  dt: number
): void {
  const qx = buf[o], qy = buf[o + 1], qz = buf[o + 2], qw = buf[o + 3];
  const h = 0.5 * dt;
  const dx = (wx * qw + wy * qz - wz * qy) * h;
  const dy = (wy * qw + wz * qx - wx * qz) * h;
  const dz = (wz * qw + wx * qy - wy * qx) * h;
  const dw = (-wx * qx - wy * qy - wz * qz) * h;
  let nx = qx + dx, ny = qy + dy, nz = qz + dz, nw = qw + dw;
  const invLen = 1 / (Math.hypot(nx, ny, nz, nw) || 1);
  buf[o] = nx * invLen;
  buf[o + 1] = ny * invLen;
  buf[o + 2] = nz * invLen;
  buf[o + 3] = nw * invLen;
}

/**
 * Projects a 3D world point through viewProj into screen coordinates (0..width, 0..height).
 * Writes [sx, sy, ndcZ] into out[0..2]. Returns true if in front of camera.
 */
export function projectWorldToScreen(
  out: Float32Array,
  vp: Float32Array,
  wx: number, wy: number, wz: number,
  width: number, height: number,
  zeroToOneDepth = false
): boolean {
  const x = vp[0] * wx + vp[4] * wy + vp[8] * wz + vp[12];
  const y = vp[1] * wx + vp[5] * wy + vp[9] * wz + vp[13];
  const z = vp[2] * wx + vp[6] * wy + vp[10] * wz + vp[14];
  const w = vp[3] * wx + vp[7] * wy + vp[11] * wz + vp[15];
  if (w <= 0.05) return false;
  const invW = 1 / w;
  const ndcX = x * invW;
  const ndcY = y * invW;
  const ndcZ = z * invW;
  const minZ = zeroToOneDepth ? 0 : -1;
  if (ndcZ < minZ || ndcZ > 1 || ndcX < -1.2 || ndcX > 1.2 || ndcY < -1.2 || ndcY > 1.2) {
    return false;
  }
  out[0] = (ndcX * 0.5 + 0.5) * width;
  out[1] = (1 - (ndcY * 0.5 + 0.5)) * height;
  out[2] = ndcZ;
  return true;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}
