// Custom Raw WebGPU Renderer (Zero external libraries, zero per-frame allocations).
// Features:
//  - 2048x2048 Directional Sun Shadow Map with 3x3 PCF filtering & normal-offset bias
//  - Instanced Classic Studded Plastic Bricks (procedural top studs, bottom inlets,
//    beveled edge highlights, glossy plastic specular, spawn pad decals, metallic trusses)
//  - Cylindrical Beveled R6 Heads with procedural crisp SDF Classic Smiley Faces
//  - Procedural Daytime Skybox with Sun Disc & Layered Drifting Cumulus Clouds
//  - Hardware GPU Timestamp Queries ('timestamp-query') for exact GPU frame-time telemetry

import {
  buildBeveledBrickMesh,
  buildR6HeadMesh,
  buildSphereMesh,
  buildLinkedSwordMesh,
  buildPropMeshes,
  buildWedgeMesh,
  type MeshData,
} from './meshes';
import { DEFAULT_ATMOSPHERE, type AtmosphereState } from './atmosphere';
import {
  RenderBatches,
  INSTANCE_BYTES,
  MAX_BRICK_INST,
  MAX_TRANSP_INST,
  MAX_HEAD_INST,
  MAX_SPHERE_INST,
  MAX_SWORD_INST,
  MAX_PROP_INST,
  MAX_WEDGE_INST,
  MAX_WEDGE_TRANSP_INST,
} from './instanceBuilder';

export type GraphicsTier = 'webgpu-hw' | 'webgpu-fallback' | 'webgl2-compat';

export interface RendererStats {
  backend: 'WebGPU' | 'WebGL2';
  tier: GraphicsTier;
  gpuTimeMs: number;
  hasTimestampQueries: boolean;
  msaaSamples: number;
  shadowRes: number;
  drawCalls: number;
  instances: number;
}

export interface IRenderer {
  readonly backend: 'WebGPU' | 'WebGL2';
  readonly tier: GraphicsTier;
  readonly zeroToOneDepth: boolean;
  resize(width: number, height: number): void;
  render(
    viewProj: Float32Array,
    invViewProj: Float32Array,
    lightViewProj: Float32Array,
    camX: number, camY: number, camZ: number,
    simTime: number,
    batches: RenderBatches,
    atmosphere?: Readonly<AtmosphereState>
  ): void;
  getStats(): RendererStats;
  dispose(): void;
}

const DEFAULT_SHADOW_RES = 2048;

const WGSL_COMMON = /* wgsl */ `
struct FrameUniforms {
  viewProj: mat4x4<f32>,
  invViewProj: mat4x4<f32>,
  lightViewProj: mat4x4<f32>,
  camPos: vec4<f32>,      // xyz, simTime
  sunDir: vec4<f32>,      // xyz, shadowTexel
  skyZenith: vec4<f32>,   // rgb, ambientTint
  skyHorizon: vec4<f32>,  // rgb, fogDensity
  fogColor: vec4<f32>,    // rgb, flashBoost
  sunColor: vec4<f32>,    // rgb, 1.0
  pointLightInfo: vec4<f32>, // x = count (0..16)
  pointLightPos: array<vec4<f32>, 16>, // xyz = pos, w = radius
  pointLightCol: array<vec4<f32>, 16>, // rgb = color, w = intensity
};

struct InstanceData {
  m0: vec4<f32>,
  m1: vec4<f32>,
  m2: vec4<f32>,
  m3: vec4<f32>,
  color: vec4<f32>,
  params: vec4<f32>,   // x = matType, y = scaleX/faceStyle, z = scaleY/flash, w = scaleZ
};
`;

export const WGSL_SHADOW = /* wgsl */ `
${WGSL_COMMON}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstanceData>;

struct VSIn {
  @location(0) pos: vec3<f32>,
  @location(1) norm: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @builtin(instance_index) instIdx: u32,
};

@vertex
fn vs_shadow(in: VSIn) -> @builtin(position) vec4<f32> {
  let inst = instances[in.instIdx];
  let model = mat4x4<f32>(inst.m0, inst.m1, inst.m2, inst.m3);
  let wp = model * vec4<f32>(in.pos, 1.0);
  return frame.lightViewProj * wp;
}
`;

