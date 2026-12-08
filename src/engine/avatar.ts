// Roadblocks BrickColor Swatch Palette, Procedural R6 Avatar Catalog, and Official Account Specs.
// Official creators:
//   - Klautthe: owns all built-in Hats, T-Shirts, and Bundles
//   - Jemni: owns all built-in Faces
//   - Roadblocks: owns all 6 built-in Places & Badges

import type { RGB } from './colors';

export interface BrickSwatch {
  id: number;
  name: string;
  rgb: RGB;
  hex: string;
}

/** Custom T-shirts are palette grids: 256 = legacy 16×16, 1024 = 32×32. */
export const SHIRT_MAX_PX = 1024;
export function shirtRes(pixelCount: number): 0 | 16 | 32 {
  return pixelCount === 1024 ? 32 : pixelCount === 256 ? 16 : 0;
}

export const BRICK_PALETTE: readonly BrickSwatch[] = [
  { id: 0,  name: 'Bright Yellow',       rgb: [0.96, 0.80, 0.19], hex: '#f5cd30' },
  { id: 1,  name: 'Bright Blue',         rgb: [0.05, 0.41, 0.67], hex: '#0d69ac' },
  { id: 2,  name: 'Bright Green',        rgb: [0.29, 0.59, 0.29], hex: '#4b974b' },
  { id: 3,  name: 'Bright Red',          rgb: [0.77, 0.16, 0.11], hex: '#c4281c' },
  { id: 4,  name: 'Bright Orange',       rgb: [0.85, 0.52, 0.25], hex: '#da8541' },
  { id: 5,  name: 'Bright Violet',       rgb: [0.42, 0.20, 0.49], hex: '#6b327c' },
  { id: 6,  name: 'Teal',                rgb: [0.07, 0.68, 0.78], hex: '#12adc7' },
  { id: 7,  name: 'Dark Green',          rgb: [0.16, 0.49, 0.23], hex: '#287f3b' },
  { id: 8,  name: 'Institutional White', rgb: [0.97, 0.97, 0.97], hex: '#f8f8f8' },
  { id: 9,  name: 'Light Stone Grey',    rgb: [0.89, 0.89, 0.88], hex: '#e5e4df' },
  { id: 10, name: 'Medium Stone Grey',   rgb: [0.64, 0.64, 0.65], hex: '#a3a2a5' },
  { id: 11, name: 'Dark Stone Grey',     rgb: [0.39, 0.37, 0.38], hex: '#635f62' },
  { id: 12, name: 'Black',               rgb: [0.11, 0.16, 0.21], hex: '#1b2a35' },
  { id: 13, name: 'Really Black',        rgb: [0.07, 0.07, 0.08], hex: '#111114' },
  { id: 14, name: 'Nougat',              rgb: [0.80, 0.56, 0.42], hex: '#cc8e69' },
  { id: 15, name: 'Light Orange',        rgb: [0.92, 0.72, 0.56], hex: '#eab892' },
  { id: 16, name: 'Reddish Brown',       rgb: [0.41, 0.25, 0.16], hex: '#694028' },
  { id: 17, name: 'Sand Yellow',         rgb: [0.85, 0.78, 0.56], hex: '#d9c78f' },
  { id: 18, name: 'Earth Green',         rgb: [0.15, 0.28, 0.18], hex: '#27462d' },
  { id: 19, name: 'Deep Blue',           rgb: [0.13, 0.23, 0.47], hex: '#213b78' },
  { id: 20, name: 'Hot Pink',            rgb: [0.95, 0.28, 0.65], hex: '#f247a6' },
  { id: 21, name: 'Lime Green',          rgb: [0.30, 0.85, 0.25], hex: '#4cd940' },
  { id: 22, name: 'Gold',                rgb: [0.94, 0.74, 0.25], hex: '#efbc3f' },
  { id: 23, name: 'Crimson',             rgb: [0.59, 0.09, 0.09], hex: '#971717' },
];

export type ItemCurrency = 'free' | 'tix' | 'bux';

export interface PricedItemDef {
  currency: ItemCurrency;
  price: number;
}

export const isItemFree = (def: PricedItemDef): boolean =>
  def.currency === 'free' || def.price <= 0;

export const formatItemPrice = (def: PricedItemDef): string => {
  if (isItemFree(def)) return 'Free';
  const num = def.price.toLocaleString('en-US');
  return def.currency === 'bux' ? `${num} R$` : `${num} Tix`;
};

export interface FaceDef extends PricedItemDef {
  id: number;
  name: string;
  /** Hours from initial server boot until this item becomes Limited (off-sale & tradable). */
  limitedScheduleHours?: number;
  /** Fixed serial stock for items born as Limited-U. */
  limitedUStock?: number;
  /** If set, item can only be purchased primarily through the referenced bundle ID. */
  bundleOnly?: string;
  creator: 'Jemni';
  desc: string;
  featured?: boolean;
  /** Live (admin-launched JSON) items only: 2D SDF decal layers. */
  kind?: 'face';
  layers?: LiveDecalLayer[];
}

