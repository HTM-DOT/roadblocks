// Dynamic Atmosphere, Skybox, Fog, and Lighting Presets for Roadblocks Engine.
// Shared cleanly by WebGPU, WebGL2, Game loop, and Studio visual block scripts.

import {
  WorldState,
  MODE_DISASTER,
  DISASTER_PHASE_ACTIVE,
  DISASTER_ACID,
  DISASTER_TORNADO,
  DISASTER_TSUNAMI,
  DISASTER_BLIZZARD,
  DISASTER_VOLCANO,
  DISASTER_LIGHTNING,
  DISASTER_SANDSTORM,
  DISASTER_INFERNO,
} from './physics';

export type AtmospherePresetName =
  | 'day'
  | 'sunset'
  | 'night'
  | 'storm'
  | 'blizzard'
  | 'volcano'
  | 'sandstorm'
  | 'acid';

export type SkyboxPresetName =
  | 'classic'
  | 'sunset'
  | 'night_stars'
  | 'space_nebula'
  | 'overcast'
  | 'volcano'
  | 'desert'
  | 'aurora';

export interface SkyboxPresetMeta {
  id: number;
  name: SkyboxPresetName;
  label: string;
  atmosphere: AtmospherePresetName;
}

export const SKYBOX_PRESETS: Record<SkyboxPresetName, SkyboxPresetMeta> = {
  classic: { id: 0, name: 'classic', label: 'Classic Day', atmosphere: 'day' },
  sunset: { id: 1, name: 'sunset', label: 'Golden Sunset', atmosphere: 'sunset' },
  night_stars: { id: 2, name: 'night_stars', label: 'Starry Night', atmosphere: 'night' },
  space_nebula: { id: 3, name: 'space_nebula', label: 'Space Nebula', atmosphere: 'night' },
  overcast: { id: 4, name: 'overcast', label: 'Overcast Storm', atmosphere: 'storm' },
  volcano: { id: 5, name: 'volcano', label: 'Volcanic Ash', atmosphere: 'volcano' },
  desert: { id: 6, name: 'desert', label: 'Desert Dunes', atmosphere: 'sandstorm' },
  aurora: { id: 7, name: 'aurora', label: 'Polar Aurora', atmosphere: 'night' },
};

export function resolveSkyboxId(world: WorldState): number {
  const key = world.skyboxPreset as SkyboxPresetName;
  if (key && Object.prototype.hasOwnProperty.call(SKYBOX_PRESETS, key)) {
    return SKYBOX_PRESETS[key].id;
  }
  return SKYBOX_PRESETS.classic.id;
}

export interface AtmosphereState {
  skyZenith: [number, number, number];
  skyHorizon: [number, number, number];
  fogColor: [number, number, number];
  fogDensity: number; // 0 = clear (far fog), 1 = dense storm/blizzard fog
  sunColor: [number, number, number];
  sunDir: [number, number, number]; // normalized unit vector pointing toward sun/moon
  ambientTint: number; // 0.35 (night) .. 1.0 (day)
  flashBoost: number; // 0..1 lightning flash illumination boost
}

function norm3(x: number, y: number, z: number): [number, number, number] {
  const inv = 1 / Math.hypot(x, y, z);
  return [x * inv, y * inv, z * inv];
}

export const ATMOSPHERE_PRESETS: Record<AtmospherePresetName, Readonly<AtmosphereState>> = {
  day: {
    skyZenith: [0.21, 0.51, 0.89],
    skyHorizon: [0.76, 0.90, 1.00],
    fogColor: [0.74, 0.88, 0.99],
    fogDensity: 0.0,
    sunColor: [1.06, 0.99, 0.90],
    sunDir: norm3(0.45, 0.78, 0.42),
    ambientTint: 1.0,
    flashBoost: 0.0,
  },
  sunset: {
    skyZenith: [0.24, 0.22, 0.48],
    skyHorizon: [0.96, 0.54, 0.30],
    fogColor: [0.92, 0.58, 0.38],
    fogDensity: 0.25,
    sunColor: [1.10, 0.72, 0.45],
    sunDir: norm3(-0.82, 0.34, 0.46),
    ambientTint: 0.82,
    flashBoost: 0.0,
  },
  night: {
    skyZenith: [0.03, 0.05, 0.14],
    skyHorizon: [0.10, 0.14, 0.28],
    fogColor: [0.08, 0.11, 0.22],
    fogDensity: 0.35,
    sunColor: [0.36, 0.46, 0.72],
    sunDir: norm3(-0.32, 0.74, -0.59),
    ambientTint: 0.42,
    flashBoost: 0.0,
  },
  storm: {
    skyZenith: [0.11, 0.15, 0.22],
    skyHorizon: [0.34, 0.40, 0.48],
    fogColor: [0.32, 0.38, 0.46],
    fogDensity: 0.55,
    sunColor: [0.58, 0.64, 0.74],
    sunDir: norm3(0.28, 0.88, -0.38),
    ambientTint: 0.62,
    flashBoost: 0.0,
  },
  blizzard: {
    skyZenith: [0.56, 0.68, 0.80],
    skyHorizon: [0.84, 0.91, 0.96],
    fogColor: [0.84, 0.90, 0.96],
    fogDensity: 0.85,
    sunColor: [0.76, 0.84, 0.94],
    sunDir: norm3(-0.35, 0.62, 0.70),
    ambientTint: 0.88,
    flashBoost: 0.0,
  },
  volcano: {
    skyZenith: [0.22, 0.08, 0.07],
    skyHorizon: [0.82, 0.34, 0.14],
    fogColor: [0.64, 0.28, 0.16],
    fogDensity: 0.62,
    sunColor: [1.08, 0.55, 0.28],
    sunDir: norm3(-0.68, 0.42, -0.60),
    ambientTint: 0.74,
    flashBoost: 0.0,
  },
  sandstorm: {
    skyZenith: [0.58, 0.44, 0.24],
    skyHorizon: [0.84, 0.69, 0.42],
    fogColor: [0.82, 0.68, 0.44],
    fogDensity: 0.82,
    sunColor: [1.02, 0.84, 0.54],
    sunDir: norm3(0.76, 0.48, 0.44),
    ambientTint: 0.86,
    flashBoost: 0.0,
  },
  acid: {
    skyZenith: [0.18, 0.32, 0.16],
    skyHorizon: [0.52, 0.72, 0.34],
    fogColor: [0.46, 0.66, 0.32],
    fogDensity: 0.55,
    sunColor: [0.84, 0.98, 0.62],
    sunDir: norm3(0.18, 0.94, 0.29),
    ambientTint: 0.78,
    flashBoost: 0.0,
  },
};

