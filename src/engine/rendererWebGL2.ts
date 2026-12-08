// Compact Visual-Parity WebGL2 Fallback Renderer (zero external libraries).
// Activated ONLY when navigator.gpu has no adapter (e.g., headless software SwiftShader
// without Vulkan WebGPU). Uses identical preallocated instance buffers & procedural shaders!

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
  type RenderBatchesCaps,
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
import type { IRenderer, RendererStats } from './rendererWebGPU';

const SHADOW_RES = 2048;

const FRAME_UBO_FLOATS = 220;
const GLSL_FRAME_UBO = `
layout(std140) uniform FrameUniforms {
  mat4 uViewProj;
  mat4 uInvVP;
  mat4 uLightVP;
  vec4 uCamPos;
  vec4 uSunDir;
  vec4 uSkyZenith;
  vec4 uSkyHorizon;
  vec4 uFogColor;
  vec4 uSunColor;
  vec4 uPointLightMeta;
  vec4 uPointLightPos[16];
  vec4 uPointLightCol[16];
  mat4 uLightVPFar;
};
`;

const VS_SHADOW = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=3) in vec4 iM0;
layout(location=4) in vec4 iM1;
layout(location=5) in vec4 iM2;
layout(location=6) in vec4 iM3;

uniform mat4 uLightVP;
uniform vec2 uQuakeOffset;

void main() {
  mat4 model = mat4(iM0, iM1, iM2, iM3);
  vec4 wp = model * vec4(aPos, 1.0);
  wp.x += uQuakeOffset.x;
  wp.z += uQuakeOffset.y;
  gl_Position = uLightVP * wp;
}
`;

const FS_SHADOW = `#version 300 es
precision highp float;
void main() {}
`;

const VS_MAIN = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec2 aUv;
layout(location=3) in vec4 iM0;
layout(location=4) in vec4 iM1;
layout(location=5) in vec4 iM2;
layout(location=6) in vec4 iM3;
layout(location=7) in vec4 iColor;
layout(location=8) in vec4 iParams;

${GLSL_FRAME_UBO}

out vec3 vWorldPos;
out vec3 vWorldNorm;
out vec3 vLocalPos;
out vec3 vLocalNorm;
out vec4 vColor;
out vec4 vParams;
out vec3 vLightPos;
out vec3 vLightPosFar;
out vec3 vTanX;
out vec3 vTanZ;

void main() {
  mat4 model = mat4(iM0, iM1, iM2, iM3);
  vec4 wp = model * vec4(aPos, 1.0);
  wp.x += uPointLightMeta.z;
  wp.z += uPointLightMeta.w;
  float sxLen = max(length(iM0.xyz), 0.0001);
  float syLen = max(length(iM1.xyz), 0.0001);
  float szLen = max(length(iM2.xyz), 0.0001);
  vec3 rx = iM0.xyz / sxLen;
  vec3 ry = iM1.xyz / syLen;
  vec3 rz = iM2.xyz / szLen;
  vec3 wn = normalize(rx * (aNorm.x / sxLen) + ry * (aNorm.y / syLen) + rz * (aNorm.z / szLen));

  vWorldPos = wp.xyz;
  vWorldNorm = wn;
  vLocalPos = aPos;
  vLocalNorm = aNorm;
  vColor = iColor;
  vParams = iParams;
  vLightPos = (uLightVP * vec4(wp.xyz + wn * 0.14, 1.0)).xyz * 0.5 + 0.5;
  vLightPosFar = (uLightVPFar * vec4(wp.xyz + wn * 0.28, 1.0)).xyz * 0.5 + 0.5;
  vTanX = rx;
  vTanZ = rz;
  gl_Position = uViewProj * wp;
}
`;