export const FACE_DEFS: readonly FaceDef[] = [
  { id: 0, name: 'Friendly Smile', currency: 'free', price: 0,  creator: 'Jemni', desc: 'A cheerful everyday smile.' },
  { id: 1, name: 'Chill',          currency: 'free', price: 0,  creator: 'Jemni', desc: 'Laid-back cool expression.' },
  { id: 2, name: 'Determined',     currency: 'free', price: 0,  creator: 'Jemni', desc: 'Focused and ready for Brickbattle.' },
  { id: 3, name: 'Wink',           currency: 'free', price: 0,  creator: 'Jemni', desc: 'Friendly wink.' },
  { id: 4, name: 'Epic Grin',      currency: 'free', price: 0,  creator: 'Jemni', desc: 'Wide :D excitement.', featured: true },
  { id: 5, name: 'Robot',          currency: 'free', price: 0,  creator: 'Jemni', desc: 'Glowing visor display face.' },
  { id: 6, name: 'Surprised :O',   currency: 'tix',  price: 15, creator: 'Jemni', desc: 'Watch out for that rocket!' },
  { id: 7, name: 'Cat Smirk :3',   currency: 'tix',  price: 20, creator: 'Jemni', desc: 'Playful :3 smirk.' },
  { id: 8, name: 'Starry Eyes',    currency: 'bux',  price: 4,  creator: 'Jemni', desc: 'Bright starry expression.', featured: true },
  { id: 9, name: 'Cool Brows',     currency: 'tix',  price: 25, creator: 'Jemni', desc: 'Confident raised brow look.' },
  { id: 10, name: 'Scarred Focus', currency: 'bux',  price: 250, limitedUStock: 100, bundleOnly: 'bundle-samurai', creator: 'Jemni', desc: 'LIMITED-U (Bundle Only). Focused battle gaze marked by a diagonal crimson scar.', featured: true },
  { id: 11, name: 'Poker Face',      currency: 'tix',  price: 30, creator: 'Jemni', desc: 'Unreadable saloon cardshark gaze with steady brows and a calm half-smirk.' },
  { id: 12, name: 'Gold Tooth Grin', currency: 'bux',  price: 5,  creator: 'Jemni', desc: "Lucky prospector's wide grin flashing a gleaming solid-gold tooth.", featured: true },
  { id: 13, name: 'Cyber HUD Eyes',  currency: 'bux',  price: 5,  creator: 'Jemni', desc: 'Confident spacefarer expression with glowing cyan targeting reticles over the eyes.', featured: true },
  { id: 14, name: 'Alien Starlight', currency: 'tix',  price: 30, creator: 'Jemni', desc: 'Curious starfarer gaze with glossy dark almond eyes and mint-green starlight glints.' },
  { id: 15, name: 'Arcane Runic Eyes', currency: 'bux', price: 5,  creator: 'Jemni', desc: 'Serene archmage expression with glowing amethyst-and-gold mystic irises.', featured: true },
  { id: 16, name: 'Goblin Mischief',   currency: 'tix', price: 30, creator: 'Jemni', desc: 'Playful trickster grin flashing sharp little white fangs beneath arched brows.' },
];

export interface HatDef extends PricedItemDef {
  id: number;
  name: string;
  badgeReq?: string;
  /** Hours from initial server boot until this item becomes Limited (off-sale & tradable). */
  limitedScheduleHours?: number;
  /** Fixed serial stock for items born as Limited-U. */
  limitedUStock?: number;
  /** If set, item can only be purchased primarily through the referenced bundle ID. */
  bundleOnly?: string;
  creator: 'Klautthe';
  desc: string;
  previewHex: string;
  featured?: boolean;
  portraitMode?: 'bust' | 'full';
  /** Live (admin-launched JSON) items only: primitive parts drawn by pushHat. */
  kind?: 'hat';
  parts?: LiveHatPart[];
}