export const WGSL_MAIN = /* wgsl */ `
${WGSL_COMMON}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstanceData>;
@group(0) @binding(2) var shadowTex: texture_depth_2d;
@group(0) @binding(3) var shadowSamp: sampler_comparison;

struct VSIn {
  @location(0) pos: vec3<f32>,
  @location(1) norm: vec3<f32>,
  @location(2) uv: vec2<f32>,
  @builtin(instance_index) instIdx: u32,
};

struct VSOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNorm: vec3<f32>,
  @location(2) localPos: vec3<f32>,
  @location(3) localNorm: vec3<f32>,
  @location(4) color: vec4<f32>,
  @location(5) params: vec4<f32>,
  @location(6) lightPos: vec4<f32>,
};

@vertex
fn vs_main(in: VSIn) -> VSOut {
  let inst = instances[in.instIdx];
  let model = mat4x4<f32>(inst.m0, inst.m1, inst.m2, inst.m3);
  let wp = model * vec4<f32>(in.pos, 1.0);

  // Inverse-transpose normal transform for accurate non-uniform brick & wedge slope normals!
  let sxLen = max(length(inst.m0.xyz), 0.0001);
  let syLen = max(length(inst.m1.xyz), 0.0001);
  let szLen = max(length(inst.m2.xyz), 0.0001);
  let rx = inst.m0.xyz / sxLen;
  let ry = inst.m1.xyz / syLen;
  let rz = inst.m2.xyz / szLen;
  let wn = normalize(rx * (in.norm.x / sxLen) + ry * (in.norm.y / syLen) + rz * (in.norm.z / szLen));

  var out: VSOut;
  out.clipPos = frame.viewProj * wp;
  out.worldPos = wp.xyz;
  out.worldNorm = wn;
  out.localPos = in.pos;
  out.localNorm = in.norm;
  out.color = inst.color;
  out.params = inst.params;
  // Normal offset bias avoids shadow acne on plastic studs/faces
  out.lightPos = frame.lightViewProj * vec4<f32>(wp.xyz + wn * 0.18, 1.0);
  return out;
}

fn evalClassicFace(lp: vec3<f32>, style: f32) -> vec4<f32> {
  if (lp.z < 0.20) { return vec4<f32>(0.0); }
  let fx = lp.x;
  let fy = lp.y;
  let st = i32(style + 0.5);
  let inkCol = vec3<f32>(0.06, 0.06, 0.07);
  var ink = 0.0;

  if (st == 5) {
    if (abs(fx) < 0.27 && abs(fy - 0.09) < 0.075) { return vec4<f32>(inkCol, 1.0); }
    if (abs(fx) < 0.18 && abs(fy + 0.13) < 0.035) {
      let bars = step(0.35, fract((fx + 0.2) * 14.0));
      return vec4<f32>(inkCol, bars);
    }
    return vec4<f32>(0.0);
  }

  if (st == 10) {
    // Scarred Focus: intense half-lidded eyes, firm angled brows, serious mouth, crimson diagonal eye scar
    let ex = abs(fx) - 0.145;
    let ey = fy - 0.085;
    let eyeDist = length(vec2<f32>(ex * 1.40, ey * 1.15));
    let lidY = 0.118 + ex * 0.22;
    let lidMask = 1.0 - smoothstep(lidY - 0.008, lidY + 0.008, fy);
    ink = max(ink, (1.0 - smoothstep(0.048, 0.064, eyeDist)) * lidMask);
    if (abs(ex) < 0.072) { ink = max(ink, 1.0 - smoothstep(0.011, 0.020, abs(fy - lidY))); }

    let browY = fy - (0.132 + abs(fx) * 0.26);
    if (abs(fx) > 0.055 && abs(fx) < 0.235) {
      ink = max(ink, 1.0 - smoothstep(0.016, 0.024, abs(browY)));
    }
    if (abs(fx) < 0.11) {
      ink = max(ink, 1.0 - smoothstep(0.014, 0.024, abs(fy + 0.115)));
    }

    let p = vec2<f32>(fx, fy);
    let sa = vec2<f32>(0.07, 0.21);
    let sb = vec2<f32>(0.22, -0.05);
    let ab = sb - sa;
    let t = clamp(dot(p - sa, ab) / dot(ab, ab), 0.0, 1.0);
    let dMain = length(p - (sa + ab * t));
    let wMain = mix(0.004, 0.019, sin(t * 3.14159));
    var scar = 1.0 - smoothstep(wMain, wMain + 0.010, dMain);

    let perp = vec2<f32>(0.866, 0.500);
    let c1 = sa + ab * 0.28;
    let k1 = clamp(dot(p - c1, perp), -0.032, 0.032);
    scar = max(scar, 1.0 - smoothstep(0.006, 0.014, length(p - (c1 + perp * k1))));
    let c2 = sa + ab * 0.72;
    let k2 = clamp(dot(p - c2, perp), -0.030, 0.030);
    scar = max(scar, 1.0 - smoothstep(0.006, 0.014, length(p - (c2 + perp * k2))));

    let scarCol = vec3<f32>(0.78, 0.11, 0.12);
    let a = scar + ink * (1.0 - scar);
    var rgb = inkCol;
    if (a > 0.001) {
      rgb = (scarCol * scar + inkCol * ink * (1.0 - scar)) / a;
    }
    return vec4<f32>(rgb, a);
  }

  let ex = abs(fx) - 0.145;
  let ey = fy - 0.095;
  if (st == 3 && fx > 0.0) {
    let wArc = fy - 0.09 + (ex * ex) * 4.5;
    if (abs(ex) < 0.085) { ink = max(ink, 1.0 - smoothstep(0.014, 0.024, abs(wArc))); }
  } else if (st == 1) {
    let eyeDist = length(vec2<f32>(ex * 1.35, (ey + 0.01) * 1.35));
    if (fy < 0.115) { ink = max(ink, 1.0 - smoothstep(0.048, 0.062, eyeDist)); }
    if (abs(ex) < 0.075 && abs(fy - 0.125) < 0.016) { ink = 1.0; }
  } else {
    let eyeDist = length(vec2<f32>(ex * 1.45, ey * 0.92));
    ink = max(ink, 1.0 - smoothstep(0.052, 0.068, eyeDist));
  }

  if (st == 2) {
    let browY = fy - (0.19 - abs(fx) * 0.28);
    if (abs(fx) > 0.05 && abs(fx) < 0.24 && abs(browY) < 0.024) { ink = 1.0; }
  }

  if (st == 9) {
    if (abs(fx) > 0.06 && abs(fx) < 0.23 && abs(fy - 0.19) < 0.022) { ink = 1.0; }
  }
  if (st == 8) {
    let sx = abs(fx) - 0.145;
    let sy = fy - 0.095;
    if ((abs(sx) < 0.018 && abs(sy) < 0.09) || (abs(sy) < 0.018 && abs(sx) < 0.09)) { ink = 1.0; }
  }
  if (st == 6) {
    let oDist = length(vec2<f32>(fx * 1.1, (fy + 0.12) * 0.9));
    if (oDist < 0.09 && oDist > 0.05) { ink = 1.0; }
  } else if (st == 7) {
    let w1 = abs(fy + 0.12 - (abs(fx) - 0.07) * (abs(fx) - 0.07) * 5.0);
    if (abs(fx) < 0.16 && w1 < 0.022) { ink = 1.0; }
  } else if (st == 4) {
    let my = fy + 0.09;
    let mDist = length(vec2<f32>(fx * 0.72, my * 1.1));
    if (my < 0.03 && mDist < 0.14) { ink = 1.0; }
  } else if (st == 1) {
    let sm = fy + 0.11 - fx * 0.22;
    if (fx > -0.10 && fx < 0.19) { ink = max(ink, 1.0 - smoothstep(0.016, 0.026, abs(sm))); }
  } else {
    let arcY = fy + 0.03 - (fx * fx) * 1.85;
    if (abs(fx) < 0.21) {
      let smileLine = 1.0 - smoothstep(0.018, 0.030, abs(arcY + 0.12));
      ink = max(ink, smileLine);
    }
  }
  return vec4<f32>(inkCol, ink);
}

fn evalTShirt(lp: vec3<f32>, ln: vec3<f32>, baseCol: vec3<f32>, tid: i32) -> vec3<f32> {
  if (ln.z < 0.7) { return baseCol; }
  let u = lp.x;
  let v = lp.y;
  if (tid == 1) {
    if (abs(u) < 0.30 && abs(v) < 0.30) {
      var c = vec3<f32>(0.97, 0.97, 0.98);
      if (abs(u) > 0.25 || abs(v) > 0.25) { c = vec3<f32>(0.78, 0.16, 0.12); }
      let stem = (u > -0.16 && u < -0.07 && v > -0.20 && v < 0.20);
      let topBar = (u > -0.16 && u < 0.13 && v > 0.12 && v < 0.20);
      let midBar = (u > -0.16 && u < 0.13 && v > -0.02 && v < 0.05);
      let rightLoop = (u > 0.06 && u < 0.14 && v > 0.02 && v < 0.18);
      let leg = (u > -0.03 && u < 0.16 && v < 0.0 && v > -0.20 && abs((u - 0.06) + (v + 0.10) * 0.75) < 0.055);
      if (stem || topBar || midBar || rightLoop || leg) { c = vec3<f32>(0.82, 0.15, 0.11); }
      return c;
    }
  } else if (tid == 2) {
    if (abs(u) < 0.28 && abs(v) < 0.34) {
      var c = vec3<f32>(0.74, 0.12, 0.10);
      if (abs(v) > 0.27) { c = vec3<f32>(0.84, 0.86, 0.90); }
      if (abs(v + u * 0.45) < 0.07) { c = vec3<f32>(0.98, 0.82, 0.20); }
      return c;
    }
  } else if (tid == 3) {
    if (abs(u) < 0.26 && v > -0.30 && v < 0.28) {
      var c = vec3<f32>(0.12, 0.28, 0.58);
      if (abs(u) > 0.22 || v > 0.24 || v < -0.26) { c = vec3<f32>(0.96, 0.78, 0.18); }
      if (abs(u - v) < 0.045 || abs(u + v) < 0.045) { c = vec3<f32>(0.92, 0.95, 0.98); }
      return c;
    }
  } else if (tid == 4) {
    if (abs(u) < 0.38 && abs(v) < 0.38) {
      let cx = floor((u + 0.5) * 6.0);
      let cy = floor((v + 0.5) * 6.0);
      let chk = (cx + cy) - 2.0 * floor((cx + cy) * 0.5);
      if (chk > 0.5) { return vec3<f32>(0.96, 0.96, 0.97); }
      return vec3<f32>(0.08, 0.09, 0.11);
    }
  } else if (tid == 5) {
    var c = vec3<f32>(0.10, 0.11, 0.14);
    if (abs(u) < (v + 0.26) * 0.48 && v > -0.22) { c = vec3<f32>(0.97, 0.97, 0.98); }
    if (abs(u) < 0.11 && abs(v - 0.30) < 0.05) { c = vec3<f32>(0.85, 0.14, 0.12); }
    if (length(vec2<f32>(u, v + 0.04)) < 0.032 || length(vec2<f32>(u, v + 0.18)) < 0.032) { c = vec3<f32>(0.18, 0.20, 0.24); }
    return c;
  } else if (tid == 6) {
    let a = atan2(v, u);
    let r = length(vec2<f32>(u, v));
    let starR = 0.22 + 0.10 * cos(a * 5.0 - 1.57);
    if (r < starR) { return vec3<f32>(0.98, 0.80, 0.16); }
  } else if (tid == 7) {
    if (abs(u) < 0.36 && abs(v) < 0.36) {
      let row = floor((v + 0.5) * 6.0);
      let xOff = (row - 2.0 * floor(row * 0.5)) * 0.5;
      let bx = fract((u + 0.5) * 4.0 + xOff);
      let by = fract((v + 0.5) * 6.0);
      if (bx < 0.09 || by < 0.12) { return vec3<f32>(0.82, 0.82, 0.80); }
      return vec3<f32>(0.76, 0.20, 0.14);
    }
  } else if (tid == 8) {
    if (abs(u) < 0.28 && abs(v) < 0.34) {
      let top = (v > 0.0 && abs(u - v * 0.45 + 0.04) < 0.075);
      let bot = (v <= 0.0 && abs(u - v * 0.45 - 0.04) < 0.075);
      if (top || bot) { return vec3<f32>(0.99, 0.86, 0.15); }
    }
  } else if (tid == 9) {
    if (length(vec2<f32>(u, v - 0.06)) < 0.18) {
      if (length(vec2<f32>(abs(u) - 0.06, v - 0.08)) < 0.04) { return vec3<f32>(0.08, 0.09, 0.11); }
      return vec3<f32>(0.96, 0.96, 0.97);
    }
    if (abs(u) < 0.09 && v > -0.18 && v < -0.05) { return vec3<f32>(0.96, 0.96, 0.97); }
  } else if (tid == 10) {
    if (abs(u) < 0.38 && abs(v) < 0.32) {
      let band = i32(floor((v + 0.32) / 0.128));
      if (band == 0) { return vec3<f32>(0.45, 0.20, 0.72); }
      if (band == 1) { return vec3<f32>(0.10, 0.48, 0.88); }
      if (band == 2) { return vec3<f32>(0.24, 0.76, 0.28); }
      if (band == 3) { return vec3<f32>(0.98, 0.82, 0.18); }
      return vec3<f32>(0.90, 0.20, 0.16);
    }
  } else if (tid == 11) {
    // Crimson O-Yoroi samurai lamellar chestplate
    if (abs(u) < 0.43 && abs(v) < 0.45) {
      var c = vec3<f32>(0.11, 0.10, 0.12);
      let gold = vec3<f32>(0.94, 0.76, 0.22);
      let crimson = vec3<f32>(0.68, 0.10, 0.11);
      let crimsonHi = vec3<f32>(0.84, 0.16, 0.15);

      // 4 rows of crimson lamellar plates (kozane) with top highlights & vertical gold lacing (odoshi)
      if (abs(u) < 0.39 && v >= -0.14 && v < 0.24) {
        let rowFrac = fract((v + 0.14) / 0.095);
        if (rowFrac >= 0.12) {
          c = select(crimson, crimsonHi, rowFrac > 0.80);
          let laceX = fract((u + 0.39) * 9.0);
          if (laceX < 0.18) { c = gold; }
        }
      }

      // Lower armor skirt (kusazuri) below obi with center split
      if (abs(u) < 0.39 && abs(u) > 0.025 && v >= -0.42 && v < -0.24) {
        let skFrac = fract((v + 0.42) / 0.09);
        if (skFrac >= 0.14) {
          c = select(crimson, crimsonHi, skFrac > 0.80);
          let laceX = fract((u + 0.39) * 9.0);
          if (laceX < 0.18) { c = gold; }
        }
      }

      // Golden V-collar (watagami) at top (v > 0.20)
      if (v > 0.20) {
        let vLine = 0.20 + abs(u) * 0.92;
        if (abs(u) < 0.30) {
          if (v > vLine + 0.045) { c = vec3<f32>(0.36, 0.06, 0.07); }
          else if (abs(v - vLine) < 0.045) { c = gold; }
        }
        if (v > 0.34 && abs(u) > 0.24 && abs(u) < 0.40) {
          c = select(gold, crimson, v > 0.37 && v < 0.42 && abs(u) > 0.27 && abs(u) < 0.37);
        }
      }

      // Dark obi waist sash with gold trim and center clasp
      if (v >= -0.24 && v <= -0.14) {
        c = vec3<f32>(0.07, 0.07, 0.09);
        if (v > -0.158 || v < -0.222) { c = gold; }
        if (abs(u) < 0.065 && abs(v + 0.19) < 0.032) { c = gold; }
        if (abs(u) < 0.025 && abs(v + 0.19) < 0.015) { c = crimsonHi; }
      }

      // Crisp circular gold/crimson chest medallion (mon) at (0, 0.08)
      let rMon = length(vec2<f32>(u, v - 0.08));
      if (rMon < 0.115) { c = vec3<f32>(0.08, 0.07, 0.09); }
      if (rMon < 0.102) { c = gold; }
      if (rMon < 0.068) { c = vec3<f32>(0.84, 0.14, 0.14); }
      if (rMon < 0.026) { c = vec3<f32>(0.98, 0.84, 0.32); }

      return c;
    }
  }
  return baseCol;
}

fn sampleShadowPCF(lp: vec4<f32>, texel: f32) -> f32 {
  let proj = lp.xyz / lp.w;
  let uv = vec2<f32>(proj.x * 0.5 + 0.5, 0.5 - proj.y * 0.5);
  let depth = proj.z - 0.0012;
  let inBounds = uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0 && depth >= 0.0 && depth <= 1.0;
  let safeUv = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0));
  let safeDepth = clamp(depth, 0.0, 1.0);
  var sum = 0.0;
  for (var dy: i32 = -1; dy <= 1; dy++) {
    for (var dx: i32 = -1; dx <= 1; dx++) {
      let off = vec2<f32>(f32(dx), f32(dy)) * texel;
      sum += textureSampleCompareLevel(shadowTex, shadowSamp, safeUv + off, safeDepth);
    }
  }
  return select(1.0, sum / 9.0, inBounds);
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
  let matType = i32(in.params.x + 0.5);
  let scale = in.params.yzw;
  var baseCol = in.color.rgb;
  var N = normalize(in.worldNorm);
  var specPower = 48.0;
  var specStrength = 0.34;
  var emissive = 0.0;

  // Compute local brick coordinates & derivative AA in uniform control flow (WGSL requirement!)
  let lx = (in.localPos.x + 0.5) * scale.x;
  let ly = (in.localPos.y + 0.5) * scale.y;
  let lz = (in.localPos.z + 0.5) * scale.z;
  let studFw = max(fwidth(lx), fwidth(lz));
  let studAA = 1.0 - smoothstep(0.18, 0.56, studFw);

  // Material 0: Classic Studded Plastic Brick (top studs, bottom inlets, subtle edge bevels!)
  if (matType == 0) {
    if (in.localNorm.y > 0.9) {
      // Repeating 1-stud circular raised stud grid
      let cell = fract(vec2<f32>(lx, lz)) - vec2<f32>(0.5, 0.5);
      let d = length(cell);
      // Stud cap highlight + bevel rim + base AO ring
      let rim = smoothstep(0.24, 0.32, d) * (1.0 - smoothstep(0.32, 0.39, d)) * studAA;
      let cap = (1.0 - smoothstep(0.27, 0.31, d)) * studAA;
      let ao = 1.0 - 0.24 * smoothstep(0.31, 0.36, d) * (1.0 - smoothstep(0.38, 0.46, d)) * studAA;
      baseCol *= ao;
      baseCol += vec3<f32>(0.045) * cap;
      // Perturb world normal radially on stud rim for crisp glossy plastic specular!
      let dir2 = cell / max(d, 0.001);
      N = normalize(N + vec3<f32>(dir2.x, 0.0, dir2.y) * rim * 0.52);
    } else if (in.localNorm.y < -0.9) {
      // Bottom circular stud inlets
      let cell = fract(vec2<f32>(lx, lz)) - vec2<f32>(0.5, 0.5);
      let d = length(cell);
      let recess = smoothstep(0.24, 0.30, d) * (1.0 - smoothstep(0.30, 0.36, d)) * studAA;
      baseCol *= (1.0 - 0.22 * recess);
    }

    // Subtle classic brick edge bevel highlight
    let edgeX = min(lx, scale.x - lx);
    let edgeY = min(ly, scale.y - ly);
    let edgeZ = min(lz, scale.z - lz);
    var minEdge = 1.0;
    if (abs(in.localNorm.y) > 0.5) { minEdge = min(edgeX, edgeZ); }
    else if (abs(in.localNorm.x) > 0.5) { minEdge = min(edgeY, edgeZ); }
    else { minEdge = min(edgeX, edgeY); }
    let bevel = 1.0 - smoothstep(0.0, 0.11, minEdge);
    baseCol = mix(baseCol, baseCol * 0.86 + vec3<f32>(0.06), bevel * 0.6);
  } else if (matType == 2) {
    // Neon / Translucent Emissive
    emissive = 0.72;
    specStrength = 0.55;
  } else if (matType == 3) {
    // R6 Head with Procedural Classic Smiley Face!
    let face = evalClassicFace(in.localPos, in.params.y);
    baseCol = mix(baseCol, face.rgb, face.a);
    specStrength = 0.40 * (1.0 - face.a * 0.8);
  } else if (matType == 4) {
    // Metallic Truss Ladder cross-bracing pattern
    let u = select(lx, lz, abs(in.localNorm.x) > 0.5);
    let fU = fract(u * 0.5);
    let fY = fract(ly * 0.5);
    let border = min(min(fU, 1.0 - fU), min(fY, 1.0 - fY));
    let diag = min(abs(fU - fY), abs(fU + fY - 1.0));
    let bar = 1.0 - smoothstep(0.08, 0.13, min(border, diag * 0.85));
    baseCol = mix(baseCol * 0.35, baseCol * 1.45 + vec3<f32>(0.18), bar);
    specPower = 64.0;
    specStrength = 0.48;
  } else if (matType >= 7 && matType <= 10) {
    // Classic surfaces on top/bottom faces: 7 Inlet, 8 Weld, 9 Glue, 10 Universal (keep in sync with WebGL2)
    if (abs(in.localNorm.y) > 0.9) {
      let cell = fract(vec2<f32>(lx, lz)) - vec2<f32>(0.5);
      let d = length(cell);
      var shade = 0.0;
      if (matType == 7) {
        shade = 0.30 * (1.0 - smoothstep(0.26, 0.31, d)) + 0.12 * smoothstep(0.26, 0.31, d) * (1.0 - smoothstep(0.31, 0.36, d));
      } else if (matType == 8) {
        var w = vec2<f32>(lx * 2.0, lz * 4.0);
        w.x += (floor(w.y) - 2.0 * floor(w.y * 0.5)) * 0.5;
        let f = fract(w);
        shade = 0.28 * (1.0 - smoothstep(0.08, 0.14, min(f.x, 1.0 - f.x)) * smoothstep(0.10, 0.18, min(f.y, 1.0 - f.y)));
      } else if (matType == 9) {
        let g1 = fract((lx + lz) * 1.5);
        let g2 = fract((lx - lz) * 1.5);
        shade = 0.24 * (1.0 - smoothstep(0.06, 0.13, min(min(g1, 1.0 - g1), min(g2, 1.0 - g2))));
      } else {
        let rim = smoothstep(0.24, 0.32, d) * (1.0 - smoothstep(0.32, 0.39, d));
        shade = 0.30 * (1.0 - smoothstep(0.12, 0.17, d));
        let dir2 = cell / max(d, 0.001);
        N = normalize(N + vec3<f32>(dir2.x, 0.0, dir2.y) * rim * 0.52 * studAA);
      }
      baseCol *= 1.0 - shade * studAA;
    }
  } else if (matType == 6) {
    baseCol = evalTShirt(in.localPos, in.localNorm, baseCol, i32(in.params.y + 0.5));
  } else if (matType == 5) {
    // SpawnLocation Decal on top face!
    if (in.localNorm.y > 0.7) {
      let p = in.localPos.xz * 2.0;
      let d = length(p);
      let ring = smoothstep(0.55, 0.62, d) * (1.0 - smoothstep(0.75, 0.82, d));
      let ang = atan2(p.y, p.x);
      let rays = pow(abs(cos(ang * 4.0)), 6.0) * (1.0 - smoothstep(0.15, 0.56, d));
      let center = 1.0 - smoothstep(0.14, 0.20, d);
      let decal = clamp(ring + rays * 0.85 + center, 0.0, 1.0);
      baseCol = mix(baseCol, vec3<f32>(0.98, 0.99, 1.0), decal * 0.88);
    }
  }

  // Sun & Hemisphere Classic Daytime Lighting (punchy vibrant plastic contrast!)
  let L = normalize(frame.sunDir.xyz);
  let V = normalize(frame.camPos.xyz - in.worldPos);
  let H = normalize(L + V);
  let ndotl = max(dot(N, L), 0.0);
  let shadow = sampleShadowPCF(in.lightPos, frame.sunDir.w);

  // Dynamic hemisphere ambient + directional sun key + lightning flash boost
  let hemi = N.y * 0.5 + 0.5;
  let ambTint = frame.skyZenith.w;
  let flash = frame.fogColor.w;
  let ambient = mix(vec3<f32>(0.18, 0.22, 0.30), vec3<f32>(0.34, 0.43, 0.56), hemi) * ambTint + vec3<f32>(flash * 0.45);
  let sunCol = frame.sunColor.xyz;
  let spec = pow(max(dot(N, H), 0.0), specPower) * specStrength * shadow * step(0.01, ndotl);

  var lit = baseCol * (ambient + sunCol * ndotl * shadow * 0.88) + sunCol * spec;

  // Dynamic MAT_NEON point lights (up to 16 nearest emissive bricks)
  let plCount = i32(frame.pointLightInfo.x + 0.5);
  for (var pi: i32 = 0; pi < 16; pi = pi + 1) {
    if (pi >= plCount) { break; }
    let plP = frame.pointLightPos[pi];
    let plC = frame.pointLightCol[pi];
    let toL = plP.xyz - in.worldPos;
    let d2 = dot(toL, toL);
    let r2 = plP.w * plP.w;
    if (d2 < r2 && d2 > 0.0001) {
      let d = sqrt(d2);
      let pL = toL / d;
      let atten = clamp(1.0 - d / plP.w, 0.0, 1.0);
      let smoothAtten = atten * atten * plC.w;
      let pNdotL = max(dot(N, pL), 0.18);
      lit = lit + baseCol * plC.rgb * pNdotL * smoothAtten;
    }
  }

  lit = mix(lit, baseCol * 1.15, emissive);

  // Dynamic atmospheric distance fog (clear day -> dense blizzard/storm/sandstorm)
  let dist = length(frame.camPos.xyz - in.worldPos);
  let fogDens = frame.skyHorizon.w;
  let fogStart = mix(155.0, 28.0, fogDens);
  let fogRange = mix(280.0, 95.0, fogDens);
  let fogMax = mix(0.65, 0.90, fogDens);
  let fogAmt = clamp((dist - fogStart) / fogRange, 0.0, fogMax);
  let fogCol = clamp(frame.fogColor.xyz + vec3<f32>(flash * 0.35), vec3<f32>(0.0), vec3<f32>(1.0));
  lit = mix(lit, fogCol, fogAmt);

  // Crisp BrickColor response without washing out primary BrickColors
  let finalRgb = clamp(pow(clamp(lit, vec3<f32>(0.0), vec3<f32>(1.35)), vec3<f32>(0.96)), vec3<f32>(0.0), vec3<f32>(1.0));
  return vec4<f32>(finalRgb, in.color.a);
}
`;