const FS_AVATAR_HELPERS = `
vec4 sampleLiveDecal(int slot, float nx, float ny) {
  float col = float(slot - (slot / 16) * 16);
  float row = float(slot / 16);
  float tx = clamp(nx, 0.5 / 128.0, 127.5 / 128.0);
  float ty = clamp(ny, 0.5 / 128.0, 127.5 / 128.0);
  return textureLod(uLiveDecalAtlas, vec2((col + tx) / 16.0, (row + ty) / 7.0), 0.0);
}

vec4 evalClassicFace(vec3 lp, float style) {
  if (lp.z < 0.20) return vec4(0.0);
  float fx = lp.x;
  float fy = lp.y;
  int st = int(style + 0.5);
  if (st >= 200 && st <= 255) {
    if (abs(fx) > 0.35 || abs(fy) > 0.35) return vec4(0.0);
    vec4 s = sampleLiveDecal(st - 200, (fx + 0.35) / 0.70, (fy + 0.35) / 0.70);
    if (s.a <= 0.004) return vec4(0.0);
    return vec4(s.rgb / max(s.a, 0.004), s.a);
  }
  vec3 inkCol = vec3(0.06, 0.06, 0.07);
  float ink = 0.0;

  if (st == 5) {
    // Robot visor + LED mouth grid
    if (abs(fx) < 0.27 && abs(fy - 0.09) < 0.075) return vec4(inkCol, 1.0);
    if (abs(fx) < 0.18 && abs(fy + 0.13) < 0.035) {
      float bars = step(0.35, fract((fx + 0.2) * 14.0));
      return vec4(inkCol, bars);
    }
    return vec4(0.0);
  }

  if (st == 10) {
    // Scarred Focus: intense half-lidded eyes, firm angled brows, serious mouth, crimson diagonal eye scar
    float ex = abs(fx) - 0.145;
    float ey = fy - 0.085;
    float eyeDist = length(vec2(ex * 1.40, ey * 1.15));
    float lidY = 0.118 + ex * 0.22;
    float lidMask = 1.0 - smoothstep(lidY - 0.008, lidY + 0.008, fy);
    ink = max(ink, (1.0 - smoothstep(0.048, 0.064, eyeDist)) * lidMask);
    if (abs(ex) < 0.072) ink = max(ink, 1.0 - smoothstep(0.011, 0.020, abs(fy - lidY)));

    float browY = fy - (0.132 + abs(fx) * 0.26);
    if (abs(fx) > 0.055 && abs(fx) < 0.235) {
      ink = max(ink, 1.0 - smoothstep(0.016, 0.024, abs(browY)));
    }
    if (abs(fx) < 0.11) {
      ink = max(ink, 1.0 - smoothstep(0.014, 0.024, abs(fy + 0.115)));
    }

    vec2 p = vec2(fx, fy);
    vec2 sa = vec2(0.07, 0.21);
    vec2 sb = vec2(0.22, -0.05);
    vec2 ab = sb - sa;
    float t = clamp(dot(p - sa, ab) / dot(ab, ab), 0.0, 1.0);
    float dMain = length(p - (sa + ab * t));
    float wMain = mix(0.004, 0.019, sin(t * 3.14159));
    float scar = 1.0 - smoothstep(wMain, wMain + 0.010, dMain);

    vec2 perp = vec2(0.866, 0.500);
    vec2 c1 = sa + ab * 0.28;
    float k1 = clamp(dot(p - c1, perp), -0.032, 0.032);
    scar = max(scar, 1.0 - smoothstep(0.006, 0.014, length(p - (c1 + perp * k1))));
    vec2 c2 = sa + ab * 0.72;
    float k2 = clamp(dot(p - c2, perp), -0.030, 0.030);
    scar = max(scar, 1.0 - smoothstep(0.006, 0.014, length(p - (c2 + perp * k2))));

    vec3 scarCol = vec3(0.78, 0.11, 0.12);
    float a = scar + ink * (1.0 - scar);
    vec3 rgb = a > 0.001 ? (scarCol * scar + inkCol * ink * (1.0 - scar)) / a : inkCol;
    return vec4(rgb, a);
  }

  if (st == 11) {
    // Poker Face: smoothstep half-lidded horizontal eyes, straight steady brows, calm mouth with subtle right-corner smirk
    float ex = abs(fx) - 0.145;
    float ey = fy - 0.085;
    float eyeDist = length(vec2(ex * 1.40, ey * 1.15));
    float lidY = 0.106;
    float lidMask = 1.0 - smoothstep(lidY - 0.008, lidY + 0.008, fy);
    ink = max(ink, (1.0 - smoothstep(0.048, 0.064, eyeDist)) * lidMask);
    if (abs(ex) < 0.074) ink = max(ink, 1.0 - smoothstep(0.011, 0.020, abs(fy - lidY)));

    if (abs(fx) > 0.055 && abs(fx) < 0.23) {
      ink = max(ink, 1.0 - smoothstep(0.015, 0.024, abs(fy - 0.168)));
    }
    float mouthY = -0.115 + max(0.0, fx - 0.04) * 0.28;
    if (abs(fx) < 0.135) {
      ink = max(ink, 1.0 - smoothstep(0.013, 0.023, abs(fy - mouthY)));
    }
    return vec4(inkCol, ink);
  }

  if (st == 12) {
    // Gold Tooth Grin: cheerful eyes, arched brows, wide open grin with white teeth and gleaming solid-gold tooth (premultiplied Porter-Duff over)
    float ex = abs(fx) - 0.145;
    float ey = fy - 0.095;
    float eyeDist = length(vec2(ex * 1.45, ey * 0.92));
    ink = max(ink, 1.0 - smoothstep(0.052, 0.068, eyeDist));

    float browArc = 0.185 + 0.018 - (ex * ex) * 2.8;
    if (abs(fx) > 0.055 && abs(fx) < 0.235) {
      ink = max(ink, 1.0 - smoothstep(0.013, 0.022, abs(fy - browArc)));
    }

    float my = fy + 0.095;
    float mDist = length(vec2(fx * 0.68, my * 1.15));
    float topCut = 1.0 - smoothstep(0.022, 0.034, my);
    float mouthOuter = (1.0 - smoothstep(0.135, 0.150, mDist)) * topCut;
    float mouthInner = (1.0 - smoothstep(0.114, 0.128, mDist)) * (1.0 - smoothstep(0.010, 0.022, my));

    float outA = max(ink, mouthOuter);
    vec3 outRGB = inkCol * outA;

    float teethBand = smoothstep(-0.048, -0.036, my) * mouthInner;
    vec3 teethCol = vec3(0.97, 0.96, 0.93);
    outRGB = teethCol * teethBand + outRGB * (1.0 - teethBand);
    outA = teethBand + outA * (1.0 - teethBand);

    float goldX = smoothstep(0.026, 0.034, fx) * (1.0 - smoothstep(0.096, 0.104, fx));
    float goldA = teethBand * goldX;
    float goldHi = smoothstep(0.036, 0.046, fx) * (1.0 - smoothstep(0.068, 0.078, fx)) * smoothstep(-0.025, 0.005, my);
    vec3 goldCol = mix(vec3(0.96, 0.78, 0.18), vec3(1.0, 0.92, 0.48), goldHi);
    outRGB = goldCol * goldA + outRGB * (1.0 - goldA);
    outA = goldA + outA * (1.0 - goldA);

    vec3 finalRGB = inkCol;
    if (outA > 0.001) {
      finalRGB = outRGB / outA;
    }
    return vec4(finalRGB, outA);
  }

  if (st == 13) {
    // Cyber HUD Eyes: dark defined eye backing, cyan targeting reticle rings + 4 reticle ticks + bright pupil, sleek tech brows, confident slight smirk
    float ex = abs(fx) - 0.145;
    float ey = fy - 0.092;
    float eyeDist = length(vec2(ex * 1.12, ey * 1.12));
    float eyeBg = 1.0 - smoothstep(0.080, 0.092, eyeDist);

    if (abs(fx) > 0.055 && abs(fx) < 0.235) {
      ink = max(ink, 1.0 - smoothstep(0.013, 0.022, abs(fy - 0.205)));
    }
    float smY = -0.105 + max(0.0, fx - 0.02) * 0.24 + (fx * fx) * 1.35;
    if (fx > -0.145 && fx < 0.165) {
      ink = max(ink, 1.0 - smoothstep(0.014, 0.024, abs(fy - smY)));
    }

    float outA = max(ink, eyeBg);
    vec3 outRGB = inkCol * outA;

    float ring = 1.0 - smoothstep(0.007, 0.015, abs(eyeDist - 0.062));
    float tickH = (1.0 - smoothstep(0.006, 0.012, abs(ey))) * smoothstep(0.040, 0.048, abs(ex)) * (1.0 - smoothstep(0.074, 0.084, abs(ex)));
    float tickV = (1.0 - smoothstep(0.006, 0.012, abs(ex))) * smoothstep(0.040, 0.048, abs(ey)) * (1.0 - smoothstep(0.074, 0.084, abs(ey)));
    float pupil = 1.0 - smoothstep(0.018, 0.028, eyeDist);
    float hudA = clamp(max(max(ring, max(tickH, tickV)), pupil), 0.0, 1.0);
    vec3 hudCol = mix(vec3(0.10, 0.92, 1.0), vec3(0.75, 0.98, 1.0), pupil);
    outRGB = hudCol * hudA + outRGB * (1.0 - hudA);
    outA = hudA + outA * (1.0 - hudA);

    vec3 finalRGB = inkCol;
    if (outA > 0.001) {
      finalRGB = outRGB / outA;
    }
    return vec4(finalRGB, outA);
  }

  if (st == 14) {
    // Alien Starlight: large glossy dark almond eyes tilted outward, bright mint-green + white starlight glints in upper-inner quadrant, small curious smile
    float ex = abs(fx) - 0.148;
    float ey = fy - 0.082;
    float ax = ex * 0.94 + ey * 0.34;
    float ay = -ex * 0.34 + ey * 0.94;
    float eyeDist = length(vec2(ax * 0.92, ay * 1.48));
    float eyeA = 1.0 - smoothstep(0.082, 0.096, eyeDist);

    float arcY = fy + 0.118 - (fx * fx) * 2.4;
    if (abs(fx) < 0.095) {
      ink = max(ink, 1.0 - smoothstep(0.012, 0.022, abs(arcY)));
    }

    float outA = max(ink, eyeA);
    vec3 outRGB = inkCol * outA;

    float gx = ex + 0.024;
    float gy = ey - 0.024;
    float mintA = (1.0 - smoothstep(0.022, 0.034, length(vec2(gx, gy)))) * eyeA;
    float mint2A = (1.0 - smoothstep(0.010, 0.018, length(vec2(ex - 0.034, ey + 0.018)))) * eyeA;
    float totMint = max(mintA, mint2A);
    vec3 mintCol = vec3(0.45, 1.0, 0.72);
    outRGB = mintCol * totMint + outRGB * (1.0 - totMint);
    outA = totMint + outA * (1.0 - totMint);

    float whiteA = (1.0 - smoothstep(0.010, 0.018, length(vec2(gx + 0.004, gy - 0.004)))) * eyeA;
    vec3 whiteCol = vec3(0.95, 1.0, 0.98);
    outRGB = whiteCol * whiteA + outRGB * (1.0 - whiteA);
    outA = whiteA + outA * (1.0 - whiteA);

    vec3 finalRGB = inkCol;
    if (outA > 0.001) {
      finalRGB = outRGB / outA;
    }
    return vec4(finalRGB, outA);
  }

  if (st == 15) {
    // Arcane Runic Eyes: serene almond eyes in inkCol, glowing amethyst irises, golden inner runic ring, crisp white sparkle, graceful brows, calm smile
    float ex = abs(fx) - 0.148;
    float ey = fy - 0.082;
    float ax = ex * 0.98 + ey * 0.18;
    float ay = -ex * 0.18 + ey * 0.98;
    float eyeDist = length(vec2(ax * 0.95, ay * 1.45));
    float eyeA = 1.0 - smoothstep(0.072, 0.086, eyeDist);

    float browY = fy - (0.186 - (ex * ex) * 3.8 + ex * 0.06);
    if (abs(ex) < 0.088) {
      ink = max(ink, 1.0 - smoothstep(0.011, 0.020, abs(browY)));
    }
    float smileY = fy + 0.122 - (fx * fx) * 1.9;
    if (abs(fx) < 0.145) {
      ink = max(ink, 1.0 - smoothstep(0.013, 0.023, abs(smileY)));
    }

    float outA = max(ink, eyeA);
    vec3 outRGB = inkCol * outA;

    float irisR = length(vec2(ex, ey));
    float irisA = (1.0 - smoothstep(0.044, 0.056, irisR)) * eyeA;
    vec3 irisCol = vec3(0.68, 0.28, 1.0);
    outRGB = irisCol * irisA + outRGB * (1.0 - irisA);
    outA = irisA + outA * (1.0 - irisA);

    float ringA = (1.0 - smoothstep(0.006, 0.012, abs(irisR - 0.030))) * eyeA;
    float runeCross = (1.0 - smoothstep(0.005, 0.010, min(abs(ex), abs(ey)))) * (1.0 - smoothstep(0.036, 0.044, irisR)) * smoothstep(0.014, 0.020, irisR) * eyeA;
    float goldA = max(ringA, runeCross);
    vec3 goldCol = vec3(1.0, 0.86, 0.30);
    outRGB = goldCol * goldA + outRGB * (1.0 - goldA);
    outA = goldA + outA * (1.0 - goldA);

    float pupilA = (1.0 - smoothstep(0.012, 0.018, irisR)) * eyeA;
    outRGB = inkCol * pupilA + outRGB * (1.0 - pupilA);
    outA = pupilA + outA * (1.0 - pupilA);

    float sparkA = (1.0 - smoothstep(0.010, 0.017, length(vec2(ex + 0.020, ey - 0.018)))) * eyeA;
    vec3 whiteCol = vec3(0.98, 0.99, 1.0);
    outRGB = whiteCol * sparkA + outRGB * (1.0 - sparkA);
    outA = sparkA + outA * (1.0 - sparkA);

    vec3 finalRGB = inkCol;
    if (outA > 0.001) {
      finalRGB = outRGB / outA;
    }
    return vec4(finalRGB, outA);
  }

  if (st == 16) {
    // Goblin Mischief: lively narrowed eyes, mischievous arched brows, wide trickster grin with 2 crisp little white triangular fangs
    float ex = abs(fx) - 0.145;
    float ey = fy - 0.075;
    float ax = ex * 0.96 - ey * 0.28;
    float ay = ex * 0.28 + ey * 0.96;
    float eyeDist = length(vec2(ax * 0.88, ay * 1.85));
    float eyeA = 1.0 - smoothstep(0.064, 0.078, eyeDist);

    float browY = fy - (0.168 + ex * 0.36 - (ex * ex) * 3.2);
    if (abs(ex) < 0.095) {
      ink = max(ink, 1.0 - smoothstep(0.014, 0.024, abs(browY)));
    }

    float grinTop = -0.078 + (fx * fx) * 1.45;
    float grinBot = -0.155 + (fx * fx) * 2.85;
    float grinA = smoothstep(grinBot - 0.010, grinBot + 0.006, fy)
      * (1.0 - smoothstep(grinTop - 0.006, grinTop + 0.010, fy))
      * (1.0 - smoothstep(0.220, 0.240, abs(fx)));
    float lipA = (1.0 - smoothstep(0.010, 0.018, abs(fy - grinTop))) * (1.0 - smoothstep(0.225, 0.245, abs(fx)));
    ink = max(ink, max(grinA, lipA));

    float outA = max(ink, eyeA);
    vec3 outRGB = inkCol * outA;

    float glintA = (1.0 - smoothstep(0.010, 0.017, length(vec2(ex + 0.022, ey - 0.008)))) * eyeA;
    vec3 glintCol = vec3(0.98, 0.99, 1.0);
    outRGB = glintCol * glintA + outRGB * (1.0 - glintA);
    outA = glintA + outA * (1.0 - glintA);

    float fangX = abs(fx) - 0.085;
    float ft = (grinTop + 0.002 - fy) / 0.058;
    float fw = max(0.0, 0.028 * (1.0 - ft));
    float fangInY = smoothstep(-0.08, 0.08, ft) * (1.0 - smoothstep(0.92, 1.08, ft));
    float fangInX = 1.0 - smoothstep(max(0.0, fw - 0.005), fw + 0.005, abs(fangX));
    float fangA = fangInY * fangInX * grinA;
    vec3 fangCol = vec3(0.97, 0.96, 0.93);
    outRGB = fangCol * fangA + outRGB * (1.0 - fangA);
    outA = fangA + outA * (1.0 - fangA);

    vec3 finalRGB = inkCol;
    if (outA > 0.001) {
      finalRGB = outRGB / outA;
    }
    return vec4(finalRGB, outA);
  }

  // Left & right eyes
  float ex = abs(fx) - 0.145;
  float ey = fy - 0.095;
  if (st == 3 && fx > 0.0) {
    // Wink right eye curved arc
    float wArc = fy - 0.09 + (ex * ex) * 4.5;
    if (abs(ex) < 0.085) ink = max(ink, 1.0 - smoothstep(0.014, 0.024, abs(wArc)));
  } else if (st == 1) {
    // Chill half-lidded eyes
    float eyeDist = length(vec2(ex * 1.35, (ey + 0.01) * 1.35));
    if (fy < 0.115) ink = max(ink, 1.0 - smoothstep(0.048, 0.062, eyeDist));
    if (abs(ex) < 0.075 && abs(fy - 0.125) < 0.016) ink = 1.0;
  } else {
    float eyeDist = length(vec2(ex * 1.45, ey * 0.92));
    ink = max(ink, 1.0 - smoothstep(0.052, 0.068, eyeDist));
  }

  if (st == 2) {
    // Determined angled eyebrows
    float browY = fy - (0.19 - abs(fx) * 0.28);
    if (abs(fx) > 0.05 && abs(fx) < 0.24 && abs(browY) < 0.024) ink = 1.0;
  }

  if (st == 9) {
    // Cool Brows
    if (abs(fx) > 0.06 && abs(fx) < 0.23 && abs(fy - 0.19) < 0.022) ink = 1.0;
  }
  if (st == 8) {
    // Starry Eyes sparkle cross
    float sx = abs(fx) - 0.145;
    float sy = fy - 0.095;
    if ((abs(sx) < 0.018 && abs(sy) < 0.09) || (abs(sy) < 0.018 && abs(sx) < 0.09)) ink = 1.0;
  }
  if (st == 6) {
    // Surprised :O
    float oDist = length(vec2(fx * 1.1, (fy + 0.12) * 0.9));
    if (oDist < 0.09 && oDist > 0.05) ink = 1.0;
  } else if (st == 7) {
    // Cat Smirk :3
    float w1 = abs(fy + 0.12 - (abs(fx) - 0.07) * (abs(fx) - 0.07) * 5.0);
    if (abs(fx) < 0.16 && w1 < 0.022) ink = 1.0;
  } else if (st == 4) {
    // Epic Grin :D
    float my = fy + 0.09;
    float mDist = length(vec2(fx * 0.72, my * 1.1));
    if (my < 0.03 && mDist < 0.14) ink = 1.0;
  } else if (st == 1) {
    // Chill smirk
    float sm = fy + 0.11 - fx * 0.22;
    if (fx > -0.10 && fx < 0.19) ink = max(ink, 1.0 - smoothstep(0.016, 0.026, abs(sm)));
  } else {
    float arcY = fy + 0.03 - (fx * fx) * 1.85;
    if (abs(fx) < 0.21) ink = max(ink, 1.0 - smoothstep(0.018, 0.030, abs(arcY + 0.12)));
  }
  return vec4(inkCol, ink);
}

vec3 evalTShirt(vec3 lp, vec3 ln, vec3 baseCol, int tid) {
  if (ln.z < 0.7) return baseCol;
  float u = lp.x; // -0.5..0.5
  float v = lp.y; // -0.5..0.5
  if (tid >= 200 && tid <= 255) {
    vec4 s = sampleLiveDecal(56 + (tid - 200), u + 0.5, v + 0.5);
    return baseCol * (1.0 - s.a) + s.rgb;
  }
  if (tid == 1) {
    // Roadblocks "R" Emblem
    if (abs(u) < 0.30 && abs(v) < 0.30) {
      vec3 c = vec3(0.97, 0.97, 0.98);
      if (abs(u) > 0.25 || abs(v) > 0.25) c = vec3(0.78, 0.16, 0.12);
      // Geometric R inside
      bool stem = (u > -0.16 && u < -0.07 && v > -0.20 && v < 0.20);
      bool topBar = (u > -0.16 && u < 0.13 && v > 0.12 && v < 0.20);
      bool midBar = (u > -0.16 && u < 0.13 && v > -0.02 && v < 0.05);
      bool rightLoop = (u > 0.06 && u < 0.14 && v > 0.02 && v < 0.18);
      bool leg = (u > -0.03 && u < 0.16 && v < 0.0 && v > -0.20 && abs((u - 0.06) + (v + 0.10) * 0.75) < 0.055);
      if (stem || topBar || midBar || rightLoop || leg) c = vec3(0.82, 0.15, 0.11);
      return c;
    }
  } else if (tid == 2) {
    // Bloxy Cola emblem
    if (abs(u) < 0.28 && abs(v) < 0.34) {
      vec3 c = vec3(0.74, 0.12, 0.10);
      if (abs(v) > 0.27) c = vec3(0.84, 0.86, 0.90);
      if (abs(v + u * 0.45) < 0.07) c = vec3(0.98, 0.82, 0.20);
      return c;
    }
  } else if (tid == 3) {
    // Sword Crest
    if (abs(u) < 0.26 && v > -0.30 && v < 0.28) {
      vec3 c = vec3(0.12, 0.28, 0.58);
      if (abs(u) > 0.22 || v > 0.24 || v < -0.26) c = vec3(0.96, 0.78, 0.18);
      if (abs(u - v) < 0.045 || abs(u + v) < 0.045) c = vec3(0.92, 0.95, 0.98);
      return c;
    }
  } else if (tid == 4) {
    // Classic Checkerboard
    if (abs(u) < 0.38 && abs(v) < 0.38) {
      float cx = floor((u + 0.5) * 6.0);
      float cy = floor((v + 0.5) * 6.0);
      float chk = mod(cx + cy, 2.0);
      return chk > 0.5 ? vec3(0.96, 0.96, 0.97) : vec3(0.08, 0.09, 0.11);
    }
  } else if (tid == 5) {
    vec3 c = vec3(0.10, 0.11, 0.14);
    if (abs(u) < (v + 0.26) * 0.48 && v > -0.22) c = vec3(0.97, 0.97, 0.98);
    if (abs(u) < 0.11 && abs(v - 0.30) < 0.05) c = vec3(0.85, 0.14, 0.12);
    if (length(vec2(u, v + 0.04)) < 0.032 || length(vec2(u, v + 0.18)) < 0.032) c = vec3(0.18, 0.20, 0.24);
    return c;
  } else if (tid == 6) {
    // Gold Star
    float a = atan(v, u);
    float r = length(vec2(u, v));
    float starR = 0.22 + 0.10 * cos(a * 5.0 - 1.57);
    if (r < starR) return vec3(0.98, 0.80, 0.16);
  } else if (tid == 7) {
    // Brick Wall
    if (abs(u) < 0.36 && abs(v) < 0.36) {
      float row = floor((v + 0.5) * 6.0);
      float xOff = mod(row, 2.0) * 0.5;
      float bx = fract((u + 0.5) * 4.0 + xOff);
      float by = fract((v + 0.5) * 6.0);
      if (bx < 0.09 || by < 0.12) return vec3(0.82, 0.82, 0.80);
      return vec3(0.76, 0.20, 0.14);
    }
  } else if (tid == 8) {
    // Lightning Bolt
    if (abs(u) < 0.28 && abs(v) < 0.34) {
      bool top = (v > 0.0 && abs(u - v * 0.45 + 0.04) < 0.075);
      bool bot = (v <= 0.0 && abs(u - v * 0.45 - 0.04) < 0.075);
      if (top || bot) return vec3(0.99, 0.86, 0.15);
    }
  } else if (tid == 9) {
    // Skull Cross
    if (length(vec2(u, v - 0.06)) < 0.18) {
      if (length(vec2(abs(u) - 0.06, v - 0.08)) < 0.04) return vec3(0.08, 0.09, 0.11);
      return vec3(0.96, 0.96, 0.97);
    }
    if (abs(u) < 0.09 && v > -0.18 && v < -0.05) return vec3(0.96, 0.96, 0.97);
  } else if (tid == 10) {
    // Rainbow Stripes
    if (abs(u) < 0.38 && abs(v) < 0.32) {
      int band = int(floor((v + 0.32) / 0.128));
      if (band == 0) return vec3(0.45, 0.20, 0.72);
      if (band == 1) return vec3(0.10, 0.48, 0.88);
      if (band == 2) return vec3(0.24, 0.76, 0.28);
      if (band == 3) return vec3(0.98, 0.82, 0.18);
      return vec3(0.90, 0.20, 0.16);
    }
  } else if (tid == 11) {
    // Crimson O-Yoroi samurai lamellar chestplate
    if (abs(u) < 0.43 && abs(v) < 0.45) {
      vec3 c = vec3(0.11, 0.10, 0.12);
      vec3 gold = vec3(0.94, 0.76, 0.22);
      vec3 crimson = vec3(0.68, 0.10, 0.11);
      vec3 crimsonHi = vec3(0.84, 0.16, 0.15);

      // 4 rows of crimson lamellar plates (kozane) with top highlights & vertical gold lacing (odoshi)
      if (abs(u) < 0.39 && v >= -0.14 && v < 0.24) {
        float rowFrac = fract((v + 0.14) / 0.095);
        if (rowFrac >= 0.12) {
          c = rowFrac > 0.80 ? crimsonHi : crimson;
          float laceX = fract((u + 0.39) * 9.0);
          if (laceX < 0.18) c = gold;
        }
      }

      // Lower armor skirt (kusazuri) below obi with center split
      if (abs(u) < 0.39 && abs(u) > 0.025 && v >= -0.42 && v < -0.24) {
        float skFrac = fract((v + 0.42) / 0.09);
        if (skFrac >= 0.14) {
          c = skFrac > 0.80 ? crimsonHi : crimson;
          float laceX = fract((u + 0.39) * 9.0);
          if (laceX < 0.18) c = gold;
        }
      }

      // Golden V-collar (watagami) at top (v > 0.20)
      if (v > 0.20) {
        float vLine = 0.20 + abs(u) * 0.92;
        if (abs(u) < 0.30) {
          if (v > vLine + 0.045) c = vec3(0.36, 0.06, 0.07);
          else if (abs(v - vLine) < 0.045) c = gold;
        }
        if (v > 0.34 && abs(u) > 0.24 && abs(u) < 0.40) {
          c = (v > 0.37 && v < 0.42 && abs(u) > 0.27 && abs(u) < 0.37) ? crimson : gold;
        }
      }

      // Dark obi waist sash with gold trim and center clasp
      if (v >= -0.24 && v <= -0.14) {
        c = vec3(0.07, 0.07, 0.09);
        if (v > -0.158 || v < -0.222) c = gold;
        if (abs(u) < 0.065 && abs(v + 0.19) < 0.032) c = gold;
        if (abs(u) < 0.025 && abs(v + 0.19) < 0.015) c = crimsonHi;
      }

      // Crisp circular gold/crimson chest medallion (mon) at (0, 0.08)
      float rMon = length(vec2(u, v - 0.08));
      if (rMon < 0.115) c = vec3(0.08, 0.07, 0.09);
      if (rMon < 0.102) c = gold;
      if (rMon < 0.068) c = vec3(0.84, 0.14, 0.14);
      if (rMon < 0.026) c = vec3(0.98, 0.84, 0.32);

      return c;
    }
  } else if (tid == 12) {
    // Saloon Dealer Vest: full front coverage burgundy waistcoat, white V-shirt, dark lapels, black bow tie, 3 gold buttons, gold watch chain
    vec3 c = vec3(0.46, 0.09, 0.15);
    vec3 darkVest = vec3(0.24, 0.05, 0.08);
    vec3 gold = vec3(0.96, 0.78, 0.20);
    if (v < -0.42) c = darkVest;
    float vEdge = (v + 0.12) * 0.56;
    if (v > -0.10 && abs(u) < vEdge + 0.075) c = darkVest;
    if (v > -0.06 && abs(u) < vEdge) c = vec3(0.96, 0.95, 0.92);
    if (v <= -0.06 && abs(u) < 0.012) c = darkVest;
    if (u > 0.18 && u < 0.38 && abs(v + 0.18) < 0.016) c = darkVest;
    if (abs(u) < 0.12 && abs(v - 0.30) < (0.022 + abs(u) * 0.32)) c = vec3(0.08, 0.08, 0.10);
    if (abs(u) < 0.028 && abs(v - 0.30) < 0.028) c = vec3(0.15, 0.15, 0.18);
    if (length(vec2(u, v + 0.10)) < 0.026 || length(vec2(u, v + 0.22)) < 0.026 || length(vec2(u, v + 0.34)) < 0.026) c = gold;
    float chainY = -0.29 + (u - 0.14) * (u - 0.14) * 3.8;
    if (u > 0.0 && u < 0.29 && abs(v - chainY) < 0.013) c = vec3(0.98, 0.84, 0.30);
    return c;
  } else if (tid == 13) {
    // Golden Horseshoe on stitched saddle leather badge
    if (abs(u) < 0.38 && abs(v) < 0.38) {
      vec3 c = vec3(0.36, 0.20, 0.10);
      if (abs(u) > 0.345 || abs(v) > 0.345) c = vec3(0.22, 0.12, 0.06);
      bool stitchH = abs(abs(v) - 0.325) < 0.010 && abs(u) < 0.335 && fract((u + 0.5) * 14.0) < 0.55;
      bool stitchV = abs(abs(u) - 0.325) < 0.010 && abs(v) < 0.335 && fract((v + 0.5) * 14.0) < 0.55;
      if (stitchH || stitchV) c = vec3(0.86, 0.68, 0.24);
      float r = length(vec2(u, v - 0.02));
      bool arc = (v <= 0.02 && r > 0.135 && r < 0.235);
      bool arms = (v > 0.02 && v < 0.20 && abs(u) > 0.135 && abs(u) < 0.235);
      bool heels = (v >= 0.18 && v < 0.225 && abs(u) > 0.125 && abs(u) < 0.245);
      if (arc || arms || heels) {
        c = vec3(0.92, 0.72, 0.16);
        bool hi = (v <= 0.02 && r > 0.170 && r < 0.200) || (v > 0.02 && v < 0.20 && abs(u) > 0.170 && abs(u) < 0.200);
        if (hi) c = vec3(1.0, 0.88, 0.38);
      }
      if (length(vec2(abs(u) - 0.185, v - 0.12)) < 0.020 || length(vec2(abs(u) - 0.185, v - 0.01)) < 0.020 || length(vec2(abs(u) - 0.135, v + 0.11)) < 0.020) {
        c = vec3(0.14, 0.09, 0.05);
      }
      return c;
    }
  } else if (tid == 14) {
    // Gold Rush Nugget in steel prospector's pan with 3 sparkles
    float r = length(vec2(u, v));
    if (r < 0.34) {
      vec3 c = vec3(0.28, 0.31, 0.36);
      if (r > 0.30) c = vec3(0.56, 0.60, 0.65);
      else if (r > 0.22) {
        c = vec3(0.38, 0.42, 0.47);
        if (abs(r - 0.26) < 0.012) c = vec3(0.24, 0.27, 0.31);
      } else if (abs(r - 0.20) < 0.010) {
        c = vec3(0.46, 0.50, 0.56);
      }
      bool nug = length(vec2(u * 1.1, v * 1.25)) < 0.125
        || length(vec2((u + 0.07) * 1.3, (v + 0.03) * 1.3)) < 0.085
        || length(vec2((u - 0.08) * 1.3, (v - 0.02) * 1.3)) < 0.080
        || length(vec2((u - 0.01) * 1.4, (v - 0.07) * 1.4)) < 0.075;
      if (nug) {
        c = vec3(0.90, 0.68, 0.12);
        if (u - v < -0.02) c = vec3(1.0, 0.86, 0.28);
        else if (u - v > 0.05) c = vec3(0.72, 0.50, 0.08);
      }
      bool s1 = (abs(u + 0.11) < 0.010 && abs(v - 0.13) < 0.055) || (abs(v - 0.13) < 0.010 && abs(u + 0.11) < 0.055);
      bool s2 = (abs(u - 0.14) < 0.010 && abs(v - 0.09) < 0.045) || (abs(v - 0.09) < 0.010 && abs(u - 0.14) < 0.045);
      bool s3 = (abs(u - 0.05) < 0.009 && abs(v + 0.14) < 0.040) || (abs(v + 0.14) < 0.009 && abs(u - 0.05) < 0.040);
      if (s1 || s2 || s3) c = vec3(1.0, 0.98, 0.82);
      return c;
    }
  } else if (tid == 15) {
    // Saloon Swinging Doors: dark timber frame, top nameplate, twin louvered batwing doors, wrought-iron hinges
    if (abs(u) < 0.38 && abs(v) < 0.39) {
      vec3 c = vec3(0.24, 0.14, 0.08);
      if (abs(u) < 0.33 && v > -0.35 && v < 0.25) c = vec3(0.10, 0.07, 0.05);
      if (abs(u) < 0.33 && v >= 0.27 && v < 0.36) {
        c = vec3(0.42, 0.24, 0.11);
        if (abs(u) > 0.305 || v < 0.285 || v > 0.345) c = vec3(0.92, 0.74, 0.22);
        if (abs(u) < 0.22 && abs(v - 0.315) < 0.014) c = vec3(0.96, 0.80, 0.28);
      }
      if (abs(u) > 0.025 && abs(u) < 0.32) {
        float topEdge = 0.20 - max(0.0, 0.16 - abs(u)) * 0.45;
        float botEdge = -0.28 + max(0.0, 0.14 - abs(u)) * 0.25;
        if (v > botEdge && v < topEdge) {
          c = vec3(0.64, 0.40, 0.20);
          if (abs(u) > 0.065 && abs(u) < 0.28 && v > botEdge + 0.045 && v < topEdge - 0.045) {
            c = fract((v + 0.5) * 20.0) < 0.32 ? vec3(0.36, 0.21, 0.10) : vec3(0.56, 0.34, 0.16);
          }
        }
      }
      if (abs(u) > 0.275 && abs(u) < 0.355 && (abs(v - 0.09) < 0.022 || abs(v + 0.15) < 0.022)) {
        c = vec3(0.09, 0.09, 0.11);
      }
      return c;
    }
  } else if (tid == 16) {
    // TNT Dynamite Bundle: 3 red sticks, 2 black straps, cream TNT label, curved fuse, yellow/orange starburst spark
    if (abs(u) < 0.36 && abs(v) < 0.42) {
      bool hit = false;
      vec3 c = baseCol;
      bool inStick = (v > -0.34 && v < 0.18) && ((u > -0.23 && u < -0.09) || (u > -0.07 && u < 0.07) || (u > 0.09 && u < 0.23));
      if (inStick) {
        hit = true;
        float centerX = u < -0.08 ? -0.16 : (u > 0.08 ? 0.16 : 0.0);
        float shade = abs(u - centerX) < 0.026 ? 1.0 : 0.0;
        c = shade > 0.5 ? vec3(0.90, 0.22, 0.16) : vec3(0.74, 0.13, 0.10);
        if (v > 0.15 || v < -0.31) c = vec3(0.52, 0.09, 0.07);
      }
      if (abs(u) < 0.245 && ((v > -0.25 && v < -0.18) || (v > 0.06 && v < 0.13))) {
        hit = true;
        c = vec3(0.09, 0.09, 0.11);
      }
      if (abs(u) < 0.235 && v > -0.15 && v < 0.03) {
        hit = true;
        c = vec3(0.95, 0.91, 0.80);
        if (abs(u) > 0.22 || v < -0.135 || v > 0.015) c = vec3(0.20, 0.16, 0.12);
        bool t1 = (u > -0.19 && u < -0.09 && v > -0.032 && v < -0.006) || (abs(u + 0.14) < 0.016 && v > -0.115 && v < -0.006);
        bool nL = (u > -0.055 && u < -0.028 && v > -0.115 && v < -0.006);
        bool nR = (u > 0.028 && u < 0.055 && v > -0.115 && v < -0.006);
        bool nD = (u > -0.045 && u < 0.045 && v > -0.115 && v < -0.006 && abs(u * 1.15 + (v + 0.06) * 0.85) < 0.018);
        bool t2 = (u > 0.09 && u < 0.19 && v > -0.032 && v < -0.006) || (abs(u - 0.14) < 0.016 && v > -0.115 && v < -0.006);
        if (t1 || nL || nR || nD || t2) c = vec3(0.10, 0.08, 0.08);
      }
      float fuseX = (v - 0.18) * (v - 0.18) * 5.6;
      if (v >= 0.18 && v <= 0.32 && abs(u - fuseX) < 0.018) {
        hit = true;
        c = vec3(0.72, 0.58, 0.36);
      }
      vec2 sp = vec2(u - 0.11, v - 0.32);
      float sr = length(sp);
      bool cross1 = (abs(sp.x) < 0.016 && abs(sp.y) < 0.085) || (abs(sp.y) < 0.016 && abs(sp.x) < 0.085);
      bool cross2 = (abs(sp.x - sp.y) < 0.018 && sr < 0.065) || (abs(sp.x + sp.y) < 0.018 && sr < 0.065);
      if (sr < 0.038) {
        hit = true;
        c = vec3(1.0, 0.96, 0.55);
      } else if (cross1 || cross2) {
        hit = true;
        c = vec3(1.0, 0.52, 0.10);
      }
      if (hit) return c;
    }
  } else if (tid == 17) {
    // EVA Spacesuit Chest: full front white orbital suit, metallic neck collar, titanium harness straps, central telemetry control unit & blue-gold mission patch
    vec3 c = vec3(0.91, 0.93, 0.96);
    if (v < -0.40) c = vec3(0.76, 0.80, 0.86);
    if (abs(v + 0.40) < 0.012 || abs(v - 0.26) < 0.010) c = vec3(0.68, 0.72, 0.78);
    // Titanium harness straps + chest buckles
    if (abs(abs(u) - 0.26) < 0.048) {
      c = vec3(0.46, 0.50, 0.56);
      if (abs(abs(u) - 0.26) > 0.036) c = vec3(0.28, 0.32, 0.38);
      if (abs(v - 0.14) < 0.035) c = vec3(0.72, 0.76, 0.82);
    }
    // Upper metallic collar ring
    if (v > 0.37 && abs(u) < 0.24) {
      c = vec3(0.54, 0.58, 0.64);
      if (v > 0.43 && abs(u) < 0.19) c = vec3(0.22, 0.25, 0.30);
    }
    // Central EVA chest control unit
    if (abs(u) < 0.19 && v > -0.24 && v < 0.14) {
      c = vec3(0.78, 0.82, 0.88);
      if (abs(u) > 0.165 || v < -0.215 || v > 0.115) c = vec3(0.26, 0.30, 0.36);
      // Cyan telemetry screen with bars
      if (u > -0.14 && u < 0.14 && v > 0.00 && v < 0.095) {
        c = vec3(0.06, 0.22, 0.30);
        if (fract((u + 0.5) * 26.0) < 0.45 && v > 0.02 && v < 0.075) c = vec3(0.16, 0.94, 1.0);
        if (abs(v - 0.048) < 0.009) c = vec3(0.55, 0.98, 1.0);
      }
      // Red, blue, yellow telemetry buttons
      if (v > -0.11 && v < -0.04) {
        if (u > -0.13 && u < -0.06) c = vec3(0.92, 0.20, 0.18);
        else if (u > -0.035 && u < 0.035) c = vec3(0.18, 0.52, 0.96);
        else if (u > 0.06 && u < 0.13) c = vec3(0.98, 0.80, 0.16);
      }
      // Lower vent bar
      if (abs(u) < 0.13 && v > -0.19 && v < -0.14) {
        c = fract((u + 0.5) * 32.0) < 0.45 ? vec3(0.14, 0.17, 0.22) : vec3(0.38, 0.42, 0.48);
      }
    }
    // Circular blue-and-gold orbital mission patch on upper-right chest
    float pr = length(vec2(u - 0.31, v - 0.31));
    if (pr < 0.088) {
      c = vec3(0.96, 0.78, 0.20);
      if (pr < 0.070) {
        c = vec3(0.10, 0.24, 0.58);
        if (abs(pr - 0.042) < 0.009 && v - 0.31 > -0.02) c = vec3(0.96, 0.78, 0.20);
        if (length(vec2(u - 0.31, v - 0.31)) < 0.020) c = vec3(0.98, 0.90, 0.45);
      }
    }
    return c;
  } else if (tid == 18) {
    // Arc Reactor Core: dark titanium circular chassis, segmented cyan outer ring, glowing cyan-white core with 6 radial slots
    float r = length(vec2(u, v));
    if (r < 0.34) {
      vec3 c = vec3(0.10, 0.12, 0.16);
      float ang = atan(v, u);
      float sector = fract((ang / 6.2831853) * 6.0 + 0.5);
      if (r > 0.28) {
        c = vec3(0.32, 0.36, 0.42);
        if (r > 0.315) c = vec3(0.18, 0.21, 0.26);
      } else if (r > 0.25) {
        c = vec3(0.10, 0.12, 0.16);
      } else if (r > 0.175) {
        c = (sector > 0.16 && sector < 0.84) ? vec3(0.14, 0.88, 1.0) : vec3(0.14, 0.17, 0.22);
      } else if (r > 0.145) {
        c = vec3(0.24, 0.28, 0.34);
      } else {
        c = r < 0.075 ? vec3(0.92, 0.99, 1.0) : vec3(0.16, 0.92, 1.0);
        if (r > 0.055 && (sector < 0.10 || sector > 0.90)) c = vec3(0.08, 0.18, 0.26);
      }
      return c;
    }
  } else if (tid == 19) {
    // Quantum Circuit: dark slate chassis, metallic frame, cyan/magenta circuit traces converging to central square processor with glowing nodes
    if (abs(u) < 0.39 && abs(v) < 0.39) {
      vec3 c = vec3(0.08, 0.10, 0.16);
      if (abs(u) > 0.355 || abs(v) > 0.355) {
        c = vec3(0.42, 0.48, 0.56);
        if (abs(u) > 0.33 && abs(v) > 0.33) c = vec3(0.14, 0.92, 1.0);
      } else {
        // Cyan horizontal/vertical bus traces
        bool cyanTrace = (abs(v) < 0.014 && abs(u) < 0.33)
          || (abs(u) < 0.014 && abs(v) < 0.33)
          || (abs(abs(v) - 0.18) < 0.012 && abs(u) < 0.25)
          || (abs(abs(u) - 0.24) < 0.012 && abs(v) < 0.28);
        if (cyanTrace) c = vec3(0.12, 0.92, 1.0);
        // Magenta diagonal & secondary traces
        bool magTrace = (abs(abs(u) - abs(v)) < 0.014 && abs(u) > 0.11 && abs(u) < 0.30)
          || (abs(abs(v) - 0.28) < 0.011 && abs(u) > 0.08 && abs(u) < 0.25);
        if (magTrace) c = vec3(0.96, 0.24, 0.80);
        // Glowing circuit nodes
        if (length(vec2(abs(u) - 0.24, abs(v) - 0.18)) < 0.026) c = vec3(0.75, 0.98, 1.0);
        if (length(vec2(abs(u) - 0.29, abs(v) - 0.29)) < 0.026) c = vec3(1.0, 0.60, 0.92);
        // Central quantum processor
        if (abs(u) < 0.12 && abs(v) < 0.12) {
          c = vec3(0.16, 0.20, 0.28);
          if (abs(u) > 0.095 || abs(v) > 0.095) c = vec3(0.14, 0.92, 1.0);
          if (abs(u) + abs(v) < 0.065) c = vec3(0.86, 0.98, 1.0);
        }
      }
      return c;
    }
  } else if (tid == 20) {
    // Galactic Star Map: deep-space panel with gold border, ringed cyan-blue planet, and 5-star constellation with gold lines
    if (abs(u) < 0.38 && abs(v) < 0.38) {
      vec3 c = mix(vec3(0.05, 0.09, 0.24), vec3(0.11, 0.20, 0.46), v + 0.5);
      if (abs(u) > 0.348 || abs(v) > 0.348) {
        c = vec3(0.92, 0.74, 0.24);
      } else {
        if ((abs(abs(u) - 0.325) < 0.006 && abs(v) < 0.328) || (abs(abs(v) - 0.325) < 0.006 && abs(u) < 0.328)) {
          c = vec3(0.68, 0.54, 0.18);
        }
        // Constellation lines connecting 5 stars
        vec2 p = vec2(u, v);
        vec2 s1 = vec2(-0.25, 0.23);
        vec2 s2 = vec2(-0.08, 0.27);
        vec2 s3 = vec2(0.19, 0.22);
        vec2 s4 = vec2(0.24, -0.18);
        vec2 s5 = vec2(-0.21, -0.22);
        vec2 e1 = s2 - s1; float t1 = clamp(dot(p - s1, e1) / dot(e1, e1), 0.0, 1.0);
        vec2 e2 = s3 - s2; float t2 = clamp(dot(p - s2, e2) / dot(e2, e2), 0.0, 1.0);
        vec2 e3 = s4 - s3; float t3 = clamp(dot(p - s3, e3) / dot(e3, e3), 0.0, 1.0);
        vec2 e4 = s5 - s4; float t4 = clamp(dot(p - s4, e4) / dot(e4, e4), 0.0, 1.0);
        float dLine = min(min(length(p - (s1 + e1 * t1)), length(p - (s2 + e2 * t2))), min(length(p - (s3 + e3 * t3)), length(p - (s4 + e4 * t4))));
        if (dLine < 0.007) c = vec3(0.86, 0.70, 0.26);
        // 5 star sparkles
        vec2 d1 = abs(p - s1); vec2 d2 = abs(p - s2); vec2 d3 = abs(p - s3); vec2 d4 = abs(p - s4); vec2 d5 = abs(p - s5);
        bool starHit = (d1.x < 0.008 && d1.y < 0.028) || (d1.y < 0.008 && d1.x < 0.028)
          || (d2.x < 0.008 && d2.y < 0.024) || (d2.y < 0.008 && d2.x < 0.024)
          || (d3.x < 0.008 && d3.y < 0.030) || (d3.y < 0.008 && d3.x < 0.030)
          || (d4.x < 0.008 && d4.y < 0.026) || (d4.y < 0.008 && d4.x < 0.026)
          || (d5.x < 0.008 && d5.y < 0.026) || (d5.y < 0.008 && d5.x < 0.026);
        if (starHit) c = vec3(1.0, 0.96, 0.76);
        // Central ringed planet
        float py = v + 0.01;
        float rx = u * 0.93 + py * 0.37;
        float ry = -u * 0.37 + py * 0.93;
        float ringR = length(vec2(rx * 0.95, ry * 3.4));
        bool inRing = ringR > 0.145 && ringR < 0.225;
        if (inRing && ry >= 0.0) c = vec3(0.86, 0.68, 0.20);
        float pr = length(vec2(u, py));
        if (pr < 0.125) {
          c = mix(vec3(0.10, 0.42, 0.78), vec3(0.32, 0.86, 0.98), clamp((0.06 - u + py) * 4.0, 0.0, 1.0));
        }
        if (inRing && ry < 0.0) c = vec3(0.96, 0.78, 0.26);
      }
      return c;
    }
  } else if (tid == 21) {
    // Bio-Core Hazard: yellow-and-black diagonal hazard frame around dark chamber with glowing neon-green core and 3 containment segments
    if (abs(u) < 0.38 && abs(v) < 0.38) {
      vec3 c = fract((u + v) * 6.0) < 0.5 ? vec3(0.96, 0.78, 0.10) : vec3(0.09, 0.09, 0.11);
      if (abs(u) < 0.30 && abs(v) < 0.30) c = vec3(0.24, 0.27, 0.30);
      if (abs(u) < 0.275 && abs(v) < 0.275) {
        c = vec3(0.08, 0.10, 0.11);
        float r = length(vec2(u, v));
        float ang = atan(v, u);
        float sec3 = fract((ang / 6.2831853) * 3.0 + 0.5);
        if (r < 0.215) c = vec3(0.22, 0.58, 0.12);
        if (r < 0.185) c = vec3(0.52, 0.98, 0.14);
        if (r < 0.075) c = vec3(0.88, 1.0, 0.62);
        if (r > 0.085 && r < 0.205 && (sec3 < 0.14 || sec3 > 0.86)) c = vec3(0.10, 0.12, 0.14);
        if (abs(r - 0.195) < 0.015) c = vec3(0.28, 0.32, 0.35);
      }
      return c;
    }
  } else if (tid == 22) {
    // Royal Paladin Tabard: full-front royal blue surcoat with golden borders, central heraldic cross, and leather sword belt
    vec3 c = vec3(0.11, 0.28, 0.78);
    if (abs(u) > 0.36) c = vec3(0.08, 0.21, 0.62);
    if ((abs(u) > 0.42 && abs(u) < 0.47) || v > 0.44) c = vec3(0.95, 0.76, 0.20);
    if (abs(u) > 0.47) c = vec3(0.76, 0.56, 0.12);
    bool crossOutV = abs(u) < 0.068 && v > -0.14 && v < 0.37;
    bool crossOutH = abs(u) < 0.21 && abs(v - 0.18) < 0.068;
    if (crossOutV || crossOutH) c = vec3(0.06, 0.14, 0.42);
    bool crossV = abs(u) < 0.052 && v > -0.125 && v < 0.355;
    bool crossH = abs(u) < 0.195 && abs(v - 0.18) < 0.052;
    if (crossV || crossH) c = vec3(0.96, 0.78, 0.20);
    bool crossHiV = abs(u) < 0.022 && v > -0.105 && v < 0.335;
    bool crossHiH = abs(u) < 0.175 && abs(v - 0.18) < 0.022;
    if (crossHiV || crossHiH) c = vec3(1.0, 0.90, 0.42);
    if (v > -0.30 && v < -0.16) {
      c = vec3(0.34, 0.20, 0.11);
      if (v > -0.18 || v < -0.28) c = vec3(0.22, 0.12, 0.06);
    }
    if (abs(u) < 0.10 && abs(v + 0.23) < 0.085) c = vec3(0.96, 0.78, 0.20);
    if (abs(u) < 0.062 && abs(v + 0.23) < 0.050) c = vec3(0.24, 0.14, 0.08);
    if (abs(u) < 0.015 && abs(v + 0.23) < 0.055) c = vec3(1.0, 0.88, 0.36);
    return c;
  } else if (tid == 23) {
    // Dragon Scale Mail: staggered emerald dragon scales in relief, gold collar, and circular gold brooch with central ruby at (0, 0.24)
    if (abs(u) < 0.42 && abs(v) < 0.44) {
      float row = floor((v + 0.5) * 9.0);
      float rowOdd = fract(row * 0.5) > 0.25 ? 0.5 : 0.0;
      float sx = fract((u + 0.5) * 6.5 + rowOdd) - 0.5;
      float sy = fract((v + 0.5) * 9.0) - 0.5;
      float sd = length(vec2(sx * 1.15, (sy - 0.15) * 1.05));
      vec3 c = vec3(0.05, 0.34, 0.16);
      if (sd < 0.56) c = vec3(0.09, 0.56, 0.26);
      if (sd < 0.42) c = vec3(0.14, 0.72, 0.34);
      if (sd < 0.22 && sy > -0.10) c = vec3(0.32, 0.88, 0.48);
      if (abs(u) > 0.375 || abs(v) > 0.395) c = vec3(0.92, 0.72, 0.18);
      if (v > 0.33 && abs(u) < 0.375) {
        float collarV = v - (0.35 - abs(u) * 0.22);
        if (collarV > 0.0) c = vec3(0.96, 0.78, 0.22);
        if (collarV > 0.03) c = vec3(0.76, 0.56, 0.12);
      }
      float br = length(vec2(u, v - 0.24));
      if (br < 0.115) c = vec3(0.76, 0.56, 0.12);
      if (br < 0.100) c = vec3(0.98, 0.82, 0.26);
      if (br < 0.068) c = vec3(0.86, 0.10, 0.20);
      if (br < 0.042) c = vec3(1.0, 0.26, 0.34);
      if (length(vec2(u + 0.02, v - 0.26)) < 0.018) c = vec3(1.0, 0.86, 0.88);
      return c;
    }
  } else if (tid == 24) {
    // Arcane Spellbook: open violet grimoire with cream parchment pages, spine crease, gold frame, and luminous golden runes/stars
    if (abs(u) < 0.38 && abs(v) < 0.32) {
      vec3 c = vec3(0.38, 0.12, 0.62);
      if (abs(u) > 0.345 || abs(v) > 0.285) c = vec3(0.94, 0.76, 0.20);
      if (abs(u) < 0.32 && abs(v) < 0.255) {
        c = vec3(0.96, 0.91, 0.78);
        if (abs(u) > 0.295) c = vec3(0.84, 0.77, 0.62);
        if (abs(u) < 0.025) c = vec3(0.72, 0.62, 0.46);
        if (abs(u) < 0.008) c = vec3(0.46, 0.34, 0.24);
        if ((abs(u) > 0.275 && abs(u) < 0.290) || (abs(v) > 0.225 && abs(v) < 0.240 && abs(u) > 0.025)) {
          c = vec3(0.88, 0.70, 0.22);
        }
        float lx = u + 0.155;
        float ly = v - 0.01;
        float lr = length(vec2(lx, ly));
        bool lRing = abs(lr - 0.085) < 0.013;
        bool lStar = (abs(lx) < 0.014 && abs(ly) < 0.075)
          || (abs(ly) < 0.014 && abs(lx) < 0.075)
          || (abs(lx - ly) < 0.012 && lr < 0.055)
          || (abs(lx + ly) < 0.012 && lr < 0.055);
        if (lRing || lStar) c = vec3(0.98, 0.80, 0.18);
        if (lr < 0.022) c = vec3(1.0, 0.96, 0.68);
        float rx = u - 0.155;
        if (abs(rx) < 0.095 && (abs(v - 0.14) < 0.014 || abs(v - 0.07) < 0.014 || abs(v + 0.07) < 0.014 || abs(v + 0.14) < 0.014)) {
          c = vec3(0.92, 0.68, 0.16);
        }
        float rd = abs(rx) + abs(v);
        if (rd < 0.048 && rd > 0.028) c = vec3(0.98, 0.82, 0.22);
        if (rd < 0.018) c = vec3(1.0, 0.95, 0.62);
      }
      return c;
    }
  } else if (tid == 25) {
    // Health Potion Flask: round crystal glass flask with narrow neck, cork stopper, ruby liquid, curved white highlight, and 3 bubbles
    float br = length(vec2(u, v + 0.09));
    bool inBulb = br < 0.245;
    bool inNeck = abs(u) < 0.078 && v >= 0.11 && v < 0.26;
    bool inLip = abs(u) < 0.105 && v >= 0.235 && v < 0.275;
    bool inCork = abs(u) < 0.062 && v >= 0.275 && v < 0.365;
    if (inBulb || inNeck || inLip || inCork) {
      vec3 c = vec3(0.76, 0.89, 0.97);
      if (inCork) {
        c = vec3(0.58, 0.36, 0.18);
        if (abs(u) > 0.046 || v > 0.345) c = vec3(0.42, 0.24, 0.11);
      } else {
        if ((inBulb && br > 0.215) || (inNeck && abs(u) > 0.056) || inLip) c = vec3(0.54, 0.72, 0.86);
        if (inLip && abs(u) < 0.082 && v > 0.245 && v < 0.265) c = vec3(0.88, 0.96, 1.0);
        if (br < 0.212 && v < 0.025) {
          c = vec3(0.88, 0.10, 0.18);
          if (v < -0.14) c = vec3(0.68, 0.06, 0.12);
          if (v > -0.005) c = vec3(1.0, 0.34, 0.42);
        }
        bool b1 = length(vec2(u - 0.06, v + 0.06)) < 0.026;
        bool b2 = length(vec2(u + 0.04, v + 0.14)) < 0.020;
        bool b3 = length(vec2(u - 0.02, v + 0.20)) < 0.015;
        if (b1 || b2 || b3) c = vec3(1.0, 0.76, 0.80);
        if (br > 0.135 && br < 0.185 && u < -0.05 && v > -0.08 && v < 0.08) c = vec3(0.97, 0.99, 1.0);
      }
      return c;
    }
  } else if (tid == 26) {
    // Enchanted Shield Crest: heraldic steel kite shield with gold border, cobalt-blue field, and luminous golden broadsword with cyan gem
    float t = clamp((v + 0.34) / 0.40, 0.0, 1.0);
    float sw = v >= 0.06 ? 0.28 : 0.28 * (t * (1.35 - 0.35 * t));
    float vTop = 0.33 - (u * u) * 0.45;
    bool inShield = v > -0.34 && v < vTop && abs(u) < sw;
    if (inShield) {
      vec3 c = vec3(0.68, 0.73, 0.80);
      if (v > -0.305 && v < vTop - 0.025 && abs(u) < max(0.0, sw - 0.026)) {
        c = vec3(0.95, 0.76, 0.18);
      }
      if (v > -0.27 && v < vTop - 0.055 && abs(u) < max(0.0, sw - 0.056)) {
        c = u < 0.0 ? vec3(0.14, 0.36, 0.84) : vec3(0.10, 0.28, 0.72);
      }
      float bladeW = v < -0.14 ? 0.036 * ((v + 0.24) / 0.10) : 0.036;
      if (v > -0.24 && v < 0.15 && abs(u) < bladeW) {
        c = u < 0.0 ? vec3(1.0, 0.92, 0.46) : vec3(0.92, 0.72, 0.18);
      }
      if (abs(u) < 0.155 && abs(v - 0.16) < 0.026) c = vec3(0.98, 0.80, 0.22);
      if (abs(u) < 0.022 && v >= 0.18 && v < 0.29) c = vec3(0.46, 0.22, 0.10);
      if (length(vec2(u, v - 0.305)) < 0.036) c = vec3(0.98, 0.82, 0.26);
      if (length(vec2(u, v - 0.16)) < 0.030) c = vec3(0.16, 0.94, 1.0);
      if (length(vec2(u + 0.008, v - 0.168)) < 0.012) c = vec3(0.88, 1.0, 1.0);
      return c;
    }
  }
  return baseCol;
}
`;

