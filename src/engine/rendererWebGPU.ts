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
  buildPropMeshes,
  buildWedgeMesh,
  type MeshData,
} from './meshes';
import { DEFAULT_ATMOSPHERE, type AtmosphereState } from './atmosphere';
import {
  LIVE_DECAL_ATLAS_H,
  LIVE_DECAL_ATLAS_W,
  getLiveDecalAtlasPixels,
  getLiveDecalAtlasVersion,
} from './liveDecals';
import {
  RenderBatches,
  INSTANCE_FLOATS,
  INSTANCE_BYTES,
  MAX_BRICK_INST,
  MAX_TRANSP_INST,
  MAX_HEAD_INST,
  MAX_SPHERE_INST,
  MAX_SPHERE_TRANSP_INST,
  MAX_CYL_TRANSP_INST,
  MAX_CW_TRANSP_INST,
  MAX_PROP_INST,
  MAX_WEDGE_INST,
  MAX_WEDGE_TRANSP_INST,
  PROP_CYL,
  PROP_CORNER_WEDGE,
  PROP_MESH_COUNT,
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
  readonly shadowRes: number;
  resize(width: number, height: number): void;
  render(
    viewProj: Float32Array,
    invViewProj: Float32Array,
    lightViewProj: Float32Array,
    camX: number, camY: number, camZ: number,
    simTime: number,
    batches: RenderBatches,
    atmosphere?: Readonly<AtmosphereState>,
    lightViewProjFar?: Float32Array
  ): void;
  getStats(): RendererStats;
  dispose(): void;
}

const DEFAULT_SHADOW_RES = 2048;

type GPURenderPassEncoderExt = GPURenderPassEncoder & {
  drawIndexed(indexCount: number, instanceCount?: number, firstIndex?: number, baseVertex?: number, firstInstance?: number): void;
};

type GPUCommandEncoderExt = GPUCommandEncoder & {
  copyTextureToTexture?(
    source: { texture: GPUTexture },
    destination: { texture: GPUTexture },
    copySize: { width: number; height: number }
  ): void;
};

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
  lightViewProjFar: mat4x4<f32>,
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
  let wp = model * vec4<f32>(in.pos, 1.0) + vec4<f32>(frame.pointLightInfo.z, 0.0, frame.pointLightInfo.w, 0.0);
  return frame.lightViewProj * wp;
}

@vertex
fn vs_shadow_far(in: VSIn) -> @builtin(position) vec4<f32> {
  let inst = instances[in.instIdx];
  let model = mat4x4<f32>(inst.m0, inst.m1, inst.m2, inst.m3);
  let wp = model * vec4<f32>(in.pos, 1.0) + vec4<f32>(frame.pointLightInfo.z, 0.0, frame.pointLightInfo.w, 0.0);
  return frame.lightViewProjFar * wp;
}
`;

export const WGSL_MAIN = /* wgsl */ `
${WGSL_COMMON}

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> instances: array<InstanceData>;
@group(0) @binding(2) var shadowTex: texture_depth_2d;
@group(0) @binding(3) var shadowSamp: sampler_comparison;
@group(0) @binding(4) var liveDecalTex: texture_2d<f32>;
@group(0) @binding(5) var liveDecalSamp: sampler;

fn sampleLiveDecal(slot: i32, nx: f32, ny: f32) -> vec4<f32> {
  let col = f32(slot - (slot / 16) * 16);
  let row = f32(slot / 16);
  let tx = clamp(nx, 0.5 / 128.0, 127.5 / 128.0);
  let ty = clamp(ny, 0.5 / 128.0, 127.5 / 128.0);
  return textureSampleLevel(liveDecalTex, liveDecalSamp, vec2<f32>((col + tx) / 16.0, (row + ty) / 7.0), 0.0);
}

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
  @location(6) lightPos: vec3<f32>,
  @location(7) tanX: vec3<f32>,
  @location(8) tanZ: vec3<f32>,
  @location(9) lightPosFar: vec3<f32>,
};

@vertex
fn vs_main(in: VSIn) -> VSOut {
  let inst = instances[in.instIdx];
  let model = mat4x4<f32>(inst.m0, inst.m1, inst.m2, inst.m3);
  let wp = model * vec4<f32>(in.pos, 1.0) + vec4<f32>(frame.pointLightInfo.z, 0.0, frame.pointLightInfo.w, 0.0);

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
  // Normal offset bias avoids shadow acne on plastic studs/faces; orthographic cascades have w == 1
  let lp0 = (frame.lightViewProj * vec4<f32>(wp.xyz + wn * 0.14, 1.0)).xyz;
  out.lightPos = vec3<f32>(lp0.x * 0.5 + 0.5, 0.5 - lp0.y * 0.5, lp0.z);
  let lp1 = (frame.lightViewProjFar * vec4<f32>(wp.xyz + wn * 0.28, 1.0)).xyz;
  out.lightPosFar = vec3<f32>(lp1.x * 0.5 + 0.5, 0.5 - lp1.y * 0.5, lp1.z);
  out.tanX = rx;
  out.tanZ = rz;
  return out;
}