export const HAT_DEFS: readonly HatDef[] = [
  { id: 0,  name: 'No Hat',             currency: 'free', price: 0,    creator: 'Klautthe', desc: 'Bare head with no headwear.',                  previewHex: '#cccccc' },
  { id: 1,  name: 'Red Cap',            currency: 'free', price: 0,    creator: 'Klautthe', desc: 'Tall rounded red crown with a stitched button, thick curved bill, crest and back adjuster.',                     previewHex: '#c4281c' },
  { id: 2,  name: "Builder's Hard Hat", currency: 'free', price: 0,    creator: 'Klautthe', desc: 'Safety-orange shell with center ridge, reflective stripe and a glowing headlamp.',               previewHex: '#f5cd30', featured: true },
  { id: 3,  name: 'Top Hat',            currency: 'tix',  price: 25,   creator: 'Klautthe', desc: 'Tall silk crown, wide brim, crimson band and a polished gold ring buckle.',    previewHex: '#1b2a35' },
  { id: 4,  name: 'Shades',             currency: 'tix',  price: 30,   creator: 'Klautthe', desc: 'Gunmetal aviators with big gradient teardrop lenses and ear hooks.',                previewHex: '#111114' },
  { id: 5,  name: 'Viking Helm',        currency: 'tix',  price: 45,   creator: 'Klautthe', desc: 'Stepped steel dome, bronze crest, nose guard and curved ivory horns.',    previewHex: '#8d9299', featured: true },
  { id: 6,  name: 'Golden Crown',       currency: 'tix',  price: 60,   badgeReq: 'sfoth_champion', creator: 'Klautthe', desc: 'Velvet-lined champion crown with ruby, sapphire and emerald inlays, pearl points and orb.', previewHex: '#f5c52b', featured: true },
  { id: 7,  name: 'Domino Crown',       currency: 'bux',  price: 15,   limitedScheduleHours: 24, creator: 'Klautthe', desc: 'Obsidian crown of four domino tiles with glowing pips and a radiant core.', previewHex: '#12151c', featured: true },
  { id: 8,  name: 'Wizard Hat',         currency: 'tix',  price: 55,   creator: 'Klautthe', desc: 'Towering midnight spire that bends into a star-lit tip, with a violet and gold band.',  previewHex: '#1d3c85', featured: true },
  { id: 9,  name: 'Valkyrie Helm',      currency: 'bux',  price: 12,   limitedScheduleHours: 24, creator: 'Klautthe', desc: 'Steel helm with gold crest, cyan brow gem and large fanned feather wings.',           previewHex: '#d4af37', featured: true },
  { id: 10, name: 'Pirate Tricorne',    currency: 'tix',  price: 40,   creator: 'Klautthe', desc: 'Classic three-cornered leather tricorne with gold piping, skull & crossbones and red plume.', previewHex: '#4f311d' },
  { id: 11, name: 'Propeller Beanie',   currency: 'tix',  price: 35,   creator: 'Klautthe', desc: 'Four-color quartered beanie with gold hub and a spinning tipped propeller.',  previewHex: '#e13a2d' },
  { id: 12, name: 'Charcoal Fedora',    currency: 'tix',  price: 50,   creator: 'Klautthe', desc: 'Grey snap-brim fedora with a pinched crown, black band and teal feather.',    previewHex: '#2e3440' },
  { id: 13, name: 'Studio Headphones',  currency: 'tix',  price: 45,   creator: 'Klautthe', desc: 'Padded arched headband, silver sliders and red cups with a glowing logo.',                previewHex: '#cc2419' },
  { id: 14, name: 'Neon Visor',         currency: 'bux',  price: 8,    creator: 'Klautthe', desc: 'Wraparound cyan visor with magenta emitters and a sweeping scanline.',   previewHex: '#10d8f5', featured: true },
  { id: 15, name: 'Ice Crown',          currency: 'bux',  price: 1000, limitedUStock: 25, creator: 'Klautthe', desc: 'LIMITED-U. A jagged crown of living glacier ice that constantly sheds glittering frost particles.', previewHex: '#9fd8ff', featured: true },
  { id: 16, name: 'Crimson Kabuto',     currency: 'bux',  price: 250,  limitedUStock: 100, bundleOnly: 'bundle-samurai', creator: 'Klautthe', desc: 'LIMITED-U (Bundle Only). Black and crimson lacquered samurai kabuto with golden kuwagata horns and layered shikoro neck guard.', previewHex: '#971717', featured: true },
  { id: 17, name: "Gambler's Stovepipe",      currency: 'bux',  price: 8,    creator: 'Klautthe', desc: 'Tall burgundy-and-ebony saloon stovepipe with gold band, tucked ace card, and brass pin.', previewHex: '#4a1420', featured: true },
  { id: 18, name: "Prospector's Lantern Hat", currency: 'bux',  price: 6,    creator: 'Klautthe', desc: "Weathered leather miner's hat with pinched crown, leather strap, and glowing brass front lantern.", previewHex: '#694028', featured: true },
  { id: 19, name: "Rancher's Cream Hat",      currency: 'tix',  price: 45,   creator: 'Klautthe', desc: 'Classic wide-brim cream felt cowboy hat with curved edges, dark leather band, and gold buckle.', previewHex: '#e6d6b5' },
  { id: 20, name: 'Orbital Astro Helmet',     currency: 'bux',  price: 8,    creator: 'Klautthe', desc: 'Ceramic-white EVA space helmet with panoramic sapphire HUD visor, titanium neck ring, and side comms antenna.', previewHex: '#e8edf5', featured: true },
  { id: 21, name: 'Holo-Scouter Headset',     currency: 'bux',  price: 6,    creator: 'Klautthe', desc: 'Graphite tactical comms band with boom mic, ear cup, and glowing cyan holographic eye lens.', previewHex: '#10d8f5', featured: true },
  { id: 22, name: 'Plasma Halo',              currency: 'tix',  price: 55,   creator: 'Klautthe', desc: 'Floating cyan-and-violet plasma ring with two orbiting magnetic emitters.', previewHex: '#22d3ee', featured: true },
  { id: 23, name: 'Paladin Plume Helm',       currency: 'bux',  price: 8,    creator: 'Klautthe', desc: "Polished steel knight's greathelm with dark T-visor, gold brow trim, and flowing crimson crest plume.", previewHex: '#9aa4b2', featured: true },
  { id: 24, name: 'Elven Leaf Circlet',       currency: 'bux',  price: 6,    creator: 'Klautthe', desc: 'Sculpted golden elven crown adorned with swept emerald leaves and a radiant sapphire forehead gem.', previewHex: '#d4af37', featured: true },
  { id: 25, name: "Jester's Twin Bells",      currency: 'tix',  price: 50,   creator: 'Klautthe', desc: 'Classic split violet-and-crimson court jester cap with curved twin tails and bobbing golden bells.', previewHex: '#6b327c', featured: true },
  { id: 26, name: 'Platinum Roadblocks Chain', currency: 'bux', price: 12,   creator: 'Klautthe', desc: 'Heavy polished platinum curb chain with a bold red-and-platinum Roadblocks "R" medallion on the chest.', previewHex: '#dbe4f0', featured: true, portraitMode: 'full' },
  { id: 27, name: 'Impaled Chest Sword',       currency: 'bux', price: 8,    creator: 'Klautthe', desc: 'Classic steel broadsword pierced clean through the torso, hilt protruding in front and blade tip out the back.', previewHex: '#9aa4b2', featured: true, portraitMode: 'full' },
  { id: 28, name: 'G. Glasses',                currency: 'tix', price: 45,   creator: 'Klautthe', desc: 'Sleek matte-black designer shades with dark angular lenses, silver nose bridge, and wraparound temple arms.', previewHex: '#111114', featured: true },
  { id: 29, name: 'Realistic Sculpted Ears',   currency: 'tix', price: 40,   creator: 'Klautthe', desc: "Anatomically sculpted 3D ears with helix rim, shaded concha, and earlobe that match your avatar's head color.", previewHex: '#eab892' },
];

// --- Live JSON hats (launched from the local admin portal, no deploy) ---
// Avatar hats travel as one byte (packAvatarBytes), so live ids live in 200..255, clear of built-in ids.
export const LIVE_HAT_MIN_ID = 200;
export const LIVE_HAT_MAX_ID = 255;
export const LIVE_HAT_MAX_PARTS = 48;
// Index = PROP_* kind in instanceBuilder.ts (cyl 0, cone 1, frustum 2, torus 3, corner wedge 4, sphere 5).
const LIVE_SHAPES = ['cyl', 'cone', 'frustum', 'torus', 'wedge', 'sphere'] as const;
type Vec3 = [number, number, number];

export interface LiveHatPart {
  s: (typeof LIVE_SHAPES)[number];
  /** Position relative to the head top, in head units. */
  p: Vec3;
  /** Size (w, h, d). */
  d: Vec3;
  c: string;
  m?: 'smooth' | 'neon';
  /** Rotation in radians (x, y, z). */
  r?: Vec3;
}

export interface LiveHatCompiledPart {
  k: number; x: number; y: number; z: number; w: number; h: number; d: number;
  c: RGB; mat: number; rx: number; ry: number; rz: number;
}

/** Compiled parts by hat id, read by pushHat every frame (no per-frame parsing). */
export const LIVE_HAT_PARTS = new Map<number, LiveHatCompiledPart[]>();
const LIVE_HAT_TOP = new Map<number, number>();
export const liveHatTop = (id: number): number => LIVE_HAT_TOP.get(id) ?? 0;

const HEX_RE = /^#[0-9a-f]{6}$/i;
const hexRgb = (hex: string): RGB => [
  parseInt(hex.slice(1, 3), 16) / 255,
  parseInt(hex.slice(3, 5), 16) / 255,
  parseInt(hex.slice(5, 7), 16) / 255,
];
const vec3 = (v: unknown, lo: number, hi: number): Vec3 | null =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi)
    ? [v[0], v[1], v[2]]
    : null;