export const WGSL_SKY = /* wgsl */ `
${WGSL_COMMON}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;

struct SkyOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs_sky(@builtin(vertex_index) vid: u32) -> SkyOut {
  var pts = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0)
  );
  let p = pts[vid];
  var out: SkyOut;
  out.pos = vec4<f32>(p, 0.9999, 1.0);
  out.ndc = p;
  return out;
}

fn hash2(p: vec2<f32>) -> f32 {
  let h = dot(p, vec2<f32>(127.1, 311.7));
  return fract(sin(h) * 43758.5453123);
}

fn noise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash2(i);
  let b = hash2(i + vec2<f32>(1.0, 0.0));
  let c = hash2(i + vec2<f32>(0.0, 1.0));
  let d = hash2(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn fbm(p: vec2<f32>) -> f32 {
  var v = 0.0;
  var amp = 0.5;
  var pos = p;
  for (var i = 0; i < 4; i++) {
    v += amp * noise2(pos);
    pos = pos * 2.04 + vec2<f32>(17.3, 9.1);
    amp *= 0.5;
  }
  return v;
}

@fragment
fn fs_sky(in: SkyOut) -> @location(0) vec4<f32> {
  let farClip = frame.invViewProj * vec4<f32>(in.ndc, 1.0, 1.0);
  let worldPt = farClip.xyz / farClip.w;
  let dir = normalize(worldPt - frame.camPos.xyz);

  // Dynamic atmospheric sky gradient
  let h = clamp(dir.y, -0.2, 1.0);
  let zenith = frame.skyZenith.xyz;
  let horizon = frame.skyHorizon.xyz;
  let below = mix(horizon, zenith * 0.75, 0.35);
  var sky = select(mix(horizon, zenith, pow(max(h, 0.0001), 0.58)), mix(horizon, below, clamp(-h * 4.0, 0.0, 1.0)), h < 0.0);

  // Procedural drifting clouds tinted by atmosphere
  if (dir.y > 0.03) {
    let t = frame.camPos.w * 0.015;
    let cloudUV = dir.xz / (dir.y + 0.18) * 1.45 + vec2<f32>(t, t * 0.4);
    let c = fbm(cloudUV);
    let cloudMask = smoothstep(0.50, 0.74, c) * smoothstep(0.03, 0.22, dir.y);
    let cloudLo = mix(horizon * 0.85, vec3<f32>(0.85, 0.91, 0.98), 0.35 * frame.skyZenith.w);
    let cloudHi = mix(horizon * 1.05, vec3<f32>(1.0, 1.0, 0.98), 0.55 * frame.skyZenith.w);
    let cloudShade = mix(cloudLo, cloudHi, smoothstep(0.54, 0.78, c));
    sky = mix(sky, cloudShade, cloudMask * 0.90);
  }

  // Sun Disc & Halo + Lightning Flash Boost
  let sunD = normalize(frame.sunDir.xyz);
  let sdot = max(dot(dir, sunD), 0.0);
  let sunVis = clamp(frame.skyZenith.w * (1.0 - frame.skyHorizon.w * 0.6), 0.15, 1.0);
  sky += frame.sunColor.xyz * pow(sdot, 22.0) * 0.26 * sunVis;
  sky += mix(frame.sunColor.xyz, vec3<f32>(1.0), 0.5) * smoothstep(0.9972, 0.9990, sdot) * 1.1 * sunVis;
  sky += vec3<f32>(frame.fogColor.w * 0.45);

  return vec4<f32>(clamp(sky, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
`;