fn evalClassicFace(lp: vec3<f32>, style: f32) -> vec4<f32> {
  if (lp.z < 0.20) { return vec4<f32>(0.0); }
  let fx = lp.x;
  let fy = lp.y;
  let st = i32(style + 0.5);
  if (st >= 200 && st <= 255) {
    if (abs(fx) > 0.35 || abs(fy) > 0.35) { return vec4<f32>(0.0); }
    let s = sampleLiveDecal(st - 200, (fx + 0.35) / 0.70, (fy + 0.35) / 0.70);
    if (s.a <= 0.004) { return vec4<f32>(0.0); }
    return vec4<f32>(s.rgb / max(s.a, 0.004), s.a);
  }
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

  if (st == 11) {
    // Poker Face: smoothstep half-lidded horizontal eyes, straight steady brows, calm mouth with subtle right-corner smirk
    let ex = abs(fx) - 0.145;
    let ey = fy - 0.085;
    let eyeDist = length(vec2<f32>(ex * 1.40, ey * 1.15));
    let lidY = 0.106;
    let lidMask = 1.0 - smoothstep(lidY - 0.008, lidY + 0.008, fy);
    ink = max(ink, (1.0 - smoothstep(0.048, 0.064, eyeDist)) * lidMask);
    if (abs(ex) < 0.074) { ink = max(ink, 1.0 - smoothstep(0.011, 0.020, abs(fy - lidY))); }

    if (abs(fx) > 0.055 && abs(fx) < 0.23) {
      ink = max(ink, 1.0 - smoothstep(0.015, 0.024, abs(fy - 0.168)));
    }
    let mouthY = -0.115 + max(0.0, fx - 0.04) * 0.28;
    if (abs(fx) < 0.135) {
      ink = max(ink, 1.0 - smoothstep(0.013, 0.023, abs(fy - mouthY)));
    }
    return vec4<f32>(inkCol, ink);
  }

  if (st == 12) {
    // Gold Tooth Grin: cheerful eyes, arched brows, wide open grin with white teeth and gleaming solid-gold tooth (premultiplied Porter-Duff over)
    let ex = abs(fx) - 0.145;
    let ey = fy - 0.095;
    let eyeDist = length(vec2<f32>(ex * 1.45, ey * 0.92));
    ink = max(ink, 1.0 - smoothstep(0.052, 0.068, eyeDist));

    let browArc = 0.185 + 0.018 - (ex * ex) * 2.8;
    if (abs(fx) > 0.055 && abs(fx) < 0.235) {
      ink = max(ink, 1.0 - smoothstep(0.013, 0.022, abs(fy - browArc)));
    }

    let my = fy + 0.095;
    let mDist = length(vec2<f32>(fx * 0.68, my * 1.15));
    let topCut = 1.0 - smoothstep(0.022, 0.034, my);
    let mouthOuter = (1.0 - smoothstep(0.135, 0.150, mDist)) * topCut;
    let mouthInner = (1.0 - smoothstep(0.114, 0.128, mDist)) * (1.0 - smoothstep(0.010, 0.022, my));

    var outA = max(ink, mouthOuter);
    var outRGB = inkCol * outA;

    let teethBand = smoothstep(-0.048, -0.036, my) * mouthInner;
    let teethCol = vec3<f32>(0.97, 0.96, 0.93);
    outRGB = teethCol * teethBand + outRGB * (1.0 - teethBand);
    outA = teethBand + outA * (1.0 - teethBand);

    let goldX = smoothstep(0.026, 0.034, fx) * (1.0 - smoothstep(0.096, 0.104, fx));
    let goldA = teethBand * goldX;
    let goldHi = smoothstep(0.036, 0.046, fx) * (1.0 - smoothstep(0.068, 0.078, fx)) * smoothstep(-0.025, 0.005, my);
    let goldCol = mix(vec3<f32>(0.96, 0.78, 0.18), vec3<f32>(1.0, 0.92, 0.48), goldHi);
    outRGB = goldCol * goldA + outRGB * (1.0 - goldA);
    outA = goldA + outA * (1.0 - goldA);

    var finalRGB = inkCol;
    if (outA > 0.001) {
      finalRGB = outRGB / outA;
    }
    return vec4<f32>(finalRGB, outA);
  }

  if (st == 13) {
    // Cyber HUD Eyes: dark defined eye backing, cyan targeting reticle rings + 4 reticle ticks + bright pupil, sleek tech brows, confident slight smirk
    let ex = abs(fx) - 0.145;
    let ey = fy - 0.092;
    let eyeDist = length(vec2<f32>(ex * 1.12, ey * 1.12));
    let eyeBg = 1.0 - smoothstep(0.080, 0.092, eyeDist);

    if (abs(fx) > 0.055 && abs(fx) < 0.235) {
      ink = max(ink, 1.0 - smoothstep(0.013, 0.022, abs(fy - 0.205)));
    }
    let smY = -0.105 + max(0.0, fx - 0.02) * 0.24 + (fx * fx) * 1.35;
    if (fx > -0.145 && fx < 0.165) {
      ink = max(ink, 1.0 - smoothstep(0.014, 0.024, abs(fy - smY)));
    }

    var outA = max(ink, eyeBg);
    var outRGB = inkCol * outA;

    let ring = 1.0 - smoothstep(0.007, 0.015, abs(eyeDist - 0.062));
    let tickH = (1.0 - smoothstep(0.006, 0.012, abs(ey))) * smoothstep(0.040, 0.048, abs(ex)) * (1.0 - smoothstep(0.074, 0.084, abs(ex)));
    let tickV = (1.0 - smoothstep(0.006, 0.012, abs(ex))) * smoothstep(0.040, 0.048, abs(ey)) * (1.0 - smoothstep(0.074, 0.084, abs(ey)));
    let pupil = 1.0 - smoothstep(0.018, 0.028, eyeDist);
    let hudA = clamp(max(max(ring, max(tickH, tickV)), pupil), 0.0, 1.0);
    let hudCol = mix(vec3<f32>(0.10, 0.92, 1.0), vec3<f32>(0.75, 0.98, 1.0), pupil);
    outRGB = hudCol * hudA + outRGB * (1.0 - hudA);
    outA = hudA + outA * (1.0 - hudA);

    var finalRGB = inkCol;
    if (outA > 0.001) {
      finalRGB = outRGB / outA;
    }
    return vec4<f32>(finalRGB, outA);
  }

  if (st == 14) {
    // Alien Starlight: large glossy dark almond eyes tilted outward, bright mint-green + white starlight glints in upper-inner quadrant, small curious smile
    let ex = abs(fx) - 0.148;
    let ey = fy - 0.082;
    let ax = ex * 0.94 + ey * 0.34;
    let ay = -ex * 0.34 + ey * 0.94;
    let eyeDist = length(vec2<f32>(ax * 0.92, ay * 1.48));
    let eyeA = 1.0 - smoothstep(0.082, 0.096, eyeDist);

    let arcY = fy + 0.118 - (fx * fx) * 2.4;
    if (abs(fx) < 0.095) {
      ink = max(ink, 1.0 - smoothstep(0.012, 0.022, abs(arcY)));
    }

    var outA = max(ink, eyeA);
    var outRGB = inkCol * outA;

    let gx = ex + 0.024;
    let gy = ey - 0.024;
    let mintA = (1.0 - smoothstep(0.022, 0.034, length(vec2<f32>(gx, gy)))) * eyeA;
    let mint2A = (1.0 - smoothstep(0.010, 0.018, length(vec2<f32>(ex - 0.034, ey + 0.018)))) * eyeA;
    let totMint = max(mintA, mint2A);
    let mintCol = vec3<f32>(0.45, 1.0, 0.72);
    outRGB = mintCol * totMint + outRGB * (1.0 - totMint);
    outA = totMint + outA * (1.0 - totMint);

    let whiteA = (1.0 - smoothstep(0.010, 0.018, length(vec2<f32>(gx + 0.004, gy - 0.004)))) * eyeA;
    let whiteCol = vec3<f32>(0.95, 1.0, 0.98);
    outRGB = whiteCol * whiteA + outRGB * (1.0 - whiteA);
    outA = whiteA + outA * (1.0 - whiteA);

    var finalRGB = inkCol;
    if (outA > 0.001) {
      finalRGB = outRGB / outA;
    }
    return vec4<f32>(finalRGB, outA);
  }

  if (st == 15) {
    // Arcane Runic Eyes: serene almond eyes in inkCol, glowing amethyst irises, golden inner runic ring, crisp white sparkle, graceful brows, calm smile
    let ex = abs(fx) - 0.148;
    let ey = fy - 0.082;
    let ax = ex * 0.98 + ey * 0.18;
    let ay = -ex * 0.18 + ey * 0.98;
    let eyeDist = length(vec2<f32>(ax * 0.95, ay * 1.45));
    let eyeA = 1.0 - smoothstep(0.072, 0.086, eyeDist);

    let browY = fy - (0.186 - (ex * ex) * 3.8 + ex * 0.06);
    if (abs(ex) < 0.088) {
      ink = max(ink, 1.0 - smoothstep(0.011, 0.020, abs(browY)));
    }
    let smileY = fy + 0.122 - (fx * fx) * 1.9;
    if (abs(fx) < 0.145) {
      ink = max(ink, 1.0 - smoothstep(0.013, 0.023, abs(smileY)));
    }

    var outA = max(ink, eyeA);
    var outRGB = inkCol * outA;

    let irisR = length(vec2<f32>(ex, ey));
    let irisA = (1.0 - smoothstep(0.044, 0.056, irisR)) * eyeA;
    let irisCol = vec3<f32>(0.68, 0.28, 1.0);
    outRGB = irisCol * irisA + outRGB * (1.0 - irisA);
    outA = irisA + outA * (1.0 - irisA);

    let ringA = (1.0 - smoothstep(0.006, 0.012, abs(irisR - 0.030))) * eyeA;
    let runeCross = (1.0 - smoothstep(0.005, 0.010, min(abs(ex), abs(ey)))) * (1.0 - smoothstep(0.036, 0.044, irisR)) * smoothstep(0.014, 0.020, irisR) * eyeA;
    let goldA = max(ringA, runeCross);
    let goldCol = vec3<f32>(1.0, 0.86, 0.30);
    outRGB = goldCol * goldA + outRGB * (1.0 - goldA);
    outA = goldA + outA * (1.0 - goldA);

    let pupilA = (1.0 - smoothstep(0.012, 0.018, irisR)) * eyeA;
    outRGB = inkCol * pupilA + outRGB * (1.0 - pupilA);
    outA = pupilA + outA * (1.0 - pupilA);

    let sparkA = (1.0 - smoothstep(0.010, 0.017, length(vec2<f32>(ex + 0.020, ey - 0.018)))) * eyeA;
    let whiteCol = vec3<f32>(0.98, 0.99, 1.0);
    outRGB = whiteCol * sparkA + outRGB * (1.0 - sparkA);
    outA = sparkA + outA * (1.0 - sparkA);

    var finalRGB = inkCol;
    if (outA > 0.001) {
      finalRGB = outRGB / outA;
    }
    return vec4<f32>(finalRGB, outA);
  }

  if (st == 16) {
    // Goblin Mischief: lively narrowed eyes, mischievous arched brows, wide trickster grin with 2 crisp little white triangular fangs
    let ex = abs(fx) - 0.145;
    let ey = fy - 0.075;
    let ax = ex * 0.96 - ey * 0.28;
    let ay = ex * 0.28 + ey * 0.96;
    let eyeDist = length(vec2<f32>(ax * 0.88, ay * 1.85));
    let eyeA = 1.0 - smoothstep(0.064, 0.078, eyeDist);

    let browY = fy - (0.168 + ex * 0.36 - (ex * ex) * 3.2);
    if (abs(ex) < 0.095) {
      ink = max(ink, 1.0 - smoothstep(0.014, 0.024, abs(browY)));
    }

    let grinTop = -0.078 + (fx * fx) * 1.45;
    let grinBot = -0.155 + (fx * fx) * 2.85;
    let grinA = smoothstep(grinBot - 0.010, grinBot + 0.006, fy)
      * (1.0 - smoothstep(grinTop - 0.006, grinTop + 0.010, fy))
      * (1.0 - smoothstep(0.220, 0.240, abs(fx)));
    let lipA = (1.0 - smoothstep(0.010, 0.018, abs(fy - grinTop))) * (1.0 - smoothstep(0.225, 0.245, abs(fx)));
    ink = max(ink, max(grinA, lipA));

    var outA = max(ink, eyeA);
    var outRGB = inkCol * outA;

    let glintA = (1.0 - smoothstep(0.010, 0.017, length(vec2<f32>(ex + 0.022, ey - 0.008)))) * eyeA;
    let glintCol = vec3<f32>(0.98, 0.99, 1.0);
    outRGB = glintCol * glintA + outRGB * (1.0 - glintA);
    outA = glintA + outA * (1.0 - glintA);

    let fangX = abs(fx) - 0.085;
    let ft = (grinTop + 0.002 - fy) / 0.058;
    let fw = max(0.0, 0.028 * (1.0 - ft));
    let fangInY = smoothstep(-0.08, 0.08, ft) * (1.0 - smoothstep(0.92, 1.08, ft));
    let fangInX = 1.0 - smoothstep(max(0.0, fw - 0.005), fw + 0.005, abs(fangX));
    let fangA = fangInY * fangInX * grinA;
    let fangCol = vec3<f32>(0.97, 0.96, 0.93);
    outRGB = fangCol * fangA + outRGB * (1.0 - fangA);
    outA = fangA + outA * (1.0 - fangA);

    var finalRGB = inkCol;
    if (outA > 0.001) {
      finalRGB = outRGB / outA;
    }
    return vec4<f32>(finalRGB, outA);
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
  if (tid >= 200 && tid <= 255) {
    let s = sampleLiveDecal(56 + (tid - 200), u + 0.5, v + 0.5);
    return baseCol * (1.0 - s.a) + s.rgb;
  }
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
  } else if (tid == 12) {
    // Saloon Dealer Vest: full front coverage burgundy waistcoat, white V-shirt, dark lapels, black bow tie, 3 gold buttons, gold watch chain
    var c = vec3<f32>(0.46, 0.09, 0.15);
    let darkVest = vec3<f32>(0.24, 0.05, 0.08);
    let gold = vec3<f32>(0.96, 0.78, 0.20);
    if (v < -0.42) { c = darkVest; }
    let vEdge = (v + 0.12) * 0.56;
    if (v > -0.10 && abs(u) < vEdge + 0.075) { c = darkVest; }
    if (v > -0.06 && abs(u) < vEdge) { c = vec3<f32>(0.96, 0.95, 0.92); }
    if (v <= -0.06 && abs(u) < 0.012) { c = darkVest; }
    if (u > 0.18 && u < 0.38 && abs(v + 0.18) < 0.016) { c = darkVest; }
    if (abs(u) < 0.12 && abs(v - 0.30) < (0.022 + abs(u) * 0.32)) { c = vec3<f32>(0.08, 0.08, 0.10); }
    if (abs(u) < 0.028 && abs(v - 0.30) < 0.028) { c = vec3<f32>(0.15, 0.15, 0.18); }
    if (length(vec2<f32>(u, v + 0.10)) < 0.026 || length(vec2<f32>(u, v + 0.22)) < 0.026 || length(vec2<f32>(u, v + 0.34)) < 0.026) { c = gold; }
    let chainY = -0.29 + (u - 0.14) * (u - 0.14) * 3.8;
    if (u > 0.0 && u < 0.29 && abs(v - chainY) < 0.013) { c = vec3<f32>(0.98, 0.84, 0.30); }
    return c;
  } else if (tid == 13) {
    // Golden Horseshoe on stitched saddle leather badge
    if (abs(u) < 0.38 && abs(v) < 0.38) {
      var c = vec3<f32>(0.36, 0.20, 0.10);
      if (abs(u) > 0.345 || abs(v) > 0.345) { c = vec3<f32>(0.22, 0.12, 0.06); }
      let stitchH = abs(abs(v) - 0.325) < 0.010 && abs(u) < 0.335 && fract((u + 0.5) * 14.0) < 0.55;
      let stitchV = abs(abs(u) - 0.325) < 0.010 && abs(v) < 0.335 && fract((v + 0.5) * 14.0) < 0.55;
      if (stitchH || stitchV) { c = vec3<f32>(0.86, 0.68, 0.24); }
      let r = length(vec2<f32>(u, v - 0.02));
      let arc = (v <= 0.02 && r > 0.135 && r < 0.235);
      let arms = (v > 0.02 && v < 0.20 && abs(u) > 0.135 && abs(u) < 0.235);
      let heels = (v >= 0.18 && v < 0.225 && abs(u) > 0.125 && abs(u) < 0.245);
      if (arc || arms || heels) {
        c = vec3<f32>(0.92, 0.72, 0.16);
        let hi = (v <= 0.02 && r > 0.170 && r < 0.200) || (v > 0.02 && v < 0.20 && abs(u) > 0.170 && abs(u) < 0.200);
        if (hi) { c = vec3<f32>(1.0, 0.88, 0.38); }
      }
      if (length(vec2<f32>(abs(u) - 0.185, v - 0.12)) < 0.020 || length(vec2<f32>(abs(u) - 0.185, v - 0.01)) < 0.020 || length(vec2<f32>(abs(u) - 0.135, v + 0.11)) < 0.020) {
        c = vec3<f32>(0.14, 0.09, 0.05);
      }
      return c;
    }
  } else if (tid == 14) {
    // Gold Rush Nugget in steel prospector's pan with 3 sparkles
    let r = length(vec2<f32>(u, v));
    if (r < 0.34) {
      var c = vec3<f32>(0.28, 0.31, 0.36);
      if (r > 0.30) { c = vec3<f32>(0.56, 0.60, 0.65); }
      else if (r > 0.22) {
        c = vec3<f32>(0.38, 0.42, 0.47);
        if (abs(r - 0.26) < 0.012) { c = vec3<f32>(0.24, 0.27, 0.31); }
      } else if (abs(r - 0.20) < 0.010) {
        c = vec3<f32>(0.46, 0.50, 0.56);
      }
      let nug = length(vec2<f32>(u * 1.1, v * 1.25)) < 0.125
        || length(vec2<f32>((u + 0.07) * 1.3, (v + 0.03) * 1.3)) < 0.085
        || length(vec2<f32>((u - 0.08) * 1.3, (v - 0.02) * 1.3)) < 0.080
        || length(vec2<f32>((u - 0.01) * 1.4, (v - 0.07) * 1.4)) < 0.075;
      if (nug) {
        c = vec3<f32>(0.90, 0.68, 0.12);
        if (u - v < -0.02) { c = vec3<f32>(1.0, 0.86, 0.28); }
        else if (u - v > 0.05) { c = vec3<f32>(0.72, 0.50, 0.08); }
      }
      let s1 = (abs(u + 0.11) < 0.010 && abs(v - 0.13) < 0.055) || (abs(v - 0.13) < 0.010 && abs(u + 0.11) < 0.055);
      let s2 = (abs(u - 0.14) < 0.010 && abs(v - 0.09) < 0.045) || (abs(v - 0.09) < 0.010 && abs(u - 0.14) < 0.045);
      let s3 = (abs(u - 0.05) < 0.009 && abs(v + 0.14) < 0.040) || (abs(v + 0.14) < 0.009 && abs(u - 0.05) < 0.040);
      if (s1 || s2 || s3) { c = vec3<f32>(1.0, 0.98, 0.82); }
      return c;
    }
  } else if (tid == 15) {
    // Saloon Swinging Doors: dark timber frame, top nameplate, twin louvered batwing doors, wrought-iron hinges
    if (abs(u) < 0.38 && abs(v) < 0.39) {
      var c = vec3<f32>(0.24, 0.14, 0.08);
      if (abs(u) < 0.33 && v > -0.35 && v < 0.25) { c = vec3<f32>(0.10, 0.07, 0.05); }
      if (abs(u) < 0.33 && v >= 0.27 && v < 0.36) {
        c = vec3<f32>(0.42, 0.24, 0.11);
        if (abs(u) > 0.305 || v < 0.285 || v > 0.345) { c = vec3<f32>(0.92, 0.74, 0.22); }
        if (abs(u) < 0.22 && abs(v - 0.315) < 0.014) { c = vec3<f32>(0.96, 0.80, 0.28); }
      }
      if (abs(u) > 0.025 && abs(u) < 0.32) {
        let topEdge = 0.20 - max(0.0, 0.16 - abs(u)) * 0.45;
        let botEdge = -0.28 + max(0.0, 0.14 - abs(u)) * 0.25;
        if (v > botEdge && v < topEdge) {
          c = vec3<f32>(0.64, 0.40, 0.20);
          if (abs(u) > 0.065 && abs(u) < 0.28 && v > botEdge + 0.045 && v < topEdge - 0.045) {
            c = select(vec3<f32>(0.56, 0.34, 0.16), vec3<f32>(0.36, 0.21, 0.10), fract((v + 0.5) * 20.0) < 0.32);
          }
        }
      }
      if (abs(u) > 0.275 && abs(u) < 0.355 && (abs(v - 0.09) < 0.022 || abs(v + 0.15) < 0.022)) {
        c = vec3<f32>(0.09, 0.09, 0.11);
      }
      return c;
    }
  } else if (tid == 16) {
    // TNT Dynamite Bundle: 3 red sticks, 2 black straps, cream TNT label, curved fuse, yellow/orange starburst spark
    if (abs(u) < 0.36 && abs(v) < 0.42) {
      var hit = false;
      var c = baseCol;
      let inStick = (v > -0.34 && v < 0.18) && ((u > -0.23 && u < -0.09) || (u > -0.07 && u < 0.07) || (u > 0.09 && u < 0.23));
      if (inStick) {
        hit = true;
        var centerX = 0.0;
        if (u < -0.08) { centerX = -0.16; }
        else if (u > 0.08) { centerX = 0.16; }
        c = select(vec3<f32>(0.74, 0.13, 0.10), vec3<f32>(0.90, 0.22, 0.16), abs(u - centerX) < 0.026);
        if (v > 0.15 || v < -0.31) { c = vec3<f32>(0.52, 0.09, 0.07); }
      }
      if (abs(u) < 0.245 && ((v > -0.25 && v < -0.18) || (v > 0.06 && v < 0.13))) {
        hit = true;
        c = vec3<f32>(0.09, 0.09, 0.11);
      }
      if (abs(u) < 0.235 && v > -0.15 && v < 0.03) {
        hit = true;
        c = vec3<f32>(0.95, 0.91, 0.80);
        if (abs(u) > 0.22 || v < -0.135 || v > 0.015) { c = vec3<f32>(0.20, 0.16, 0.12); }
        let t1 = (u > -0.19 && u < -0.09 && v > -0.032 && v < -0.006) || (abs(u + 0.14) < 0.016 && v > -0.115 && v < -0.006);
        let nL = (u > -0.055 && u < -0.028 && v > -0.115 && v < -0.006);
        let nR = (u > 0.028 && u < 0.055 && v > -0.115 && v < -0.006);
        let nD = (u > -0.045 && u < 0.045 && v > -0.115 && v < -0.006 && abs(u * 1.15 + (v + 0.06) * 0.85) < 0.018);
        let t2 = (u > 0.09 && u < 0.19 && v > -0.032 && v < -0.006) || (abs(u - 0.14) < 0.016 && v > -0.115 && v < -0.006);
        if (t1 || nL || nR || nD || t2) { c = vec3<f32>(0.10, 0.08, 0.08); }
      }
      let fuseX = (v - 0.18) * (v - 0.18) * 5.6;
      if (v >= 0.18 && v <= 0.32 && abs(u - fuseX) < 0.018) {
        hit = true;
        c = vec3<f32>(0.72, 0.58, 0.36);
      }
      let sp = vec2<f32>(u - 0.11, v - 0.32);
      let sr = length(sp);
      let cross1 = (abs(sp.x) < 0.016 && abs(sp.y) < 0.085) || (abs(sp.y) < 0.016 && abs(sp.x) < 0.085);
      let cross2 = (abs(sp.x - sp.y) < 0.018 && sr < 0.065) || (abs(sp.x + sp.y) < 0.018 && sr < 0.065);
      if (sr < 0.038) {
        hit = true;
        c = vec3<f32>(1.0, 0.96, 0.55);
      } else if (cross1 || cross2) {
        hit = true;
        c = vec3<f32>(1.0, 0.52, 0.10);
      }
      if (hit) { return c; }
    }
  } else if (tid == 17) {
    // EVA Spacesuit Chest: full front white orbital suit, metallic neck collar, titanium harness straps, central telemetry control unit & blue-gold mission patch
    var c = vec3<f32>(0.91, 0.93, 0.96);
    if (v < -0.40) { c = vec3<f32>(0.76, 0.80, 0.86); }
    if (abs(v + 0.40) < 0.012 || abs(v - 0.26) < 0.010) { c = vec3<f32>(0.68, 0.72, 0.78); }
    // Titanium harness straps + chest buckles
    if (abs(abs(u) - 0.26) < 0.048) {
      c = vec3<f32>(0.46, 0.50, 0.56);
      if (abs(abs(u) - 0.26) > 0.036) { c = vec3<f32>(0.28, 0.32, 0.38); }
      if (abs(v - 0.14) < 0.035) { c = vec3<f32>(0.72, 0.76, 0.82); }
    }
    // Upper metallic collar ring
    if (v > 0.37 && abs(u) < 0.24) {
      c = vec3<f32>(0.54, 0.58, 0.64);
      if (v > 0.43 && abs(u) < 0.19) { c = vec3<f32>(0.22, 0.25, 0.30); }
    }
    // Central EVA chest control unit
    if (abs(u) < 0.19 && v > -0.24 && v < 0.14) {
      c = vec3<f32>(0.78, 0.82, 0.88);
      if (abs(u) > 0.165 || v < -0.215 || v > 0.115) { c = vec3<f32>(0.26, 0.30, 0.36); }
      // Cyan telemetry screen with bars
      if (u > -0.14 && u < 0.14 && v > 0.00 && v < 0.095) {
        c = vec3<f32>(0.06, 0.22, 0.30);
        if (fract((u + 0.5) * 26.0) < 0.45 && v > 0.02 && v < 0.075) { c = vec3<f32>(0.16, 0.94, 1.0); }
        if (abs(v - 0.048) < 0.009) { c = vec3<f32>(0.55, 0.98, 1.0); }
      }
      // Red, blue, yellow telemetry buttons
      if (v > -0.11 && v < -0.04) {
        if (u > -0.13 && u < -0.06) { c = vec3<f32>(0.92, 0.20, 0.18); }
        else if (u > -0.035 && u < 0.035) { c = vec3<f32>(0.18, 0.52, 0.96); }
        else if (u > 0.06 && u < 0.13) { c = vec3<f32>(0.98, 0.80, 0.16); }
      }
      // Lower vent bar
      if (abs(u) < 0.13 && v > -0.19 && v < -0.14) {
        c = select(vec3<f32>(0.38, 0.42, 0.48), vec3<f32>(0.14, 0.17, 0.22), fract((u + 0.5) * 32.0) < 0.45);
      }
    }
    // Circular blue-and-gold orbital mission patch on upper-right chest
    let pr = length(vec2<f32>(u - 0.31, v - 0.31));
    if (pr < 0.088) {
      c = vec3<f32>(0.96, 0.78, 0.20);
      if (pr < 0.070) {
        c = vec3<f32>(0.10, 0.24, 0.58);
        if (abs(pr - 0.042) < 0.009 && v - 0.31 > -0.02) { c = vec3<f32>(0.96, 0.78, 0.20); }
        if (length(vec2<f32>(u - 0.31, v - 0.31)) < 0.020) { c = vec3<f32>(0.98, 0.90, 0.45); }
      }
    }
    return c;
  } else if (tid == 18) {
    // Arc Reactor Core: dark titanium circular chassis, segmented cyan outer ring, glowing cyan-white core with 6 radial slots
    let r = length(vec2<f32>(u, v));
    if (r < 0.34) {
      var c = vec3<f32>(0.10, 0.12, 0.16);
      let ang = atan2(v, u);
      let sector = fract((ang / 6.2831853) * 6.0 + 0.5);
      if (r > 0.28) {
        c = vec3<f32>(0.32, 0.36, 0.42);
        if (r > 0.315) { c = vec3<f32>(0.18, 0.21, 0.26); }
      } else if (r > 0.25) {
        c = vec3<f32>(0.10, 0.12, 0.16);
      } else if (r > 0.175) {
        c = select(vec3<f32>(0.14, 0.17, 0.22), vec3<f32>(0.14, 0.88, 1.0), sector > 0.16 && sector < 0.84);
      } else if (r > 0.145) {
        c = vec3<f32>(0.24, 0.28, 0.34);
      } else {
        c = select(vec3<f32>(0.16, 0.92, 1.0), vec3<f32>(0.92, 0.99, 1.0), r < 0.075);
        if (r > 0.055 && (sector < 0.10 || sector > 0.90)) { c = vec3<f32>(0.08, 0.18, 0.26); }
      }
      return c;
    }
  } else if (tid == 19) {
    // Quantum Circuit: dark slate chassis, metallic frame, cyan/magenta circuit traces converging to central square processor with glowing nodes
    if (abs(u) < 0.39 && abs(v) < 0.39) {
      var c = vec3<f32>(0.08, 0.10, 0.16);
      if (abs(u) > 0.355 || abs(v) > 0.355) {
        c = vec3<f32>(0.42, 0.48, 0.56);
        if (abs(u) > 0.33 && abs(v) > 0.33) { c = vec3<f32>(0.14, 0.92, 1.0); }
      } else {
        // Cyan horizontal/vertical bus traces
        let cyanTrace = (abs(v) < 0.014 && abs(u) < 0.33)
          || (abs(u) < 0.014 && abs(v) < 0.33)
          || (abs(abs(v) - 0.18) < 0.012 && abs(u) < 0.25)
          || (abs(abs(u) - 0.24) < 0.012 && abs(v) < 0.28);
        if (cyanTrace) { c = vec3<f32>(0.12, 0.92, 1.0); }
        // Magenta diagonal & secondary traces
        let magTrace = (abs(abs(u) - abs(v)) < 0.014 && abs(u) > 0.11 && abs(u) < 0.30)
          || (abs(abs(v) - 0.28) < 0.011 && abs(u) > 0.08 && abs(u) < 0.25);
        if (magTrace) { c = vec3<f32>(0.96, 0.24, 0.80); }
        // Glowing circuit nodes
        if (length(vec2<f32>(abs(u) - 0.24, abs(v) - 0.18)) < 0.026) { c = vec3<f32>(0.75, 0.98, 1.0); }
        if (length(vec2<f32>(abs(u) - 0.29, abs(v) - 0.29)) < 0.026) { c = vec3<f32>(1.0, 0.60, 0.92); }
        // Central quantum processor
        if (abs(u) < 0.12 && abs(v) < 0.12) {
          c = vec3<f32>(0.16, 0.20, 0.28);
          if (abs(u) > 0.095 || abs(v) > 0.095) { c = vec3<f32>(0.14, 0.92, 1.0); }
          if (abs(u) + abs(v) < 0.065) { c = vec3<f32>(0.86, 0.98, 1.0); }
        }
      }
      return c;
    }
  } else if (tid == 20) {
    // Galactic Star Map: deep-space panel with gold border, ringed cyan-blue planet, and 5-star constellation with gold lines
    if (abs(u) < 0.38 && abs(v) < 0.38) {
      var c = mix(vec3<f32>(0.05, 0.09, 0.24), vec3<f32>(0.11, 0.20, 0.46), v + 0.5);
      if (abs(u) > 0.348 || abs(v) > 0.348) {
        c = vec3<f32>(0.92, 0.74, 0.24);
      } else {
        if ((abs(abs(u) - 0.325) < 0.006 && abs(v) < 0.328) || (abs(abs(v) - 0.325) < 0.006 && abs(u) < 0.328)) {
          c = vec3<f32>(0.68, 0.54, 0.18);
        }
        // Constellation lines connecting 5 stars
        let p = vec2<f32>(u, v);
        let s1 = vec2<f32>(-0.25, 0.23);
        let s2 = vec2<f32>(-0.08, 0.27);
        let s3 = vec2<f32>(0.19, 0.22);
        let s4 = vec2<f32>(0.24, -0.18);
        let s5 = vec2<f32>(-0.21, -0.22);
        let e1 = s2 - s1; let t1 = clamp(dot(p - s1, e1) / dot(e1, e1), 0.0, 1.0);
        let e2 = s3 - s2; let t2 = clamp(dot(p - s2, e2) / dot(e2, e2), 0.0, 1.0);
        let e3 = s4 - s3; let t3 = clamp(dot(p - s3, e3) / dot(e3, e3), 0.0, 1.0);
        let e4 = s5 - s4; let t4 = clamp(dot(p - s4, e4) / dot(e4, e4), 0.0, 1.0);
        let dLine = min(min(length(p - (s1 + e1 * t1)), length(p - (s2 + e2 * t2))), min(length(p - (s3 + e3 * t3)), length(p - (s4 + e4 * t4))));
        if (dLine < 0.007) { c = vec3<f32>(0.86, 0.70, 0.26); }
        // 5 star sparkles
        let d1 = abs(p - s1); let d2 = abs(p - s2); let d3 = abs(p - s3); let d4 = abs(p - s4); let d5 = abs(p - s5);
        let starHit = (d1.x < 0.008 && d1.y < 0.028) || (d1.y < 0.008 && d1.x < 0.028)
          || (d2.x < 0.008 && d2.y < 0.024) || (d2.y < 0.008 && d2.x < 0.024)
          || (d3.x < 0.008 && d3.y < 0.030) || (d3.y < 0.008 && d3.x < 0.030)
          || (d4.x < 0.008 && d4.y < 0.026) || (d4.y < 0.008 && d4.x < 0.026)
          || (d5.x < 0.008 && d5.y < 0.026) || (d5.y < 0.008 && d5.x < 0.026);
        if (starHit) { c = vec3<f32>(1.0, 0.96, 0.76); }
        // Central ringed planet
        let py = v + 0.01;
        let rx = u * 0.93 + py * 0.37;
        let ry = -u * 0.37 + py * 0.93;
        let ringR = length(vec2<f32>(rx * 0.95, ry * 3.4));
        let inRing = ringR > 0.145 && ringR < 0.225;
        if (inRing && ry >= 0.0) { c = vec3<f32>(0.86, 0.68, 0.20); }
        let pr = length(vec2<f32>(u, py));
        if (pr < 0.125) {
          c = mix(vec3<f32>(0.10, 0.42, 0.78), vec3<f32>(0.32, 0.86, 0.98), clamp((0.06 - u + py) * 4.0, 0.0, 1.0));
        }
        if (inRing && ry < 0.0) { c = vec3<f32>(0.96, 0.78, 0.26); }
      }
      return c;
    }
  } else if (tid == 21) {
    // Bio-Core Hazard: yellow-and-black diagonal hazard frame around dark chamber with glowing neon-green core and 3 containment segments
    if (abs(u) < 0.38 && abs(v) < 0.38) {
      var c = select(vec3<f32>(0.09, 0.09, 0.11), vec3<f32>(0.96, 0.78, 0.10), fract((u + v) * 6.0) < 0.5);
      if (abs(u) < 0.30 && abs(v) < 0.30) { c = vec3<f32>(0.24, 0.27, 0.30); }
      if (abs(u) < 0.275 && abs(v) < 0.275) {
        c = vec3<f32>(0.08, 0.10, 0.11);
        let r = length(vec2<f32>(u, v));
        let ang = atan2(v, u);
        let sec3 = fract((ang / 6.2831853) * 3.0 + 0.5);
        if (r < 0.215) { c = vec3<f32>(0.22, 0.58, 0.12); }
        if (r < 0.185) { c = vec3<f32>(0.52, 0.98, 0.14); }
        if (r < 0.075) { c = vec3<f32>(0.88, 1.0, 0.62); }
        if (r > 0.085 && r < 0.205 && (sec3 < 0.14 || sec3 > 0.86)) { c = vec3<f32>(0.10, 0.12, 0.14); }
        if (abs(r - 0.195) < 0.015) { c = vec3<f32>(0.28, 0.32, 0.35); }
      }
      return c;
    }
  } else if (tid == 22) {
    // Royal Paladin Tabard: full-front royal blue surcoat with golden borders, central heraldic cross, and leather sword belt
    var c = vec3<f32>(0.11, 0.28, 0.78);
    if (abs(u) > 0.36) { c = vec3<f32>(0.08, 0.21, 0.62); }
    if ((abs(u) > 0.42 && abs(u) < 0.47) || v > 0.44) { c = vec3<f32>(0.95, 0.76, 0.20); }
    if (abs(u) > 0.47) { c = vec3<f32>(0.76, 0.56, 0.12); }
    let crossOutV = abs(u) < 0.068 && v > -0.14 && v < 0.37;
    let crossOutH = abs(u) < 0.21 && abs(v - 0.18) < 0.068;
    if (crossOutV || crossOutH) { c = vec3<f32>(0.06, 0.14, 0.42); }
    let crossV = abs(u) < 0.052 && v > -0.125 && v < 0.355;
    let crossH = abs(u) < 0.195 && abs(v - 0.18) < 0.052;
    if (crossV || crossH) { c = vec3<f32>(0.96, 0.78, 0.20); }
    let crossHiV = abs(u) < 0.022 && v > -0.105 && v < 0.335;
    let crossHiH = abs(u) < 0.175 && abs(v - 0.18) < 0.022;
    if (crossHiV || crossHiH) { c = vec3<f32>(1.0, 0.90, 0.42); }
    if (v > -0.30 && v < -0.16) {
      c = vec3<f32>(0.34, 0.20, 0.11);
      if (v > -0.18 || v < -0.28) { c = vec3<f32>(0.22, 0.12, 0.06); }
    }
    if (abs(u) < 0.10 && abs(v + 0.23) < 0.085) { c = vec3<f32>(0.96, 0.78, 0.20); }
    if (abs(u) < 0.062 && abs(v + 0.23) < 0.050) { c = vec3<f32>(0.24, 0.14, 0.08); }
    if (abs(u) < 0.015 && abs(v + 0.23) < 0.055) { c = vec3<f32>(1.0, 0.88, 0.36); }
    return c;
  } else if (tid == 23) {
    // Dragon Scale Mail: staggered emerald dragon scales in relief, gold collar, and circular gold brooch with central ruby at (0, 0.24)
    if (abs(u) < 0.42 && abs(v) < 0.44) {
      let row = floor((v + 0.5) * 9.0);
      let rowOdd = select(0.0, 0.5, fract(row * 0.5) > 0.25);
      let sx = fract((u + 0.5) * 6.5 + rowOdd) - 0.5;
      let sy = fract((v + 0.5) * 9.0) - 0.5;
      let sd = length(vec2<f32>(sx * 1.15, (sy - 0.15) * 1.05));
      var c = vec3<f32>(0.05, 0.34, 0.16);
      if (sd < 0.56) { c = vec3<f32>(0.09, 0.56, 0.26); }
      if (sd < 0.42) { c = vec3<f32>(0.14, 0.72, 0.34); }
      if (sd < 0.22 && sy > -0.10) { c = vec3<f32>(0.32, 0.88, 0.48); }
      if (abs(u) > 0.375 || abs(v) > 0.395) { c = vec3<f32>(0.92, 0.72, 0.18); }
      if (v > 0.33 && abs(u) < 0.375) {
        let collarV = v - (0.35 - abs(u) * 0.22);
        if (collarV > 0.0) { c = vec3<f32>(0.96, 0.78, 0.22); }
        if (collarV > 0.03) { c = vec3<f32>(0.76, 0.56, 0.12); }
      }
      let br = length(vec2<f32>(u, v - 0.24));
      if (br < 0.115) { c = vec3<f32>(0.76, 0.56, 0.12); }
      if (br < 0.100) { c = vec3<f32>(0.98, 0.82, 0.26); }
      if (br < 0.068) { c = vec3<f32>(0.86, 0.10, 0.20); }
      if (br < 0.042) { c = vec3<f32>(1.0, 0.26, 0.34); }
      if (length(vec2<f32>(u + 0.02, v - 0.26)) < 0.018) { c = vec3<f32>(1.0, 0.86, 0.88); }
      return c;
    }
  } else if (tid == 24) {
    // Arcane Spellbook: open violet grimoire with cream parchment pages, spine crease, gold frame, and luminous golden runes/stars
    if (abs(u) < 0.38 && abs(v) < 0.32) {
      var c = vec3<f32>(0.38, 0.12, 0.62);
      if (abs(u) > 0.345 || abs(v) > 0.285) { c = vec3<f32>(0.94, 0.76, 0.20); }
      if (abs(u) < 0.32 && abs(v) < 0.255) {
        c = vec3<f32>(0.96, 0.91, 0.78);
        if (abs(u) > 0.295) { c = vec3<f32>(0.84, 0.77, 0.62); }
        if (abs(u) < 0.025) { c = vec3<f32>(0.72, 0.62, 0.46); }
        if (abs(u) < 0.008) { c = vec3<f32>(0.46, 0.34, 0.24); }
        if ((abs(u) > 0.275 && abs(u) < 0.290) || (abs(v) > 0.225 && abs(v) < 0.240 && abs(u) > 0.025)) {
          c = vec3<f32>(0.88, 0.70, 0.22);
        }
        let lx = u + 0.155;
        let ly = v - 0.01;
        let lr = length(vec2<f32>(lx, ly));
        let lRing = abs(lr - 0.085) < 0.013;
        let lStar = (abs(lx) < 0.014 && abs(ly) < 0.075)
          || (abs(ly) < 0.014 && abs(lx) < 0.075)
          || (abs(lx - ly) < 0.012 && lr < 0.055)
          || (abs(lx + ly) < 0.012 && lr < 0.055);
        if (lRing || lStar) { c = vec3<f32>(0.98, 0.80, 0.18); }
        if (lr < 0.022) { c = vec3<f32>(1.0, 0.96, 0.68); }
        let rx = u - 0.155;
        if (abs(rx) < 0.095 && (abs(v - 0.14) < 0.014 || abs(v - 0.07) < 0.014 || abs(v + 0.07) < 0.014 || abs(v + 0.14) < 0.014)) {
          c = vec3<f32>(0.92, 0.68, 0.16);
        }
        let rd = abs(rx) + abs(v);
        if (rd < 0.048 && rd > 0.028) { c = vec3<f32>(0.98, 0.82, 0.22); }
        if (rd < 0.018) { c = vec3<f32>(1.0, 0.95, 0.62); }
      }
      return c;
    }
  } else if (tid == 25) {
    // Health Potion Flask: round crystal glass flask with narrow neck, cork stopper, ruby liquid, curved white highlight, and 3 bubbles
    let br = length(vec2<f32>(u, v + 0.09));
    let inBulb = br < 0.245;
    let inNeck = abs(u) < 0.078 && v >= 0.11 && v < 0.26;
    let inLip = abs(u) < 0.105 && v >= 0.235 && v < 0.275;
    let inCork = abs(u) < 0.062 && v >= 0.275 && v < 0.365;
    if (inBulb || inNeck || inLip || inCork) {
      var c = vec3<f32>(0.76, 0.89, 0.97);
      if (inCork) {
        c = vec3<f32>(0.58, 0.36, 0.18);
        if (abs(u) > 0.046 || v > 0.345) { c = vec3<f32>(0.42, 0.24, 0.11); }
      } else {
        if ((inBulb && br > 0.215) || (inNeck && abs(u) > 0.056) || inLip) { c = vec3<f32>(0.54, 0.72, 0.86); }
        if (inLip && abs(u) < 0.082 && v > 0.245 && v < 0.265) { c = vec3<f32>(0.88, 0.96, 1.0); }
        if (br < 0.212 && v < 0.025) {
          c = vec3<f32>(0.88, 0.10, 0.18);
          if (v < -0.14) { c = vec3<f32>(0.68, 0.06, 0.12); }
          if (v > -0.005) { c = vec3<f32>(1.0, 0.34, 0.42); }
        }
        let b1 = length(vec2<f32>(u - 0.06, v + 0.06)) < 0.026;
        let b2 = length(vec2<f32>(u + 0.04, v + 0.14)) < 0.020;
        let b3 = length(vec2<f32>(u - 0.02, v + 0.20)) < 0.015;
        if (b1 || b2 || b3) { c = vec3<f32>(1.0, 0.76, 0.80); }
        if (br > 0.135 && br < 0.185 && u < -0.05 && v > -0.08 && v < 0.08) { c = vec3<f32>(0.97, 0.99, 1.0); }
      }
      return c;
    }
  } else if (tid == 26) {
    // Enchanted Shield Crest: heraldic steel kite shield with gold border, cobalt-blue field, and luminous golden broadsword with cyan gem
    let t = clamp((v + 0.34) / 0.40, 0.0, 1.0);
    let sw = select(0.28 * (t * (1.35 - 0.35 * t)), 0.28, v >= 0.06);
    let vTop = 0.33 - (u * u) * 0.45;
    let inShield = v > -0.34 && v < vTop && abs(u) < sw;
    if (inShield) {
      var c = vec3<f32>(0.68, 0.73, 0.80);
      if (v > -0.305 && v < vTop - 0.025 && abs(u) < max(0.0, sw - 0.026)) {
        c = vec3<f32>(0.95, 0.76, 0.18);
      }
      if (v > -0.27 && v < vTop - 0.055 && abs(u) < max(0.0, sw - 0.056)) {
        c = select(vec3<f32>(0.10, 0.28, 0.72), vec3<f32>(0.14, 0.36, 0.84), u < 0.0);
      }
      let bladeW = select(0.036, 0.036 * ((v + 0.24) / 0.10), v < -0.14);
      if (v > -0.24 && v < 0.15 && abs(u) < bladeW) {
        c = select(vec3<f32>(0.92, 0.72, 0.18), vec3<f32>(1.0, 0.92, 0.46), u < 0.0);
      }
      if (abs(u) < 0.155 && abs(v - 0.16) < 0.026) { c = vec3<f32>(0.98, 0.80, 0.22); }
      if (abs(u) < 0.022 && v >= 0.18 && v < 0.29) { c = vec3<f32>(0.46, 0.22, 0.10); }
      if (length(vec2<f32>(u, v - 0.305)) < 0.036) { c = vec3<f32>(0.98, 0.82, 0.26); }
      if (length(vec2<f32>(u, v - 0.16)) < 0.030) { c = vec3<f32>(0.16, 0.94, 1.0); }
      if (length(vec2<f32>(u + 0.008, v - 0.168)) < 0.012) { c = vec3<f32>(0.88, 1.0, 1.0); }
      return c;
    }
  }
  return baseCol;
}