/** Validates an admin-supplied JSON hat. Returns the clean def or an error message. */
export function sanitizeLiveHat(raw: unknown): HatDef | string {
  if (!raw || typeof raw !== 'object') return 'Item must be a JSON object.';
  const o = raw as Record<string, unknown>;
  const id = o.id;
  if (typeof id !== 'number' || !Number.isInteger(id) || id < LIVE_HAT_MIN_ID || id > LIVE_HAT_MAX_ID) {
    return `id must be an integer from ${LIVE_HAT_MIN_ID} to ${LIVE_HAT_MAX_ID}.`;
  }
  const name = typeof o.name === 'string' ? o.name.trim() : '';
  if (!name || name.length > 40) return 'name is required (max 40 chars).';
  const desc = typeof o.desc === 'string' ? o.desc.trim().slice(0, 200) : '';
  const currency = o.currency ?? 'tix';
  if (currency !== 'free' && currency !== 'tix' && currency !== 'bux') return 'currency must be free, tix or bux.';
  const price = currency === 'free' ? 0 : o.price;
  if (typeof price !== 'number' || !Number.isInteger(price) || price < 0 || price > 1_000_000) return 'price must be an integer 0..1000000.';
  if (!Array.isArray(o.parts) || o.parts.length < 1 || o.parts.length > LIVE_HAT_MAX_PARTS) {
    return `parts must be an array of 1..${LIVE_HAT_MAX_PARTS} shapes.`;
  }
  const parts: LiveHatPart[] = [];
  for (let i = 0; i < o.parts.length; i++) {
    const q = o.parts[i] as Record<string, unknown> | null;
    if (!q || typeof q !== 'object') return `parts[${i}] must be an object.`;
    if (!LIVE_SHAPES.includes(q.s as LiveHatPart['s'])) return `parts[${i}].s must be one of ${LIVE_SHAPES.join(', ')}.`;
    const p = vec3(q.p, -4, 4);
    if (!p) return `parts[${i}].p must be [x,y,z] within -4..4.`;
    const d = vec3(q.d, 0.001, 5);
    if (!d) return `parts[${i}].d must be [w,h,d] within 0.001..5.`;
    if (typeof q.c !== 'string' || !HEX_RE.test(q.c)) return `parts[${i}].c must be a #rrggbb color.`;
    if (q.m !== undefined && q.m !== 'smooth' && q.m !== 'neon') return `parts[${i}].m must be smooth or neon.`;
    const r = q.r === undefined ? undefined : vec3(q.r, -7, 7);
    if (r === null) return `parts[${i}].r must be [rx,ry,rz] radians within -7..7.`;
    const part: LiveHatPart = { s: q.s as LiveHatPart['s'], p, d, c: q.c.toLowerCase() };
    if (q.m) part.m = q.m;
    if (r) part.r = r;
    parts.push(part);
  }
  const previewHex = typeof o.previewHex === 'string' && HEX_RE.test(o.previewHex) ? o.previewHex : parts[0].c;
  const def: HatDef = { id, name, desc, currency, price, creator: 'Klautthe', previewHex, parts };
  if (o.kind === 'hat') def.kind = 'hat';
  if (o.featured === true) def.featured = true;
  if (o.portraitMode !== undefined) {
    if (o.portraitMode !== 'bust' && o.portraitMode !== 'full') return 'portraitMode must be bust or full.';
    def.portraitMode = o.portraitMode;
  }
  if (o.limitedUStock !== undefined) {
    const s = o.limitedUStock;
    if (typeof s !== 'number' || !Number.isInteger(s) || s < 1 || s > 100_000) return 'limitedUStock must be an integer 1..100000.';
    def.limitedUStock = s;
  }
  return def;
}

export type LiveItemKind = 'hat' | 'face' | 'tshirt';
export type LiveItemDef =
  | (HatDef & { kind?: 'hat' })
  | (FaceDef & { kind: 'face' })
  | (TShirtDef & { kind: 'tshirt' });

export const LIVE_FACE_LAYERS = new Map<number, LiveDecalLayer[]>();
export const LIVE_TSHIRT_LAYERS = new Map<number, LiveDecalLayer[]>();

const liveChangeListeners: Array<() => void> = [];
export function onLiveItemsChanged(fn: () => void): void {
  if (!liveChangeListeners.includes(fn)) liveChangeListeners.push(fn);
}
function notifyLiveItemsChanged(): void {
  for (const fn of liveChangeListeners) {
    try { fn(); } catch { /* ignore */ }
  }
}

export function sanitizeLiveFace(raw: unknown): (FaceDef & { kind: 'face' }) | string {
  if (!raw || typeof raw !== 'object') return 'Item must be a JSON object.';
  const o = raw as Record<string, unknown>;
  const id = o.id;
  if (typeof id !== 'number' || !Number.isInteger(id) || id < LIVE_HAT_MIN_ID || id > LIVE_HAT_MAX_ID) {
    return `id must be an integer from ${LIVE_HAT_MIN_ID} to ${LIVE_HAT_MAX_ID}.`;
  }
  const name = typeof o.name === 'string' ? o.name.trim() : '';
  if (!name || name.length > 40) return 'name is required (max 40 chars).';
  const desc = typeof o.desc === 'string' ? o.desc.trim().slice(0, 200) : '';
  const currency = o.currency ?? 'tix';
  if (currency !== 'free' && currency !== 'tix' && currency !== 'bux') return 'currency must be free, tix or bux.';
  const price = currency === 'free' ? 0 : o.price;
  if (typeof price !== 'number' || !Number.isInteger(price) || price < 0 || price > 1_000_000) return 'price must be an integer 0..1000000.';
  const layers = sanitizeLiveDecalLayers(o.layers);
  if (typeof layers === 'string') return layers;
  const def: FaceDef & { kind: 'face' } = { kind: 'face', id, name, desc, currency, price, creator: 'Jemni', layers };
  if (o.featured === true) def.featured = true;
  if (o.limitedUStock !== undefined) {
    const s = o.limitedUStock;
    if (typeof s !== 'number' || !Number.isInteger(s) || s < 1 || s > 100_000) return 'limitedUStock must be an integer 1..100000.';
    def.limitedUStock = s;
  }
  return def;
}