interface GPUMeshBuf {
  vb: GPUBuffer;
  ib: GPUBuffer;
  indexCount: number;
}

export class WebGPURenderer implements IRenderer {
  public readonly backend = 'WebGPU' as const;
  public readonly tier: GraphicsTier;
  public readonly zeroToOneDepth = true;

  private device: GPUDevice;
  private ctx: GPUCanvasContext;
  private format: GPUTextureFormat;
  private sampleCount: number;
  private shadowRes: number;
  private maxTexDim: number;
  private width = 1280;
  private height = 720;
  private lost = false;

  private depthTex: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private msaaTex: GPUTexture | null = null;
  private msaaView: GPUTextureView | null = null;
  private shadowTex: GPUTexture;
  private shadowView: GPUTextureView;
  private shadowSamp: GPUSampler;

  private frameUniformBuf: GPUBuffer;
  private readonly frameUniformData = new Float32Array(204); // 3 mat4 (48) + 7 vec4 (28) + 32 vec4 pointLights (128) = 204 floats (816 bytes)

  private instBrickOpaqueBuf: GPUBuffer;
  private instBrickTranspBuf: GPUBuffer;
  private instWedgeOpaqueBuf: GPUBuffer;
  private instWedgeTranspBuf: GPUBuffer;
  private instHeadBuf: GPUBuffer;
  private instSphereBuf: GPUBuffer;
  private instSwordBuf: GPUBuffer;
  private instPropBufs: GPUBuffer[];
  private meshProps: GPUMeshBuf[];
  private shadowBG_Props: GPUBindGroup[];
  private mainBG_Props: GPUBindGroup[];