fn sampleShadowTile(uv: vec2<f32>, pz: f32, tileMin: vec2<f32>, tileScale: vec2<f32>, texel: f32, bias: f32, applyFade: bool) -> f32 {
  let depth = clamp(pz - bias, 0.0, 1.0);
  let baseUv = tileMin + uv * tileScale;
  let uvLo = tileMin + vec2<f32>(texel, texel);
  let uvHi = tileMin + tileScale - vec2<f32>(texel, texel);
  var sum = 0.0;
  for (var dy: i32 = -1; dy <= 1; dy++) {
    for (var dx: i32 = -1; dx <= 1; dx++) {
      let off = vec2<f32>(f32(dx), f32(dy)) * texel;
      sum += textureSampleCompareLevel(shadowTex, shadowSamp, clamp(baseUv + off, uvLo, uvHi), depth);
    }
  }
  let pcfVis = sum / 9.0;
  if (!applyFade) { return pcfVis; }
  let edge = max(abs(uv.x - 0.5), abs(uv.y - 0.5));
  let fade = smoothstep(0.44, 0.50, edge);
  return mix(pcfVis, 1.0, fade);
}

fn sampleShadowCSM(lpNear: vec3<f32>, lpFar: vec3<f32>, texel: f32, dist: f32) -> f32 {
  if (frame.pointLightInfo.y > 0.5) {
    let distFade = smoothstep(185.0, 215.0, dist);
    if (distFade >= 1.0) { return 1.0; }
    let p0 = lpNear;
    let uv0 = p0.xy;
    let edge0 = min(min(uv0.x, 1.0 - uv0.x), min(uv0.y, 1.0 - uv0.y));
    if (edge0 > 0.02 && p0.z >= 0.0 && p0.z <= 1.0) {
      let s0 = sampleShadowTile(uv0, p0.z, vec2<f32>(0.0, 0.0), vec2<f32>(0.5, 0.5), texel, 0.0010, false);
      if (edge0 >= 0.08) { return mix(s0, 1.0, distFade); }
      let p1 = lpFar;
      let uv1 = p1.xy;
      var s1 = 1.0;
      if (uv1.x >= 0.0 && uv1.x <= 1.0 && uv1.y >= 0.0 && uv1.y <= 1.0 && p1.z >= 0.0 && p1.z <= 1.0) {
        s1 = sampleShadowTile(uv1, p1.z, vec2<f32>(0.5, 0.0), vec2<f32>(0.5, 0.5), texel, 0.0022, true);
      }
      let blend = smoothstep(0.02, 0.08, edge0);
      return mix(mix(s1, s0, blend), 1.0, distFade);
    }
    let p1 = lpFar;
    let uv1 = p1.xy;
    if (uv1.x >= 0.0 && uv1.x <= 1.0 && uv1.y >= 0.0 && uv1.y <= 1.0 && p1.z >= 0.0 && p1.z <= 1.0) {
      let s1 = sampleShadowTile(uv1, p1.z, vec2<f32>(0.5, 0.0), vec2<f32>(0.5, 0.5), texel, 0.0022, true);
      return mix(s1, 1.0, distFade);
    }
    return 1.0;
  }
  if (dist > 95.0) { return 1.0; }
  let uv = lpNear.xy;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || lpNear.z < 0.0 || lpNear.z > 1.0) {
    return 1.0;
  }
  return sampleShadowTile(uv, lpNear.z, vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0), texel, 0.0012, true);
}