export function sanitizeLiveTShirt(raw: unknown): (TShirtDef & { kind: 'tshirt' }) | string {
  if (!raw || typeof raw !== 'object') return 'Item must be a JSON object.';
  const o = raw as Record<string, unknown>;
  const id = o.id;
  if (typeof id !== 'number' || !Number.isInteger(id) || id < LIVE_HAT_MIN_ID || id > LIVE_HAT_MAX_ID) {
    return `id must be an integer from ${LIVE_HAT_MIN_ID} to ${LIVE_HAT_MAX_ID}.`;
  }
  const name = typeof o.name === 'string' ? o.name.trim() : '';
  if (!name || name.length > 40) return 'name is required (max 40 chars).';
  const desc = typeof o.desc === 'string' ? o.desc.trim().slice(0, 200) : '';
  const currency = o.currency ?? 'tix';
  if (currency !== 'free' && currency !== 'tix' && currency !== 'bux') return 'currency must be free, tix or bux.';
  const price = currency === 'free' ? 0 : o.price;
  if (typeof price !== 'number' || !Number.isInteger(price) || price < 0 || price > 1_000_000) return 'price must be an integer 0..1000000.';
  const layers = sanitizeLiveDecalLayers(o.layers);
  if (typeof layers === 'string') return layers;
  const previewHex = typeof o.previewHex === 'string' && HEX_RE.test(o.previewHex) ? o.previewHex : layers[0].c;
  const def: TShirtDef & { kind: 'tshirt' } = { kind: 'tshirt', id, name, desc, currency, price, creator: 'Klautthe', previewHex, layers };
  if (o.featured === true) def.featured = true;
  if (o.limitedUStock !== undefined) {
    const s = o.limitedUStock;
    if (typeof s !== 'number' || !Number.isInteger(s) || s < 1 || s > 100_000) return 'limitedUStock must be an integer 1..100000.';
    def.limitedUStock = s;
  }
  return def;
}

export function sanitizeLiveItem(raw: unknown): LiveItemDef | string {
  if (!raw || typeof raw !== 'object') return 'Item must be a JSON object.';
  const kind = (raw as Record<string, unknown>).kind;
  if (kind === undefined || kind === 'hat') return sanitizeLiveHat(raw);
  if (kind === 'face') return sanitizeLiveFace(raw);
  if (kind === 'tshirt') return sanitizeLiveTShirt(raw);
  return 'kind must be hat, face or tshirt.';
}

/** Replaces every live hat in HAT_DEFS (and the render tables) with `defs`. */
export function registerLiveHats(defs: readonly HatDef[], notify = true): void {
  // HAT_DEFS is readonly for callers; live items are the one sanctioned runtime mutation.
  const all = HAT_DEFS as HatDef[];
  for (let i = all.length - 1; i >= 0; i--) if (all[i].id >= LIVE_HAT_MIN_ID) all.splice(i, 1);
  LIVE_HAT_PARTS.clear();
  LIVE_HAT_TOP.clear();
  const deduped = new Map<number, HatDef>();
  for (const def of defs) {
    if (!def.parts || def.id < LIVE_HAT_MIN_ID || def.id > LIVE_HAT_MAX_ID) continue;
    deduped.set(def.id, def);
  }
  for (const def of deduped.values()) {
    all.push(def);
    let top = 0;
    const compiled: LiveHatCompiledPart[] = [];
    for (let pi = 0; pi < def.parts!.length; pi++) {
      const q = def.parts![pi];
      const k = LIVE_SHAPES.indexOf(q.s);
      if (k < 0) continue;
      const rx = q.r?.[0] ?? 0;
      const ry = q.r?.[1] ?? 0;
      const rz = q.r?.[2] ?? 0;
      const cx = Math.cos(rx), sx = Math.sin(rx);
      const cz = Math.cos(rz), sz = Math.sin(rz);
      const hyScale = q.s === 'torus' ? 0.08 : 0.5;
      const halfY = Math.abs(cx * sz) * 0.5 * q.d[0] + Math.abs(cx * cz) * hyScale * q.d[1] + Math.abs(sx) * 0.5 * q.d[2];
      top = Math.max(top, q.p[1] + halfY);
      compiled.push({
        k,
        x: q.p[0], y: q.p[1], z: q.p[2], w: q.d[0], h: q.d[1], d: q.d[2],
        c: hexRgb(q.c),
        mat: q.m === 'neon' ? 2 : 1, // MAT_NEON / MAT_SMOOTH (physics.ts)
        rx, ry, rz,
      });
    }
    LIVE_HAT_PARTS.set(def.id, compiled);
    LIVE_HAT_TOP.set(def.id, top);
  }
  if (notify) notifyLiveItemsChanged();
}

/** Replaces every live face, T-shirt, and hat across catalog tables and rebuilds the 2D decal atlas. */
export function registerLiveItems(defs: readonly LiveItemDef[]): void {
  const hats: HatDef[] = [];
  const faces = FACE_DEFS as FaceDef[];
  const tshirts = TSHIRT_DEFS as TShirtDef[];
  for (let i = faces.length - 1; i >= 0; i--) if (faces[i].id >= LIVE_HAT_MIN_ID) faces.splice(i, 1);
  for (let i = tshirts.length - 1; i >= 0; i--) if (tshirts[i].id >= LIVE_HAT_MIN_ID) tshirts.splice(i, 1);
  LIVE_FACE_LAYERS.clear();
  LIVE_TSHIRT_LAYERS.clear();

  const dedupedFaces = new Map<number, FaceDef>();
  const dedupedTShirts = new Map<number, TShirtDef>();
  for (const def of defs) {
    if (!def || def.id < LIVE_HAT_MIN_ID || def.id > LIVE_HAT_MAX_ID) continue;
    if (def.kind === 'face') {
      if (!def.layers || def.layers.length === 0) continue;
      dedupedFaces.set(def.id, def);
      LIVE_FACE_LAYERS.set(def.id, def.layers);
    } else if (def.kind === 'tshirt') {
      if (!def.layers || def.layers.length === 0) continue;
      dedupedTShirts.set(def.id, def);
      LIVE_TSHIRT_LAYERS.set(def.id, def.layers);
    } else {
      hats.push(def);
    }
  }
  for (const f of dedupedFaces.values()) faces.push(f);
  for (const t of dedupedTShirts.values()) tshirts.push(t);
  registerLiveHats(hats, false);
  rebuildLiveDecalAtlas(LIVE_FACE_LAYERS, LIVE_TSHIRT_LAYERS);
  notifyLiveItemsChanged();
}

/** Shop label for a hat: Free, Tix, or R$. */
export const hatPriceLabel = (h: HatDef): string => formatItemPrice(h);

export interface TShirtDef extends PricedItemDef {
  id: number;
  name: string;
  /** Hours from initial server boot until this item becomes Limited (off-sale & tradable). */
  limitedScheduleHours?: number;
  /** Fixed serial stock for items born as Limited-U. */
  limitedUStock?: number;
  /** If set, item can only be purchased primarily through the referenced bundle ID. */
  bundleOnly?: string;
  creator: 'Klautthe';
  desc: string;
  previewHex: string;
  featured?: boolean;
  /** Live (admin-launched JSON) items only: 2D SDF decal layers. */
  kind?: 'tshirt';
  layers?: LiveDecalLayer[];
}

