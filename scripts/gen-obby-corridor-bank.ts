// Generates src/platform/obbyCorridorBank.ts: the internal bank of Corridor of Hell sessions.
// Every accepted session passes: shape contract, solo completability (entry pad -> exit pad), and
// the full ordered pairwise link check against every other accepted session.
//
// Run: npx tsx scripts/gen-obby-corridor-bank.ts

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CORRIDOR_HALF_WIDTH,
  CORRIDOR_SESSION_LENGTH as L,
  KIND_LAVA,
  KIND_SOLID,
  chainCompletable,
  mulberry32,
  sessionShapeErrors,
  sessionsLinkable,
  type CorridorBox,
  type CorridorSession,
} from '../src/platform/obbyCorridorCore';

const TARGET = 36; // bank minimum is 30; extra margin keeps the rule when a session is pruned
const COLORS = [7, 2];
const LAVA_COLOR = 3;
const ENTRY_COLOR = 21;

interface Style {
  name: string;
  gap: [number, number];
  rise: [number, number];
  size: [number, number];
  dx: [number, number];
  maxTop: number;
  zigzag?: boolean;
  restEvery?: number;
}

const STYLES: Style[] = [
  { name: 'stones', gap: [3.2, 5.0], rise: [-1.2, 1.4], size: [2.8, 4.2], dx: [-4, 4], maxTop: 4 },
  { name: 'climb', gap: [3.0, 4.6], rise: [1.0, 2.6], size: [2.6, 3.8], dx: [-3, 3], maxTop: 9 },
  { name: 'zigzag', gap: [3.6, 5.2], rise: [-0.4, 0.9], size: [2.6, 3.4], dx: [4.5, 6.2], maxTop: 3, zigzag: true },
  { name: 'narrow', gap: [3.0, 4.4], rise: [-0.8, 1.0], size: [1.6, 2.2], dx: [-2.5, 2.5], maxTop: 3 },
  { name: 'rest', gap: [3.4, 5.4], rise: [-1.0, 1.2], size: [2.8, 4.0], dx: [-4, 4], maxTop: 4, restEvery: 3 },
];

const r2 = (v: number) => Math.round(v * 100) / 100;

function gen(rng: () => number, st: Style): CorridorBox[] | null {
  const lerp = (range: [number, number]) => range[0] + (range[1] - range[0]) * rng();
  const pick = (xs: readonly number[]) => xs[Math.floor(rng() * xs.length)];

  const boxes: CorridorBox[] = [];
  boxes.push([0, -0.75, 0, 4, 1.5, 4, KIND_SOLID, ENTRY_COLOR]); // entry pad (recoloured as checkpoint at composition)
  boxes.push([0, -5, L / 2, CORRIDOR_HALF_WIDTH * 2, 2, L, KIND_LAVA, LAVA_COLOR]); // lava floor, top -4

  let cx = 0;
  let cz = 0;
  let ctop = 0;
  let csz = 4;
  let sign = 1;
  let count = 0;
  for (;;) {
    if (count > 40) return null;
    const rest = st.restEvery !== undefined && count % st.restEvery === st.restEvery - 1;
    const gap = lerp(st.gap);
    const rise = st.name === 'climb' && ctop > 6 ? lerp([-2.5, -0.5]) : lerp(st.rise);
    const nsz = rest ? 6 : lerp(st.size);
    const nsx = rest ? 6 : lerp(st.size);
    const nz = cz + csz / 2 + gap + nsz / 2;
    if (nz + nsz / 2 > L - 7.5) break; // leave room for the connector pad before the exit
    if (st.zigzag) sign = -sign;
    const dx = st.zigzag ? sign * lerp(st.dx) : lerp(st.dx);
    const nx = Math.max(-7, Math.min(7, cx + dx));
    const ntop = Math.max(-1.5, Math.min(st.maxTop, ctop + rise));
    boxes.push([r2(nx), r2(ntop - 0.75), r2(nz), r2(nsx), 1.5, r2(nsz), KIND_SOLID, pick(COLORS)]);
    cx = nx;
    cz = nz;
    ctop = ntop;
    csz = nsz;
    count++;
  }
  if (count < 3) return null;

  // Connector: a 3x3 pad that the last platform must reach, then the exit pad (virtual, at z = L).
  const conZ = L - 6;
  const conX = Math.max(-2, Math.min(2, cx + lerp([-2, 2])));
  boxes.push([r2(conX), -0.75, r2(conZ), 3, 1.5, 3, KIND_SOLID, pick(COLORS)]);

  // Pillars outside the walkable lane: decoration that is also a valid landing if the player reaches it.
  const pillars = Math.floor(rng() * 3);
  for (let p = 0; p < pillars; p++) {
    const side = rng() < 0.5 ? -1 : 1;
    const top = lerp([2, 8]);
    const z = lerp([7, L - 8]);
    boxes.push([r2(side * (CORRIDOR_HALF_WIDTH - 1.25)), r2(top - 3), r2(z), 2.5, 6, 3, KIND_SOLID, pick(COLORS)]);
  }
  return boxes;
}

function main(): void {
  const rng = mulberry32(20261204);
  const accepted: CorridorSession[] = [];
  const labels: string[] = [];
  const seen = new Set<string>();
  const rejected = { shape: 0, completable: 0, duplicate: 0 };
  let attempts = 0;
  while (accepted.length < TARGET) {
    if (attempts++ > 200000) throw new Error(`only ${accepted.length} sessions after ${attempts} attempts`);
    const st = STYLES[attempts % STYLES.length];
    const boxes = gen(rng, st);
    if (!boxes) continue;
    if (sessionShapeErrors(boxes).length > 0) { rejected.shape++; continue; }
    if (!chainCompletable([boxes])) { rejected.completable++; continue; }
    const key = JSON.stringify(boxes);
    if (seen.has(key)) { rejected.duplicate++; continue; }
    seen.add(key);
    accepted.push(boxes);
    labels.push(st.name);
  }

  // Full ordered pairwise linkage, against every other accepted session.
  let pairs = 0;
  for (let i = 0; i < accepted.length; i++) {
    for (let j = 0; j < accepted.length; j++) {
      if (i === j) continue;
      pairs++;
      if (!sessionsLinkable(accepted[i], accepted[j])) {
        throw new Error(`session ${i} (${labels[i]}) does not link to session ${j} (${labels[j]})`);
      }
    }
  }

  const header = `// GENERATED by scripts/gen-obby-corridor-bank.ts. Do not edit by hand.
// ${accepted.length} sessions, each completable on its own and linkable to every other session (${pairs} ordered pairs checked).
import type { CorridorSession } from './obbyCorridorCore';

export const CORRIDOR_BANK: readonly CorridorSession[] = [`;
  const body = accepted
    .map((s, i) => `  // ${i} ${labels[i]}\n  [\n${s.map((b) => `    [${b.join(', ')}],`).join('\n')}\n  ],`)
    .join('\n');
  const out = `${header}\n${body}\n];\n`;
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/platform/obbyCorridorBank.ts');
  writeFileSync(file, out, 'utf8');

  const perStyle: Record<string, number> = {};
  for (const l of labels) perStyle[l] = (perStyle[l] ?? 0) + 1;
  console.log(`wrote ${accepted.length} sessions to ${file}`);
  console.log(`styles: ${JSON.stringify(perStyle)}`);
  console.log(`attempts: ${attempts}, rejected: ${JSON.stringify(rejected)}, ordered pairs checked: ${pairs}`);
}

main();