struct MatSurface {
  baseCol: vec3<f32>,
  N: vec3<f32>,
  specPower: f32,
  specStrength: f32,
  emissive: f32,
};

fn evalWorldMaterial(
  matType: i32,
  inPos: vec3<f32>,
  inNorm: vec3<f32>,
  scale: vec3<f32>,
  tanX: vec3<f32>,
  tanZ: vec3<f32>,
  lx: f32,
  ly: f32,
  lz: f32,
  studAA: f32,
  initCol: vec3<f32>,
  initN: vec3<f32>
) -> MatSurface {
  var surf: MatSurface;
  surf.baseCol = initCol;
  surf.N = initN;
  surf.specPower = 48.0;
  surf.specStrength = 0.34;
  surf.emissive = 0.0;

  if (matType == 0) {
    if (inNorm.y > 0.9) {
      let cell = fract(vec2<f32>(lx, lz)) - vec2<f32>(0.5, 0.5);
      let d = length(cell);
      let rim = smoothstep(0.24, 0.32, d) * (1.0 - smoothstep(0.32, 0.39, d)) * studAA;
      let cap = (1.0 - smoothstep(0.27, 0.31, d)) * studAA;
      let ao = 1.0 - 0.24 * smoothstep(0.31, 0.36, d) * (1.0 - smoothstep(0.38, 0.46, d)) * studAA;
      surf.baseCol *= ao;
      surf.baseCol += vec3<f32>(0.045) * cap;
      let dir2 = cell / max(d, 0.001);
      let rimPerturb = tanX * dir2.x + tanZ * dir2.y;
      surf.N = normalize(surf.N + rimPerturb * rim * 0.52);
    } else if (inNorm.y < -0.9) {
      let cell = fract(vec2<f32>(lx, lz)) - vec2<f32>(0.5, 0.5);
      let d = length(cell);
      let recess = smoothstep(0.24, 0.30, d) * (1.0 - smoothstep(0.30, 0.36, d)) * studAA;
      surf.baseCol *= (1.0 - 0.22 * recess);
    }
    let edgeX = min(lx, scale.x - lx);
    let edgeY = min(ly, scale.y - ly);
    let edgeZ = min(lz, scale.z - lz);
    var minEdge = 1.0;
    if (abs(inNorm.y) > 0.5) { minEdge = min(edgeX, edgeZ); }
    else if (abs(inNorm.x) > 0.5) { minEdge = min(edgeY, edgeZ); }
    else { minEdge = min(edgeX, edgeY); }
    let bevel = 1.0 - smoothstep(0.0, 0.11, minEdge);
    surf.baseCol = mix(surf.baseCol, surf.baseCol * 0.86 + vec3<f32>(0.06), bevel * 0.6);
  } else if (matType == 2) {
    surf.emissive = 0.72;
    surf.specStrength = 0.55;
  } else if (matType == 4) {
    var u: f32;
    var v: f32;
    if (abs(inNorm.y) > 0.5) {
      u = lx;
      v = lz;
    } else {
      u = select(lx, lz, abs(inNorm.x) > 0.5);
      v = ly;
    }
    let fU = fract(u * 0.5);
    let fV = fract(v * 0.5);
    let border = min(min(fU, 1.0 - fU), min(fV, 1.0 - fV));
    let diag = min(abs(fU - fV), abs(fU + fV - 1.0));
    let bar = 1.0 - smoothstep(0.08, 0.13, min(border, diag * 0.85));
    surf.baseCol = mix(surf.baseCol * 0.35, surf.baseCol * 1.45 + vec3<f32>(0.18), bar);
    surf.specPower = 64.0;
    surf.specStrength = 0.48;
  } else if (matType >= 7 && matType <= 10) {
    if (abs(inNorm.y) > 0.9) {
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
        let rimPerturb = tanX * dir2.x + tanZ * dir2.y;
        surf.N = normalize(surf.N + rimPerturb * rim * 0.52 * studAA);
      }
      surf.baseCol *= 1.0 - shade * studAA;
    }
  } else if (matType == 5) {
    if (inNorm.y > 0.7) {
      let p = inPos.xz * 2.0;
      let d = length(p);
      let ring = smoothstep(0.55, 0.62, d) * (1.0 - smoothstep(0.75, 0.82, d));
      let ang = atan2(p.y, p.x);
      let c4 = cos(ang * 4.0);
      let c4_2 = c4 * c4;
      let rays = (c4_2 * c4_2 * c4_2) * (1.0 - smoothstep(0.15, 0.56, d));
      let center = 1.0 - smoothstep(0.14, 0.20, d);
      let decal = clamp(ring + rays * 0.85 + center, 0.0, 1.0);
      surf.baseCol = mix(surf.baseCol, vec3<f32>(0.98, 0.99, 1.0), decal * 0.88);
    }
  }
  return surf;
}