export const TSHIRT_DEFS: readonly TShirtDef[] = [
  { id: 0,  name: 'None',            currency: 'free', price: 0,  creator: 'Klautthe', desc: 'Plain torso BrickColor.',        previewHex: '#9aa4b2' },
  { id: 1,  name: 'Roadblocks "R"',  currency: 'free', price: 0,  creator: 'Klautthe', desc: 'Official red Roadblocks crest.', previewHex: '#c4281c', featured: true },
  { id: 2,  name: 'Roady Cola',      currency: 'free', price: 0,  creator: 'Klautthe', desc: 'Fizzy red-and-gold soda badge.', previewHex: '#a82218' },
  { id: 3,  name: 'Sword Crest',     currency: 'free', price: 0,  creator: 'Klautthe', desc: 'Crossed blades shield emblem.',  previewHex: '#2563eb' },
  { id: 4,  name: 'Checkerboard',    currency: 'free', price: 0,  creator: 'Klautthe', desc: 'Crisp black and white checks.',  previewHex: '#222222' },
  { id: 5,  name: 'Tuxedo',          currency: 'free', price: 0,  creator: 'Klautthe', desc: 'Formal jacket and red bowtie.',  previewHex: '#15181e', featured: true },
  { id: 6,  name: 'Gold Star',       currency: 'tix',  price: 15, creator: 'Klautthe', desc: 'Bright golden 5-point star.',    previewHex: '#eab308' },
  { id: 7,  name: 'Brick Wall',      currency: 'tix',  price: 15, creator: 'Klautthe', desc: 'Red masonry brick pattern.',     previewHex: '#b91c1c' },
  { id: 8,  name: 'Lightning Bolt',  currency: 'tix',  price: 20, creator: 'Klautthe', desc: 'High-voltage yellow bolt.',      previewHex: '#f59e0b', featured: true },
  { id: 9,  name: 'Skull Cross',     currency: 'tix',  price: 25, creator: 'Klautthe', desc: 'Pirate skull emblem.',           previewHex: '#1f2937' },
  { id: 10, name: 'Rainbow Stripes', currency: 'tix',  price: 30, creator: 'Klautthe', desc: 'Vibrant 5-band color stripes.',  previewHex: '#ec4899' },
  { id: 11, name: 'Crimson O-Yoroi', currency: 'bux',  price: 250, bundleOnly: 'bundle-samurai', creator: 'Klautthe', desc: 'Bundle Exclusive. Crimson lamellar samurai armor plates with gold lacing and chest crest.', previewHex: '#971717', featured: true },
  { id: 12, name: 'Saloon Dealer Vest',    currency: 'bux',  price: 4,  creator: 'Klautthe', desc: 'Sharp burgundy saloon waistcoat with gold buttons, bow tie, and pocket watch chain.', previewHex: '#6e1828', featured: true },
  { id: 13, name: 'Golden Horseshoe',      currency: 'tix',  price: 20, creator: 'Klautthe', desc: 'Lucky polished gold horseshoe riveted onto stitched saddle leather.', previewHex: '#d4a024' },
  { id: 14, name: 'Gold Rush Nugget',      currency: 'tix',  price: 25, creator: 'Klautthe', desc: "Gleaming faceted gold nugget resting in a prospector's steel pan.", previewHex: '#eab308' },
  { id: 15, name: 'Saloon Swinging Doors', currency: 'tix',  price: 30, creator: 'Klautthe', desc: 'Classic wooden saloon batwing doors with wrought-iron hinges and nameplate.', previewHex: '#8b5a2b' },
  { id: 16, name: 'TNT Dynamite Bundle',   currency: 'tix',  price: 35, creator: 'Klautthe', desc: 'Three red blasting sticks bound in black tape with a sparking lit fuse.', previewHex: '#c4281c', featured: true },
  { id: 17, name: 'EVA Spacesuit Chest',   currency: 'bux',  price: 4,  creator: 'Klautthe', desc: 'Full-front white orbital spacesuit chest control unit with telemetry switches and mission patch.', previewHex: '#e2e8f0', featured: true },
  { id: 18, name: 'Arc Reactor Core',      currency: 'tix',  price: 35, creator: 'Klautthe', desc: 'Glowing cyan fusion core mounted inside concentric titanium containment plates.', previewHex: '#06b6d4', featured: true },
  { id: 19, name: 'Quantum Circuit',       currency: 'tix',  price: 25, creator: 'Klautthe', desc: 'Illuminated cyan and magenta circuit traces etched across a dark slate chassis.', previewHex: '#3b82f6' },
  { id: 20, name: 'Galactic Star Map',     currency: 'tix',  price: 20, creator: 'Klautthe', desc: 'Deep-space ringed planet surrounded by golden constellation lines and starlight.', previewHex: '#1e3a8a' },
  { id: 21, name: 'Bio-Core Hazard',       currency: 'tix',  price: 30, creator: 'Klautthe', desc: 'Industrial yellow-and-black hazard frame housing a glowing neon-green energy core.', previewHex: '#84cc16' },
  { id: 22, name: 'Royal Paladin Tabard',   currency: 'bux',  price: 4,  creator: 'Klautthe', desc: "Full-front royal blue knight's surcoat with a golden cross emblem and leather sword belt.", previewHex: '#1d4ed8', featured: true },
  { id: 23, name: 'Dragon Scale Mail',      currency: 'tix',  price: 35, creator: 'Klautthe', desc: 'Layered emerald dragon-scale breastplate clasped with a gold-rimmed ruby brooch.', previewHex: '#15803d', featured: true },
  { id: 24, name: 'Arcane Spellbook',       currency: 'tix',  price: 25, creator: 'Klautthe', desc: 'Open violet grimoire inscribed with luminous golden arcane runes.', previewHex: '#6b21a8' },
  { id: 25, name: 'Health Potion Flask',    currency: 'tix',  price: 20, creator: 'Klautthe', desc: 'Corked glass alchemist flask brimming with sparkling ruby healing elixir.', previewHex: '#dc2626' },
  { id: 26, name: 'Enchanted Shield Crest', currency: 'tix',  price: 30, creator: 'Klautthe', desc: 'Heraldic steel kite shield crossed by a glowing golden broadsword.', previewHex: '#2563eb' },
];