const FS_SHADOW_HELPERS = `
float sampleShadowTile(vec3 proj, vec2 tileMin, vec2 tileScale, float texel, float bias, bool applyFade) {
  float depth = clamp(proj.z - bias, 0.0, 1.0);
  vec2 baseUv = tileMin + proj.xy * tileScale;
  vec2 uvLo = tileMin + vec2(texel);
  vec2 uvHi = tileMin + tileScale - vec2(texel);
  float sum = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 uv = clamp(baseUv + vec2(float(dx), float(dy)) * texel, uvLo, uvHi);
      sum += texture(uShadowMap, vec3(uv, depth));
    }
  }
  float rawShadow = sum / 9.0;
  if (!applyFade) return rawShadow;
  float edgeDist = min(min(proj.x, 1.0 - proj.x), min(proj.y, 1.0 - proj.y));
  float borderFade = smoothstep(0.0, 0.06, edgeDist);
  return mix(1.0, rawShadow, borderFade);
}

float sampleShadowCSM(vec3 p0, vec3 p1, float texel, float dist) {
  if (uPointLightMeta.y > 0.5) {
    float distFade = smoothstep(185.0, 215.0, dist);
    if (distFade >= 1.0) return 1.0;
    float edge0 = min(min(p0.x, 1.0 - p0.x), min(p0.y, 1.0 - p0.y));
    bool in0 = edge0 > 0.02 && p0.z >= 0.0 && p0.z <= 1.0;
    if (in0) {
      float s0 = sampleShadowTile(p0, vec2(0.0, 0.0), vec2(0.5, 0.5), texel, 0.0010, false);
      if (edge0 >= 0.08) return mix(s0, 1.0, distFade);
      float s1 = 1.0;
      if (p1.x >= 0.0 && p1.x <= 1.0 && p1.y >= 0.0 && p1.y <= 1.0 && p1.z >= 0.0 && p1.z <= 1.0) {
        s1 = sampleShadowTile(p1, vec2(0.5, 0.0), vec2(0.5, 0.5), texel, 0.0022, true);
      }
      float blend = smoothstep(0.02, 0.08, edge0);
      return mix(mix(s1, s0, blend), 1.0, distFade);
    }
    if (p1.x >= 0.0 && p1.x <= 1.0 && p1.y >= 0.0 && p1.y <= 1.0 && p1.z >= 0.0 && p1.z <= 1.0) {
      float s1 = sampleShadowTile(p1, vec2(0.5, 0.0), vec2(0.5, 0.5), texel, 0.0022, true);
      return mix(s1, 1.0, distFade);
    }
    return 1.0;
  }
  if (dist > 95.0) return 1.0;
  if (p0.x < 0.0 || p0.x > 1.0 || p0.y < 0.0 || p0.y > 1.0 || p0.z < 0.0 || p0.z > 1.0) {
    return 1.0;
  }
  return sampleShadowTile(p0, vec2(0.0, 0.0), vec2(1.0, 1.0), texel, 0.0012, true);
}
`;