fn applyFogAndTonemap(litIn: vec3<f32>, dist: f32, V: vec3<f32>) -> vec3<f32> {
  var lit = litIn;
  let fogDens = frame.skyHorizon.w;
  let fogStart = mix(185.0, 28.0, fogDens);
  let fogRange = mix(620.0, 105.0, fogDens);
  let fogMax = mix(0.68, 0.92, fogDens);
  let fogAmt = max(clamp((dist - fogStart) / fogRange, 0.0, fogMax), smoothstep(950.0, 2250.0, dist) * 0.96);
  if (fogAmt > 0.0) {
    let sv = max(dot(-V, frame.sunDir.xyz), 0.0);
    let sv2 = sv * sv;
    let sunScatter = (sv2 * sv2 * sv2) * (1.0 - fogDens * 0.65) * 0.22;
    let fogCol = clamp(frame.fogColor.xyz + frame.sunColor.xyz * sunScatter + vec3<f32>(frame.fogColor.w * 0.35), vec3<f32>(0.0), vec3<f32>(1.0));
    lit = mix(lit, fogCol, fogAmt);
  }
  let softLit = lit / (vec3<f32>(1.0) + max(lit - vec3<f32>(1.0), vec3<f32>(0.0)) * 0.45);
  return clamp(pow(clamp(softLit, vec3<f32>(0.0), vec3<f32>(1.35)), vec3<f32>(0.96)), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn applyWaterSurface(
  inSurf: MatSurface,
  worldPos: vec3<f32>,
  localPos: vec3<f32>,
  localNorm: vec3<f32>,
  params: vec4<f32>
) -> MatSurface {
  // Animated Water (MAT_WATER): dual-layer ripples, caustics & edge foam (no discard -> Early-Z safe)
  var surf = inSurf;
  let wt = frame.camPos.w;
  let wp = worldPos.xz;
  let w1 = sin(wp.x * 0.55 + wt * 2.1 + cos(wp.y * 0.42 - wt * 1.3));
  let w2 = cos(wp.y * 0.65 - wt * 1.7 + sin(wp.x * 0.38 + wt * 1.1));
  if (localNorm.y > 0.7) {
    surf.N = normalize(surf.N + vec3<f32>(w1 * 0.09, 0.0, w2 * 0.09));
    let caustic = smoothstep(0.35, 0.95, (w1 + w2) * 0.5 + 0.5);
    surf.baseCol = mix(surf.baseCol * 0.88, surf.baseCol + vec3<f32>(0.14, 0.22, 0.26), caustic * 0.38);
    let ex = (0.5 - abs(localPos.x)) * params.y;
    let ez = (0.5 - abs(localPos.z)) * params.w;
    let foam = 1.0 - smoothstep(0.05, 0.42, min(ex, ez));
    surf.baseCol = mix(surf.baseCol, vec3<f32>(0.88, 0.96, 1.0), foam * 0.55);
  }
  surf.specPower = 96.0;
  surf.specStrength = 0.85;
  return surf;
}

fn shadeSurface(
  matType: i32,
  worldPos: vec3<f32>,
  lightPos: vec3<f32>,
  lightPosFar: vec3<f32>,
  surf: MatSurface,
  inAlpha: f32,
  isWater: bool,
  isTransp: bool
) -> vec4<f32> {
  let toCam = frame.camPos.xyz - worldPos;
  let dist = length(toCam);
  let V = toCam / max(dist, 0.0001);
  let L = frame.sunDir.xyz;
  let N = surf.N;
  let ndotl = max(dot(N, L), 0.0);
  var shadow = 1.0;
  if (matType != 2 && ndotl > 0.0 && dist <= 220.0) {
    shadow = sampleShadowCSM(lightPos, lightPosFar, frame.sunDir.w, dist);
  }

  let hemi = N.y * 0.5 + 0.5;
  let ambTint = frame.skyZenith.w;
  let flash = frame.fogColor.w;
  let skyAmb = mix(vec3<f32>(0.34, 0.43, 0.56), mix(frame.skyHorizon.xyz, frame.skyZenith.xyz, 0.50) * 0.54, 0.35);
  let gndAmb = mix(vec3<f32>(0.18, 0.22, 0.30), frame.skyHorizon.xyz * 0.24, 0.30);
  let ambient = mix(gndAmb, skyAmb, hemi) * ambTint + vec3<f32>(flash * 0.45);
  let sunCol = frame.sunColor.xyz;
  var spec = 0.0;
  if (ndotl > 0.01 && shadow > 0.001) {
    let halfSum = L + V;
    let halfLen = length(halfSum);
    if (halfLen > 1e-4) {
      let H = halfSum / halfLen;
      let ndoth = max(dot(N, H), 0.0);
      if (ndoth > 0.0) {
        spec = pow(ndoth, surf.specPower) * surf.specStrength * shadow;
      }
    }
  }

  var lit = surf.baseCol * (ambient + sunCol * ndotl * shadow * 0.88) + sunCol * spec;
  var outAlpha = inAlpha;
  if (isWater) {
    let f1 = 1.0 - max(dot(N, V), 0.0);
    let fresnel = f1 * f1 * f1;
    lit = mix(lit, frame.skyHorizon.xyz * 0.95 + sunCol * 0.15, fresnel * 0.52);
    if (isTransp) {
      outAlpha = clamp(inAlpha + fresnel * 0.26, 0.35, 0.94);
    }
  }

  let plCount = i32(frame.pointLightInfo.x + 0.5);
  if (matType != 2 && plCount > 0 && dist < 220.0) {
    for (var pi: i32 = 0; pi < 16; pi = pi + 1) {
      if (pi >= plCount) { break; }
      let plP = frame.pointLightPos[pi];
      let plC = frame.pointLightCol[pi];
      let toL = plP.xyz - worldPos;
      let d2 = dot(toL, toL);
      let r2 = plP.w * plP.w;
      if (d2 < r2 && d2 > 0.0001) {
        let d = sqrt(d2);
        let pL = toL / d;
        let atten = clamp(1.0 - d / plP.w, 0.0, 1.0);
        let smoothAtten = atten * atten * plC.w;
        let pNdotL = max(dot(N, pL), 0.18);
        lit = lit + surf.baseCol * plC.rgb * pNdotL * smoothAtten;
      }
    }
  }

  lit = mix(lit, surf.baseCol * 1.15, surf.emissive);

  return vec4<f32>(applyFogAndTonemap(lit, dist, V), outAlpha);
}

// Specialized Opaque World fragment shader (no discard -> Hardware Early-Z, no evalClassicFace/evalTShirt)
@fragment
fn fs_opaque(in: VSOut) -> @location(0) vec4<f32> {
  let matType = i32(in.params.x + 0.5);
  let scale = in.params.yzw;
  let lx = (in.localPos.x + 0.5) * scale.x;
  let ly = (in.localPos.y + 0.5) * scale.y;
  let lz = (in.localPos.z + 0.5) * scale.z;
  let studFw = max(fwidth(lx), fwidth(lz));
  let studAA = 1.0 - smoothstep(0.18, 0.56, studFw);

  var surf = evalWorldMaterial(matType, in.localPos, in.localNorm, scale, in.tanX, in.tanZ, lx, ly, lz, studAA, in.color.rgb, normalize(in.worldNorm));
  if (matType == 11) {
    surf = applyWaterSurface(surf, in.worldPos, in.localPos, in.localNorm, in.params);
  }
  return shadeSurface(matType, in.worldPos, in.lightPos, in.lightPosFar, surf, in.color.a, matType == 11, false);
}

// Specialized Avatar/Head/TShirt fragment shader (no discard -> Hardware Early-Z)
@fragment
fn fs_avatar(in: VSOut) -> @location(0) vec4<f32> {
  let matType = i32(in.params.x + 0.5);
  let scale = in.params.yzw;
  let lx = (in.localPos.x + 0.5) * scale.x;
  let ly = (in.localPos.y + 0.5) * scale.y;
  let lz = (in.localPos.z + 0.5) * scale.z;
  let studFw = max(fwidth(lx), fwidth(lz));
  let studAA = 1.0 - smoothstep(0.18, 0.56, studFw);

  var surf = evalWorldMaterial(matType, in.localPos, in.localNorm, scale, in.tanX, in.tanZ, lx, ly, lz, studAA, in.color.rgb, normalize(in.worldNorm));
  if (matType == 3) {
    if (in.localPos.z >= 0.20) {
      let face = evalClassicFace(in.localPos, in.params.y);
      surf.baseCol = mix(surf.baseCol, face.rgb, face.a);
      surf.specStrength = 0.40 * (1.0 - face.a * 0.8);
    }
  } else if (matType == 6) {
    let tshirtId = i32(in.params.y + 0.5);
    if (tshirtId > 0 && in.localNorm.z >= 0.7) {
      surf.baseCol = evalTShirt(in.localPos, in.localNorm, surf.baseCol, tshirtId);
    }
  }
  return shadeSurface(matType, in.worldPos, in.lightPos, in.lightPosFar, surf, in.color.a, false, false);
}

// Specialized Transparent/Water/ContactShadow fragment shader (no evalClassicFace/evalTShirt)
@fragment
fn fs_transp(in: VSOut, @builtin(front_facing) isFront: bool) -> @location(0) vec4<f32> {
  let matType = i32(in.params.x + 0.5);
  let scale = in.params.yzw;
  // Compute local brick coordinates & derivative AA in uniform control flow (WGSL requirement!)
  let lx = (in.localPos.x + 0.5) * scale.x;
  let ly = (in.localPos.y + 0.5) * scale.y;
  let lz = (in.localPos.z + 0.5) * scale.z;
  let studFw = max(fwidth(lx), fwidth(lz));
  let studAA = 1.0 - smoothstep(0.18, 0.56, studFw);

  if (matType == 12) {
    if (!isFront) { discard; }
    let r2 = dot(in.localPos.xz * 2.0, in.localPos.xz * 2.0);
    let csAlpha = in.color.a * (1.0 - smoothstep(0.30, 1.0, r2));
    if (csAlpha <= 0.005) { discard; }
    let toCam = frame.camPos.xyz - in.worldPos;
    let dist = length(toCam);
    let V = toCam / max(dist, 0.0001);
    return vec4<f32>(applyFogAndTonemap(in.color.rgb, dist, V), csAlpha);
  }

  var N = normalize(in.worldNorm);
  if (!isFront) { N = -N; }
  var surf = evalWorldMaterial(matType, in.localPos, in.localNorm, scale, in.tanX, in.tanZ, lx, ly, lz, studAA, in.color.rgb, N);

  if (matType == 11) {
    // Discard exterior back-faces of water volumes (eliminates interior bottom/wall sky-fresnel
    // shimmer & seam double-blending) while keeping underwater back-faces visible (+0.45 margin).
    if (!isFront) {
      let ry = cross(in.tanZ, in.tanX);
      let boxCenter = in.worldPos - (in.tanX * (in.localPos.x * scale.x) + ry * (in.localPos.y * scale.y) + in.tanZ * (in.localPos.z * scale.z));
      let camRel = frame.camPos.xyz - boxCenter;
      let camLocal = vec3<f32>(dot(camRel, in.tanX), dot(camRel, ry), dot(camRel, in.tanZ));
      if (abs(camLocal.x) > scale.x * 0.5 + 0.45 || abs(camLocal.y) > scale.y * 0.5 + 0.45 || abs(camLocal.z) > scale.z * 0.5 + 0.45) {
        discard;
      }
    }
    surf = applyWaterSurface(surf, in.worldPos, in.localPos, in.localNorm, in.params);
  }

  return shadeSurface(matType, in.worldPos, in.lightPos, in.lightPosFar, surf, in.color.a, matType == 11, true);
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
  out.pos = vec4<f32>(p, 1.0, 1.0);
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

  let skyMode = i32(frame.sunColor.w + 0.5);
  let t = frame.camPos.w * 0.015;

  // Starfield for night_stars (2), space_nebula (3), aurora (7)
  if (skyMode == 2 || skyMode == 3 || skyMode == 7) {
    if (dir.y > -0.05) {
      let suv = dir.xz / (abs(dir.y) + 0.35) * select(48.0, 65.0, skyMode == 3);
      let sid = floor(suv);
      let rnd = hash2(sid);
      let thresh = select(0.978, 0.965, skyMode == 3);
      if (rnd > thresh) {
        let sf = fract(suv) - vec2<f32>(0.5, 0.5);
        let tw = 0.65 + 0.35 * sin(frame.camPos.w * 2.5 + rnd * 90.0);
        let star = (1.0 - smoothstep(0.04, 0.28, length(sf))) * tw * smoothstep(-0.02, 0.16, dir.y);
        sky += vec3<f32>(0.88, 0.93, 1.0) * star * 1.15;
      }
    }
  }
  // Cosmic nebula ribbons for space_nebula (3)
  if (skyMode == 3 && dir.y > -0.1) {
    let nuv = dir.xz / (abs(dir.y) + 0.45) * 1.8 + vec2<f32>(t * 0.2, -t * 0.15);
    let n1 = fbm(nuv);
    let n2 = fbm(nuv * 1.7 + vec2<f32>(4.2, 8.1));
    let neb = mix(vec3<f32>(0.28, 0.10, 0.52), vec3<f32>(0.08, 0.45, 0.62), n2);
    sky += neb * smoothstep(0.45, 0.80, n1) * 0.55 * smoothstep(-0.08, 0.25, dir.y);
  }
  // Aurora borealis curtains for aurora (7)
  if (skyMode == 7 && dir.y > 0.04) {
    let auv = dir.xz / (dir.y + 0.28);
    let wave = sin(auv.x * 2.4 + frame.camPos.w * 0.55) * 0.45 + cos(auv.y * 1.9 - frame.camPos.w * 0.4) * 0.35;
    let band = exp(-abs(auv.y + wave - 0.4) * 3.2) * fbm(auv * 2.2 + vec2<f32>(t * 2.0, 0.0));
    let aurCol = mix(vec3<f32>(0.10, 0.92, 0.55), vec3<f32>(0.24, 0.58, 0.98), clamp(dir.y * 1.8, 0.0, 1.0));
    sky += aurCol * band * 0.95 * smoothstep(0.04, 0.22, dir.y);
  }
  // Procedural drifting clouds tinted by atmosphere
  if (skyMode != 3 && dir.y > 0.03) {
    let cloudUV = dir.xz / (dir.y + 0.18) * 1.45 + vec2<f32>(t, t * 0.4);
    let c = fbm(cloudUV);
    let cLo = select(0.50, 0.34, skyMode == 4);
    let cHi = select(0.74, 0.66, skyMode == 4);
    let cOp = select(select(0.90, 0.96, skyMode == 4), 0.35, skyMode == 2 || skyMode == 7);
    let cloudMask = smoothstep(cLo, cHi, c) * smoothstep(0.03, 0.22, dir.y);
    let cloudLo = mix(horizon * 0.85, vec3<f32>(0.85, 0.91, 0.98), 0.35 * frame.skyZenith.w);
    let cloudHi = mix(horizon * 1.05, vec3<f32>(1.0, 1.0, 0.98), 0.55 * frame.skyZenith.w);
    let cloudShade = mix(cloudLo, cloudHi, smoothstep(cLo + 0.04, cHi + 0.04, c));
    sky = mix(sky, cloudShade, cloudMask * cOp);
  }

  // Sun Disc & Halo + Lightning Flash Boost
  let sunD = normalize(frame.sunDir.xyz);
  let sdot = max(dot(dir, sunD), 0.0);
  let sunVis = clamp(frame.skyZenith.w * (1.0 - frame.skyHorizon.w * 0.6), 0.15, 1.0);
  let haloPow = select(22.0, 12.0, skyMode == 1 || skyMode == 6);
  let discEdge = select(0.9972, 0.9955, skyMode == 1 || skyMode == 6);
  sky += frame.sunColor.xyz * pow(sdot, haloPow) * 0.28 * sunVis;
  sky += mix(frame.sunColor.xyz, vec3<f32>(1.0), 0.5) * smoothstep(discEdge, discEdge + 0.0018, sdot) * 1.15 * sunVis;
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
  public readonly shadowRes: number;
  private maxTexDim: number;
  private width = 1280;
  private height = 720;
  private lost = false;
  private disposed = false;

  private depthTex: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private msaaTex: GPUTexture | null = null;
  private msaaView: GPUTextureView | null = null;
  private shadowTex: GPUTexture;
  private shadowView: GPUTextureView;
  private staticShadowTex: GPUTexture;
  private staticShadowView: GPUTextureView;
  private shadowSamp: GPUSampler;
  private liveDecalTex: GPUTexture;
  private liveDecalView: GPUTextureView;
  private liveDecalSamp: GPUSampler;
  private liveDecalVer = -1;
  private liveDecalAtlasAllocated = false;

  private frameUniformBuf: GPUBuffer;
  private readonly frameUniformData = new Float32Array(220); // 3 mat4 (48) + 7 vec4 (28) + 32 vec4 pointLights (128) + 1 mat4 lightViewProjFar (16) = 220 floats (880 bytes)

  private instBrickOpaqueBuf: GPUBuffer;
  private instBrickTranspBuf: GPUBuffer;
  private instContactShadowBuf: GPUBuffer;
  private instWedgeOpaqueBuf: GPUBuffer;
  private instWedgeTranspBuf: GPUBuffer;
  private instHeadBuf: GPUBuffer;
  private instSphereBuf: GPUBuffer;
  private instSphereTranspBuf: GPUBuffer;
  private instCylTranspBuf: GPUBuffer;
  private instCwTranspBuf: GPUBuffer;
  private instPropBufs: GPUBuffer[];
  private meshProps: GPUMeshBuf[];
  private shadowBG_Props: GPUBindGroup[];
  private mainBG_Props: GPUBindGroup[];

  private meshBrick: GPUMeshBuf;
  private meshWedge: GPUMeshBuf;
  private meshHead: GPUMeshBuf;
  private meshSphere: GPUMeshBuf;

  private shadowPipe: GPURenderPipeline;
  private shadowPipeFar: GPURenderPipeline;
  private opaquePipe: GPURenderPipeline;
  private avatarPipe: GPURenderPipeline;
  private transpPipe: GPURenderPipeline;
  private skyPipe: GPURenderPipeline;

  private shadowBG_Brick: GPUBindGroup;
  private shadowBG_Wedge: GPUBindGroup;
  private shadowBG_Head: GPUBindGroup;
  private shadowBG_Sphere: GPUBindGroup;
  private mainBG_Brick: GPUBindGroup;
  private mainBG_BrickAvatar: GPUBindGroup;
  private mainBG_Transp: GPUBindGroup;
  private mainBG_ContactShadow: GPUBindGroup;
  private mainBG_Wedge: GPUBindGroup;
  private mainBG_WedgeTransp: GPUBindGroup;
  private mainBG_Head: GPUBindGroup;
  private mainBG_Sphere: GPUBindGroup;
  private mainBG_SphereTransp: GPUBindGroup;
  private mainBG_CylTransp: GPUBindGroup;
  private mainBG_CwTransp: GPUBindGroup;
  private skyBG: GPUBindGroup;

  // Preallocated render pass descriptors (zero per-frame JS allocations!)
  private readonly shadowPassDesc: GPURenderPassDescriptor;
  private readonly staticShadowPassDesc: GPURenderPassDescriptor;
  private readonly dynShadowPassDesc: GPURenderPassDescriptor;
  private readonly staticShadowCopySrc: { texture: GPUTexture };
  private readonly shadowCopyDst: { texture: GPUTexture };
  private readonly shadowCopySize: { width: number; height: number };
  private readonly mainColorAtt: GPURenderPassColorAttachment;
  private readonly mainDepthAtt: GPURenderPassDepthStencilAttachment;
  private readonly mainPassDesc: GPURenderPassDescriptor;

  // GPU Timestamp Query support
  private hasTimestamps = false;
  private querySet: GPUQuerySet | null = null;
  private resolveBuf: GPUBuffer | null = null;
  private readBufs: GPUBuffer[] = [];
  private readPending: boolean[] = [false, false];
  private readonly onTsMapped: (() => void)[] = [];
  private readonly onTsError: (() => void)[] = [];
  private readIdx = 0;
  private lastGpuTimeMs = 0;
  private lastDrawCalls = 0;
  private lastInstances = 0;
  private lastBatches: RenderBatches | null = null;
  private lastShadowLvp = new Float32Array(16);
  private lastShadowBrickVer = -1;
  private lastShadowWedgeVer = -1;
  private lastShadowSphereVer = -1;
  private lastShadowPropVer = new Int32Array(PROP_MESH_COUNT).fill(-1);
  private lastShadowQuakeX = 0;
  private lastShadowQuakeZ = 0;
  private readonly emptyDecalPixel = new Uint8Array(4);
  private shadowValid = false;
  private staticShadowValid = false;
  private lastShadowDynCount = -1;
  private lastShadowCsm = false;
  private lastShadowLvpFar = new Float32Array(16);
  private lastShadowBrickShadowStart = -1;
  private lastShadowBrickNearStart = -1;
  private lastShadowBrickNearEnd = -1;
  private lastShadowBrickStaticCount = -1;
  private lastShadowWedgeShadowStart = -1;
  private lastShadowWedgeNearStart = -1;
  private lastShadowWedgeNearEnd = -1;
  private lastShadowWedgeStaticCount = -1;
  private lastShadowSphereShadowStart = -1;
  private lastShadowSphereNearStart = -1;
  private lastShadowSphereNearEnd = -1;
  private lastShadowSphereStaticCount = -1;
  private lastShadowPropShadowStart = new Int32Array(PROP_MESH_COUNT).fill(-1);
  private lastShadowPropNearStart = new Int32Array(PROP_MESH_COUNT).fill(-1);
  private lastShadowPropNearEnd = new Int32Array(PROP_MESH_COUNT).fill(-1);
  private lastShadowPropStaticCount = new Int32Array(PROP_MESH_COUNT).fill(-1);
  private readonly onUncapturedError: (ev: GPUUncapturedErrorEvent) => void;
  private lastStaticBrickVer = -1;
  private lastStaticWedgeVer = -1;
  private uploadedSpheresStaticVersion = -1;
  private uploadedPropsStaticVersion: Int32Array;
  private lastStaticBrickTranspVer = -1;
  private lastWedgeTranspVer = -1;
  private lastSphereTranspVer = -1;
  private lastCylTranspVer = -1;
  private lastCwTranspVer = -1;
  private readonly cmdBufs: GPUCommandBuffer[] = new Array(1);
  private readonly clearColorObj: GPUColorDict = { r: 0.45, g: 0.72, b: 0.96, a: 1.0 };
  private readonly statsObj: RendererStats;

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
    shadowPipeFar: GPURenderPipeline,
    opaquePipe: GPURenderPipeline,
    avatarPipe: GPURenderPipeline,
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
    this.shadowPipeFar = shadowPipeFar;
    this.opaquePipe = opaquePipe;
    this.avatarPipe = avatarPipe;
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

    this.onUncapturedError = (ev: GPUUncapturedErrorEvent) => {
      if (this.lost || this.disposed) return;
      console.error('[Roadblocks WebGPU] Uncaptured GPU error:', ev.error?.message || ev);
      this.lost = true;
      onDeviceLost?.(ev.error?.message || 'uncaptured-error');
    };
    device.addEventListener?.('uncapturederror', this.onUncapturedError);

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
    this.instSphereTranspBuf = mkInst(MAX_SPHERE_TRANSP_INST);
    this.instCylTranspBuf = mkInst(MAX_CYL_TRANSP_INST);
    this.instCwTranspBuf = mkInst(MAX_CW_TRANSP_INST);
    this.instContactShadowBuf = mkInst(128);

    this.meshBrick = this.uploadMesh(buildBeveledBrickMesh());
    this.meshWedge = this.uploadMesh(buildWedgeMesh());
    this.meshHead = this.uploadMesh(buildR6HeadMesh());
    this.meshSphere = this.uploadMesh(buildSphereMesh());
    this.meshProps = buildPropMeshes().map((m) => this.uploadMesh(m));
    this.instPropBufs = this.meshProps.map(() => mkInst(MAX_PROP_INST));
    this.uploadedPropsStaticVersion = new Int32Array(this.meshProps.length).fill(-1);

    const copySrcUsage = (GPUTextureUsage as unknown as { COPY_SRC?: number }).COPY_SRC ?? 1;
    const copyDstUsage = GPUTextureUsage.COPY_DST ?? 2;
    this.shadowTex = device.createTexture({
      size: [this.shadowRes, this.shadowRes],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | copyDstUsage,
    });
    this.shadowView = this.shadowTex.createView();
    this.staticShadowTex = device.createTexture({
      size: [this.shadowRes, this.shadowRes],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | copySrcUsage,
    });
    this.staticShadowView = this.staticShadowTex.createView();
    this.shadowSamp = device.createSampler({
      compare: 'less-equal',
      magFilter: 'linear',
      minFilter: 'linear',
    });

    this.liveDecalTex = device.createTexture({
      size: [1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | (GPUTextureUsage.COPY_DST ?? 2),
    });
    device.queue.writeTexture?.(
      { texture: this.liveDecalTex },
      new Uint8Array(4),
      { bytesPerRow: 4, rowsPerImage: 1 },
      { width: 1, height: 1 }
    );
    this.liveDecalView = this.liveDecalTex.createView();
    this.liveDecalSamp = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    const mkShadowBG = (instBuf: GPUBuffer) =>
      device.createBindGroup({
        layout: this.shadowPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.frameUniformBuf } },
          { binding: 1, resource: { buffer: instBuf } },
        ],
      });

    this.shadowBG_Brick = mkShadowBG(this.instBrickOpaqueBuf);
    this.shadowBG_Wedge = mkShadowBG(this.instWedgeOpaqueBuf);
    this.shadowBG_Head = mkShadowBG(this.instHeadBuf);
    this.shadowBG_Sphere = mkShadowBG(this.instSphereBuf);
    this.shadowBG_Props = this.instPropBufs.map((b) => mkShadowBG(b));
    this.mainBG_Brick = this.mkWorldBG(this.opaquePipe, this.instBrickOpaqueBuf);
    this.mainBG_BrickAvatar = this.mkAvatarBG(this.avatarPipe, this.instBrickOpaqueBuf);
    this.mainBG_Transp = this.mkWorldBG(this.transpPipe, this.instBrickTranspBuf);
    this.mainBG_ContactShadow = this.mkWorldBG(this.transpPipe, this.instContactShadowBuf);
    this.mainBG_Wedge = this.mkWorldBG(this.opaquePipe, this.instWedgeOpaqueBuf);
    this.mainBG_WedgeTransp = this.mkWorldBG(this.transpPipe, this.instWedgeTranspBuf);
    this.mainBG_Head = this.mkAvatarBG(this.avatarPipe, this.instHeadBuf);
    this.mainBG_Sphere = this.mkWorldBG(this.opaquePipe, this.instSphereBuf);
    this.mainBG_SphereTransp = this.mkWorldBG(this.transpPipe, this.instSphereTranspBuf);
    this.mainBG_CylTransp = this.mkWorldBG(this.transpPipe, this.instCylTranspBuf);
    this.mainBG_CwTransp = this.mkWorldBG(this.transpPipe, this.instCwTranspBuf);
    this.mainBG_Props = this.instPropBufs.map((b) => this.mkWorldBG(this.opaquePipe, b));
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
        const slot = i;
        const buf = device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
        this.readBufs.push(buf);
        this.onTsMapped.push(() => {
          if (this.disposed || this.lost) {
            this.readPending[slot] = false;
            return;
          }
          try {
            const times = new BigInt64Array(buf.getMappedRange());
            const diffNs = Number(times[1] - times[0]);
            if (diffNs > 0 && diffNs < 5e8) {
              this.lastGpuTimeMs = diffNs / 1e6;
            }
            buf.unmap();
          } catch {
            // Buffer may be invalidated if device was lost concurrently
          } finally {
            this.readPending[slot] = false;
          }
        });
        this.onTsError.push(() => {
          this.readPending[slot] = false;
        });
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
    this.staticShadowPassDesc = {
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.staticShadowView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    };
    this.dynShadowPassDesc = {
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.shadowView,
        depthClearValue: 1.0,
        depthLoadOp: 'load',
        depthStoreOp: 'store',
      },
    };
    this.staticShadowCopySrc = { texture: this.staticShadowTex };
    this.shadowCopyDst = { texture: this.shadowTex };
    this.shadowCopySize = { width: this.shadowRes, height: this.shadowRes };
    this.mainColorAtt = {
      view: this.shadowView, // replaced in render()
      clearValue: this.clearColorObj,
      loadOp: 'clear',
      storeOp: this.sampleCount > 1 ? 'discard' : 'store',
    };
    this.statsObj = {
      backend: 'WebGPU',
      tier: this.tier,
      gpuTimeMs: 0,
      hasTimestampQueries: this.hasTimestamps,
      msaaSamples: this.sampleCount,
      shadowRes: this.shadowRes,
      drawCalls: 0,
      instances: 0,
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
    shadowPipeFar: GPURenderPipeline;
    opaquePipe: GPURenderPipeline;
    avatarPipe: GPURenderPipeline;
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
    const hasExplicitLayout =
      typeof device.createBindGroupLayout === 'function' &&
      typeof device.createPipelineLayout === 'function';
    const shadowLayout: GPUPipelineLayout | 'auto' = hasExplicitLayout
      ? device.createPipelineLayout({
          bindGroupLayouts: [
            device.createBindGroupLayout({
              entries: [
                { binding: 0, visibility: 1 /* GPUShaderStage.VERTEX */, buffer: { type: 'uniform' } },
                { binding: 1, visibility: 1 /* GPUShaderStage.VERTEX */, buffer: { type: 'read-only-storage' } },
              ],
            }),
          ],
        })
      : 'auto';
    const shadowPipe = device.createRenderPipeline({
      layout: shadowLayout,
      vertex: { module: shadowMod, entryPoint: 'vs_shadow', buffers: [vLayout] },
      primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'back' },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 4,
        depthBiasSlopeScale: 2.0,
      },
    });
    const shadowPipeFar = device.createRenderPipeline({
      layout: shadowLayout,
      vertex: { module: shadowMod, entryPoint: 'vs_shadow_far', buffers: [vLayout] },
      primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'back' },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 4,
        depthBiasSlopeScale: 2.0,
      },
    });
    const opaquePipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: mainMod, entryPoint: 'vs_main', buffers: [vLayout] },
      fragment: { module: mainMod, entryPoint: 'fs_opaque', targets: [{ format }] },
      primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: sampleCount },
    });
    const avatarPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: mainMod, entryPoint: 'vs_main', buffers: [vLayout] },
      fragment: { module: mainMod, entryPoint: 'fs_avatar', targets: [{ format }] },
      primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'back' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      multisample: { count: sampleCount },
    });
    const transpPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: mainMod, entryPoint: 'vs_main', buffers: [vLayout] },
      fragment: {
        module: mainMod,
        entryPoint: 'fs_transp',
        targets: [{
          format,
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'none' },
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
    return { shadowPipe, shadowPipeFar, opaquePipe, avatarPipe, transpPipe, skyPipe };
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
      const adapterInfo = (adapter as unknown as { info?: { isFallbackAdapter?: boolean } }).info;
      if (adapter.isFallbackAdapter || adapterInfo?.isFallbackAdapter) isFallback = true;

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

      try {
        const maxTexDim = Math.max(1024, Math.min(8192, adapter.limits?.maxTextureDimension2D ?? 8192));
        const shadowRes = Math.min(DEFAULT_SHADOW_RES, maxTexDim, isFallback ? 1024 : DEFAULT_SHADOW_RES);

        const r = new WebGPURenderer(
          device, ctx, format, hasTimestamps, isFallback, sampleCount, shadowRes, maxTexDim,
          pipes.shadowPipe, pipes.shadowPipeFar, pipes.opaquePipe, pipes.avatarPipe, pipes.transpPipe, pipes.skyPipe,
          onDeviceLost
        );
        r.resize(canvas.width || 1280, canvas.height || 720);
        return r;
      } catch (initErr) {
        try { ctx.unconfigure?.(); } catch { /* ignore */ }
        throw initErr;
      }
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

  private mkWorldBG(pipe: GPURenderPipeline, instBuf: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuf } },
        { binding: 1, resource: { buffer: instBuf } },
        { binding: 2, resource: this.shadowView },
        { binding: 3, resource: this.shadowSamp },
      ],
    });
  }

  private mkAvatarBG(pipe: GPURenderPipeline, instBuf: GPUBuffer): GPUBindGroup {
    return this.device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.frameUniformBuf } },
        { binding: 1, resource: { buffer: instBuf } },
        { binding: 2, resource: this.shadowView },
        { binding: 3, resource: this.shadowSamp },
        { binding: 4, resource: this.liveDecalView },
        { binding: 5, resource: this.liveDecalSamp },
      ],
    });
  }

  private rebuildMainBindGroups(): void {
    this.mainBG_BrickAvatar = this.mkAvatarBG(this.avatarPipe, this.instBrickOpaqueBuf);
    this.mainBG_Head = this.mkAvatarBG(this.avatarPipe, this.instHeadBuf);
  }

  private syncLiveDecalAtlas(): void {
    const ver = getLiveDecalAtlasVersion();
    if (ver === this.liveDecalVer) return;
    const px = getLiveDecalAtlasPixels();
    if (px && LIVE_DECAL_ATLAS_W <= this.maxTexDim && LIVE_DECAL_ATLAS_H <= this.maxTexDim) {
      if (!this.liveDecalAtlasAllocated) {
        this.liveDecalTex.destroy();
        this.liveDecalTex = this.device.createTexture({
          size: [LIVE_DECAL_ATLAS_W, LIVE_DECAL_ATLAS_H],
          format: 'rgba8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | (GPUTextureUsage.COPY_DST ?? 2),
        });
        this.liveDecalView = this.liveDecalTex.createView();
        this.liveDecalAtlasAllocated = true;
        this.rebuildMainBindGroups();
      }
      this.device.queue.writeTexture?.(
        { texture: this.liveDecalTex },
        px,
        { bytesPerRow: LIVE_DECAL_ATLAS_W * 4, rowsPerImage: LIVE_DECAL_ATLAS_H },
        { width: LIVE_DECAL_ATLAS_W, height: LIVE_DECAL_ATLAS_H }
      );
    } else {
      if (this.liveDecalAtlasAllocated) {
        this.liveDecalTex.destroy();
        this.liveDecalTex = this.device.createTexture({
          size: [1, 1],
          format: 'rgba8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | (GPUTextureUsage.COPY_DST ?? 2),
        });
        this.liveDecalView = this.liveDecalTex.createView();
        this.liveDecalAtlasAllocated = false;
        this.rebuildMainBindGroups();
      }
      this.device.queue.writeTexture?.(
        { texture: this.liveDecalTex },
        this.emptyDecalPixel,
        { bytesPerRow: 4, rowsPerImage: 1 },
        { width: 1, height: 1 }
      );
    }
    this.liveDecalVer = ver;
  }

  private drawGpuShadowCasters(sp: GPURenderPassEncoderExt, batches: RenderBatches, nearCascade = false): number {
    let draws = 0;
    if (nearCascade && batches.staticBrickNearShadowEnd < batches.staticBrickOpaqueCount) {
      const nearBricks = batches.staticBrickNearShadowEnd - batches.staticBrickNearShadowStart;
      const dynBricks = batches.brickOpaqueCount - batches.staticBrickOpaqueCount;
      if (nearBricks > 0 || dynBricks > 0) {
        sp.setBindGroup(0, this.shadowBG_Brick);
        sp.setVertexBuffer(0, this.meshBrick.vb);
        sp.setIndexBuffer(this.meshBrick.ib, 'uint16');
        if (nearBricks > 0) { sp.drawIndexed(this.meshBrick.indexCount, nearBricks, 0, 0, batches.staticBrickNearShadowStart); draws++; }
        if (dynBricks > 0) { sp.drawIndexed(this.meshBrick.indexCount, dynBricks, 0, 0, batches.staticBrickOpaqueCount); draws++; }
      }
    } else {
      const bStart = nearCascade ? batches.staticBrickNearShadowStart : batches.staticBrickShadowStart;
      const shadowBrickCount = batches.brickOpaqueCount - bStart;
      if (shadowBrickCount > 0) {
        sp.setBindGroup(0, this.shadowBG_Brick);
        sp.setVertexBuffer(0, this.meshBrick.vb);
        sp.setIndexBuffer(this.meshBrick.ib, 'uint16');
        sp.drawIndexed(this.meshBrick.indexCount, shadowBrickCount, 0, 0, bStart);
        draws++;
      }
    }
    if (nearCascade && batches.staticWedgeNearShadowEnd < batches.staticWedgeOpaqueCount) {
      const nearWedges = batches.staticWedgeNearShadowEnd - batches.staticWedgeNearShadowStart;
      const dynWedges = batches.wedgeOpaqueCount - batches.staticWedgeOpaqueCount;
      if (nearWedges > 0 || dynWedges > 0) {
        sp.setBindGroup(0, this.shadowBG_Wedge);
        sp.setVertexBuffer(0, this.meshWedge.vb);
        sp.setIndexBuffer(this.meshWedge.ib, 'uint16');
        if (nearWedges > 0) { sp.drawIndexed(this.meshWedge.indexCount, nearWedges, 0, 0, batches.staticWedgeNearShadowStart); draws++; }
        if (dynWedges > 0) { sp.drawIndexed(this.meshWedge.indexCount, dynWedges, 0, 0, batches.staticWedgeOpaqueCount); draws++; }
      }
    } else {
      const wStart = nearCascade ? batches.staticWedgeNearShadowStart : batches.staticWedgeShadowStart;
      const shadowWedgeCount = batches.wedgeOpaqueCount - wStart;
      if (shadowWedgeCount > 0) {
        sp.setBindGroup(0, this.shadowBG_Wedge);
        sp.setVertexBuffer(0, this.meshWedge.vb);
        sp.setIndexBuffer(this.meshWedge.ib, 'uint16');
        sp.drawIndexed(this.meshWedge.indexCount, shadowWedgeCount, 0, 0, wStart);
        draws++;
      }
    }
    if (batches.headCount > 0) {
      sp.setBindGroup(0, this.shadowBG_Head);
      sp.setVertexBuffer(0, this.meshHead.vb);
      sp.setIndexBuffer(this.meshHead.ib, 'uint16');
      sp.drawIndexed(this.meshHead.indexCount, batches.headCount);
      draws++;
    }
    if (nearCascade && batches.staticSphereNearShadowEnd < batches.spheresStaticCount) {
      const nearSph = batches.staticSphereNearShadowEnd - batches.staticSphereNearShadowStart;
      const dynSph = batches.sphereCount - batches.spheresStaticCount;
      if (nearSph > 0 || dynSph > 0) {
        sp.setBindGroup(0, this.shadowBG_Sphere);
        sp.setVertexBuffer(0, this.meshSphere.vb);
        sp.setIndexBuffer(this.meshSphere.ib, 'uint16');
        if (nearSph > 0) { sp.drawIndexed(this.meshSphere.indexCount, nearSph, 0, 0, batches.staticSphereNearShadowStart); draws++; }
        if (dynSph > 0) { sp.drawIndexed(this.meshSphere.indexCount, dynSph, 0, 0, batches.spheresStaticCount); draws++; }
      }
    } else {
      const sStart = nearCascade ? batches.staticSphereNearShadowStart : batches.staticSphereShadowStart;
      const shadowSphCount = batches.sphereCount - sStart;
      if (shadowSphCount > 0) {
        sp.setBindGroup(0, this.shadowBG_Sphere);
        sp.setVertexBuffer(0, this.meshSphere.vb);
        sp.setIndexBuffer(this.meshSphere.ib, 'uint16');
        sp.drawIndexed(this.meshSphere.indexCount, shadowSphCount, 0, 0, sStart);
        draws++;
      }
    }
    for (let k = 0; k < this.meshProps.length; k++) {
      if (nearCascade && batches.staticPropNearShadowEnd[k] < batches.propsStaticCount[k]) {
        const nearP = batches.staticPropNearShadowEnd[k] - batches.staticPropNearShadowStart[k];
        const dynP = batches.propCount[k] - batches.propsStaticCount[k];
        if (nearP > 0 || dynP > 0) {
          sp.setBindGroup(0, this.shadowBG_Props[k]);
          sp.setVertexBuffer(0, this.meshProps[k].vb);
          sp.setIndexBuffer(this.meshProps[k].ib, 'uint16');
          if (nearP > 0) { sp.drawIndexed(this.meshProps[k].indexCount, nearP, 0, 0, batches.staticPropNearShadowStart[k]); draws++; }
          if (dynP > 0) { sp.drawIndexed(this.meshProps[k].indexCount, dynP, 0, 0, batches.propsStaticCount[k]); draws++; }
        }
      } else {
        const pStart = nearCascade ? batches.staticPropNearShadowStart[k] : batches.staticPropShadowStart[k];
        const n = batches.propCount[k] - pStart;
        if (n <= 0) continue;
        sp.setBindGroup(0, this.shadowBG_Props[k]);
        sp.setVertexBuffer(0, this.meshProps[k].vb);
        sp.setIndexBuffer(this.meshProps[k].ib, 'uint16');
        sp.drawIndexed(this.meshProps[k].indexCount, n, 0, 0, pStart);
        draws++;
      }
    }
    return draws;
  }

  private drawGpuStaticShadowCasters(sp: GPURenderPassEncoderExt, batches: RenderBatches, nearCascade = false): number {
    let draws = 0;
    const bStart = nearCascade ? batches.staticBrickNearShadowStart : batches.staticBrickShadowStart;
    const bEnd = nearCascade ? batches.staticBrickNearShadowEnd : batches.staticBrickOpaqueCount;
    const staticBricks = bEnd - bStart;
    if (staticBricks > 0) {
      sp.setBindGroup(0, this.shadowBG_Brick);
      sp.setVertexBuffer(0, this.meshBrick.vb);
      sp.setIndexBuffer(this.meshBrick.ib, 'uint16');
      sp.drawIndexed(this.meshBrick.indexCount, staticBricks, 0, 0, bStart);
      draws++;
    }
    const wStart = nearCascade ? batches.staticWedgeNearShadowStart : batches.staticWedgeShadowStart;
    const wEnd = nearCascade ? batches.staticWedgeNearShadowEnd : batches.staticWedgeOpaqueCount;
    const staticWedges = wEnd - wStart;
    if (staticWedges > 0) {
      sp.setBindGroup(0, this.shadowBG_Wedge);
      sp.setVertexBuffer(0, this.meshWedge.vb);
      sp.setIndexBuffer(this.meshWedge.ib, 'uint16');
      sp.drawIndexed(this.meshWedge.indexCount, staticWedges, 0, 0, wStart);
      draws++;
    }
    const sStart = nearCascade ? batches.staticSphereNearShadowStart : batches.staticSphereShadowStart;
    const sEnd = nearCascade ? batches.staticSphereNearShadowEnd : batches.spheresStaticCount;
    const staticSpheres = sEnd - sStart;
    if (staticSpheres > 0) {
      sp.setBindGroup(0, this.shadowBG_Sphere);
      sp.setVertexBuffer(0, this.meshSphere.vb);
      sp.setIndexBuffer(this.meshSphere.ib, 'uint16');
      sp.drawIndexed(this.meshSphere.indexCount, staticSpheres, 0, 0, sStart);
      draws++;
    }
    for (let k = 0; k < this.meshProps.length; k++) {
      const pStart = nearCascade ? batches.staticPropNearShadowStart[k] : batches.staticPropShadowStart[k];
      const pEnd = nearCascade ? batches.staticPropNearShadowEnd[k] : batches.propsStaticCount[k];
      const n = pEnd - pStart;
      if (n <= 0) continue;
      sp.setBindGroup(0, this.shadowBG_Props[k]);
      sp.setVertexBuffer(0, this.meshProps[k].vb);
      sp.setIndexBuffer(this.meshProps[k].ib, 'uint16');
      sp.drawIndexed(this.meshProps[k].indexCount, n, 0, 0, pStart);
      draws++;
    }
    return draws;
  }

  private drawGpuDynamicShadowCasters(sp: GPURenderPassEncoderExt, batches: RenderBatches): number {
    let draws = 0;
    const dynBricks = batches.brickOpaqueCount - batches.staticBrickOpaqueCount;
    if (dynBricks > 0) {
      sp.setBindGroup(0, this.shadowBG_Brick);
      sp.setVertexBuffer(0, this.meshBrick.vb);
      sp.setIndexBuffer(this.meshBrick.ib, 'uint16');
      sp.drawIndexed(this.meshBrick.indexCount, dynBricks, 0, 0, batches.staticBrickOpaqueCount);
      draws++;
    }
    const dynWedges = batches.wedgeOpaqueCount - batches.staticWedgeOpaqueCount;
    if (dynWedges > 0) {
      sp.setBindGroup(0, this.shadowBG_Wedge);
      sp.setVertexBuffer(0, this.meshWedge.vb);
      sp.setIndexBuffer(this.meshWedge.ib, 'uint16');
      sp.drawIndexed(this.meshWedge.indexCount, dynWedges, 0, 0, batches.staticWedgeOpaqueCount);
      draws++;
    }
    if (batches.headCount > 0) {
      sp.setBindGroup(0, this.shadowBG_Head);
      sp.setVertexBuffer(0, this.meshHead.vb);
      sp.setIndexBuffer(this.meshHead.ib, 'uint16');
      sp.drawIndexed(this.meshHead.indexCount, batches.headCount);
      draws++;
    }
    const dynSpheres = batches.sphereCount - batches.spheresStaticCount;
    if (dynSpheres > 0) {
      sp.setBindGroup(0, this.shadowBG_Sphere);
      sp.setVertexBuffer(0, this.meshSphere.vb);
      sp.setIndexBuffer(this.meshSphere.ib, 'uint16');
      sp.drawIndexed(this.meshSphere.indexCount, dynSpheres, 0, 0, batches.spheresStaticCount);
      draws++;
    }
    for (let k = 0; k < this.meshProps.length; k++) {
      const n = batches.propCount[k] - batches.propsStaticCount[k];
      if (n <= 0) continue;
      sp.setBindGroup(0, this.shadowBG_Props[k]);
      sp.setVertexBuffer(0, this.meshProps[k].vb);
      sp.setIndexBuffer(this.meshProps[k].ib, 'uint16');
      sp.drawIndexed(this.meshProps[k].indexCount, n, 0, 0, batches.propsStaticCount[k]);
      draws++;
    }
    return draws;
  }

  public render(
    viewProj: Float32Array,
    invViewProj: Float32Array,
    lightViewProj: Float32Array,
    camX: number, camY: number, camZ: number,
    simTime: number,
    batches: RenderBatches,
    atmosphere: Readonly<AtmosphereState> = DEFAULT_ATMOSPHERE,
    lightViewProjFar?: Float32Array
  ): void {
    if (this.lost) return;
    this.syncLiveDecalAtlas();
    // Acquire swapchain texture first and guarantee MSAA/depth attachments match its exact dimensions!
    let swapTex: GPUTexture;
    try {
      swapTex = this.ctx.getCurrentTexture();
    } catch {
      return;
    }
    if (!swapTex) return;
    const rawW = swapTex.width || this.width;
    const rawH = swapTex.height || this.height;
    if (rawW <= 0 || rawH <= 0) return;
    const sw = Math.min(this.maxTexDim, Math.floor(rawW));
    const sh = Math.min(this.maxTexDim, Math.floor(rawH));
    if (sw <= 0 || sh <= 0) return;
    if (rawW > this.maxTexDim || rawH > this.maxTexDim) return;
    if (!this.depthTex || sw !== this.width || sh !== this.height) {
      this.resize(sw, sh);
    }

    // Pack frame uniforms into preallocated Float32Array
    const u = this.frameUniformData;
    u.set(viewProj, 0);
    u.set(invViewProj, 16);
    u.set(lightViewProj, 32);
    u[48] = camX; u[49] = camY; u[50] = camZ; u[51] = simTime;
    const sunDir = atmosphere.sunDir;
    const rawSdx = sunDir ? sunDir[0] : 0.45;
    const rawSdy = sunDir ? sunDir[1] : 0.78;
    const rawSdz = sunDir ? sunDir[2] : 0.42;
    const sdLen = Math.hypot(rawSdx, rawSdy, rawSdz) || 1;
    u[52] = rawSdx / sdLen;
    u[53] = rawSdy / sdLen;
    u[54] = rawSdz / sdLen;
    u[55] = 1.0 / this.shadowRes;
    u[56] = atmosphere.skyZenith[0]; u[57] = atmosphere.skyZenith[1]; u[58] = atmosphere.skyZenith[2]; u[59] = atmosphere.ambientTint;
    u[60] = atmosphere.skyHorizon[0]; u[61] = atmosphere.skyHorizon[1]; u[62] = atmosphere.skyHorizon[2]; u[63] = atmosphere.fogDensity;
    u[64] = atmosphere.fogColor[0]; u[65] = atmosphere.fogColor[1]; u[66] = atmosphere.fogColor[2]; u[67] = atmosphere.flashBoost;
    u[68] = atmosphere.sunColor[0]; u[69] = atmosphere.sunColor[1]; u[70] = atmosphere.sunColor[2]; u[71] = batches.skyboxId;
    u[72] = batches.pointLightCount; u[73] = lightViewProjFar ? 1.0 : 0.0; u[74] = batches.quakeOffsetX; u[75] = batches.quakeOffsetZ;
    u.set(batches.pointLightPos, 76);
    u.set(batches.pointLightCol, 140);
    u.set(lightViewProjFar ?? lightViewProj, 204);
    this.device.queue.writeBuffer(this.frameUniformBuf, 0, u.buffer, u.byteOffset, u.byteLength);

    // Upload only active instance ranges (ZERO .subarray() allocations via 5-arg writeBuffer!)
    const sameBatches = batches === this.lastBatches;
    if (sameBatches && batches.staticBrickOpaqueVersion === this.lastStaticBrickVer) {
      const staticCount = batches.staticBrickOpaqueCount;
      const tailCount = batches.brickOpaqueCount - staticCount;
      if (tailCount > 0) {
        const byteOff = staticCount * INSTANCE_BYTES;
        this.device.queue.writeBuffer(
          this.instBrickOpaqueBuf, byteOff,
          batches.brickOpaque.buffer, batches.brickOpaque.byteOffset + byteOff,
          tailCount * INSTANCE_BYTES
        );
      }
    } else {
      if (batches.brickOpaqueCount > 0) {
        this.device.queue.writeBuffer(
          this.instBrickOpaqueBuf, 0,
          batches.brickOpaque.buffer, batches.brickOpaque.byteOffset,
          batches.brickOpaqueCount * INSTANCE_BYTES
        );
      }
      this.lastStaticBrickVer = batches.staticBrickOpaqueVersion;
    }
    if (batches.contactShadowCount > 0) {
      this.device.queue.writeBuffer(
        this.instContactShadowBuf, 0,
        batches.contactShadowBuf.buffer, batches.contactShadowBuf.byteOffset,
        batches.contactShadowCount * INSTANCE_BYTES
      );
    }
    if (sameBatches && batches.staticBrickTranspVersion === this.lastStaticBrickTranspVer) {
      const staticCount = batches.staticBrickTranspCount;
      const tailCount = batches.brickTranspCount - staticCount;
      if (tailCount > 0) {
        const byteOff = staticCount * INSTANCE_BYTES;
        this.device.queue.writeBuffer(
          this.instBrickTranspBuf, byteOff,
          batches.brickTransp.buffer, batches.brickTransp.byteOffset + byteOff,
          tailCount * INSTANCE_BYTES
        );
      }
    } else {
      if (batches.brickTranspCount > 0) {
        this.device.queue.writeBuffer(
          this.instBrickTranspBuf, 0,
          batches.brickTransp.buffer, batches.brickTransp.byteOffset,
          batches.brickTranspCount * INSTANCE_BYTES
        );
      }
      this.lastStaticBrickTranspVer = batches.staticBrickTranspVersion;
    }
    if (sameBatches && batches.staticWedgeOpaqueVersion === this.lastStaticWedgeVer) {
      const staticCount = batches.staticWedgeOpaqueCount;
      const tailCount = batches.wedgeOpaqueCount - staticCount;
      if (tailCount > 0) {
        const byteOff = staticCount * INSTANCE_BYTES;
        this.device.queue.writeBuffer(
          this.instWedgeOpaqueBuf, byteOff,
          batches.wedgeOpaque.buffer, batches.wedgeOpaque.byteOffset + byteOff,
          tailCount * INSTANCE_BYTES
        );
      }
    } else {
      if (batches.wedgeOpaqueCount > 0) {
        this.device.queue.writeBuffer(
          this.instWedgeOpaqueBuf, 0,
          batches.wedgeOpaque.buffer, batches.wedgeOpaque.byteOffset,
          batches.wedgeOpaqueCount * INSTANCE_BYTES
        );
      }
      this.lastStaticWedgeVer = batches.staticWedgeOpaqueVersion;
    }
    if (batches.wedgeTranspCount > 0 && (!sameBatches || batches.wedgeTranspVersion !== this.lastWedgeTranspVer)) {
      this.device.queue.writeBuffer(
        this.instWedgeTranspBuf, 0,
        batches.wedgeTransp.buffer, batches.wedgeTransp.byteOffset,
        batches.wedgeTranspCount * INSTANCE_BYTES
      );
      this.lastWedgeTranspVer = batches.wedgeTranspVersion;
    }
    if (batches.headCount > 0) {
      this.device.queue.writeBuffer(
        this.instHeadBuf, 0,
        batches.heads.buffer, batches.heads.byteOffset,
        batches.headCount * INSTANCE_BYTES
      );
    }
    if (sameBatches && batches.spheresStaticVersion === this.uploadedSpheresStaticVersion) {
      const staticCount = batches.spheresStaticCount;
      const tailCount = batches.sphereCount - staticCount;
      if (tailCount > 0) {
        const byteOff = staticCount * INSTANCE_BYTES;
        this.device.queue.writeBuffer(
          this.instSphereBuf, byteOff,
          batches.spheres.buffer, batches.spheres.byteOffset + byteOff,
          tailCount * INSTANCE_BYTES
        );
      }
    } else {
      if (batches.sphereCount > 0) {
        this.device.queue.writeBuffer(
          this.instSphereBuf, 0,
          batches.spheres.buffer, batches.spheres.byteOffset,
          batches.sphereCount * INSTANCE_BYTES
        );
      }
      this.uploadedSpheresStaticVersion = batches.spheresStaticVersion;
    }
    if (batches.sphereTranspCount > 0 && (!sameBatches || batches.sphereTranspVersion !== this.lastSphereTranspVer)) {
      this.device.queue.writeBuffer(
        this.instSphereTranspBuf, 0,
        batches.sphereTransp.buffer, batches.sphereTransp.byteOffset,
        batches.sphereTranspCount * INSTANCE_BYTES
      );
      this.lastSphereTranspVer = batches.sphereTranspVersion;
    }
    if (batches.cylTranspCount > 0 && (!sameBatches || batches.cylTranspVersion !== this.lastCylTranspVer)) {
      this.device.queue.writeBuffer(
        this.instCylTranspBuf, 0,
        batches.cylTransp.buffer, batches.cylTransp.byteOffset,
        batches.cylTranspCount * INSTANCE_BYTES
      );
      this.lastCylTranspVer = batches.cylTranspVersion;
    }
    if (batches.cwTranspCount > 0 && (!sameBatches || batches.cwTranspVersion !== this.lastCwTranspVer)) {
      this.device.queue.writeBuffer(
        this.instCwTranspBuf, 0,
        batches.cwTransp.buffer, batches.cwTransp.byteOffset,
        batches.cwTranspCount * INSTANCE_BYTES
      );
      this.lastCwTranspVer = batches.cwTranspVersion;
    }
    for (let k = 0; k < this.meshProps.length; k++) {
      const n = batches.propCount[k];
      if (sameBatches && batches.propsStaticVersion[k] === this.uploadedPropsStaticVersion[k]) {
        const staticCount = batches.propsStaticCount[k];
        const tailCount = n - staticCount;
        if (tailCount > 0) {
          const byteOff = staticCount * INSTANCE_BYTES;
          this.device.queue.writeBuffer(
            this.instPropBufs[k], byteOff,
            batches.props[k].buffer, batches.props[k].byteOffset + byteOff,
            tailCount * INSTANCE_BYTES
          );
        }
      } else {
        if (n > 0) {
          this.device.queue.writeBuffer(
            this.instPropBufs[k], 0,
            batches.props[k].buffer, batches.props[k].byteOffset,
            n * INSTANCE_BYTES
          );
        }
        this.uploadedPropsStaticVersion[k] = batches.propsStaticVersion[k];
      }
    }
    this.lastBatches = batches;

    const enc = this.device.createCommandEncoder();
    let draws = 0;

    // 1. Directional Sun Shadow Pass (with static depth cache + dynamic-only overlay)
    let currDynCount = batches.headCount +
      Math.max(0, batches.sphereCount - batches.spheresStaticCount) +
      Math.max(0, batches.brickOpaqueCount - batches.staticBrickOpaqueCount) +
      Math.max(0, batches.wedgeOpaqueCount - batches.staticWedgeOpaqueCount);
    for (let k = 0; k < this.meshProps.length; k++) {
      currDynCount += Math.max(0, batches.propCount[k] - batches.propsStaticCount[k]);
    }
    const csmNow = !!lightViewProjFar;
    const encExt = enc as GPUCommandEncoderExt;
    const useStaticCache = typeof encExt.copyTextureToTexture === 'function';
    let staticDirty = !this.staticShadowValid || !sameBatches || csmNow !== this.lastShadowCsm ||
      batches.staticBrickOpaqueVersion !== this.lastShadowBrickVer ||
      batches.staticBrickShadowStart !== this.lastShadowBrickShadowStart ||
      batches.staticBrickNearShadowStart !== this.lastShadowBrickNearStart ||
      batches.staticBrickNearShadowEnd !== this.lastShadowBrickNearEnd ||
      batches.staticBrickOpaqueCount !== this.lastShadowBrickStaticCount ||
      batches.staticWedgeOpaqueVersion !== this.lastShadowWedgeVer ||
      batches.staticWedgeShadowStart !== this.lastShadowWedgeShadowStart ||
      batches.staticWedgeNearShadowStart !== this.lastShadowWedgeNearStart ||
      batches.staticWedgeNearShadowEnd !== this.lastShadowWedgeNearEnd ||
      batches.staticWedgeOpaqueCount !== this.lastShadowWedgeStaticCount ||
      batches.spheresStaticVersion !== this.lastShadowSphereVer ||
      batches.staticSphereShadowStart !== this.lastShadowSphereShadowStart ||
      batches.staticSphereNearShadowStart !== this.lastShadowSphereNearStart ||
      batches.staticSphereNearShadowEnd !== this.lastShadowSphereNearEnd ||
      batches.spheresStaticCount !== this.lastShadowSphereStaticCount ||
      batches.quakeOffsetX !== this.lastShadowQuakeX ||
      batches.quakeOffsetZ !== this.lastShadowQuakeZ;
    if (!staticDirty) {
      for (let k = 0; k < this.meshProps.length; k++) {
        if (
          batches.propsStaticVersion[k] !== this.lastShadowPropVer[k] ||
          batches.staticPropShadowStart[k] !== this.lastShadowPropShadowStart[k] ||
          batches.staticPropNearShadowStart[k] !== this.lastShadowPropNearStart[k] ||
          batches.staticPropNearShadowEnd[k] !== this.lastShadowPropNearEnd[k] ||
          batches.propsStaticCount[k] !== this.lastShadowPropStaticCount[k]
        ) { staticDirty = true; break; }
      }
    }
    if (!staticDirty) {
      for (let i = 0; i < 16; i++) {
        if (Math.abs(lightViewProj[i] - this.lastShadowLvp[i]) > 1e-5) { staticDirty = true; break; }
        if (lightViewProjFar && Math.abs(lightViewProjFar[i] - this.lastShadowLvpFar[i]) > 1e-5) { staticDirty = true; break; }
      }
    }
    const needShadowUpdate = staticDirty || !this.shadowValid || currDynCount > 0 || currDynCount !== this.lastShadowDynCount;
    if (needShadowUpdate) {
      if (staticDirty) {
        this.lastShadowLvp.set(lightViewProj);
        if (lightViewProjFar) this.lastShadowLvpFar.set(lightViewProjFar);
        this.lastShadowCsm = csmNow;
        this.lastShadowBrickVer = batches.staticBrickOpaqueVersion;
        this.lastShadowBrickShadowStart = batches.staticBrickShadowStart;
        this.lastShadowBrickNearStart = batches.staticBrickNearShadowStart;
        this.lastShadowBrickNearEnd = batches.staticBrickNearShadowEnd;
        this.lastShadowBrickStaticCount = batches.staticBrickOpaqueCount;
        this.lastShadowWedgeVer = batches.staticWedgeOpaqueVersion;
        this.lastShadowWedgeShadowStart = batches.staticWedgeShadowStart;
        this.lastShadowWedgeNearStart = batches.staticWedgeNearShadowStart;
        this.lastShadowWedgeNearEnd = batches.staticWedgeNearShadowEnd;
        this.lastShadowWedgeStaticCount = batches.staticWedgeOpaqueCount;
        this.lastShadowSphereVer = batches.spheresStaticVersion;
        this.lastShadowSphereShadowStart = batches.staticSphereShadowStart;
        this.lastShadowSphereNearStart = batches.staticSphereNearShadowStart;
        this.lastShadowSphereNearEnd = batches.staticSphereNearShadowEnd;
        this.lastShadowSphereStaticCount = batches.spheresStaticCount;
        for (let k = 0; k < this.meshProps.length; k++) {
          this.lastShadowPropVer[k] = batches.propsStaticVersion[k];
          this.lastShadowPropShadowStart[k] = batches.staticPropShadowStart[k];
          this.lastShadowPropNearStart[k] = batches.staticPropNearShadowStart[k];
          this.lastShadowPropNearEnd[k] = batches.staticPropNearShadowEnd[k];
          this.lastShadowPropStaticCount[k] = batches.propsStaticCount[k];
        }
        this.lastShadowQuakeX = batches.quakeOffsetX;
        this.lastShadowQuakeZ = batches.quakeOffsetZ;
      }
      this.lastShadowDynCount = currDynCount;
      this.shadowValid = true;
      if (useStaticCache) {
        if (staticDirty) {
          this.staticShadowValid = true;
          const spStatic = enc.beginRenderPass(this.staticShadowPassDesc) as GPURenderPassEncoderExt;
          if (lightViewProjFar) {
            const half = this.shadowRes >> 1;
            spStatic.setViewport(0, 0, half, half, 0, 1);
            spStatic.setPipeline(this.shadowPipe);
            draws += this.drawGpuStaticShadowCasters(spStatic, batches, true);
            spStatic.setViewport(half, 0, half, half, 0, 1);
            spStatic.setPipeline(this.shadowPipeFar);
            draws += this.drawGpuStaticShadowCasters(spStatic, batches, false);
          } else {
            spStatic.setPipeline(this.shadowPipe);
            draws += this.drawGpuStaticShadowCasters(spStatic, batches, false);
          }
          spStatic.end();
        }
        // Dawn: depth32float copyTextureToTexture must cover the full subresource; a partial copy invalidates the frame's encoder (black screen).
        encExt.copyTextureToTexture!(this.staticShadowCopySrc, this.shadowCopyDst, this.shadowCopySize);
        if (currDynCount > 0) {
          const spDyn = enc.beginRenderPass(this.dynShadowPassDesc) as GPURenderPassEncoderExt;
          if (lightViewProjFar) {
            const half = this.shadowRes >> 1;
            spDyn.setViewport(0, 0, half, half, 0, 1);
            spDyn.setPipeline(this.shadowPipe);
            draws += this.drawGpuDynamicShadowCasters(spDyn, batches);
            spDyn.setViewport(half, 0, half, half, 0, 1);
            spDyn.setPipeline(this.shadowPipeFar);
            draws += this.drawGpuDynamicShadowCasters(spDyn, batches);
          } else {
            spDyn.setPipeline(this.shadowPipe);
            draws += this.drawGpuDynamicShadowCasters(spDyn, batches);
          }
          spDyn.end();
        }
      } else {
        this.staticShadowValid = true;
        const sp = enc.beginRenderPass(this.shadowPassDesc) as GPURenderPassEncoderExt;
        if (lightViewProjFar) {
          const half = this.shadowRes >> 1;
          sp.setViewport(0, 0, half, half, 0, 1);
          sp.setPipeline(this.shadowPipe);
          draws += this.drawGpuShadowCasters(sp, batches, true);
          sp.setViewport(half, 0, half, half, 0, 1);
          sp.setPipeline(this.shadowPipeFar);
          draws += this.drawGpuShadowCasters(sp, batches, false);
        } else {
          sp.setPipeline(this.shadowPipe);
          draws += this.drawGpuShadowCasters(sp, batches, false);
        }
        sp.end();
      }
    }

    // 2. Main Color + Depth Pass (with optional GPU timestamp queries, preallocated descriptor)
    const swapView = swapTex.createView();
    if (this.msaaView) {
      this.mainColorAtt.view = this.msaaView;
      this.mainColorAtt.resolveTarget = swapView;
    } else {
      this.mainColorAtt.view = swapView;
      this.mainColorAtt.resolveTarget = undefined;
    }

    this.clearColorObj.r = atmosphere.skyHorizon[0];
    this.clearColorObj.g = atmosphere.skyHorizon[1];
    this.clearColorObj.b = atmosphere.skyHorizon[2];
    this.mainColorAtt.clearValue = this.clearColorObj;
    const rp = enc.beginRenderPass(this.mainPassDesc) as GPURenderPassEncoderExt;

    // Check if dynamic opaque bricks contain any MAT_TSHIRT (6) or MAT_HEAD (3) instance
    let hasAvatarDynBrick = false;
    const dynBrickStart = batches.staticBrickOpaqueCount;
    const dynBrickCount = batches.brickOpaqueCount - dynBrickStart;
    if (dynBrickCount > 0) {
      const bo = batches.brickOpaque;
      for (let i = dynBrickStart; i < batches.brickOpaqueCount; i++) {
        const mt = bo[i * INSTANCE_FLOATS + 20];
        if (mt === 6 || mt === 3) { hasAvatarDynBrick = true; break; }
      }
    }

    // Opaque World instanced meshes (Early-Z enabled, no evalClassicFace/evalTShirt)
    rp.setPipeline(this.opaquePipe);
    if (batches.brickOpaqueCount > 0) {
      rp.setBindGroup(0, this.mainBG_Brick);
      rp.setVertexBuffer(0, this.meshBrick.vb);
      rp.setIndexBuffer(this.meshBrick.ib, 'uint16');
      if (hasAvatarDynBrick) {
        const staticEnd = Math.min(batches.staticBrickMainEnd, dynBrickStart);
        if (staticEnd > 0) {
          rp.drawIndexed(this.meshBrick.indexCount, staticEnd, 0, 0, 0);
          draws++;
        }
      } else if (batches.staticBrickMainEnd < batches.staticBrickOpaqueCount) {
        if (batches.staticBrickMainEnd > 0) {
          rp.drawIndexed(this.meshBrick.indexCount, batches.staticBrickMainEnd, 0, 0, 0);
          draws++;
        }
        if (dynBrickCount > 0) {
          rp.drawIndexed(this.meshBrick.indexCount, dynBrickCount, 0, 0, dynBrickStart);
          draws++;
        }
      } else {
        rp.drawIndexed(this.meshBrick.indexCount, batches.brickOpaqueCount);
        draws++;
      }
    }
    if (batches.wedgeOpaqueCount > 0) {
      rp.setBindGroup(0, this.mainBG_Wedge);
      rp.setVertexBuffer(0, this.meshWedge.vb);
      rp.setIndexBuffer(this.meshWedge.ib, 'uint16');
      if (batches.staticWedgeMainEnd < batches.staticWedgeOpaqueCount) {
        if (batches.staticWedgeMainEnd > 0) {
          rp.drawIndexed(this.meshWedge.indexCount, batches.staticWedgeMainEnd, 0, 0, 0);
          draws++;
        }
        const dynCount = batches.wedgeOpaqueCount - batches.staticWedgeOpaqueCount;
        if (dynCount > 0) {
          rp.drawIndexed(this.meshWedge.indexCount, dynCount, 0, 0, batches.staticWedgeOpaqueCount);
          draws++;
        }
      } else {
        rp.drawIndexed(this.meshWedge.indexCount, batches.wedgeOpaqueCount);
        draws++;
      }
    }
    if (batches.sphereCount > 0) {
      rp.setBindGroup(0, this.mainBG_Sphere);
      rp.setVertexBuffer(0, this.meshSphere.vb);
      rp.setIndexBuffer(this.meshSphere.ib, 'uint16');
      if (batches.staticSphereMainEnd < batches.spheresStaticCount) {
        if (batches.staticSphereMainEnd > 0) {
          rp.drawIndexed(this.meshSphere.indexCount, batches.staticSphereMainEnd, 0, 0, 0);
          draws++;
        }
        const dynCount = batches.sphereCount - batches.spheresStaticCount;
        if (dynCount > 0) {
          rp.drawIndexed(this.meshSphere.indexCount, dynCount, 0, 0, batches.spheresStaticCount);
          draws++;
        }
      } else {
        rp.drawIndexed(this.meshSphere.indexCount, batches.sphereCount);
        draws++;
      }
    }
    for (let k = 0; k < this.meshProps.length; k++) {
      const n = batches.propCount[k];
      if (n <= 0) continue;
      rp.setBindGroup(0, this.mainBG_Props[k]);
      rp.setVertexBuffer(0, this.meshProps[k].vb);
      rp.setIndexBuffer(this.meshProps[k].ib, 'uint16');
      if (batches.staticPropMainEnd[k] < batches.propsStaticCount[k]) {
        if (batches.staticPropMainEnd[k] > 0) {
          rp.drawIndexed(this.meshProps[k].indexCount, batches.staticPropMainEnd[k], 0, 0, 0);
          draws++;
        }
        const dynCount = n - batches.propsStaticCount[k];
        if (dynCount > 0) {
          rp.drawIndexed(this.meshProps[k].indexCount, dynCount, 0, 0, batches.propsStaticCount[k]);
          draws++;
        }
      } else {
        rp.drawIndexed(this.meshProps[k].indexCount, n);
        draws++;
      }
    }
    if (batches.headCount > 0 || hasAvatarDynBrick) {
      rp.setPipeline(this.avatarPipe);
      if (hasAvatarDynBrick) {
        rp.setBindGroup(0, this.mainBG_BrickAvatar);
        rp.setVertexBuffer(0, this.meshBrick.vb);
        rp.setIndexBuffer(this.meshBrick.ib, 'uint16');
        rp.drawIndexed(this.meshBrick.indexCount, dynBrickCount, 0, 0, dynBrickStart);
        draws++;
      }
      if (batches.headCount > 0) {
        rp.setBindGroup(0, this.mainBG_Head);
        rp.setVertexBuffer(0, this.meshHead.vb);
        rp.setIndexBuffer(this.meshHead.ib, 'uint16');
        rp.drawIndexed(this.meshHead.indexCount, batches.headCount);
        draws++;
      }
    }

    // Procedural Daytime Skybox Clouds
    rp.setPipeline(this.skyPipe);
    rp.setBindGroup(0, this.skyBG);
    rp.draw(3);
    draws++;

    // Translucent neon portals, acid flood, wedges, spheres, cylinders, corner wedges, & particles
    if (
      batches.contactShadowCount > 0 ||
      batches.brickTranspCount > 0 ||
      batches.wedgeTranspCount > 0 ||
      batches.sphereTranspCount > 0 ||
      batches.cylTranspCount > 0 ||
      batches.cwTranspCount > 0
    ) {
      rp.setPipeline(this.transpPipe);
      if (batches.contactShadowCount > 0) {
        rp.setBindGroup(0, this.mainBG_ContactShadow);
        rp.setVertexBuffer(0, this.meshBrick.vb);
        rp.setIndexBuffer(this.meshBrick.ib, 'uint16');
        rp.drawIndexed(this.meshBrick.indexCount, batches.contactShadowCount);
        draws++;
      }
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
      if (batches.sphereTranspCount > 0) {
        rp.setBindGroup(0, this.mainBG_SphereTransp);
        rp.setVertexBuffer(0, this.meshSphere.vb);
        rp.setIndexBuffer(this.meshSphere.ib, 'uint16');
        rp.drawIndexed(this.meshSphere.indexCount, batches.sphereTranspCount);
        draws++;
      }
      if (batches.cylTranspCount > 0) {
        const cylMesh = this.meshProps[PROP_CYL];
        rp.setBindGroup(0, this.mainBG_CylTransp);
        rp.setVertexBuffer(0, cylMesh.vb);
        rp.setIndexBuffer(cylMesh.ib, 'uint16');
        rp.drawIndexed(cylMesh.indexCount, batches.cylTranspCount);
        draws++;
      }
      if (batches.cwTranspCount > 0) {
        const cwMesh = this.meshProps[PROP_CORNER_WEDGE];
        rp.setBindGroup(0, this.mainBG_CwTransp);
        rp.setVertexBuffer(0, cwMesh.vb);
        rp.setIndexBuffer(cwMesh.ib, 'uint16');
        rp.drawIndexed(cwMesh.indexCount, batches.cwTranspCount);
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

    this.cmdBufs[0] = enc.finish();
    this.device.queue.submit(this.cmdBufs);

    if (triggerRead) {
      this.readBufs[curSlot].mapAsync(GPUMapMode.READ).then(
        this.onTsMapped[curSlot],
        this.onTsError[curSlot]
      );
    }

    this.lastDrawCalls = draws;
    let propTotal = 0;
    for (let k = 0; k < batches.propCount.length; k++) propTotal += batches.propCount[k];
    this.lastInstances =
      batches.brickOpaqueCount +
      batches.contactShadowCount +
      batches.brickTranspCount +
      batches.wedgeOpaqueCount +
      batches.wedgeTranspCount +
      batches.headCount +
      batches.sphereCount +
      batches.sphereTranspCount +
      batches.cylTranspCount +
      batches.cwTranspCount +
      propTotal;
  }

  public getStats(): RendererStats {
    const s = this.statsObj;
    s.gpuTimeMs = this.lastGpuTimeMs;
    s.drawCalls = this.lastDrawCalls;
    s.instances = this.lastInstances;
    return s;
  }

  public dispose(unconfigureCanvas = true): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lost = true;
    (this.device as unknown as { removeEventListener?: (t: string, fn: (ev: GPUUncapturedErrorEvent) => void) => void })
      .removeEventListener?.('uncapturederror', this.onUncapturedError);
    this.depthTex?.destroy();
    this.msaaTex?.destroy();
    this.shadowTex.destroy();
    this.staticShadowTex.destroy();
    this.liveDecalTex.destroy();
    this.frameUniformBuf.destroy();
    this.instBrickOpaqueBuf.destroy();
    this.instBrickTranspBuf.destroy();
    this.instContactShadowBuf.destroy();
    this.instWedgeOpaqueBuf.destroy();
    this.instWedgeTranspBuf.destroy();
    this.instHeadBuf.destroy();
    this.instSphereBuf.destroy();
    this.instSphereTranspBuf.destroy();
    this.instCylTranspBuf.destroy();
    this.instCwTranspBuf.destroy();
    this.meshBrick.vb.destroy();
    this.meshBrick.ib.destroy();
    this.meshWedge.vb.destroy();
    this.meshWedge.ib.destroy();
    this.meshHead.vb.destroy();
    this.meshHead.ib.destroy();
    this.meshSphere.vb.destroy();
    this.meshSphere.ib.destroy();
    for (const b of this.instPropBufs) b.destroy();
    for (const m of this.meshProps) { m.vb.destroy(); m.ib.destroy(); }
    this.querySet?.destroy();
    this.resolveBuf?.destroy();
    for (const b of this.readBufs) b.destroy();
    if (unconfigureCanvas) {
      this.ctx.unconfigure?.();
    }
    this.device.destroy?.();
  }
}