  private meshBrick: GPUMeshBuf;
  private meshWedge: GPUMeshBuf;
  private meshHead: GPUMeshBuf;
  private meshSphere: GPUMeshBuf;
  private meshSword: GPUMeshBuf;

  private shadowPipe: GPURenderPipeline;
  private opaquePipe: GPURenderPipeline;
  private transpPipe: GPURenderPipeline;
  private skyPipe: GPURenderPipeline;

  private shadowBG_Brick: GPUBindGroup;
  private shadowBG_Wedge: GPUBindGroup;
  private shadowBG_Head: GPUBindGroup;
  private shadowBG_Sphere: GPUBindGroup;
  private shadowBG_Sword: GPUBindGroup;
  private mainBG_Brick: GPUBindGroup;
  private mainBG_Transp: GPUBindGroup;
  private mainBG_Wedge: GPUBindGroup;
  private mainBG_WedgeTransp: GPUBindGroup;
  private mainBG_Head: GPUBindGroup;
  private mainBG_Sphere: GPUBindGroup;
  private mainBG_Sword: GPUBindGroup;
  private skyBG: GPUBindGroup;

  // Preallocated render pass descriptors (zero per-frame JS allocations!)
  private readonly shadowPassDesc: GPURenderPassDescriptor;
  private readonly mainColorAtt: GPURenderPassColorAttachment;
  private readonly mainDepthAtt: GPURenderPassDepthStencilAttachment;
  private readonly mainPassDesc: GPURenderPassDescriptor;

  // GPU Timestamp Query support
  private hasTimestamps = false;
  private querySet: GPUQuerySet | null = null;
  private resolveBuf: GPUBuffer | null = null;
  private readBufs: GPUBuffer[] = [];
  private readPending: boolean[] = [false, false];
  private readIdx = 0;
  private lastGpuTimeMs = 0;
  private lastDrawCalls = 0;
  private lastInstances = 0;