function buildMainFS(variant: 'opaque' | 'avatar' | 'transp'): string {
  const isAvatar = variant === 'avatar';
  const isTransp = variant === 'transp';
  return `#version 300 es
precision highp float;
in vec3 vWorldPos;
in vec3 vWorldNorm;
in vec3 vLocalPos;
in vec3 vLocalNorm;
in vec4 vColor;
in vec4 vParams;
in vec3 vLightPos;
in vec3 vLightPosFar;
in vec3 vTanX;
in vec3 vTanZ;

${GLSL_FRAME_UBO}
uniform highp sampler2DShadow uShadowMap;
${isAvatar ? 'uniform sampler2D uLiveDecalAtlas;' : ''}

out vec4 fragColor;
${isAvatar ? FS_AVATAR_HELPERS : ''}
${FS_SHADOW_HELPERS}

vec3 applyFogAndTonemap(vec3 litIn, float dist, vec3 V) {
  vec3 lit = litIn;
  float fogDens = uSkyHorizon.w;
  float fogStart = mix(185.0, 28.0, fogDens);
  float fogRange = mix(620.0, 105.0, fogDens);
  float fogMax = mix(0.68, 0.92, fogDens);
  float fogAmt = max(clamp((dist - fogStart) / fogRange, 0.0, fogMax), smoothstep(950.0, 2250.0, dist) * 0.96);
  if (fogAmt > 0.0) {
    float sv = max(dot(-V, uSunDir.xyz), 0.0);
    float sv2 = sv * sv;
    float sunScatter = (sv2 * sv2 * sv2) * (1.0 - fogDens * 0.65) * 0.22;
    vec3 fogCol = clamp(uFogColor.xyz + uSunColor.xyz * sunScatter + vec3(uFogColor.w * 0.35), 0.0, 1.0);
    lit = mix(lit, fogCol, fogAmt);
  }
  vec3 softLit = lit / (vec3(1.0) + max(lit - vec3(1.0), vec3(0.0)) * 0.45);
  return clamp(pow(clamp(softLit, 0.0, 1.35), vec3(0.96)), 0.0, 1.0);
}

void main() {
  int matType = int(vParams.x + 0.5);
  vec3 sc = vParams.yzw;
  vec3 baseCol = vColor.rgb;
  ${isTransp ? `if (matType == 12) {
    if (!gl_FrontFacing) discard;
    float r2 = dot(vLocalPos.xz * 2.0, vLocalPos.xz * 2.0);
    float csAlpha = vColor.a * (1.0 - smoothstep(0.30, 1.0, r2));
    if (csAlpha <= 0.005) discard;
    vec3 toCamCs = uCamPos.xyz - vWorldPos;
    float distCs = length(toCamCs);
    vec3 Vcs = toCamCs / max(distCs, 0.0001);
    fragColor = vec4(applyFogAndTonemap(baseCol, distCs, Vcs), csAlpha);
    return;
  }` : ''}
  vec3 N = normalize(vWorldNorm);
  ${isTransp ? 'if (!gl_FrontFacing) N = -N;' : ''}
  float specPow = 48.0;
  float specStr = 0.34;
  float emissive = 0.0;

  float lx = (vLocalPos.x + 0.5) * sc.x;
  float ly = (vLocalPos.y + 0.5) * sc.y;
  float lz = (vLocalPos.z + 0.5) * sc.z;
  float studAA = 1.0 - smoothstep(0.18, 0.56, max(fwidth(lx), fwidth(lz)));

  if (matType == 0) {
    if (vLocalNorm.y > 0.9) {
      vec2 cell = fract(vec2(lx, lz)) - 0.5;
      float d = length(cell);
      float rim = smoothstep(0.24, 0.32, d) * (1.0 - smoothstep(0.32, 0.39, d)) * studAA;
      float cap = (1.0 - smoothstep(0.27, 0.31, d)) * studAA;
      float ao = 1.0 - 0.24 * smoothstep(0.31, 0.36, d) * (1.0 - smoothstep(0.38, 0.46, d)) * studAA;
      baseCol *= ao;
      baseCol += vec3(0.045) * cap;
      vec2 dir2 = cell / max(d, 0.001);
      N = normalize(N + (vTanX * dir2.x + vTanZ * dir2.y) * rim * 0.52);
    } else if (vLocalNorm.y < -0.9) {
      vec2 cell = fract(vec2(lx, lz)) - 0.5;
      float d = length(cell);
      float recess = smoothstep(0.24, 0.30, d) * (1.0 - smoothstep(0.30, 0.36, d)) * studAA;
      baseCol *= (1.0 - 0.22 * recess);
    }
    float edgeX = min(lx, sc.x - lx);
    float edgeY = min(ly, sc.y - ly);
    float edgeZ = min(lz, sc.z - lz);
    float minEdge = abs(vLocalNorm.y) > 0.5 ? min(edgeX, edgeZ) : (abs(vLocalNorm.x) > 0.5 ? min(edgeY, edgeZ) : min(edgeX, edgeY));
    float bevel = 1.0 - smoothstep(0.0, 0.11, minEdge);
    baseCol = mix(baseCol, baseCol * 0.86 + vec3(0.06), bevel * 0.6);
  } else if (matType == 2) {
    emissive = 0.72;
    specStr = 0.55;
  }${isAvatar ? ` else if (matType == 3) {
    if (vLocalPos.z >= 0.20) {
      vec4 face = evalClassicFace(vLocalPos, vParams.y);
      baseCol = mix(baseCol, face.rgb, face.a);
      specStr = 0.40 * (1.0 - face.a * 0.8);
    }
  }` : ''} else if (matType == 4) {
    float u;
    float v;
    if (abs(vLocalNorm.y) > 0.5) {
      u = lx;
      v = lz;
    } else {
      u = abs(vLocalNorm.x) > 0.5 ? lz : lx;
      v = ly;
    }
    float fU = fract(u * 0.5);
    float fV = fract(v * 0.5);
    float border = min(min(fU, 1.0 - fU), min(fV, 1.0 - fV));
    float diag = min(abs(fU - fV), abs(fU + fV - 1.0));
    float bar = 1.0 - smoothstep(0.08, 0.13, min(border, diag * 0.85));
    baseCol = mix(baseCol * 0.35, baseCol * 1.45 + vec3(0.18), bar);
    specPow = 64.0;
    specStr = 0.48;
  } else if (matType >= 7 && matType <= 10) {
    // Classic surfaces on top/bottom faces: 7 Inlet, 8 Weld, 9 Glue, 10 Universal (keep in sync with WebGPU)
    float aa = studAA;
    if (abs(vLocalNorm.y) > 0.9) {
      vec2 cell = fract(vec2(lx, lz)) - 0.5;
      float d = length(cell);
      float shade = 0.0;
      if (matType == 7) {
        shade = 0.30 * (1.0 - smoothstep(0.26, 0.31, d)) + 0.12 * smoothstep(0.26, 0.31, d) * (1.0 - smoothstep(0.31, 0.36, d));
      } else if (matType == 8) {
        vec2 w = vec2(lx * 2.0, lz * 4.0);
        w.x += (floor(w.y) - 2.0 * floor(w.y * 0.5)) * 0.5;
        vec2 f = fract(w);
        shade = 0.28 * (1.0 - smoothstep(0.08, 0.14, min(f.x, 1.0 - f.x)) * smoothstep(0.10, 0.18, min(f.y, 1.0 - f.y)));
      } else if (matType == 9) {
        float g1 = fract((lx + lz) * 1.5);
        float g2 = fract((lx - lz) * 1.5);
        shade = 0.24 * (1.0 - smoothstep(0.06, 0.13, min(min(g1, 1.0 - g1), min(g2, 1.0 - g2))));
      } else {
        float rim = smoothstep(0.24, 0.32, d) * (1.0 - smoothstep(0.32, 0.39, d));
        shade = 0.30 * (1.0 - smoothstep(0.12, 0.17, d));
        vec2 dir2 = cell / max(d, 0.001);
        N = normalize(N + (vTanX * dir2.x + vTanZ * dir2.y) * rim * 0.52 * aa);
      }
      baseCol *= 1.0 - shade * aa;
    }
  }${isAvatar ? ` else if (matType == 6) {
    int tshirtId = int(vParams.y + 0.5);
    if (tshirtId > 0 && vLocalNorm.z >= 0.7) {
      baseCol = evalTShirt(vLocalPos, vLocalNorm, baseCol, tshirtId);
    }
  }` : ''} else if (matType == 5) {
    if (vLocalNorm.y > 0.7) {
      vec2 p = vLocalPos.xz * 2.0;
      float d = length(p);
      float ring = smoothstep(0.55, 0.62, d) * (1.0 - smoothstep(0.75, 0.82, d));
      float ang = atan(p.y, p.x);
      float c4 = cos(ang * 4.0);
      float c4_2 = c4 * c4;
      float rays = (c4_2 * c4_2 * c4_2) * (1.0 - smoothstep(0.15, 0.56, d));
      float center = 1.0 - smoothstep(0.14, 0.20, d);
      float decal = clamp(ring + rays * 0.85 + center, 0.0, 1.0);
      baseCol = mix(baseCol, vec3(0.98, 0.99, 1.0), decal * 0.88);
    }
  } else if (matType == 11) {${isTransp ? `
    // Discard exterior back-faces of water volumes (eliminates interior bottom/wall sky-fresnel
    // shimmer & seam double-blending) while keeping underwater back-faces visible (+0.45 margin).
    if (!gl_FrontFacing) {
      vec3 ry = cross(vTanZ, vTanX);
      vec3 boxCenter = vWorldPos - (vTanX * (vLocalPos.x * sc.x) + ry * (vLocalPos.y * sc.y) + vTanZ * (vLocalPos.z * sc.z));
      vec3 camRel = uCamPos.xyz - boxCenter;
      vec3 camLocal = vec3(dot(camRel, vTanX), dot(camRel, ry), dot(camRel, vTanZ));
      if (abs(camLocal.x) > sc.x * 0.5 + 0.45 || abs(camLocal.y) > sc.y * 0.5 + 0.45 || abs(camLocal.z) > sc.z * 0.5 + 0.45) {
        discard;
      }
    }` : ''}
    // Animated Water (MAT_WATER): dual-layer ripples, caustics & edge foam
    float wt = uCamPos.w;
    vec2 wp = vWorldPos.xz;
    float w1 = sin(wp.x * 0.55 + wt * 2.1 + cos(wp.y * 0.42 - wt * 1.3));
    float w2 = cos(wp.y * 0.65 - wt * 1.7 + sin(wp.x * 0.38 + wt * 1.1));
    if (vLocalNorm.y > 0.7) {
      N = normalize(N + vec3(w1 * 0.09, 0.0, w2 * 0.09));
      float caustic = smoothstep(0.35, 0.95, (w1 + w2) * 0.5 + 0.5);
      baseCol = mix(baseCol * 0.88, baseCol + vec3(0.14, 0.22, 0.26), caustic * 0.38);
      float ex = (0.5 - abs(vLocalPos.x)) * vParams.y;
      float ez = (0.5 - abs(vLocalPos.z)) * vParams.w;
      float foam = 1.0 - smoothstep(0.05, 0.42, min(ex, ez));
      baseCol = mix(baseCol, vec3(0.88, 0.96, 1.0), foam * 0.55);
    }
    specPow = 96.0;
    specStr = 0.85;
  }

  vec3 toCam = uCamPos.xyz - vWorldPos;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 0.0001);
  vec3 L = uSunDir.xyz;
  float ndotl = max(dot(N, L), 0.0);
  float hemi = N.y * 0.5 + 0.5;
  float ambTint = uSkyZenith.w;
  float flash = uFogColor.w;
  // Calibrated atmosphere-coupled hemispheric lighting (preserves crisp classic contrast & thumbnails)
  vec3 skyAmb = mix(vec3(0.34, 0.43, 0.56), mix(uSkyHorizon.xyz, uSkyZenith.xyz, 0.50) * 0.54, 0.35);
  vec3 gndAmb = mix(vec3(0.18, 0.22, 0.30), uSkyHorizon.xyz * 0.24, 0.30);
  vec3 ambient = mix(gndAmb, skyAmb, hemi) * ambTint + vec3(flash * 0.45);
  float shadow = (matType == 2 || ndotl <= 0.0 || dist > 220.0) ? 1.0 : sampleShadowCSM(vLightPos, vLightPosFar, uSunDir.w, dist);
  vec3 sunCol = uSunColor.xyz;
  float spec = 0.0;
  if (ndotl > 0.01 && shadow > 0.001) {
    vec3 halfSum = L + V;
    float halfLen = length(halfSum);
    if (halfLen > 1e-4) {
      vec3 H = halfSum / halfLen;
      float ndoth = max(dot(N, H), 0.0);
      if (ndoth > 0.0) {
        spec = pow(ndoth, specPow) * specStr * shadow;
      }
    }
  }

  vec3 lit = baseCol * (ambient + sunCol * ndotl * shadow * 0.88) + sunCol * spec;
  float outAlpha = vColor.a;
  if (matType == 11) {
    float f1 = 1.0 - max(dot(N, V), 0.0);
    float fresnel = f1 * f1 * f1;
    lit = mix(lit, uSkyHorizon.xyz * 0.95 + sunCol * 0.15, fresnel * 0.52);${isTransp ? `
    outAlpha = clamp(vColor.a + fresnel * 0.26, 0.35, 0.94);` : ''}
  }

  // Distance LOD: skip point light loop beyond 220 studs
  int plCount = int(uPointLightMeta.x + 0.5);
  if (matType != 2 && plCount > 0 && dist < 220.0) {
    for (int pi = 0; pi < 16; pi++) {
      if (pi >= plCount) break;
      vec4 plP = uPointLightPos[pi];
      vec4 plC = uPointLightCol[pi];
      vec3 toL = plP.xyz - vWorldPos;
      float d2 = dot(toL, toL);
      float r2 = plP.w * plP.w;
      if (d2 < r2 && d2 > 0.0001) {
        float d = sqrt(d2);
        vec3 pL = toL / d;
        float atten = clamp(1.0 - d / plP.w, 0.0, 1.0);
        float smoothAtten = atten * atten * plC.w;
        float pNdotL = max(dot(N, pL), 0.18);
        lit += baseCol * plC.rgb * pNdotL * smoothAtten;
      }
    }
  }

  lit = mix(lit, baseCol * 1.15, emissive);

  fragColor = vec4(applyFogAndTonemap(lit, dist, V), outAlpha);
}
`;
}