export const DEFAULT_ATMOSPHERE: Readonly<AtmosphereState> = ATMOSPHERE_PRESETS.day;

export function cloneAtmosphere(src: Readonly<AtmosphereState> = DEFAULT_ATMOSPHERE): AtmosphereState {
  return {
    skyZenith: [src.skyZenith[0], src.skyZenith[1], src.skyZenith[2]],
    skyHorizon: [src.skyHorizon[0], src.skyHorizon[1], src.skyHorizon[2]],
    fogColor: [src.fogColor[0], src.fogColor[1], src.fogColor[2]],
    fogDensity: src.fogDensity,
    sunColor: [src.sunColor[0], src.sunColor[1], src.sunColor[2]],
    sunDir: [src.sunDir[0], src.sunDir[1], src.sunDir[2]],
    ambientTint: src.ambientTint,
    flashBoost: src.flashBoost,
  };
}

export function resolveAtmospherePresetName(world: WorldState): AtmospherePresetName {
  if (world.atmospherePreset && Object.prototype.hasOwnProperty.call(ATMOSPHERE_PRESETS, world.atmospherePreset)) {
    return world.atmospherePreset as AtmospherePresetName;
  }
  if (world.mode === MODE_DISASTER) {
    if (world.roundPhase === 'active' && world.disasterPhase === DISASTER_PHASE_ACTIVE) {
      if (world.isActiveDisaster(DISASTER_BLIZZARD)) return 'blizzard';
      if (world.isActiveDisaster(DISASTER_LIGHTNING)) return 'storm';
      if (world.isActiveDisaster(DISASTER_VOLCANO) || world.isActiveDisaster(DISASTER_INFERNO)) return 'volcano';
      if (world.isActiveDisaster(DISASTER_SANDSTORM)) return 'sandstorm';
      if (world.isActiveDisaster(DISASTER_ACID)) return 'acid';
      if (world.isActiveDisaster(DISASTER_TSUNAMI) || world.isActiveDisaster(DISASTER_TORNADO)) return 'storm';
    }
    if (world.disasterMapId === 4) return 'sunset'; // Sandstone Fortress warm desert sky
  }
  if (world.skyboxPreset && Object.prototype.hasOwnProperty.call(SKYBOX_PRESETS, world.skyboxPreset)) {
    return SKYBOX_PRESETS[world.skyboxPreset as SkyboxPresetName].atmosphere;
  }
  return 'day';
}

/**
 * Zero-allocation in-place interpolation of AtmosphereState.
 */
export function lerpAtmosphereInPlace(
  curr: AtmosphereState,
  target: Readonly<AtmosphereState>,
  t: number,
  flashBoost = 0
): void {
  const a = Math.max(0, Math.min(1, t));
  for (let i = 0; i < 3; i++) {
    curr.skyZenith[i] += (target.skyZenith[i] - curr.skyZenith[i]) * a;
    curr.skyHorizon[i] += (target.skyHorizon[i] - curr.skyHorizon[i]) * a;
    curr.fogColor[i] += (target.fogColor[i] - curr.fogColor[i]) * a;
    curr.sunColor[i] += (target.sunColor[i] - curr.sunColor[i]) * a;
    curr.sunDir[i] += (target.sunDir[i] - curr.sunDir[i]) * a;
  }
  const sl = Math.hypot(curr.sunDir[0], curr.sunDir[1], curr.sunDir[2]);
  if (sl > 1e-6) {
    const inv = 1 / sl;
    curr.sunDir[0] *= inv;
    curr.sunDir[1] *= inv;
    curr.sunDir[2] *= inv;
  } else {
    curr.sunDir[0] = target.sunDir[0];
    curr.sunDir[1] = target.sunDir[1];
    curr.sunDir[2] = target.sunDir[2];
  }
  curr.fogDensity += (target.fogDensity - curr.fogDensity) * a;
  curr.ambientTint += (target.ambientTint - curr.ambientTint) * a;
  curr.flashBoost = Math.max(0, Math.min(1, flashBoost));
}
