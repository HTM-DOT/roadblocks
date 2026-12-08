// Auto-generated static imports for the 6 certified Official Places (roadblocks-place-v1).
// Compatible with Vite single-file (file://) and esbuild server bundles.

import type {
  BlockScriptDoc,
  CustomSfxAsset,
  CustomToolDef,
  JointDef,
  PackedPlaceBricks,
  PublishedPlaceRecord,
  StudioCameraPose,
} from '../../../server/types';
import type { GuiElement } from '../../engine/gui';
import type { PlaceGenre, PlaceId } from '../places';

import crossroadsJson from './crossroads.json';
import obbyJson from './obby.json';
import sfothJson from './sfoth.json';
import doomspireJson from './doomspire.json';
import disasterJson from './disaster.json';
import spleefJson from './spleef.json';

export interface OfficialPlaceJson {
  format: 'roadblocks-place-v1';
  id: PlaceId;
  title: string;
  description: string;
  genre: PlaceGenre;
  maxPlayers: number;
  tools: number[];
  killPlaneY: number;
  copyLocked: false;
  packedBricks: PackedPlaceBricks;
  scripts: BlockScriptDoc[];
  customSfx: CustomSfxAsset[];
  customTools: CustomToolDef[];
  customGui: GuiElement[];
  joints: JointDef[];
  thumbCamera: StudioCameraPose;
  cameraPoses: [StudioCameraPose, StudioCameraPose, StudioCameraPose];
  corridor?: { sessionsPerRound: number };
}

export const OFFICIAL_PLACE_JSON_BY_ID: Record<PlaceId, OfficialPlaceJson> = {
  crossroads: crossroadsJson as unknown as OfficialPlaceJson,
  obby: obbyJson as unknown as OfficialPlaceJson,
  sfoth: sfothJson as unknown as OfficialPlaceJson,
  doomspire: doomspireJson as unknown as OfficialPlaceJson,
  disaster: disasterJson as unknown as OfficialPlaceJson,
  spleef: spleefJson as unknown as OfficialPlaceJson,
};

function cloneJson<T>(val: T): T {
  if (val === undefined || val === null) return val;
  return typeof structuredClone === 'function' ? structuredClone(val) : (JSON.parse(JSON.stringify(val)) as T);
}

export function getOfficialPlaceRecord(id: PlaceId): PublishedPlaceRecord | null {
  const src = OFFICIAL_PLACE_JSON_BY_ID[id];
  if (!src) return null;
  return {
    id: src.id,
    creatorId: 'usr-official-roadblocks',
    creatorName: 'Roadblocks',
    title: src.title,
    description: src.description,
    genre: src.genre,
    maxPlayers: src.maxPlayers,
    tools: [...src.tools],
    brickCount: src.packedBricks.rows.length,
    packedBricks: cloneJson(src.packedBricks),
    scripts: cloneJson(src.scripts),
    customSfx: cloneJson(src.customSfx),
    customTools: cloneJson(src.customTools),
    customGui: cloneJson(src.customGui),
    joints: cloneJson(src.joints),
    killPlaneY: src.killPlaneY,
    corridor: src.corridor ? cloneJson(src.corridor) : undefined,
    copyLocked: false,
    thumbCamera: cloneJson(src.thumbCamera),
    thumbDataUrl: '',
    visits: 0,
    likes: 0,
    dislikes: 0,
    favorites: 0,
    createdAt: 0,
    updatedAt: 0,
  };
}