const FS_OPAQUE = buildMainFS('opaque');
const FS_AVATAR = buildMainFS('avatar');
const FS_TRANSP = buildMainFS('transp');

const VS_SKY = `#version 300 es
precision highp float;
out vec2 vNdc;
void main() {
  vec2 pts[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  vNdc = pts[gl_VertexID];
  gl_Position = vec4(vNdc, 1.0, 1.0);
}
`;

const FS_SKY = `#version 300 es
precision highp float;
in vec2 vNdc;
${GLSL_FRAME_UBO}
out vec4 fragColor;

float hash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), u.x),
             mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0; float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    v += amp * noise2(p);
    p = p * 2.04 + vec2(17.3, 9.1);
    amp *= 0.5;
  }
  return v;
}

void main() {
  vec4 farClip = uInvVP * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(farClip.xyz / farClip.w - uCamPos.xyz);
  float h = clamp(dir.y, -0.2, 1.0);
  vec3 zenith = uSkyZenith.xyz;
  vec3 horizon = uSkyHorizon.xyz;
  vec3 below = mix(horizon, zenith * 0.75, 0.35);
  vec3 sky = h < 0.0 ? mix(horizon, below, clamp(-h * 4.0, 0.0, 1.0)) : mix(horizon, zenith, pow(max(h, 0.0001), 0.58));

  int skyMode = int(uSunColor.w + 0.5);
  float t = uCamPos.w * 0.015;

  // Starfield for night_stars (2), space_nebula (3), aurora (7)
  if (skyMode == 2 || skyMode == 3 || skyMode == 7) {
    if (dir.y > -0.05) {
      vec2 suv = dir.xz / (abs(dir.y) + 0.35) * (skyMode == 3 ? 65.0 : 48.0);
      vec2 sid = floor(suv);
      float rnd = hash2(sid);
      float thresh = (skyMode == 3) ? 0.965 : 0.978;
      if (rnd > thresh) {
        vec2 sf = fract(suv) - 0.5;
        float tw = 0.65 + 0.35 * sin(uCamPos.w * 2.5 + rnd * 90.0);
        float star = (1.0 - smoothstep(0.04, 0.28, length(sf))) * tw * smoothstep(-0.02, 0.16, dir.y);
        sky += vec3(0.88, 0.93, 1.0) * star * 1.15;
      }
    }
  }
  // Cosmic nebula ribbons for space_nebula (3)
  if (skyMode == 3 && dir.y > -0.1) {
    vec2 nuv = dir.xz / (abs(dir.y) + 0.45) * 1.8 + vec2(t * 0.2, -t * 0.15);
    float n1 = fbm(nuv);
    float n2 = fbm(nuv * 1.7 + vec2(4.2, 8.1));
    vec3 neb = mix(vec3(0.28, 0.10, 0.52), vec3(0.08, 0.45, 0.62), n2);
    sky += neb * smoothstep(0.45, 0.80, n1) * 0.55 * smoothstep(-0.08, 0.25, dir.y);
  }
  // Aurora borealis curtains for aurora (7)
  if (skyMode == 7 && dir.y > 0.04) {
    vec2 auv = dir.xz / (dir.y + 0.28);
    float wave = sin(auv.x * 2.4 + uCamPos.w * 0.55) * 0.45 + cos(auv.y * 1.9 - uCamPos.w * 0.4) * 0.35;
    float band = exp(-abs(auv.y + wave - 0.4) * 3.2) * fbm(auv * 2.2 + vec2(t * 2.0, 0.0));
    vec3 aurCol = mix(vec3(0.10, 0.92, 0.55), vec3(0.24, 0.58, 0.98), clamp(dir.y * 1.8, 0.0, 1.0));
    sky += aurCol * band * 0.95 * smoothstep(0.04, 0.22, dir.y);
  }
  // Procedural drifting clouds (skipped in space_nebula, denser in overcast)
  if (skyMode != 3 && dir.y > 0.03) {
    vec2 uv = dir.xz / (dir.y + 0.18) * 1.45 + vec2(t, t * 0.4);
    float c = fbm(uv);
    float cLo = (skyMode == 4) ? 0.34 : 0.50;
    float cHi = (skyMode == 4) ? 0.66 : 0.74;
    float cOp = (skyMode == 2 || skyMode == 7) ? 0.35 : (skyMode == 4 ? 0.96 : 0.90);
    float mask = smoothstep(cLo, cHi, c) * smoothstep(0.03, 0.22, dir.y);
    vec3 cloudLo = mix(horizon * 0.85, vec3(0.85, 0.91, 0.98), 0.35 * uSkyZenith.w);
    vec3 cloudHi = mix(horizon * 1.05, vec3(1.0, 1.0, 0.98), 0.55 * uSkyZenith.w);
    vec3 shade = mix(cloudLo, cloudHi, smoothstep(cLo + 0.04, cHi + 0.04, c));
    sky = mix(sky, shade, mask * cOp);
  }
  vec3 sunD = normalize(uSunDir.xyz);
  float sdot = max(dot(dir, sunD), 0.0);
  float sunVis = clamp(uSkyZenith.w * (1.0 - uSkyHorizon.w * 0.6), 0.15, 1.0);
  float haloPow = (skyMode == 1 || skyMode == 6) ? 12.0 : 22.0;
  float discEdge = (skyMode == 1 || skyMode == 6) ? 0.9955 : 0.9972;
  sky += uSunColor.xyz * pow(sdot, haloPow) * 0.28 * sunVis;
  sky += mix(uSunColor.xyz, vec3(1.0), 0.5) * smoothstep(discEdge, discEdge + 0.0018, sdot) * 1.15 * sunVis;
  sky += vec3(uFogColor.w * 0.45);
  fragColor = vec4(clamp(sky, 0.0, 1.0), 1.0);
}
`;

