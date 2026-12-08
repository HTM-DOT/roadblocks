// Place-scripted character looks (runtime-only body colors, scale, accessories, animation) and
// Studio-authored keyframe animations. Never touches the user's saved avatar or the catalog.

import { BRICK_PALETTE } from './avatar';

/** Animation rig channels: degrees (swing + = forward, raise + = outward), rootY in studs. */
export const ANIM_CHANNELS = [
  'headPitch', 'headYaw',
  'lArmSwing', 'lArmRaise', 'rArmSwing', 'rArmRaise',
  'lLegSwing', 'lLegRaise', 'rLegSwing', 'rLegRaise',
  'rootY',
] as const;
export const ANIM_CH_COUNT = ANIM_CHANNELS.length;
export const ROOT_Y_CH = ANIM_CH_COUNT - 1;

export const CHAR_PARTS = ['head', 'torso', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg'] as const;
export type CharPart = (typeof CHAR_PARTS)[number];

export const MAX_ANIMATIONS = 32;
export const MAX_ANIM_KEYS = 64;
export const MAX_ACCESSORIES = 6;
export const MAX_ACCESSORY_BRICKS = 48;

export interface AnimKey { t: number; p: number[] }
export interface CustomAnimation { id: string; name: string; duration: number; loop: boolean; keys: AnimKey[] }

export interface CharAccessory { tag: string; part: CharPart; x: number; y: number; z: number }
export interface CharLook {
  colors: number[]; // per CHAR_PARTS, palette index or -1 = keep the avatar's
  w: number;
  h: number;
  hideHat: boolean;
  hideShirt: boolean;
  acc: CharAccessory[];
  anim: string;
  animSeq: number;
}

const clamp = (v: unknown, lo: number, hi: number, fb: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fb;
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function defaultLook(): CharLook {
  return { colors: [-1, -1, -1, -1, -1, -1], w: 1, h: 1, hideHat: false, hideShirt: false, acc: [], anim: '', animSeq: 0 };
}

export function sanitizeLook(raw: unknown): CharLook | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const cols = Array.isArray(r.colors) ? r.colors : [];
  const colors = CHAR_PARTS.map((_, i) => {
    const c = cols[i];
    return typeof c === 'number' && Number.isInteger(c) && c >= 0 && c < BRICK_PALETTE.length ? c : -1;
  });
  const acc = (Array.isArray(r.acc) ? r.acc : []).slice(0, MAX_ACCESSORIES).flatMap((a): CharAccessory[] => {
    if (!a || typeof a !== 'object') return [];
    const o = a as Record<string, unknown>;
    const tag = str(o.tag, 32); // WorldState.setBrickTag caps tags at 32
    if (!tag) return [];
    const part = (CHAR_PARTS as readonly string[]).includes(o.part as string) ? (o.part as CharPart) : 'head';
    return [{ tag, part, x: clamp(o.x, -20, 20, 0), y: clamp(o.y, -20, 20, 0), z: clamp(o.z, -20, 20, 0) }];
  });
  return {
    colors,
    w: clamp(r.w, 0.5, 2, 1),
    h: clamp(r.h, 0.5, 2, 1),
    hideHat: Boolean(r.hideHat),
    hideShirt: Boolean(r.hideShirt),
    acc,
    anim: str(r.anim, 32),
    animSeq: Math.floor(clamp(r.animSeq, 0, 1e9, 0)),
  };
}

export function sanitizeAnimations(raw: unknown): CustomAnimation[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomAnimation[] = [];
  for (const a of raw) {
    if (out.length >= MAX_ANIMATIONS) break;
    if (!a || typeof a !== 'object') continue;
    const o = a as Record<string, unknown>;
    const duration = clamp(o.duration, 0.1, 30, 1);
    const keys: AnimKey[] = [];
    for (const k of Array.isArray(o.keys) ? o.keys : []) {
      if (keys.length >= MAX_ANIM_KEYS) break;
      if (!k || typeof k !== 'object' || typeof (k as AnimKey).t !== 'number' || !Number.isFinite((k as AnimKey).t)) continue;
      const src = Array.isArray((k as AnimKey).p) ? (k as AnimKey).p : [];
      const p = ANIM_CHANNELS.map((_, i) => (i === ROOT_Y_CH ? clamp(src[i], -3, 3, 0) : clamp(src[i], -180, 180, 0)));
      keys.push({ t: clamp((k as AnimKey).t, 0, duration, 0), p });
    }
    keys.sort((x, y) => x.t - y.t);
    out.push({
      id: str(o.id, 32) || 'anim-' + Math.random().toString(36).slice(2, 8),
      name: str(o.name, 32) || 'Animation',
      duration,
      loop: Boolean(o.loop),
      keys,
    });
  }
  return out;
}

export function findAnimation(list: readonly CustomAnimation[], name: string): CustomAnimation | null {
  if (!name) return null;
  const key = name.toLowerCase();
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a.id === name || a.name.toLowerCase() === key) return a;
  }
  return null;
}

/** Pose at time t into out (ANIM_CH_COUNT floats). False when the animation has nothing to show. No allocation. */
export function sampleAnimation(anim: CustomAnimation, t: number, out: Float32Array): boolean {
  const keys = anim.keys;
  if (keys.length === 0) return false;
  if (anim.loop) t = ((t % anim.duration) + anim.duration) % anim.duration;
  else if (t > anim.duration) return false;
  let hi = 0;
  while (hi < keys.length && keys[hi].t < t) hi++;
  let a = keys[0];
  let b = keys[0];
  let span = 0;
  let dt = 0;
  if (anim.loop && keys.length > 1 && hi === keys.length) {
    a = keys[keys.length - 1];
    b = keys[0];
    span = (anim.duration - a.t) + b.t;
    dt = t - a.t;
  } else if (anim.loop && keys.length > 1 && hi === 0 && t < keys[0].t) {
    a = keys[keys.length - 1];
    b = keys[0];
    span = (anim.duration - a.t) + b.t;
    dt = (anim.duration - a.t) + t;
  } else {
    b = keys[Math.min(hi, keys.length - 1)];
    a = keys[Math.max(0, hi - 1)];
    span = b.t - a.t;
    dt = t - a.t;
  }
  let f = span > 1e-6 ? dt / span : 1;
  f = f < 0 ? 0 : f > 1 ? 1 : f;
  f = f * f * (3 - 2 * f);
  for (let i = 0; i < ANIM_CH_COUNT; i++) out[i] = a.p[i] + (b.p[i] - a.p[i]) * f;
  return true;
}