export interface BundleDef extends PricedItemDef {
  id: string;
  name: string;
  /** Fixed serial stock for bundles born as Limited-U. */
  limitedUStock?: number;
  creator: 'Klautthe';
  desc: string;
  hatId: number;
  faceId: number;
  tshirtId: number;
  colors: Pick<AvatarConfig, 'head' | 'torso' | 'leftArm' | 'rightArm' | 'leftLeg' | 'rightLeg'>;
}

export const BUNDLE_DEFS: readonly BundleDef[] = [
  {
    id: 'bundle-knight',
    name: 'Knight of the Heights',
    currency: 'tix',
    price: 65,
    creator: 'Klautthe',
    desc: 'Includes Viking Helm, Sword Crest T-Shirt, Determined face, and steel armor colors.',
    hatId: 5, faceId: 2, tshirtId: 3,
    colors: { head: 9, torso: 10, leftArm: 11, rightArm: 11, leftLeg: 11, rightLeg: 11 },
  },
  {
    id: 'bundle-wizard',
    name: 'Master Wizard Pack',
    currency: 'tix',
    price: 75,
    creator: 'Klautthe',
    desc: 'Includes Wizard Hat, Starry Eyes face, Gold Star T-Shirt, and mystic violet robes.',
    hatId: 8, faceId: 8, tshirtId: 6,
    colors: { head: 0, torso: 5, leftArm: 19, rightArm: 19, leftLeg: 12, rightLeg: 12 },
  },
  {
    id: 'bundle-domino',
    name: 'Domino Champion Bundle',
    currency: 'bux',
    price: 18,
    creator: 'Klautthe',
    desc: 'Includes Domino Crown, Tuxedo T-Shirt, Epic Grin, and obsidian tones.',
    hatId: 7, faceId: 4, tshirtId: 5,
    colors: { head: 0, torso: 13, leftArm: 13, rightArm: 13, leftLeg: 12, rightLeg: 12 },
  },
  {
    id: 'bundle-cyber',
    name: 'Cyber Runner Bundle',
    currency: 'bux',
    price: 10,
    creator: 'Klautthe',
    desc: 'Includes Neon Visor, Robot face, Lightning Bolt T-Shirt, and teal cyber chassis.',
    hatId: 14, faceId: 5, tshirtId: 8,
    colors: { head: 10, torso: 6, leftArm: 11, rightArm: 11, leftLeg: 12, rightLeg: 12 },
  },
  {
    id: 'bundle-samurai',
    name: 'Crimson Shogun Bundle',
    currency: 'bux',
    price: 250,
    limitedUStock: 100,
    creator: 'Klautthe',
    desc: 'LIMITED-U (100 copies). Includes Crimson Kabuto, Scarred Focus face (both tradable & resellable with matching serials), and exclusive Crimson O-Yoroi armor.',
    hatId: 16, faceId: 10, tshirtId: 11,
    colors: { head: 0, torso: 23, leftArm: 13, rightArm: 13, leftLeg: 12, rightLeg: 12 },
  },
];

export interface OfficialItemRef extends PricedItemDef {
  kind: 'hat' | 'face' | 'tshirt';
  id: number;
  itemKey: string;
  name: string;
  badgeReq?: string;
  limitedScheduleHours?: number;
  limitedUStock?: number;
  bundleOnly?: string;
  portraitMode?: 'bust' | 'full';
}

export function getOfficialItemDef(itemKey: string): OfficialItemRef | null {
  const [kind, rawId] = itemKey.split(':');
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) return null;
  if (kind === 'hat') {
    const h = HAT_DEFS.find((x) => x.id === id);
    if (!h) return null;
    return { kind: 'hat', id: h.id, itemKey, name: h.name, currency: h.currency, price: h.price, badgeReq: h.badgeReq, limitedScheduleHours: h.limitedScheduleHours, limitedUStock: h.limitedUStock, bundleOnly: h.bundleOnly, portraitMode: h.portraitMode };
  }
  if (kind === 'face') {
    const f = FACE_DEFS.find((x) => x.id === id);
    if (!f) return null;
    return { kind: 'face', id: f.id, itemKey, name: f.name, currency: f.currency, price: f.price, limitedScheduleHours: f.limitedScheduleHours, limitedUStock: f.limitedUStock, bundleOnly: f.bundleOnly };
  }
  if (kind === 'tshirt') {
    const t = TSHIRT_DEFS.find((x) => x.id === id);
    if (!t) return null;
    return { kind: 'tshirt', id: t.id, itemKey, name: t.name, currency: t.currency, price: t.price, limitedScheduleHours: t.limitedScheduleHours, limitedUStock: t.limitedUStock, bundleOnly: t.bundleOnly };
  }
  return null;
}

export interface AvatarConfig {
  head: number;
  torso: number;
  leftArm: number;
  rightArm: number;
  leftLeg: number;
  rightLeg: number;
  face: number;
  hat: number;
  tshirt: number;
}

import {
  rebuildLiveDecalAtlas,
  sanitizeLiveDecalLayers,
  type LiveDecalLayer,
} from './liveDecals';

export const AVATAR_BYTES = 9;

export interface OfficialAccountSpec {
  id: string;
  username: 'Roadblocks' | 'Klautthe' | 'Jemni';
  bio: string;
  statusBlurb: string;
  avatar: AvatarConfig;
}

export const OFFICIAL_ACCOUNTS: readonly OfficialAccountSpec[] = [
  {
    id: 'usr-official-roadblocks',
    username: 'Roadblocks',
    bio: 'Official Roadblocks platform account. Home of the core brickworld games and community tools.',
    statusBlurb: 'Building worlds in Roadblocks Studio.',
    avatar: { head: 0, torso: 3, leftArm: 0, rightArm: 0, leftLeg: 11, rightLeg: 11, face: 0, hat: 2, tshirt: 1 },
  },
  {
    id: 'usr-official-klautthe',
    username: 'Klautthe',
    bio: 'Carefully crafted headwear, apparel, and bundles for every Roadblocks adventurer. Thoughtful by design.',
    statusBlurb: 'Curating hats, apparel, and bundles in the Catalog.',
    avatar: { head: 14, torso: 4, leftArm: 15, rightArm: 15, leftLeg: 12, rightLeg: 12, face: 1, hat: 3, tshirt: 5 },
  },
  {
    id: 'usr-official-jemni',
    username: 'Jemni',
    bio: 'Expressions in stereo. Official designer of all Roadblocks avatar faces.',
    statusBlurb: 'Designing expressive faces in stereo.',
    avatar: { head: 8, torso: 8, leftArm: 6, rightArm: 5, leftLeg: 1, rightLeg: 20, face: 4, hat: 4, tshirt: 6 },
  },
];