export interface WebGL2RendererCaps extends RenderBatchesCaps {
  shadowRes?: number;
}

interface DrawBaseInstanceExt {
  drawElementsInstancedBaseVertexBaseInstanceWEBGL(
    mode: number,
    count: number,
    type: number,
    offset: number,
    instanceCount: number,
    baseVertex: number,
    baseInstance: number
  ): void;
}

interface GLMesh {
  vao: WebGLVertexArrayObject;
  vb: WebGLBuffer;
  ib: WebGLBuffer;
  instBuf: WebGLBuffer;
  indexCount: number;
  lastBaseInstance: number;
}

interface MainProgramUniforms {
  uShadowMap: WebGLUniformLocation | null;
  uLiveDecalAtlas: WebGLUniformLocation | null;
}

export class WebGL2FallbackRenderer implements IRenderer {
  public readonly backend = 'WebGL2' as const;
  public readonly tier = 'webgl2-compat' as const;
  public readonly zeroToOneDepth = false;
  public shadowRes: number = SHADOW_RES;
  private maxTexSize: number = 4096;
  private readonly caps?: WebGL2RendererCaps;

  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private contextLost = false;
  private disposed = false;
  private viewportWidth = 1280;
  private viewportHeight = 720;

  private progOpaque!: WebGLProgram;
  private progAvatar!: WebGLProgram;
  private progTransp!: WebGLProgram;
  private progSky!: WebGLProgram;
  private shadowProg!: WebGLProgram;
  private skyVao!: WebGLVertexArrayObject;
  private frameUbo: WebGLBuffer | null = null;
  private readonly frameUboData = new Float32Array(FRAME_UBO_FLOATS);
  private baseInstanceExt: DrawBaseInstanceExt | null = null;
  private shadowFbo: WebGLFramebuffer | null = null;
  private shadowTex: WebGLTexture | null = null;
  private staticShadowFbo: WebGLFramebuffer | null = null;
  private staticShadowTex: WebGLTexture | null = null;

  private uOpaque!: MainProgramUniforms;
  private uAvatar!: MainProgramUniforms;
  private uTransp!: MainProgramUniforms;
  private liveDecalTex: WebGLTexture | null = null;
  private liveDecalVer = -1;

  private uShadowLightVP: WebGLUniformLocation | null = null;
  private uShadowQuakeOffset: WebGLUniformLocation | null = null;
  private readonly emptyDecalPixel = new Uint8Array(4);

  private meshBrickOpaque!: GLMesh;
  private meshBrickTransp!: GLMesh;
  private meshContactShadow!: GLMesh;
  private meshWedgeOpaque!: GLMesh;
  private meshWedgeTransp!: GLMesh;
  private meshHead!: GLMesh;
  private meshSphere!: GLMesh;
  private meshProps!: GLMesh[];
  private meshSphereTransp!: GLMesh;
  private meshCylTransp!: GLMesh;
  private meshCwTransp!: GLMesh;