  private constructor(
    device: GPUDevice,
    ctx: GPUCanvasContext,
    format: GPUTextureFormat,
    hasTimestamps: boolean,
    isFallback: boolean,
    sampleCount: number,
    shadowRes: number,
    maxTexDim: number,
    shadowPipe: GPURenderPipeline,
    opaquePipe: GPURenderPipeline,
    transpPipe: GPURenderPipeline,
    skyPipe: GPURenderPipeline,
    onDeviceLost?: (reason: string) => void
  ) {
    this.device = device;
    this.ctx = ctx;
    this.format = format;
    this.hasTimestamps = hasTimestamps;
    this.tier = isFallback ? 'webgpu-fallback' : 'webgpu-hw';
    this.sampleCount = sampleCount;
    this.shadowRes = shadowRes;
    this.maxTexDim = maxTexDim;
    this.shadowPipe = shadowPipe;
    this.opaquePipe = opaquePipe;
    this.transpPipe = transpPipe;
    this.skyPipe = skyPipe;

    if (device.lost) {
      device.lost.then((info) => {
        if (this.lost) return;
        this.lost = true;
        onDeviceLost?.(info?.message || info?.reason || 'device-lost');
      }).catch(() => {
        this.lost = true;
      });
    }

    device.addEventListener?.('uncapturederror', (ev) => {
      if (this.lost) return;
      console.error('[Roadblocks WebGPU] Uncaptured GPU error:', ev.error?.message || ev);
      this.lost = true;
      onDeviceLost?.(ev.error?.message || 'uncaptured-error');
    });

    this.frameUniformBuf = device.createBuffer({
      size: this.frameUniformData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const mkInst = (count: number) =>
      device.createBuffer({
        size: count * INSTANCE_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

    this.instBrickOpaqueBuf = mkInst(MAX_BRICK_INST);
    this.instBrickTranspBuf = mkInst(MAX_TRANSP_INST);
    this.instWedgeOpaqueBuf = mkInst(MAX_WEDGE_INST);
    this.instWedgeTranspBuf = mkInst(MAX_WEDGE_TRANSP_INST);
    this.instHeadBuf = mkInst(MAX_HEAD_INST);
    this.instSphereBuf = mkInst(MAX_SPHERE_INST);
    this.instSwordBuf = mkInst(MAX_SWORD_INST);

    this.meshBrick = this.uploadMesh(buildBeveledBrickMesh());
    this.meshWedge = this.uploadMesh(buildWedgeMesh());
    this.meshHead = this.uploadMesh(buildR6HeadMesh());
    this.meshSphere = this.uploadMesh(buildSphereMesh());
    this.meshSword = this.uploadMesh(buildLinkedSwordMesh());
    this.meshProps = buildPropMeshes().map((m) => this.uploadMesh(m));
    this.instPropBufs = this.meshProps.map(() => mkInst(MAX_PROP_INST));

    this.shadowTex = device.createTexture({
      size: [this.shadowRes, this.shadowRes],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowView = this.shadowTex.createView();
    this.shadowSamp = device.createSampler({
      compare: 'less-equal',
      magFilter: 'linear',
      minFilter: 'linear',
    });

    const mkShadowBG = (instBuf: GPUBuffer) =>
      device.createBindGroup({
        layout: this.shadowPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.frameUniformBuf } },
          { binding: 1, resource: { buffer: instBuf } },
        ],
      });

    const mkMainBG = (pipe: GPURenderPipeline, instBuf: GPUBuffer) =>
      device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.frameUniformBuf } },
          { binding: 1, resource: { buffer: instBuf } },
          { binding: 2, resource: this.shadowView },
          { binding: 3, resource: this.shadowSamp },
        ],
      });

    this.shadowBG_Brick = mkShadowBG(this.instBrickOpaqueBuf);
    this.shadowBG_Wedge = mkShadowBG(this.instWedgeOpaqueBuf);
    this.shadowBG_Head = mkShadowBG(this.instHeadBuf);
    this.shadowBG_Sphere = mkShadowBG(this.instSphereBuf);
    this.shadowBG_Sword = mkShadowBG(this.instSwordBuf);
    this.mainBG_Brick = mkMainBG(this.opaquePipe, this.instBrickOpaqueBuf);
    this.mainBG_Transp = mkMainBG(this.transpPipe, this.instBrickTranspBuf);
    this.mainBG_Wedge = mkMainBG(this.opaquePipe, this.instWedgeOpaqueBuf);
    this.mainBG_WedgeTransp = mkMainBG(this.transpPipe, this.instWedgeTranspBuf);
    this.mainBG_Head = mkMainBG(this.opaquePipe, this.instHeadBuf);
    this.mainBG_Sphere = mkMainBG(this.opaquePipe, this.instSphereBuf);
    this.mainBG_Sword = mkMainBG(this.opaquePipe, this.instSwordBuf);
    this.shadowBG_Props = this.instPropBufs.map((b) => mkShadowBG(b));
    this.mainBG_Props = this.instPropBufs.map((b) => mkMainBG(this.opaquePipe, b));
    this.skyBG = device.createBindGroup({
      layout: this.skyPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.frameUniformBuf } }],
    });

    if (this.hasTimestamps) {
      this.querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
      this.resolveBuf = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      for (let i = 0; i < 2; i++) {
        this.readBufs.push(
          device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
          })
        );
      }
    }

    // Preallocate pass descriptors once (mutated in-place every frame)
    this.shadowPassDesc = {
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.shadowView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    };
    this.mainColorAtt = {
      view: this.shadowView, // replaced in render()
      clearValue: { r: 0.45, g: 0.72, b: 0.96, a: 1.0 },
      loadOp: 'clear',
      storeOp: this.sampleCount > 1 ? 'discard' : 'store',
    };
    this.mainDepthAtt = {
      view: this.shadowView, // replaced in resize()
      depthClearValue: 1.0,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
    };
    this.mainPassDesc = {
      colorAttachments: [this.mainColorAtt],
      depthStencilAttachment: this.mainDepthAtt,
      ...(this.hasTimestamps && this.querySet
        ? {
            timestampWrites: {
              querySet: this.querySet,
              beginningOfPassWriteIndex: 0,
              endOfPassWriteIndex: 1,
            },
          }
        : {}),
    };
  }

  private static async checkShader(name: string, mod: GPUShaderModule): Promise<boolean> {
    if (!mod.getCompilationInfo) return true;
    const info = await mod.getCompilationInfo();
    let ok = true;
    for (const msg of info.messages) {
      if (msg.type === 'error') {
        ok = false;
        console.error(`[Roadblocks WebGPU] WGSL error in ${name} (L${msg.lineNum ?? '?'}): ${msg.message}`);
      }
    }
    return ok;
  }

  private static async buildValidatedPipelines(
    device: GPUDevice,
    format: GPUTextureFormat,
    shadowMod: GPUShaderModule,
    mainMod: GPUShaderModule,
    skyMod: GPUShaderModule,
    sampleCount: number
  ): Promise<{
    shadowPipe: GPURenderPipeline;
    opaquePipe: GPURenderPipeline;
    transpPipe: GPURenderPipeline;
    skyPipe: GPURenderPipeline;
  } | null> {
    const vLayout: GPUVertexBufferLayout = {
      arrayStride: 32,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
      ],
    };

    device.pushErrorScope?.('validation');
    const shadowPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: shadowMod, entryPoint: 'vs_shadow', buffers: [vLayout] },
      primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'back' },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 2,
        depthBiasSlopeScale: 2.0,
      },
    });
    const opaquePipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: mainMod, entryPoint: 'vs_main', buffers: [vLayout] },
      fragment: { module: mainMod, entryPoint: 'fs_main', targets: [{ format }] },
      primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: sampleCount },
    });
    const transpPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: mainMod, entryPoint: 'vs_main', buffers: [vLayout] },
      fragment: {
        module: mainMod,
        entryPoint: 'fs_main',
        targets: [{
          format,
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' },
      multisample: { count: sampleCount },
    });
    const skyPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: skyMod, entryPoint: 'vs_sky' },
      fragment: { module: skyMod, entryPoint: 'fs_sky', targets: [{ format }] },
      primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: { count: sampleCount },
    });

    const err = device.popErrorScope ? await device.popErrorScope() : null;
    if (err) {
      console.warn(`[Roadblocks WebGPU] Pipeline validation failed (${sampleCount}x MSAA):`, err.message);
      return null;
    }
    return { shadowPipe, opaquePipe, transpPipe, skyPipe };
  }

  public static async create(
    canvas: HTMLCanvasElement,
    onDeviceLost?: (reason: string) => void
  ): Promise<WebGPURenderer | null> {
    if (!navigator.gpu) return null;
    let device: GPUDevice | null = null;
    try {
      // Multi-tier WebGPU adapter negotiation (BEFORE touching canvas.getContext so WebGL2 remains possible!)
      let isFallback = false;
      let adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) adapter = await navigator.gpu.requestAdapter({ powerPreference: 'low-power' });
      if (!adapter) adapter = await navigator.gpu.requestAdapter();
      if (!adapter) {
        adapter = await navigator.gpu.requestAdapter({ forceFallbackAdapter: true });
        isFallback = true;
      }
      if (!adapter) return null;
      if (adapter.isFallbackAdapter) isFallback = true;

      // Negotiate optional timestamp-query cleanly (retry without optional features if driver rejects)
      let hasTimestamps = adapter.features.has('timestamp-query');
      if (hasTimestamps) {
        try {
          device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] });
        } catch {
          hasTimestamps = false;
          device = null;
        }
      }
      if (!device) {
        device = await adapter.requestDevice();
      }

      const format = navigator.gpu.getPreferredCanvasFormat();

      // Compile & explicitly validate all 3 WGSL shaders BEFORE locking canvas to 'webgpu'
      device.pushErrorScope?.('validation');
      const shadowMod = device.createShaderModule({ code: WGSL_SHADOW });
      const mainMod = device.createShaderModule({ code: WGSL_MAIN });
      const skyMod = device.createShaderModule({ code: WGSL_SKY });
      const [sOk, mOk, kOk] = await Promise.all([
        this.checkShader('WGSL_SHADOW', shadowMod),
        this.checkShader('WGSL_MAIN', mainMod),
        this.checkShader('WGSL_SKY', skyMod),
      ]);
      const shaderScopeErr = device.popErrorScope ? await device.popErrorScope() : null;
      if (!sOk || !mOk || !kOk || shaderScopeErr) {
        if (shaderScopeErr) console.error('[Roadblocks WebGPU] Shader scope error:', shaderScopeErr.message);
        device.destroy?.();
        return null;
      }

      // Validate 4x MSAA pipelines first on hardware GPUs, then gracefully retry 1x MSAA
      let sampleCount = isFallback ? 1 : 4;
      let pipes = await this.buildValidatedPipelines(device, format, shadowMod, mainMod, skyMod, sampleCount);
      if (!pipes && sampleCount > 1) {
        sampleCount = 1;
        pipes = await this.buildValidatedPipelines(device, format, shadowMod, mainMod, skyMod, 1);
      }
      if (!pipes) {
        device.destroy?.();
        return null;
      }

      // Only NOW lock canvas to 'webgpu' context after every shader & pipeline has passed validation!
      const ctx = canvas.getContext('webgpu') as unknown as GPUCanvasContext | null;
      if (!ctx) {
        device.destroy?.();
        return null;
      }

      try {
        ctx.configure({ device, format, alphaMode: 'opaque' });
      } catch {
        ctx.configure({ device, format, alphaMode: 'premultiplied' });
      }

      const maxTexDim = Math.max(1024, Math.min(8192, adapter.limits?.maxTextureDimension2D ?? 8192));
      const shadowRes = Math.min(DEFAULT_SHADOW_RES, maxTexDim, isFallback ? 1024 : DEFAULT_SHADOW_RES);

      const r = new WebGPURenderer(
        device, ctx, format, hasTimestamps, isFallback, sampleCount, shadowRes, maxTexDim,
        pipes.shadowPipe, pipes.opaquePipe, pipes.transpPipe, pipes.skyPipe,
        onDeviceLost
      );
      r.resize(canvas.width || 1280, canvas.height || 720);
      return r;
    } catch (err) {
      console.warn('[Roadblocks WebGPU] Init failed, falling back:', err);
      device?.destroy?.();
      return null;
    }
  }

  private uploadMesh(m: MeshData): GPUMeshBuf {
    const vb = this.device.createBuffer({
      size: m.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(vb, 0, m.vertices);

    const ibSize = (m.indices.byteLength + 3) & ~3;
    const ib = this.device.createBuffer({
      size: ibSize,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    const padded = new Uint16Array(ibSize / 2);
    padded.set(m.indices);
    this.device.queue.writeBuffer(ib, 0, padded);

    return { vb, ib, indexCount: m.indexCount };
  }

  public resize(width: number, height: number): void {
    if (this.lost) return;
    const w = Math.max(1, Math.min(this.maxTexDim, Math.floor(width)));
    const h = Math.max(1, Math.min(this.maxTexDim, Math.floor(height)));
    if (w === this.width && h === this.height && this.depthTex) return;
    this.width = w;
    this.height = h;
    this.depthTex?.destroy();
    this.msaaTex?.destroy();
    this.depthTex = this.device.createTexture({
      size: [w, h],
      format: 'depth24plus',
      sampleCount: this.sampleCount,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.depthView = this.depthTex.createView();
    this.mainDepthAtt.view = this.depthView;

    if (this.sampleCount > 1) {
      this.msaaTex = this.device.createTexture({
        size: [w, h],
        format: this.format,
        sampleCount: this.sampleCount,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this.msaaView = this.msaaTex.createView();
    } else {
      this.msaaTex = null;
      this.msaaView = null;
    }
  }

  public render(
    viewProj: Float32Array,
    invViewProj: Float32Array,
    lightViewProj: Float32Array,
    camX: number, camY: number, camZ: number,
    simTime: number,
    batches: RenderBatches,
    atmosphere: Readonly<AtmosphereState> = DEFAULT_ATMOSPHERE
  ): void {
    if (this.lost) return;
    // Acquire swapchain texture first and guarantee MSAA/depth attachments match its exact dimensions!
    const swapTex = this.ctx.getCurrentTexture();
    const sw = swapTex.width || this.width;
    const sh = swapTex.height || this.height;
    if (sw <= 0 || sh <= 0) return;
    if (!this.depthTex || sw !== this.width || sh !== this.height) {
      this.resize(sw, sh);
    }

    // Pack frame uniforms into preallocated Float32Array
    const u = this.frameUniformData;
    u.set(viewProj, 0);
    u.set(invViewProj, 16);
    u.set(lightViewProj, 32);
    u[48] = camX; u[49] = camY; u[50] = camZ; u[51] = simTime;
    u[52] = 0.45; u[53] = 0.78; u[54] = 0.42; u[55] = 1.0 / this.shadowRes;
    u[56] = atmosphere.skyZenith[0]; u[57] = atmosphere.skyZenith[1]; u[58] = atmosphere.skyZenith[2]; u[59] = atmosphere.ambientTint;
    u[60] = atmosphere.skyHorizon[0]; u[61] = atmosphere.skyHorizon[1]; u[62] = atmosphere.skyHorizon[2]; u[63] = atmosphere.fogDensity;
    u[64] = atmosphere.fogColor[0]; u[65] = atmosphere.fogColor[1]; u[66] = atmosphere.fogColor[2]; u[67] = atmosphere.flashBoost;
    u[68] = atmosphere.sunColor[0]; u[69] = atmosphere.sunColor[1]; u[70] = atmosphere.sunColor[2]; u[71] = 1.0;
    u[72] = batches.pointLightCount; u[73] = 0; u[74] = 0; u[75] = 0;
    u.set(batches.pointLightPos, 76);
    u.set(batches.pointLightCol, 140);
    this.device.queue.writeBuffer(this.frameUniformBuf, 0, u.buffer, u.byteOffset, u.byteLength);

    // Upload only active instance ranges (ZERO .subarray() allocations via 5-arg writeBuffer!)
    if (batches.brickOpaqueCount > 0) {
      this.device.queue.writeBuffer(
        this.instBrickOpaqueBuf, 0,
        batches.brickOpaque.buffer, batches.brickOpaque.byteOffset,
        batches.brickOpaqueCount * INSTANCE_BYTES
      );
    }
    if (batches.brickTranspCount > 0) {
      this.device.queue.writeBuffer(
        this.instBrickTranspBuf, 0,
        batches.brickTransp.buffer, batches.brickTransp.byteOffset,
        batches.brickTranspCount * INSTANCE_BYTES
      );
    }
    if (batches.wedgeOpaqueCount > 0) {
      this.device.queue.writeBuffer(
        this.instWedgeOpaqueBuf, 0,
        batches.wedgeOpaque.buffer, batches.wedgeOpaque.byteOffset,
        batches.wedgeOpaqueCount * INSTANCE_BYTES
      );
    }
    if (batches.wedgeTranspCount > 0) {
      this.device.queue.writeBuffer(
        this.instWedgeTranspBuf, 0,
        batches.wedgeTransp.buffer, batches.wedgeTransp.byteOffset,
        batches.wedgeTranspCount * INSTANCE_BYTES
      );
    }
    if (batches.headCount > 0) {
      this.device.queue.writeBuffer(
        this.instHeadBuf, 0,
        batches.heads.buffer, batches.heads.byteOffset,
        batches.headCount * INSTANCE_BYTES
      );
    }
    if (batches.sphereCount > 0) {
      this.device.queue.writeBuffer(
        this.instSphereBuf, 0,
        batches.spheres.buffer, batches.spheres.byteOffset,
        batches.sphereCount * INSTANCE_BYTES
      );
    }
    if (batches.swordCount > 0) {
      this.device.queue.writeBuffer(
        this.instSwordBuf, 0,
        batches.swords.buffer, batches.swords.byteOffset,
        batches.swordCount * INSTANCE_BYTES
      );
    }

    for (let k = 0; k < this.meshProps.length; k++) {
      const n = batches.propCount[k];
      if (n > 0) this.device.queue.writeBuffer(this.instPropBufs[k], 0, batches.props[k].buffer, batches.props[k].byteOffset, n * INSTANCE_BYTES);
    }

    const enc = this.device.createCommandEncoder();
    let draws = 0;

    // 1. Directional Sun Shadow Pass (bricks, R6 heads, spheres, swords)
    const sp = enc.beginRenderPass(this.shadowPassDesc);
    sp.setPipeline(this.shadowPipe);
    if (batches.brickOpaqueCount > 0) {
      sp.setBindGroup(0, this.shadowBG_Brick);
      sp.setVertexBuffer(0, this.meshBrick.vb);
      sp.setIndexBuffer(this.meshBrick.ib, 'uint16');
      sp.drawIndexed(this.meshBrick.indexCount, batches.brickOpaqueCount);
      draws++;
    }
    if (batches.wedgeOpaqueCount > 0) {
      sp.setBindGroup(0, this.shadowBG_Wedge);
      sp.setVertexBuffer(0, this.meshWedge.vb);
      sp.setIndexBuffer(this.meshWedge.ib, 'uint16');
      sp.drawIndexed(this.meshWedge.indexCount, batches.wedgeOpaqueCount);
      draws++;
    }
    if (batches.headCount > 0) {
      sp.setBindGroup(0, this.shadowBG_Head);
      sp.setVertexBuffer(0, this.meshHead.vb);
      sp.setIndexBuffer(this.meshHead.ib, 'uint16');
      sp.drawIndexed(this.meshHead.indexCount, batches.headCount);
      draws++;
    }
    if (batches.sphereCount > 0) {
      sp.setBindGroup(0, this.shadowBG_Sphere);
      sp.setVertexBuffer(0, this.meshSphere.vb);
      sp.setIndexBuffer(this.meshSphere.ib, 'uint16');
      sp.drawIndexed(this.meshSphere.indexCount, batches.sphereCount);
      draws++;
    }
    if (batches.swordCount > 0) {
      sp.setBindGroup(0, this.shadowBG_Sword);
      sp.setVertexBuffer(0, this.meshSword.vb);
      sp.setIndexBuffer(this.meshSword.ib, 'uint16');
      sp.drawIndexed(this.meshSword.indexCount, batches.swordCount);
      draws++;
    }
    for (let k = 0; k < this.meshProps.length; k++) {
      const n = batches.propCount[k];
      if (n <= 0) continue;
      sp.setBindGroup(0, this.shadowBG_Props[k]);
      sp.setVertexBuffer(0, this.meshProps[k].vb);
      sp.setIndexBuffer(this.meshProps[k].ib, 'uint16');
      sp.drawIndexed(this.meshProps[k].indexCount, n);
      draws++;
    }
    sp.end();

    // 2. Main Color + Depth Pass (with optional GPU timestamp queries, preallocated descriptor)
    const swapView = swapTex.createView();
    if (this.msaaView) {
      this.mainColorAtt.view = this.msaaView;
      this.mainColorAtt.resolveTarget = swapView;
    } else {
      this.mainColorAtt.view = swapView;
      delete this.mainColorAtt.resolveTarget;
    }

    this.mainColorAtt.clearValue = { r: atmosphere.skyHorizon[0], g: atmosphere.skyHorizon[1], b: atmosphere.skyHorizon[2], a: 1.0 };
    const rp = enc.beginRenderPass(this.mainPassDesc);

    // Opaque instanced meshes
    rp.setPipeline(this.opaquePipe);
    if (batches.brickOpaqueCount > 0) {
      rp.setBindGroup(0, this.mainBG_Brick);
      rp.setVertexBuffer(0, this.meshBrick.vb);
      rp.setIndexBuffer(this.meshBrick.ib, 'uint16');
      rp.drawIndexed(this.meshBrick.indexCount, batches.brickOpaqueCount);
      draws++;
    }
    if (batches.wedgeOpaqueCount > 0) {
      rp.setBindGroup(0, this.mainBG_Wedge);
      rp.setVertexBuffer(0, this.meshWedge.vb);
      rp.setIndexBuffer(this.meshWedge.ib, 'uint16');
      rp.drawIndexed(this.meshWedge.indexCount, batches.wedgeOpaqueCount);
      draws++;
    }
    if (batches.headCount > 0) {
      rp.setBindGroup(0, this.mainBG_Head);
      rp.setVertexBuffer(0, this.meshHead.vb);
      rp.setIndexBuffer(this.meshHead.ib, 'uint16');
      rp.drawIndexed(this.meshHead.indexCount, batches.headCount);
      draws++;
    }
    if (batches.sphereCount > 0) {
      rp.setBindGroup(0, this.mainBG_Sphere);
      rp.setVertexBuffer(0, this.meshSphere.vb);
      rp.setIndexBuffer(this.meshSphere.ib, 'uint16');
      rp.drawIndexed(this.meshSphere.indexCount, batches.sphereCount);
      draws++;
    }
    if (batches.swordCount > 0) {
      rp.setBindGroup(0, this.mainBG_Sword);
      rp.setVertexBuffer(0, this.meshSword.vb);
      rp.setIndexBuffer(this.meshSword.ib, 'uint16');
      rp.drawIndexed(this.meshSword.indexCount, batches.swordCount);
      draws++;
    }
    for (let k = 0; k < this.meshProps.length; k++) {
      const n = batches.propCount[k];
      if (n <= 0) continue;
      rp.setBindGroup(0, this.mainBG_Props[k]);
      rp.setVertexBuffer(0, this.meshProps[k].vb);
      rp.setIndexBuffer(this.meshProps[k].ib, 'uint16');
      rp.drawIndexed(this.meshProps[k].indexCount, n);
      draws++;
    }

    // Procedural Daytime Skybox Clouds
    rp.setPipeline(this.skyPipe);
    rp.setBindGroup(0, this.skyBG);
    rp.draw(3);
    draws++;

    // Translucent neon portals, acid flood, wedges, & explosion particles
    if (batches.brickTranspCount > 0 || batches.wedgeTranspCount > 0) {
      rp.setPipeline(this.transpPipe);
      if (batches.brickTranspCount > 0) {
        rp.setBindGroup(0, this.mainBG_Transp);
        rp.setVertexBuffer(0, this.meshBrick.vb);
        rp.setIndexBuffer(this.meshBrick.ib, 'uint16');
        rp.drawIndexed(this.meshBrick.indexCount, batches.brickTranspCount);
        draws++;
      }
      if (batches.wedgeTranspCount > 0) {
        rp.setBindGroup(0, this.mainBG_WedgeTransp);
        rp.setVertexBuffer(0, this.meshWedge.vb);
        rp.setIndexBuffer(this.meshWedge.ib, 'uint16');
        rp.drawIndexed(this.meshWedge.indexCount, batches.wedgeTranspCount);
        draws++;
      }
    }
    rp.end();

    // Resolve GPU timestamp queries asynchronously into double-buffered staging slot
    const curSlot = this.readIdx;
    let triggerRead = false;
    if (this.hasTimestamps && this.querySet && this.resolveBuf && !this.readPending[curSlot]) {
      enc.resolveQuerySet(this.querySet, 0, 2, this.resolveBuf, 0);
      enc.copyBufferToBuffer(this.resolveBuf, 0, this.readBufs[curSlot], 0, 16);
      this.readPending[curSlot] = true;
      triggerRead = true;
      this.readIdx = (curSlot + 1) & 1;
    }

    this.device.queue.submit([enc.finish()]);

    if (triggerRead) {
      const buf = this.readBufs[curSlot];
      buf.mapAsync(GPUMapMode.READ).then(() => {
        const times = new BigInt64Array(buf.getMappedRange());
        const diffNs = Number(times[1] - times[0]);
        if (diffNs > 0 && diffNs < 5e8) {
          this.lastGpuTimeMs = diffNs / 1e6;
        }
        buf.unmap();
        this.readPending[curSlot] = false;
      }).catch(() => {
        this.readPending[curSlot] = false;
      });
    }

    this.lastDrawCalls = draws;
    this.lastInstances =
      batches.brickOpaqueCount +
      batches.brickTranspCount +
      batches.wedgeOpaqueCount +
      batches.wedgeTranspCount +
      batches.headCount +
      batches.sphereCount +
      batches.swordCount +
      batches.propCount.reduce((a, b) => a + b, 0);
  }

  public getStats(): RendererStats {
    return {
      backend: 'WebGPU',
      tier: this.tier,
      gpuTimeMs: this.lastGpuTimeMs,
      hasTimestampQueries: this.hasTimestamps,
      msaaSamples: this.sampleCount,
      shadowRes: this.shadowRes,
      drawCalls: this.lastDrawCalls,
      instances: this.lastInstances,
    };
  }

  public dispose(): void {
    this.lost = true;
    this.depthTex?.destroy();
    this.msaaTex?.destroy();
    this.shadowTex.destroy();
    this.frameUniformBuf.destroy();
    this.instBrickOpaqueBuf.destroy();
    this.instBrickTranspBuf.destroy();
    this.instWedgeOpaqueBuf.destroy();
    this.instWedgeTranspBuf.destroy();
    this.instHeadBuf.destroy();
    this.instSphereBuf.destroy();
    this.instSwordBuf.destroy();
    this.meshBrick.vb.destroy();
    this.meshBrick.ib.destroy();
    this.meshWedge.vb.destroy();
    this.meshWedge.ib.destroy();
    this.meshHead.vb.destroy();
    this.meshHead.ib.destroy();
    this.meshSphere.vb.destroy();
    this.meshSphere.ib.destroy();
    this.meshSword.vb.destroy();
    this.meshSword.ib.destroy();
    for (const b of this.instPropBufs) b.destroy();
    for (const m of this.meshProps) { m.vb.destroy(); m.ib.destroy(); }
    this.querySet?.destroy();
    this.resolveBuf?.destroy();
    for (const b of this.readBufs) b.destroy();
    this.ctx.unconfigure?.();
    this.device.destroy?.();
  }
}