export interface StarterAvatarPreset {
  name: string;
  config: AvatarConfig;
}

export const CLASSIC_AVATAR_PRESETS: readonly StarterAvatarPreset[] = [
  { name: 'Starter',    config: { head: 0,  torso: 1,  leftArm: 0,  rightArm: 0,  leftLeg: 2,  rightLeg: 2,  face: 0, hat: 0, tshirt: 0 } },
  { name: 'Shadow',     config: { head: 8,  torso: 13, leftArm: 13, rightArm: 13, leftLeg: 11, rightLeg: 11, face: 2, hat: 1, tshirt: 1 } },
  { name: 'Red Striker',config: { head: 0,  torso: 3,  leftArm: 3,  rightArm: 3,  leftLeg: 11, rightLeg: 11, face: 2, hat: 1, tshirt: 3 } },
  { name: 'Builder',    config: { head: 0,  torso: 4,  leftArm: 0,  rightArm: 0,  leftLeg: 1,  rightLeg: 1,  face: 4, hat: 2, tshirt: 1 } },
  { name: 'Knight',     config: { head: 9,  torso: 10, leftArm: 11, rightArm: 11, leftLeg: 11, rightLeg: 11, face: 2, hat: 5, tshirt: 3 } },
  { name: 'Gentleman',  config: { head: 14, torso: 12, leftArm: 12, rightArm: 12, leftLeg: 13, rightLeg: 13, face: 1, hat: 3, tshirt: 5 } },
  { name: 'Robo',       config: { head: 10, torso: 6,  leftArm: 10, rightArm: 10, leftLeg: 11, rightLeg: 11, face: 5, hat: 4, tshirt: 4 } },
  { name: 'Wizard',     config: { head: 0,  torso: 5,  leftArm: 19, rightArm: 19, leftLeg: 12, rightLeg: 12, face: 8, hat: 8, tshirt: 6 } },
];

export function defaultAvatar(): AvatarConfig {
  return { ...CLASSIC_AVATAR_PRESETS[0].config };
}

const BUILTIN_FACE_COUNT = FACE_DEFS.length;
const BUILTIN_HAT_COUNT = HAT_DEFS.length;
const BUILTIN_TSHIRT_COUNT = TSHIRT_DEFS.length;

export function sanitizeAvatar(raw: Partial<AvatarConfig> | null | undefined): AvatarConfig {
  const def = defaultAvatar();
  if (!raw || typeof raw !== 'object') return def;
  const maxC = BRICK_PALETTE.length;
  const clampIdx = (v: unknown, max: number, fb: number) =>
    typeof v === 'number' && Number.isFinite(v) ? ((Math.floor(v) % max) + max) % max : fb;
  return {
    head: clampIdx(raw.head, maxC, def.head),
    torso: clampIdx(raw.torso, maxC, def.torso),
    leftArm: clampIdx(raw.leftArm, maxC, def.leftArm),
    rightArm: clampIdx(raw.rightArm, maxC, def.rightArm),
    leftLeg: clampIdx(raw.leftLeg, maxC, def.leftLeg),
    rightLeg: clampIdx(raw.rightLeg, maxC, def.rightLeg),
    face: typeof raw.face === 'number' && Number.isFinite(raw.face) && raw.face >= LIVE_HAT_MIN_ID
      ? (LIVE_FACE_LAYERS.has(Math.floor(raw.face)) ? Math.floor(raw.face) : def.face)
      : clampIdx(raw.face, BUILTIN_FACE_COUNT, def.face),
    hat: typeof raw.hat === 'number' && Number.isFinite(raw.hat) && raw.hat >= LIVE_HAT_MIN_ID
      ? (LIVE_HAT_PARTS.has(Math.floor(raw.hat)) ? Math.floor(raw.hat) : def.hat)
      : clampIdx(raw.hat, BUILTIN_HAT_COUNT, def.hat),
    tshirt: typeof raw.tshirt === 'number' && Number.isFinite(raw.tshirt) && raw.tshirt >= LIVE_HAT_MIN_ID
      ? (LIVE_TSHIRT_LAYERS.has(Math.floor(raw.tshirt)) ? Math.floor(raw.tshirt) : def.tshirt)
      : clampIdx(raw.tshirt, BUILTIN_TSHIRT_COUNT, def.tshirt),
  };
}

export function packAvatarBytes(cfg: AvatarConfig, dst: Uint8Array, offset: number): void {
  dst[offset + 0] = cfg.head;
  dst[offset + 1] = cfg.torso;
  dst[offset + 2] = cfg.leftArm;
  dst[offset + 3] = cfg.rightArm;
  dst[offset + 4] = cfg.leftLeg;
  dst[offset + 5] = cfg.rightLeg;
  dst[offset + 6] = cfg.face;
  dst[offset + 7] = cfg.hat;
  dst[offset + 8] = cfg.tshirt;
}

export function unpackAvatarBytes(src: Uint8Array, offset: number): AvatarConfig {
  return sanitizeAvatar({
    head: src[offset + 0],
    torso: src[offset + 1],
    leftArm: src[offset + 2],
    rightArm: src[offset + 3],
    leftLeg: src[offset + 4],
    rightLeg: src[offset + 5],
    face: src[offset + 6],
    hat: src[offset + 7],
    tshirt: src[offset + 8],
  });
}

export function avatarKey(cfg: AvatarConfig, customTShirtKey = ''): string {
  const base = `${cfg.head}-${cfg.torso}-${cfg.leftArm}-${cfg.rightArm}-${cfg.leftLeg}-${cfg.rightLeg}-${cfg.face}-${cfg.hat}-${cfg.tshirt}`;
  return customTShirtKey ? `${base}:${customTShirtKey}` : base;
}

export function getBrickRGB(idx: number): RGB {
  const n = Number.isFinite(idx) ? Math.trunc(idx) : 0;
  const safe = ((n % BRICK_PALETTE.length) + BRICK_PALETTE.length) % BRICK_PALETTE.length;
  return BRICK_PALETTE[safe].rgb;
}
