// On-demand lazy loader for the 6 certified Official Places (roadblocks-place-v1).
// Splits the ~420 KB of official place JSON payloads into per-place async chunks
// for standard code-split client builds while preserving full compatibility with
// SINGLE_FILE=1 offline builds.

import type { PublishedPlaceRecord } from '../../../server/types';
import type { PlaceId } from '../places';
import type { OfficialPlaceJson } from './index';

const jsonCache = new Map<PlaceId, OfficialPlaceJson>();
const inflightLoads = new Map<PlaceId, Promise<OfficialPlaceJson | null>>();

async function importPlaceJson(id: PlaceId): Promise<OfficialPlaceJson | null> {
  switch (id) {
    case 'crossroads':
      return (await import('./crossroads.json')).default as unknown as OfficialPlaceJson;
    case 'obby':
      return (await import('./obby.json')).default as unknown as OfficialPlaceJson;
    case 'sfoth':
      return (await import('./sfoth.json')).default as unknown as OfficialPlaceJson;
    case 'doomspire':
      return (await import('./doomspire.json')).default as unknown as OfficialPlaceJson;
    case 'disaster':
      return (await import('./disaster.json')).default as unknown as OfficialPlaceJson;
    case 'spleef':
      return (await import('./spleef.json')).default as unknown as OfficialPlaceJson;
    default:
      return null;
  }
}

export async function loadOfficialPlaceJson(id: PlaceId): Promise<OfficialPlaceJson | null> {
  const cached = jsonCache.get(id);
  if (cached) return cached;
  let pending = inflightLoads.get(id);
  if (!pending) {
    pending = importPlaceJson(id)
      .then((data) => {
        if (data) jsonCache.set(id, data);
        return data;
      })
      .finally(() => {
        inflightLoads.delete(id);
      });
    inflightLoads.set(id, pending);
  }
  return pending;
}

function cloneJson<T>(val: T): T {
  if (val === undefined || val === null) return val;
  return typeof structuredClone === 'function' ? structuredClone(val) : (JSON.parse(JSON.stringify(val)) as T);
}

export async function loadOfficialPlaceRecord(id: PlaceId): Promise<PublishedPlaceRecord | null> {
  const src = await loadOfficialPlaceJson(id);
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