  private lastGpuMs = 0;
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
  private lastStaticBrickVer = -1;
  private lastStaticWedgeVer = -1;
  private uploadedSpheresStaticVersion = -1;
  private readonly uploadedPropsStaticVersion = new Int32Array(PROP_MESH_COUNT).fill(-1);
  private lastStaticBrickTranspVer = -1;
  private lastWedgeTranspVer = -1;
  private lastSphereTranspVer = -1;
  private lastCylTranspVer = -1;
  private lastCwTranspVer = -1;
  private readonly statsObj: RendererStats = {
    backend: 'WebGL2',
    tier: 'webgl2-compat',
    gpuTimeMs: 0,
    hasTimestampQueries: false,
    msaaSamples: 1,
    shadowRes: SHADOW_RES,
    drawCalls: 0,
    instances: 0,
  };

  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
  };

  private readonly onContextRestored = (): void => {
    if (this.disposed) return;
    try {
      this.initResources();
      this.gl.viewport(0, 0, this.viewportWidth, this.viewportHeight);
      this.lastBatches = null;
      this.lastStaticBrickVer = -1;
      this.lastStaticWedgeVer = -1;
      this.uploadedSpheresStaticVersion = -1;
      this.uploadedPropsStaticVersion.fill(-1);
      this.lastStaticBrickTranspVer = -1;
      this.lastWedgeTranspVer = -1;
      this.lastSphereTranspVer = -1;
      this.lastCylTranspVer = -1;
      this.lastCwTranspVer = -1;
      this.liveDecalVer = -1;
      this.shadowValid = false;
      this.staticShadowValid = false;
      this.lastShadowBrickVer = -1;
      this.lastShadowWedgeVer = -1;
      this.lastShadowSphereVer = -1;
      this.lastShadowPropVer.fill(-1);
      this.lastShadowBrickShadowStart = -1;
      this.lastShadowBrickNearStart = -1;
      this.lastShadowBrickNearEnd = -1;
      this.lastShadowBrickStaticCount = -1;
      this.lastShadowWedgeShadowStart = -1;
      this.lastShadowWedgeNearStart = -1;
      this.lastShadowWedgeNearEnd = -1;
      this.lastShadowWedgeStaticCount = -1;
      this.lastShadowSphereShadowStart = -1;
      this.lastShadowSphereNearStart = -1;
      this.lastShadowSphereNearEnd = -1;
      this.lastShadowSphereStaticCount = -1;
      this.lastShadowPropShadowStart.fill(-1);
      this.lastShadowPropNearStart.fill(-1);
      this.lastShadowPropNearEnd.fill(-1);
      this.lastShadowPropStaticCount.fill(-1);
      this.lastShadowQuakeX = 0;
      this.lastShadowQuakeZ = 0;
      this.lastShadowDynCount = -1;
      this.lastShadowCsm = false;
      this.contextLost = false;
    } catch {
      this.contextLost = true;
    }
  };

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, caps?: WebGL2RendererCaps) {
    this.canvas = canvas;
    this.gl = gl;
    this.caps = caps;
    this.viewportWidth = Math.max(1, canvas.width || 1280);
    this.viewportHeight = Math.max(1, canvas.height || 720);

    try {
      this.initResources();
    } catch (err) {
      this.dispose();
      throw err;
    }
    this.canvas.addEventListener?.('webglcontextlost', this.onContextLost);
    this.canvas.addEventListener?.('webglcontextrestored', this.onContextRestored);
  }

  private initResources(): void {
    const gl = this.gl;
    this.shadowFbo = null;
    this.shadowTex = null;
    this.staticShadowFbo = null;
    this.staticShadowTex = null;
    this.liveDecalTex = null;
    this.liveDecalVer = -1;
    this.frameUbo = null;
    this.shadowValid = false;
    this.staticShadowValid = false;

    const rawMaxTex = typeof gl.getParameter === 'function' ? Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) : 0;
    this.maxTexSize = Number.isFinite(rawMaxTex) && rawMaxTex >= 256 ? rawMaxTex : 4096;
    const reqShadowRes = this.caps?.shadowRes ?? SHADOW_RES;
    this.shadowRes = Math.max(256, Math.min(reqShadowRes, this.maxTexSize));
    this.statsObj.shadowRes = this.shadowRes;

    this.baseInstanceExt =
      typeof gl.getExtension === 'function'
        ? (gl.getExtension('WEBGL_draw_instanced_base_vertex_base_instance') as DrawBaseInstanceExt | null)
        : null;

    this.progOpaque = this.compile(VS_MAIN, FS_OPAQUE);
    this.progAvatar = this.compile(VS_MAIN, FS_AVATAR);
    this.progTransp = this.compile(VS_MAIN, FS_TRANSP);
    this.progSky = this.compile(VS_SKY, FS_SKY);
    this.shadowProg = this.compile(VS_SHADOW, FS_SHADOW);
    this.skyVao = gl.createVertexArray()!;

    // Shared std140 FrameUniforms UBO bound at slot 0 across opaque, avatar, transp, and skybox programs
    if (gl.UNIFORM_BUFFER && typeof gl.bindBufferBase === 'function') {
      const ubo = gl.createBuffer();
      if (ubo) {
        gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
        gl.bufferData(gl.UNIFORM_BUFFER, this.frameUboData.byteLength, gl.DYNAMIC_DRAW);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, ubo);
        gl.bindBuffer(gl.UNIFORM_BUFFER, null);
        this.frameUbo = ubo;
      }
      if (typeof gl.getUniformBlockIndex === 'function' && typeof gl.uniformBlockBinding === 'function') {
        const invalidIdx = gl.INVALID_INDEX ?? 0xffffffff;
        for (const prog of [this.progOpaque, this.progAvatar, this.progTransp, this.progSky]) {
          const blk = gl.getUniformBlockIndex(prog, 'FrameUniforms');
          if (blk !== invalidIdx && blk >= 0) {
            gl.uniformBlockBinding(prog, blk, 0);
          }
        }
      }
    }

    this.uOpaque = this.queryMainUniforms(this.progOpaque, false);
    this.uAvatar = this.queryMainUniforms(this.progAvatar, true);
    this.uTransp = this.queryMainUniforms(this.progTransp, false);

    this.uShadowLightVP = gl.getUniformLocation(this.shadowProg, 'uLightVP');
    this.uShadowQuakeOffset = gl.getUniformLocation(this.shadowProg, 'uQuakeOffset');

    const c = this.caps;
    const brick = buildBeveledBrickMesh();
    const wedge = buildWedgeMesh();
    const sphere = buildSphereMesh();
    const propMeshes = buildPropMeshes();
    this.meshBrickOpaque = this.createMesh(brick, c?.brickOpaque ?? MAX_BRICK_INST);
    this.meshBrickTransp = this.createMesh(brick, c?.brickTransp ?? MAX_TRANSP_INST);
    this.meshWedgeOpaque = this.createMesh(wedge, c?.wedgeOpaque ?? MAX_WEDGE_INST);
    this.meshWedgeTransp = this.createMesh(wedge, c?.wedgeTransp ?? MAX_WEDGE_TRANSP_INST);
    this.meshHead = this.createMesh(buildR6HeadMesh(), c?.head ?? MAX_HEAD_INST);
    this.meshSphere = this.createMesh(sphere, c?.sphere ?? MAX_SPHERE_INST);
    const propCap = c?.prop ?? MAX_PROP_INST;
    this.meshProps = propMeshes.map((m) => this.createMesh(m, propCap));
    this.meshSphereTransp = this.createMesh(sphere, c?.sphereTransp ?? MAX_SPHERE_TRANSP_INST);
    this.meshCylTransp = this.createMesh(propMeshes[PROP_CYL], c?.cylTransp ?? MAX_CYL_TRANSP_INST);
    this.meshCwTransp = this.createMesh(propMeshes[PROP_CORNER_WEDGE], c?.cwTransp ?? MAX_CW_TRANSP_INST);
    this.meshContactShadow = this.createMesh(brick, 128);

    if (typeof gl.createFramebuffer === 'function' && typeof gl.createTexture === 'function') {
      const shadowTex = gl.createTexture();
      const shadowFbo = gl.createFramebuffer();
      if (shadowTex && shadowFbo) {
        gl.bindTexture(gl.TEXTURE_2D, shadowTex);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.DEPTH_COMPONENT24,
          this.shadowRes,
          this.shadowRes,
          0,
          gl.DEPTH_COMPONENT,
          gl.UNSIGNED_INT,
          null
        );
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);

        gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadowTex, 0);
        gl.drawBuffers?.([gl.NONE]);
        gl.readBuffer?.(gl.NONE);
        const complete =
          typeof gl.checkFramebufferStatus !== 'function' ||
          gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, null);

        if (complete) {
          this.shadowTex = shadowTex;
          this.shadowFbo = shadowFbo;
        } else {
          gl.deleteFramebuffer?.(shadowFbo);
          gl.deleteTexture?.(shadowTex);
        }
      } else {
        if (shadowFbo) gl.deleteFramebuffer?.(shadowFbo);
        if (shadowTex) gl.deleteTexture?.(shadowTex);
      }
      if (this.shadowFbo && this.shadowTex && typeof gl.blitFramebuffer === 'function') {
        const staticShadowTex = gl.createTexture();
        const staticShadowFbo = gl.createFramebuffer();
        if (staticShadowTex && staticShadowFbo) {
          gl.bindTexture(gl.TEXTURE_2D, staticShadowTex);
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.DEPTH_COMPONENT24,
            this.shadowRes,
            this.shadowRes,
            0,
            gl.DEPTH_COMPONENT,
            gl.UNSIGNED_INT,
            null
          );
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

          gl.bindFramebuffer(gl.FRAMEBUFFER, staticShadowFbo);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, staticShadowTex, 0);
          gl.drawBuffers?.([gl.NONE]);
          gl.readBuffer?.(gl.NONE);
          const staticComplete =
            typeof gl.checkFramebufferStatus !== 'function' ||
            gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.bindTexture(gl.TEXTURE_2D, null);

          if (staticComplete) {
            this.staticShadowTex = staticShadowTex;
            this.staticShadowFbo = staticShadowFbo;
          } else {
            gl.deleteFramebuffer?.(staticShadowFbo);
            gl.deleteTexture?.(staticShadowTex);
          }
        } else {
          if (staticShadowFbo) gl.deleteFramebuffer?.(staticShadowFbo);
          if (staticShadowTex) gl.deleteTexture?.(staticShadowTex);
        }
      }
      const decalTex = gl.createTexture();
      if (decalTex) {
        gl.bindTexture(gl.TEXTURE_2D, decalTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_2D, null);
        this.liveDecalTex = decalTex;
      }
    }

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
  }

  public static create(
    canvas: HTMLCanvasElement,
    preserveDrawingBuffer = false,
    caps?: WebGL2RendererCaps
  ): WebGL2FallbackRenderer | null {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer, powerPreference: 'high-performance' });
    if (!gl) return null;
    try {
      return new WebGL2FallbackRenderer(canvas, gl, caps);
    } catch (err) {
      console.warn('[Roadblocks WebGL2] Init failed:', err);
      return null;
    }
  }

  private compile(vsSrc: string, fsSrc: string): WebGLProgram {
    const gl = this.gl;
    const vs = gl.createShader(gl.VERTEX_SHADER)!;
    gl.shaderSource(vs, vsSrc);
    gl.compileShader(vs);
    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(vs) || 'unknown error';
      gl.deleteShader(vs);
      throw new Error(`[Roadblocks WebGL2] Vertex shader compile failed: ${log}`);
    }
    const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
    gl.shaderSource(fs, fsSrc);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(fs) || 'unknown error';
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      throw new Error(`[Roadblocks WebGL2] Fragment shader compile failed: ${log}`);
    }
    const p = gl.createProgram()!;
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(p) || 'unknown error';
      gl.deleteProgram(p);
      throw new Error(`[Roadblocks WebGL2] Shader program link failed: ${log}`);
    }
    return p;
  }

  private createMesh(m: MeshData, maxInst: number): GLMesh {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);

    const vb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, m.vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 32, 24);

    const ib = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.indices, gl.STATIC_DRAW);

    const instBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, maxInst * INSTANCE_BYTES, gl.DYNAMIC_DRAW);
    for (let k = 0; k < 6; k++) {
      gl.enableVertexAttribArray(3 + k);
      gl.vertexAttribPointer(3 + k, 4, gl.FLOAT, false, INSTANCE_BYTES, k * 16);
      gl.vertexAttribDivisor(3 + k, 1);
    }

    gl.bindVertexArray(null);
    return { vao, vb, ib, instBuf, indexCount: m.indexCount, lastBaseInstance: 0 };
  }

  public resize(width: number, height: number): void {
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    if (this.disposed || this.contextLost) return;
    this.gl.viewport(0, 0, this.viewportWidth, this.viewportHeight);
  }

  private uploadBatch(m: GLMesh, data: Float32Array, count: number): void {
    if (count <= 0) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, m.instBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * INSTANCE_FLOATS);
  }

  private uploadStaticTrackedBatch(
    m: GLMesh,
    data: Float32Array,
    count: number,
    staticCount: number,
    canPartial: boolean
  ): void {
    if (count <= 0) return;
    const gl = this.gl;
    if (canPartial) {
      const tailCount = count - staticCount;
      if (tailCount > 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, m.instBuf);
        gl.bufferSubData(
          gl.ARRAY_BUFFER,
          staticCount * INSTANCE_BYTES,
          data,
          staticCount * INSTANCE_FLOATS,
          tailCount * INSTANCE_FLOATS
        );
      }
    } else {
      gl.bindBuffer(gl.ARRAY_BUFFER, m.instBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * INSTANCE_FLOATS);
    }
  }

  private setMeshBaseInstance(m: GLMesh, firstInstance: number): void {
    if (m.lastBaseInstance === firstInstance) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, m.instBuf);
    const baseOff = firstInstance * INSTANCE_BYTES;
    for (let k = 0; k < 6; k++) {
      gl.vertexAttribPointer(3 + k, 4, gl.FLOAT, false, INSTANCE_BYTES, baseOff + k * 16);
    }
    m.lastBaseInstance = firstInstance;
  }

  private drawUploadedMesh(m: GLMesh, count: number): void {
    if (count <= 0) return;
    const gl = this.gl;
    gl.bindVertexArray(m.vao);
    if (!this.baseInstanceExt && m.lastBaseInstance !== 0) {
      this.setMeshBaseInstance(m, 0);
    }
    gl.drawElementsInstanced(gl.TRIANGLES, m.indexCount, gl.UNSIGNED_SHORT, 0, count);
    this.lastDrawCalls++;
  }

  private drawUploadedMeshRange(m: GLMesh, firstInstance: number, count: number): void {
    if (count <= 0) return;
    if (firstInstance <= 0) {
      this.drawUploadedMesh(m, count);
      return;
    }
    const gl = this.gl;
    gl.bindVertexArray(m.vao);
    if (this.baseInstanceExt) {
      this.baseInstanceExt.drawElementsInstancedBaseVertexBaseInstanceWEBGL(
        gl.TRIANGLES,
        m.indexCount,
        gl.UNSIGNED_SHORT,
        0,
        count,
        0,
        firstInstance
      );
      this.lastDrawCalls++;
      return;
    }
    this.setMeshBaseInstance(m, firstInstance);
    gl.drawElementsInstanced(gl.TRIANGLES, m.indexCount, gl.UNSIGNED_SHORT, 0, count);
    this.lastDrawCalls++;
  }

  private drawBatch(m: GLMesh, data: Float32Array, count: number): void {
    if (count <= 0) return;
    const gl = this.gl;
    gl.bindVertexArray(m.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, m.instBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * INSTANCE_FLOATS);
    gl.drawElementsInstanced(gl.TRIANGLES, m.indexCount, gl.UNSIGNED_SHORT, 0, count);
    this.lastDrawCalls++;
  }

  private queryMainUniforms(prog: WebGLProgram, hasDecalAtlas: boolean): MainProgramUniforms {
    const gl = this.gl;
    return {
      uShadowMap: gl.getUniformLocation(prog, 'uShadowMap'),
      uLiveDecalAtlas: hasDecalAtlas ? gl.getUniformLocation(prog, 'uLiveDecalAtlas') : null,
    };
  }

  private uploadFrameUniforms(
    viewProj: Float32Array,
    invViewProj: Float32Array,
    lightViewProj: Float32Array,
    lightViewProjFar: Float32Array | undefined,
    camX: number, camY: number, camZ: number,
    simTime: number,
    sdx: number, sdy: number, sdz: number,
    batches: RenderBatches,
    atmosphere: Readonly<AtmosphereState>
  ): void {
    const u = this.frameUboData;
    u.set(viewProj, 0);
    u.set(invViewProj, 16);
    u.set(lightViewProj, 32);
    u[48] = camX; u[49] = camY; u[50] = camZ; u[51] = simTime;
    u[52] = sdx; u[53] = sdy; u[54] = sdz; u[55] = 1.0 / this.shadowRes;
    u[56] = atmosphere.skyZenith[0]; u[57] = atmosphere.skyZenith[1]; u[58] = atmosphere.skyZenith[2]; u[59] = atmosphere.ambientTint;
    u[60] = atmosphere.skyHorizon[0]; u[61] = atmosphere.skyHorizon[1]; u[62] = atmosphere.skyHorizon[2]; u[63] = atmosphere.fogDensity;
    u[64] = atmosphere.fogColor[0]; u[65] = atmosphere.fogColor[1]; u[66] = atmosphere.fogColor[2]; u[67] = atmosphere.flashBoost;
    u[68] = atmosphere.sunColor[0]; u[69] = atmosphere.sunColor[1]; u[70] = atmosphere.sunColor[2]; u[71] = batches.skyboxId;
    u[72] = batches.pointLightCount; u[73] = lightViewProjFar ? 1.0 : 0.0; u[74] = batches.quakeOffsetX; u[75] = batches.quakeOffsetZ;
    if (batches.pointLightCount > 0) {
      u.set(batches.pointLightPos, 76);
      u.set(batches.pointLightCol, 140);
    }
    u.set(lightViewProjFar ?? lightViewProj, 204);
    const gl = this.gl;
    if (this.frameUbo && gl.UNIFORM_BUFFER) {
      gl.bindBuffer(gl.UNIFORM_BUFFER, this.frameUbo);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, u);
      gl.bindBuffer(gl.UNIFORM_BUFFER, null);
    }
  }

  private bindMainProgram(prog: WebGLProgram, u: MainProgramUniforms): void {
    const gl = this.gl;
    gl.useProgram(prog);
    if (this.shadowTex) {
      gl.uniform1i(u.uShadowMap, 1);
    }
    if (u.uLiveDecalAtlas !== null && this.liveDecalTex) {
      gl.activeTexture?.(gl.TEXTURE2);
      gl.bindTexture?.(gl.TEXTURE_2D, this.liveDecalTex);
      const ver = getLiveDecalAtlasVersion();
      if (ver !== this.liveDecalVer) {
        const px = getLiveDecalAtlasPixels();
        if (px && LIVE_DECAL_ATLAS_W <= this.maxTexSize && LIVE_DECAL_ATLAS_H <= this.maxTexSize) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, LIVE_DECAL_ATLAS_W, LIVE_DECAL_ATLAS_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
        } else {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.emptyDecalPixel);
        }
        this.liveDecalVer = ver;
      }
      gl.uniform1i(u.uLiveDecalAtlas, 2);
    }
  }

  private drawShadowCasters(batches: RenderBatches, nearCascade = false): void {
    if (nearCascade && batches.staticBrickNearShadowEnd < batches.staticBrickOpaqueCount) {
      const nearBricks = batches.staticBrickNearShadowEnd - batches.staticBrickNearShadowStart;
      if (nearBricks > 0) this.drawUploadedMeshRange(this.meshBrickOpaque, batches.staticBrickNearShadowStart, nearBricks);
      const dynBricks = batches.brickOpaqueCount - batches.staticBrickOpaqueCount;
      if (dynBricks > 0) this.drawUploadedMeshRange(this.meshBrickOpaque, batches.staticBrickOpaqueCount, dynBricks);
    } else {
      const bStart = nearCascade ? batches.staticBrickNearShadowStart : batches.staticBrickShadowStart;
      this.drawUploadedMeshRange(this.meshBrickOpaque, bStart, batches.brickOpaqueCount - bStart);
    }
    if (nearCascade && batches.staticWedgeNearShadowEnd < batches.staticWedgeOpaqueCount) {
      const nearWedges = batches.staticWedgeNearShadowEnd - batches.staticWedgeNearShadowStart;
      if (nearWedges > 0) this.drawUploadedMeshRange(this.meshWedgeOpaque, batches.staticWedgeNearShadowStart, nearWedges);
      const dynWedges = batches.wedgeOpaqueCount - batches.staticWedgeOpaqueCount;
      if (dynWedges > 0) this.drawUploadedMeshRange(this.meshWedgeOpaque, batches.staticWedgeOpaqueCount, dynWedges);
    } else {
      const wStart = nearCascade ? batches.staticWedgeNearShadowStart : batches.staticWedgeShadowStart;
      this.drawUploadedMeshRange(this.meshWedgeOpaque, wStart, batches.wedgeOpaqueCount - wStart);
    }
    this.drawUploadedMesh(this.meshHead, batches.headCount);
    if (nearCascade && batches.staticSphereNearShadowEnd < batches.spheresStaticCount) {
      const nearSph = batches.staticSphereNearShadowEnd - batches.staticSphereNearShadowStart;
      if (nearSph > 0) this.drawUploadedMeshRange(this.meshSphere, batches.staticSphereNearShadowStart, nearSph);
      const dynSph = batches.sphereCount - batches.spheresStaticCount;
      if (dynSph > 0) this.drawUploadedMeshRange(this.meshSphere, batches.spheresStaticCount, dynSph);
    } else {
      const sStart = nearCascade ? batches.staticSphereNearShadowStart : batches.staticSphereShadowStart;
      this.drawUploadedMeshRange(this.meshSphere, sStart, batches.sphereCount - sStart);
    }
    for (let k = 0; k < this.meshProps.length; k++) {
      if (nearCascade && batches.staticPropNearShadowEnd[k] < batches.propsStaticCount[k]) {
        const nearP = batches.staticPropNearShadowEnd[k] - batches.staticPropNearShadowStart[k];
        if (nearP > 0) this.drawUploadedMeshRange(this.meshProps[k], batches.staticPropNearShadowStart[k], nearP);
        const dynP = batches.propCount[k] - batches.propsStaticCount[k];
        if (dynP > 0) this.drawUploadedMeshRange(this.meshProps[k], batches.propsStaticCount[k], dynP);
      } else {
        const pStart = nearCascade ? batches.staticPropNearShadowStart[k] : batches.staticPropShadowStart[k];
        this.drawUploadedMeshRange(this.meshProps[k], pStart, batches.propCount[k] - pStart);
      }
    }
  }

  private drawStaticShadowCasters(batches: RenderBatches, nearCascade = false): void {
    const bStart = nearCascade ? batches.staticBrickNearShadowStart : batches.staticBrickShadowStart;
    const bEnd = nearCascade ? batches.staticBrickNearShadowEnd : batches.staticBrickOpaqueCount;
    const staticBricks = bEnd - bStart;
    if (staticBricks > 0) this.drawUploadedMeshRange(this.meshBrickOpaque, bStart, staticBricks);
    const wStart = nearCascade ? batches.staticWedgeNearShadowStart : batches.staticWedgeShadowStart;
    const wEnd = nearCascade ? batches.staticWedgeNearShadowEnd : batches.staticWedgeOpaqueCount;
    const staticWedges = wEnd - wStart;
    if (staticWedges > 0) this.drawUploadedMeshRange(this.meshWedgeOpaque, wStart, staticWedges);
    const sStart = nearCascade ? batches.staticSphereNearShadowStart : batches.staticSphereShadowStart;
    const sEnd = nearCascade ? batches.staticSphereNearShadowEnd : batches.spheresStaticCount;
    const staticSpheres = sEnd - sStart;
    if (staticSpheres > 0) this.drawUploadedMeshRange(this.meshSphere, sStart, staticSpheres);
    for (let k = 0; k < this.meshProps.length; k++) {
      const pStart = nearCascade ? batches.staticPropNearShadowStart[k] : batches.staticPropShadowStart[k];
      const pEnd = nearCascade ? batches.staticPropNearShadowEnd[k] : batches.propsStaticCount[k];
      const n = pEnd - pStart;
      if (n > 0) this.drawUploadedMeshRange(this.meshProps[k], pStart, n);
    }
  }

  private drawDynamicShadowCasters(batches: RenderBatches): void {
    const dynBricks = batches.brickOpaqueCount - batches.staticBrickOpaqueCount;
    if (dynBricks > 0) this.drawUploadedMeshRange(this.meshBrickOpaque, batches.staticBrickOpaqueCount, dynBricks);
    const dynWedges = batches.wedgeOpaqueCount - batches.staticWedgeOpaqueCount;
    if (dynWedges > 0) this.drawUploadedMeshRange(this.meshWedgeOpaque, batches.staticWedgeOpaqueCount, dynWedges);
    this.drawUploadedMesh(this.meshHead, batches.headCount);
    const dynSpheres = batches.sphereCount - batches.spheresStaticCount;
    if (dynSpheres > 0) this.drawUploadedMeshRange(this.meshSphere, batches.spheresStaticCount, dynSpheres);
    for (let k = 0; k < this.meshProps.length; k++) {
      const dynProp = batches.propCount[k] - batches.propsStaticCount[k];
      if (dynProp > 0) this.drawUploadedMeshRange(this.meshProps[k], batches.propsStaticCount[k], dynProp);
    }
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
    if (this.disposed || this.contextLost) return;
    const t0 = performance.now();
    const gl = this.gl;
    this.lastDrawCalls = 0;

    // Upload opaque instance buffers ONCE per frame (shared by shadow pass + main pass)
    const sameBatches = batches === this.lastBatches;
    const brickPartial = sameBatches && batches.staticBrickOpaqueVersion === this.lastStaticBrickVer;
    this.uploadStaticTrackedBatch(
      this.meshBrickOpaque,
      batches.brickOpaque,
      batches.brickOpaqueCount,
      batches.staticBrickOpaqueCount,
      brickPartial
    );
    if (!brickPartial) this.lastStaticBrickVer = batches.staticBrickOpaqueVersion;

    const wedgePartial = sameBatches && batches.staticWedgeOpaqueVersion === this.lastStaticWedgeVer;
    this.uploadStaticTrackedBatch(
      this.meshWedgeOpaque,
      batches.wedgeOpaque,
      batches.wedgeOpaqueCount,
      batches.staticWedgeOpaqueCount,
      wedgePartial
    );
    if (!wedgePartial) this.lastStaticWedgeVer = batches.staticWedgeOpaqueVersion;

    const spherePartial = sameBatches && batches.spheresStaticVersion === this.uploadedSpheresStaticVersion;
    this.uploadStaticTrackedBatch(
      this.meshSphere,
      batches.spheres,
      batches.sphereCount,
      batches.spheresStaticCount,
      spherePartial
    );
    if (!spherePartial) this.uploadedSpheresStaticVersion = batches.spheresStaticVersion;

    for (let k = 0; k < this.meshProps.length; k++) {
      const propPartial = sameBatches && batches.propsStaticVersion[k] === this.uploadedPropsStaticVersion[k];
      this.uploadStaticTrackedBatch(
        this.meshProps[k],
        batches.props[k],
        batches.propCount[k],
        batches.propsStaticCount[k],
        propPartial
      );
      if (!propPartial) this.uploadedPropsStaticVersion[k] = batches.propsStaticVersion[k];
    }

    this.uploadBatch(this.meshHead, batches.heads, batches.headCount);
    this.lastBatches = batches;

    // 1. Directional Sun Shadow Map Pass (2048x2048 depth-only, Segment A culled + static depth cache)
    if (this.shadowFbo && this.shadowTex) {
      let currDynCount = batches.headCount +
        Math.max(0, batches.sphereCount - batches.spheresStaticCount) +
        Math.max(0, batches.brickOpaqueCount - batches.staticBrickOpaqueCount) +
        Math.max(0, batches.wedgeOpaqueCount - batches.staticWedgeOpaqueCount);
      for (let k = 0; k < this.meshProps.length; k++) {
        currDynCount += Math.max(0, batches.propCount[k] - batches.propsStaticCount[k]);
      }
      const csmNow = !!lightViewProjFar;
      const useStaticCache = !!(this.staticShadowFbo && this.staticShadowTex && typeof gl.blitFramebuffer === 'function');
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
        gl.activeTexture?.(gl.TEXTURE1);
        gl.bindTexture?.(gl.TEXTURE_2D, null);
        if (useStaticCache) {
          const half = this.shadowRes >> 1;
          let shadowStateDirty = false;
          if (staticDirty) {
            this.staticShadowValid = true;
            shadowStateDirty = true;
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.staticShadowFbo);
            gl.viewport(0, 0, this.shadowRes, this.shadowRes);
            gl.colorMask?.(false, false, false, false);
            gl.depthMask(true);
            gl.disable(gl.BLEND);
            gl.clear(gl.DEPTH_BUFFER_BIT);
            gl.enable(gl.POLYGON_OFFSET_FILL);
            gl.polygonOffset?.(2.0, 4.0);
            gl.useProgram(this.shadowProg);
            gl.uniform2f?.(this.uShadowQuakeOffset, batches.quakeOffsetX, batches.quakeOffsetZ);
            if (lightViewProjFar) {
              gl.viewport(0, 0, half, half);
              gl.uniformMatrix4fv(this.uShadowLightVP, false, lightViewProj);
              this.drawStaticShadowCasters(batches, true);
              gl.viewport(half, 0, half, half);
              gl.uniformMatrix4fv(this.uShadowLightVP, false, lightViewProjFar);
              this.drawStaticShadowCasters(batches, false);
            } else {
              gl.uniformMatrix4fv(this.uShadowLightVP, false, lightViewProj);
              this.drawStaticShadowCasters(batches, false);
            }
          }
          const blitH = csmNow ? half : this.shadowRes;
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.staticShadowFbo);
          gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.shadowFbo);
          gl.blitFramebuffer(0, 0, this.shadowRes, blitH, 0, 0, this.shadowRes, blitH, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
          if (currDynCount > 0) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
            if (!shadowStateDirty) {
              shadowStateDirty = true;
              gl.colorMask?.(false, false, false, false);
              gl.depthMask(true);
              gl.disable(gl.BLEND);
              gl.enable(gl.POLYGON_OFFSET_FILL);
              gl.polygonOffset?.(2.0, 4.0);
              gl.useProgram(this.shadowProg);
              gl.uniform2f?.(this.uShadowQuakeOffset, batches.quakeOffsetX, batches.quakeOffsetZ);
            }
            if (lightViewProjFar) {
              gl.viewport(0, 0, half, half);
              gl.uniformMatrix4fv(this.uShadowLightVP, false, lightViewProj);
              this.drawDynamicShadowCasters(batches);
              gl.viewport(half, 0, half, half);
              gl.uniformMatrix4fv(this.uShadowLightVP, false, lightViewProjFar);
              this.drawDynamicShadowCasters(batches);
            } else {
              gl.viewport(0, 0, this.shadowRes, this.shadowRes);
              gl.uniformMatrix4fv(this.uShadowLightVP, false, lightViewProj);
              this.drawDynamicShadowCasters(batches);
            }
          }
          if (shadowStateDirty) {
            gl.disable(gl.POLYGON_OFFSET_FILL);
            gl.colorMask?.(true, true, true, true);
          }
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, gl.drawingBufferWidth || this.viewportWidth, gl.drawingBufferHeight || this.viewportHeight);
        } else {
          this.staticShadowValid = true;
          gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
          gl.viewport(0, 0, this.shadowRes, this.shadowRes);
          gl.colorMask?.(false, false, false, false);
          gl.depthMask(true);
          gl.disable(gl.BLEND);
          gl.clear(gl.DEPTH_BUFFER_BIT);
          gl.enable(gl.POLYGON_OFFSET_FILL);
          gl.polygonOffset?.(2.0, 4.0);
          gl.useProgram(this.shadowProg);
          gl.uniform2f?.(this.uShadowQuakeOffset, batches.quakeOffsetX, batches.quakeOffsetZ);
          if (lightViewProjFar) {
            const half = this.shadowRes >> 1;
            gl.viewport(0, 0, half, half);
            gl.uniformMatrix4fv(this.uShadowLightVP, false, lightViewProj);
            this.drawShadowCasters(batches, true);
            gl.viewport(half, 0, half, half);
            gl.uniformMatrix4fv(this.uShadowLightVP, false, lightViewProjFar);
            this.drawShadowCasters(batches, false);
          } else {
            gl.uniformMatrix4fv(this.uShadowLightVP, false, lightViewProj);
            this.drawShadowCasters(batches, false);
          }
          gl.disable(gl.POLYGON_OFFSET_FILL);
          gl.colorMask?.(true, true, true, true);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, gl.drawingBufferWidth || this.viewportWidth, gl.drawingBufferHeight || this.viewportHeight);
        }
      }
    }

    // 2. Main Color + Depth Pass
    gl.clearColor(atmosphere.skyHorizon[0], atmosphere.skyHorizon[1], atmosphere.skyHorizon[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const sd = atmosphere.sunDir;
    const rawSdx = sd ? sd[0] : 0.45;
    const rawSdy = sd ? sd[1] : 0.78;
    const rawSdz = sd ? sd[2] : 0.42;
    const sdLen = Math.hypot(rawSdx, rawSdy, rawSdz) || 1;
    const sdx = rawSdx / sdLen;
    const sdy = rawSdy / sdLen;
    const sdz = rawSdz / sdLen;

    if (this.shadowTex) {
      gl.activeTexture?.(gl.TEXTURE1);
      gl.bindTexture?.(gl.TEXTURE_2D, this.shadowTex);
    }

    // Check if dynamic opaque bricks contain any MAT_TSHIRT (6) or MAT_HEAD (3) instance
    let hasAvatarDynBrick = false;
    const dynBrickStart = batches.staticBrickOpaqueCount;
    const dynBricks = batches.brickOpaqueCount - dynBrickStart;
    if (dynBricks > 0) {
      const bo = batches.brickOpaque;
      for (let i = dynBrickStart; i < batches.brickOpaqueCount; i++) {
        const mt = bo[i * INSTANCE_FLOATS + 20];
        if (mt === 6 || mt === 3) { hasAvatarDynBrick = true; break; }
      }
    }

    this.uploadFrameUniforms(
      viewProj, invViewProj, lightViewProj, lightViewProjFar,
      camX, camY, camZ, simTime, sdx, sdy, sdz, batches, atmosphere
    );

    gl.depthMask(true);
    gl.disable(gl.BLEND);
    this.bindMainProgram(this.progOpaque, this.uOpaque);
    if (hasAvatarDynBrick) {
      const staticEnd = Math.min(batches.staticBrickMainEnd, dynBrickStart);
      if (staticEnd > 0) this.drawUploadedMesh(this.meshBrickOpaque, staticEnd);
    } else if (batches.staticBrickMainEnd < batches.staticBrickOpaqueCount) {
      this.drawUploadedMesh(this.meshBrickOpaque, batches.staticBrickMainEnd);
      if (dynBricks > 0) this.drawUploadedMeshRange(this.meshBrickOpaque, dynBrickStart, dynBricks);
    } else {
      this.drawUploadedMesh(this.meshBrickOpaque, batches.brickOpaqueCount);
    }
    if (batches.staticWedgeMainEnd < batches.staticWedgeOpaqueCount) {
      this.drawUploadedMesh(this.meshWedgeOpaque, batches.staticWedgeMainEnd);
      const dynWedges = batches.wedgeOpaqueCount - batches.staticWedgeOpaqueCount;
      if (dynWedges > 0) this.drawUploadedMeshRange(this.meshWedgeOpaque, batches.staticWedgeOpaqueCount, dynWedges);
    } else {
      this.drawUploadedMesh(this.meshWedgeOpaque, batches.wedgeOpaqueCount);
    }
    if (batches.staticSphereMainEnd < batches.spheresStaticCount) {
      this.drawUploadedMesh(this.meshSphere, batches.staticSphereMainEnd);
      const dynSph = batches.sphereCount - batches.spheresStaticCount;
      if (dynSph > 0) this.drawUploadedMeshRange(this.meshSphere, batches.spheresStaticCount, dynSph);
    } else {
      this.drawUploadedMesh(this.meshSphere, batches.sphereCount);
    }
    for (let k = 0; k < this.meshProps.length; k++) {
      const n = batches.propCount[k];
      if (n <= 0) continue;
      if (batches.staticPropMainEnd[k] < batches.propsStaticCount[k]) {
        this.drawUploadedMesh(this.meshProps[k], batches.staticPropMainEnd[k]);
        const dynP = n - batches.propsStaticCount[k];
        if (dynP > 0) this.drawUploadedMeshRange(this.meshProps[k], batches.propsStaticCount[k], dynP);
      } else {
        this.drawUploadedMesh(this.meshProps[k], n);
      }
    }
    if (batches.headCount > 0 || hasAvatarDynBrick) {
      this.bindMainProgram(this.progAvatar, this.uAvatar);
      if (hasAvatarDynBrick) {
        this.drawUploadedMeshRange(this.meshBrickOpaque, dynBrickStart, dynBricks);
      }
      this.drawUploadedMesh(this.meshHead, batches.headCount);
    }

    // 3. Skybox
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.useProgram(this.progSky);
    gl.bindVertexArray(this.skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.lastDrawCalls++;
    gl.depthFunc(gl.LESS);

    // 4. Contact shadows & translucent bricks, wedges, spheres, cylinders, corner wedges & particles
    if (
      batches.contactShadowCount > 0 ||
      batches.brickTranspCount > 0 ||
      batches.wedgeTranspCount > 0 ||
      batches.sphereTranspCount > 0 ||
      batches.cylTranspCount > 0 ||
      batches.cwTranspCount > 0
    ) {
      this.bindMainProgram(this.progTransp, this.uTransp);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      if (batches.contactShadowCount > 0) {
        this.uploadBatch(this.meshContactShadow, batches.contactShadowBuf, batches.contactShadowCount);
        this.drawUploadedMesh(this.meshContactShadow, batches.contactShadowCount);
      }
      gl.disable(gl.CULL_FACE);
      if (batches.brickTranspCount > 0) {
        const brickTrPartial = sameBatches && batches.staticBrickTranspVersion === this.lastStaticBrickTranspVer;
        this.uploadStaticTrackedBatch(
          this.meshBrickTransp,
          batches.brickTransp,
          batches.brickTranspCount,
          batches.staticBrickTranspCount,
          brickTrPartial
        );
        if (!brickTrPartial) this.lastStaticBrickTranspVer = batches.staticBrickTranspVersion;
        this.drawUploadedMesh(this.meshBrickTransp, batches.brickTranspCount);
      }
      if (batches.wedgeTranspCount > 0) {
        if (!sameBatches || batches.wedgeTranspVersion !== this.lastWedgeTranspVer) {
          this.uploadBatch(this.meshWedgeTransp, batches.wedgeTransp, batches.wedgeTranspCount);
          this.lastWedgeTranspVer = batches.wedgeTranspVersion;
        }
        this.drawUploadedMesh(this.meshWedgeTransp, batches.wedgeTranspCount);
      }
      if (batches.sphereTranspCount > 0) {
        if (!sameBatches || batches.sphereTranspVersion !== this.lastSphereTranspVer) {
          this.uploadBatch(this.meshSphereTransp, batches.sphereTransp, batches.sphereTranspCount);
          this.lastSphereTranspVer = batches.sphereTranspVersion;
        }
        this.drawUploadedMesh(this.meshSphereTransp, batches.sphereTranspCount);
      }
      if (batches.cylTranspCount > 0) {
        if (!sameBatches || batches.cylTranspVersion !== this.lastCylTranspVer) {
          this.uploadBatch(this.meshCylTransp, batches.cylTransp, batches.cylTranspCount);
          this.lastCylTranspVer = batches.cylTranspVersion;
        }
        this.drawUploadedMesh(this.meshCylTransp, batches.cylTranspCount);
      }
      if (batches.cwTranspCount > 0) {
        if (!sameBatches || batches.cwTranspVersion !== this.lastCwTranspVer) {
          this.uploadBatch(this.meshCwTransp, batches.cwTransp, batches.cwTranspCount);
          this.lastCwTranspVer = batches.cwTranspVersion;
        }
        this.drawUploadedMesh(this.meshCwTransp, batches.cwTranspCount);
      }
      gl.enable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
    }
    gl.depthMask(true);

    let propTotal = 0;
    for (let k = 0; k < batches.propCount.length; k++) propTotal += batches.propCount[k];
    this.lastInstances =
      batches.brickOpaqueCount +
      batches.contactShadowCount +
      batches.brickTranspCount +
      batches.wedgeOpaqueCount +
      batches.wedgeTranspCount +
      batches.sphereTranspCount +
      batches.cylTranspCount +
      batches.cwTranspCount +
      batches.headCount +
      batches.sphereCount +
      propTotal;
    this.lastGpuMs = performance.now() - t0;
  }

  public getStats(): RendererStats {
    const s = this.statsObj;
    s.gpuTimeMs = this.lastGpuMs;
    s.drawCalls = this.lastDrawCalls;
    s.instances = this.lastInstances;
    return s;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.contextLost = true;
    this.canvas.removeEventListener?.('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener?.('webglcontextrestored', this.onContextRestored);
    const gl = this.gl;
    try {
      if (this.progOpaque) gl.deleteProgram?.(this.progOpaque);
      if (this.progAvatar) gl.deleteProgram?.(this.progAvatar);
      if (this.progTransp) gl.deleteProgram?.(this.progTransp);
      if (this.progSky) gl.deleteProgram?.(this.progSky);
      if (this.shadowProg) gl.deleteProgram?.(this.shadowProg);
      if (this.skyVao) gl.deleteVertexArray?.(this.skyVao);
      if (this.frameUbo) {
        gl.deleteBuffer?.(this.frameUbo);
        this.frameUbo = null;
      }
      if (this.shadowFbo) {
        gl.deleteFramebuffer?.(this.shadowFbo);
        this.shadowFbo = null;
      }
      if (this.shadowTex) {
        gl.deleteTexture?.(this.shadowTex);
        this.shadowTex = null;
      }
      if (this.staticShadowFbo) {
        gl.deleteFramebuffer?.(this.staticShadowFbo);
        this.staticShadowFbo = null;
      }
      if (this.staticShadowTex) {
        gl.deleteTexture?.(this.staticShadowTex);
        this.staticShadowTex = null;
      }
      if (this.liveDecalTex) {
        gl.deleteTexture?.(this.liveDecalTex);
        this.liveDecalTex = null;
      }
      for (const m of [
        this.meshBrickOpaque,
        this.meshBrickTransp,
        this.meshWedgeOpaque,
        this.meshWedgeTransp,
        this.meshHead,
        this.meshSphere,
        this.meshSphereTransp,
        this.meshCylTransp,
        this.meshCwTransp,
        this.meshContactShadow,
        ...(this.meshProps ?? []),
      ]) {
        if (!m) continue;
        gl.deleteVertexArray?.(m.vao);
        gl.deleteBuffer?.(m.vb);
        gl.deleteBuffer?.(m.ib);
        gl.deleteBuffer?.(m.instBuf);
      }
      gl.getExtension?.('WEBGL_lose_context')?.loseContext();
    } catch { /* ignore */ }
  }
}
