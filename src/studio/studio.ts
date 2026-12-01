// Roadblocks Studio — In-Browser 3D Game Creator built directly on the custom WebGL2/WebGPU engine.
// Supports up to 12,000 bricks, 100-step delta undo/redo, [-512,+512] build bounds, multi-select,
// box-fill / wall extrude, brick naming/tagging, solid/transparency toggles, camera focus (F),
// and integrated Scratch-style visual block scripts.

import { WebGL2FallbackRenderer } from '../engine/rendererWebGL2';
import { RenderBatches, PROP_CYL, PROP_CONE, PROP_SPHERE } from '../engine/instanceBuilder';
import {
  WorldState,
  MAT_STUDDED,
  MAT_SMOOTH,
  MAT_NEON,
  MAT_TRUSS,
  MAT_SPAWN,
  BF_SOLID,
  BF_KILL,
  BF_BOUNCE,
  BF_TRUSS,
  BF_DESTRUCTIBLE,
  BF_CHECKPOINT,
  BF_FINISH,
  BF_DYNAMIC,
  BF_WATER,
  BF_SEAT,
  SHAPE_BOX,
  SHAPE_WEDGE,
} from '../engine/physics';
import { mat4Perspective, mat4LookAt, mat4Ortho, mat4Multiply, mat4Invert, clamp } from '../engine/math';
import { getBrickRGB } from '../engine/avatar';
import { renderCustomPlaceThumb } from '../engine/thumbnails';
import type { SerializedBrick, StudioCameraPose, BlockScriptDoc, JointDef } from '../../server/types';

export const MAX_STUDIO_BRICKS = 12000;
export const STUDIO_MIN_XZ = -512;
export const STUDIO_MAX_XZ = 512;
export const STUDIO_MIN_Y = -64;
export const STUDIO_MAX_Y = 512;

export type StudioTool = 'select' | 'move' | 'resize' | 'place' | 'paint' | 'delete' | 'boxfill';

/** Number-key order for tool shortcuts (1..7). */
export const STUDIO_TOOL_KEYS: readonly StudioTool[] = ['select', 'move', 'resize', 'place', 'paint', 'boxfill', 'delete'];

interface GizmoHandle { axis: 0 | 1 | 2; sign: 1 | -1 }
interface StudioRay { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }
interface DragState {
  mode: 'move' | 'resize' | 'plane';
  handle: GizmoHandle | null;
  startS: number;
  startX: number;
  startZ: number;
  planeY: number;
  before: Map<number, SerializedBrick>;
}

const AXIS_RGB: ReadonlyArray<readonly [number, number, number]> = [[0.95, 0.26, 0.2], [0.3, 0.86, 0.32], [0.25, 0.52, 1.0]];
const HOVER_RGB = [1.0, 0.86, 0.18] as const;
export type StudioPartKind =
  | 'brick' | 'wedge' | 'smooth' | 'neon' | 'spawn' | 'kill' | 'bounce'
  | 'truss' | 'destructible' | 'moving' | 'checkpoint' | 'finish'
  | 'prefab_tree' | 'prefab_tower';
export type StudioTemplate = 'baseplate' | 'island' | 'obby' | 'arena';

export interface StudioPartDef {
  id: StudioPartKind;
  label: string;
  size: [number, number, number];
  defaultColor: number;
  mat: number;
  flags: number;
  moveAxis?: number;
  shape?: number;
}

export const STUDIO_PARTS: readonly StudioPartDef[] = [
  { id: 'brick',        label: 'Plastic Brick',  size: [4, 2, 4],    defaultColor: 3,  mat: MAT_STUDDED, flags: BF_SOLID },
  { id: 'wedge',        label: 'Wedge Ramp',     size: [4, 4, 6],    defaultColor: 10, mat: MAT_STUDDED, flags: BF_SOLID, shape: SHAPE_WEDGE },
  { id: 'smooth',       label: 'Smooth Block',   size: [4, 2, 4],    defaultColor: 10, mat: MAT_SMOOTH,  flags: BF_SOLID },
  { id: 'neon',         label: 'Neon Brick',     size: [4, 1, 4],    defaultColor: 6,  mat: MAT_NEON,    flags: BF_SOLID },
  { id: 'spawn',        label: 'Spawn Pad',      size: [6, 1, 6],    defaultColor: 9,  mat: MAT_SPAWN,   flags: BF_SOLID },
  { id: 'kill',         label: 'Kill-Brick',     size: [4, 1, 4],    defaultColor: 3,  mat: MAT_NEON,    flags: BF_KILL },
  { id: 'bounce',       label: 'Bounce Pad',     size: [5, 1, 5],    defaultColor: 6,  mat: MAT_NEON,    flags: BF_SOLID | BF_BOUNCE },
  { id: 'truss',        label: 'Truss Ladder',   size: [2, 10, 2],   defaultColor: 12, mat: MAT_TRUSS,   flags: BF_TRUSS },
  { id: 'destructible', label: 'Destructible',   size: [4, 4, 2],    defaultColor: 4,  mat: MAT_STUDDED, flags: BF_SOLID | BF_DESTRUCTIBLE },
  { id: 'moving',       label: 'Moving Plat.',   size: [6, 1, 6],    defaultColor: 6,  mat: MAT_STUDDED, flags: BF_SOLID, moveAxis: 1 },
  { id: 'checkpoint',   label: 'Checkpoint',     size: [5, 1, 5],    defaultColor: 21, mat: MAT_SPAWN,   flags: BF_SOLID | BF_CHECKPOINT },
  { id: 'finish',       label: 'Finish Trophy',  size: [8, 1, 8],    defaultColor: 22, mat: MAT_NEON,    flags: BF_SOLID | BF_FINISH },
  { id: 'prefab_tree',  label: 'Blocky Tree',    size: [6, 10, 6],   defaultColor: 7,  mat: MAT_STUDDED, flags: BF_SOLID },
  { id: 'prefab_tower', label: 'Brick Tower',    size: [10, 14, 10], defaultColor: 1,  mat: MAT_STUDDED, flags: BF_SOLID | BF_DESTRUCTIBLE },
];

export function makeTemplateBricks(tpl: StudioTemplate): SerializedBrick[] {
  if (tpl === 'island') {
    return [
      { x: 0, y: -1, z: 0, sx: 54, sy: 2, sz: 54, colorIdx: 17, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'beach' },
      { x: 0, y: 0.5, z: 0, sx: 44, sy: 1, sz: 44, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'grass' },
      { x: 0, y: 1.5, z: 12, sx: 6, sy: 1, sz: 6, colorIdx: 9, mat: MAT_SPAWN, flags: BF_SOLID, tag: 'spawn' },
      { x: -12, y: 4, z: -10, sx: 2, sy: 6, sz: 2, colorIdx: 16, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: -12, y: 8, z: -10, sx: 6, sy: 3, sz: 6, colorIdx: 7, mat: MAT_STUDDED, flags: BF_SOLID },
    ];
  }
  if (tpl === 'obby') {
    return [
      { x: 0, y: 0, z: 0, sx: 14, sy: 2, sz: 14, colorIdx: 9, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 0, y: 1.5, z: 0, sx: 6, sy: 1, sz: 6, colorIdx: 1, mat: MAT_SPAWN, flags: BF_SOLID, tag: 'spawn' },
      { x: 0, y: 1, z: -12, sx: 6, sy: 1, sz: 6, colorIdx: 3, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 0, y: 2, z: -12, sx: 6, sy: 0.8, sz: 1, colorIdx: 3, mat: MAT_NEON, flags: BF_KILL },
      { x: 0, y: 2, z: -22, sx: 6, sy: 1, sz: 6, colorIdx: 0, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 0, y: 3, z: -34, sx: 6, sy: 1, sz: 6, colorIdx: 6, mat: MAT_STUDDED, flags: BF_SOLID, moveAxis: 1, moveAmp: 6, moveFreq: 1.6 },
      { x: 0, y: 4, z: -46, sx: 10, sy: 1.5, sz: 10, colorIdx: 8, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 0, y: 5.2, z: -46, sx: 6, sy: 1, sz: 6, colorIdx: 22, mat: MAT_NEON, flags: BF_SOLID | BF_FINISH, tag: 'finish' },
    ];
  }
  if (tpl === 'arena') {
    return [
      { x: 0, y: 0, z: 0, sx: 36, sy: 2, sz: 36, colorIdx: 10, mat: MAT_STUDDED, flags: BF_SOLID },
      { x: 0, y: 1.2, z: 0, sx: 14, sy: 0.4, sz: 14, colorIdx: 11, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'hill' },
      { x: -12, y: 1.5, z: 12, sx: 6, sy: 1, sz: 6, colorIdx: 1, mat: MAT_SPAWN, flags: BF_SOLID },
      { x: 12, y: 1.5, z: -12, sx: 6, sy: 1, sz: 6, colorIdx: 3, mat: MAT_SPAWN, flags: BF_SOLID },
      { x: -12, y: 1.5, z: -12, sx: 5, sy: 1, sz: 5, colorIdx: 6, mat: MAT_NEON, flags: BF_SOLID | BF_BOUNCE },
      { x: 12, y: 1.5, z: 12, sx: 5, sy: 1, sz: 5, colorIdx: 6, mat: MAT_NEON, flags: BF_SOLID | BF_BOUNCE },
    ];
  }
  return [
    { x: 0, y: -1, z: 0, sx: 80, sy: 2, sz: 80, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID, tag: 'baseplate' },
    { x: 0, y: 0.5, z: 8, sx: 6, sy: 1, sz: 6, colorIdx: 9, mat: MAT_SPAWN, flags: BF_SOLID, tag: 'spawn' },
  ];
}

type UndoDelta =
  | { kind: 'add'; startIdx: number; bricks: SerializedBrick[] }
  | { kind: 'remove'; entries: Array<{ idx: number; brick: SerializedBrick }> }
  | { kind: 'modify'; entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> }
  | { kind: 'replace'; before: SerializedBrick[]; after: SerializedBrick[] };

const MAX_UNDO_STEPS = 100;

export class RoadblocksStudioEngine {
  private canvas: HTMLCanvasElement;
  private renderer: WebGL2FallbackRenderer | null = null;
  private readonly world = new WorldState();
  private readonly batches = new RenderBatches();

  public bricks: SerializedBrick[] = [];
  public scripts: BlockScriptDoc[] = [];
  public killPlaneY = -28;
  public selectedIndices = new Set<number>();
  public tool: StudioTool = 'place';
  public partKind: StudioPartKind = 'brick';
  public colorIdx = 3;
  public snapGrid = 1;
  public placeRotY = 0;

  // Free-fly camera
  public camX = 24;
  public camY = 18;
  public camZ = 28;
  public camYaw = 0.68;
  public camPitch = -0.45;
  public flySpeed = 26;
  public thumbCamera: StudioCameraPose = { eye: [24, 18, 28], target: [0, 3, 0] };

  // 100-step compact delta Undo/Redo stack
  private undoStack: UndoDelta[] = [];
  private redoStack: UndoDelta[] = [];
  private worldDirty = true;

  // Input state
  private keys = new Set<string>();
  private rightDrag = false;
  private lastX = 0;
  private lastY = 0;
  private ghostPos: [number, number, number] | null = null;

  // Drag gizmo (Move arrows / Resize face handles) and free planar drag of the selection
  private hoverHandle: GizmoHandle | null = null;
  private hoverIdx = -1;
  private drag: DragState | null = null;
  private dragAxisOrigin: readonly number[] = [0, 0, 0];
  /** Live readout of the active drag (e.g. "Move X +4"), shown by the UI. */
  public dragInfo = '';
  /** Orbit pivot set by Focus (F): right-drag orbits and the wheel zooms around it until the user flies (WASD/QE). */
  public orbitTarget: [number, number, number] | null = null;

  private readonly projMat = new Float32Array(16);
  private readonly viewMat = new Float32Array(16);
  private readonly viewProjMat = new Float32Array(16);
  private readonly invViewProjMat = new Float32Array(16);
  private readonly lightViewMat = new Float32Array(16);
  private readonly lightProjMat = new Float32Array(16);
  private readonly lightViewProjMat = new Float32Array(16);

  private rafId = 0;
  private lastMs = performance.now();
  private disposed = false;
  private onChange: () => void;

  constructor(
    canvas: HTMLCanvasElement,
    initialBricks: SerializedBrick[],
    onChange: () => void,
    initialScripts: BlockScriptDoc[] = []
  ) {
    this.canvas = canvas;
    this.onChange = onChange;
    this.bricks = initialBricks.length > 0 ? initialBricks.slice(0, MAX_STUDIO_BRICKS).map((b) => ({ ...b })) : makeTemplateBricks('baseplate');
    this.scripts = initialScripts.map((s) => JSON.parse(JSON.stringify(s)) as BlockScriptDoc);
    this.initRenderer();
    this.bindEvents();
    this.rafId = requestAnimationFrame(this.loop);
  }

  public get selectedIdx(): number {
    for (const idx of this.selectedIndices) return idx;
    return -1;
  }

  public set selectedIdx(val: number) {
    this.selectedIndices.clear();
    if (val >= 0 && val < this.bricks.length) this.selectedIndices.add(val);
  }

  public getNamedTags(): string[] {
    const tags = new Set<string>();
    for (let i = 0; i < this.bricks.length; i++) {
      const t = this.bricks[i].tag?.trim();
      if (t) tags.add(t);
    }
    return Array.from(tags).sort();
  }

  private initRenderer(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, Math.round((rect.width || 900) * dpr));
    const h = Math.max(240, Math.round((rect.height || 540) * dpr));
    this.canvas.width = w;
    this.canvas.height = h;
    this.renderer = WebGL2FallbackRenderer.create(this.canvas, false);
    this.renderer?.resize(w, h);
  }

  private markDirty(): void {
    this.worldDirty = true;
    this.onChange();
  }

  private pushDelta(delta: UndoDelta): void {
    this.undoStack.push(delta);
    if (this.undoStack.length > MAX_UNDO_STEPS) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  public undo(): void {
    const d = this.undoStack.pop();
    if (!d) return;
    this.redoStack.push(d);
    if (d.kind === 'add') {
      this.bricks.splice(d.startIdx, d.bricks.length);
    } else if (d.kind === 'remove') {
      for (const e of d.entries) {
        this.bricks.splice(e.idx, 0, { ...e.brick });
      }
    } else if (d.kind === 'modify') {
      for (const e of d.entries) {
        if (e.idx >= 0 && e.idx < this.bricks.length) this.bricks[e.idx] = { ...e.before };
      }
    } else if (d.kind === 'replace') {
      this.bricks = d.before.map((b) => ({ ...b }));
    }
    this.selectedIndices.clear();
    this.markDirty();
  }

  public redo(): void {
    const d = this.redoStack.pop();
    if (!d) return;
    this.undoStack.push(d);
    if (d.kind === 'add') {
      this.bricks.splice(d.startIdx, 0, ...d.bricks.map((b) => ({ ...b })));
    } else if (d.kind === 'remove') {
      for (let i = d.entries.length - 1; i >= 0; i--) {
        this.bricks.splice(d.entries[i].idx, 1);
      }
    } else if (d.kind === 'modify') {
      for (const e of d.entries) {
        if (e.idx >= 0 && e.idx < this.bricks.length) this.bricks[e.idx] = { ...e.after };
      }
    } else if (d.kind === 'replace') {
      this.bricks = d.after.map((b) => ({ ...b }));
    }
    this.selectedIndices.clear();
    this.markDirty();
  }

  public loadTemplate(tpl: StudioTemplate): void {
    const before = this.bricks.map((b) => ({ ...b }));
    const after = makeTemplateBricks(tpl);
    this.pushDelta({ kind: 'replace', before, after });
    this.bricks = after.map((b) => ({ ...b }));
    this.selectedIndices.clear();
    this.markDirty();
  }

  public replaceAllBricks(newBricks: SerializedBrick[]): void {
    const clamped = newBricks.slice(0, MAX_STUDIO_BRICKS).map((b) => ({ ...b }));
    this.pushDelta({ kind: 'replace', before: this.bricks.map((b) => ({ ...b })), after: clamped });
    this.bricks = clamped.map((b) => ({ ...b }));
    this.selectedIndices.clear();
    this.markDirty();
  }

  public addBrickDirect(b: SerializedBrick): number {
    if (this.bricks.length >= MAX_STUDIO_BRICKS) return -1;
    const clamped: SerializedBrick = {
      ...b,
      x: clamp(b.x, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
      y: clamp(b.y, STUDIO_MIN_Y, STUDIO_MAX_Y),
      z: clamp(b.z, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
    };
    const startIdx = this.bricks.length;
    this.bricks.push(clamped);
    this.pushDelta({ kind: 'add', startIdx, bricks: [{ ...clamped }] });
    this.selectedIdx = startIdx;
    this.markDirty();
    return startIdx;
  }

  public boxFillGrid(nx: number, ny: number, nz: number, gap = 0): number {
    const cx = Math.max(1, Math.min(40, Math.round(nx)));
    const cy = Math.max(1, Math.min(40, Math.round(ny)));
    const cz = Math.max(1, Math.min(40, Math.round(nz)));
    const total = cx * cy * cz;
    const avail = MAX_STUDIO_BRICKS - this.bricks.length;
    if (avail <= 0) return 0;

    const base = this.selectedIdx >= 0 ? this.bricks[this.selectedIdx] : null;
    const def = STUDIO_PARTS.find((p) => p.id === this.partKind) || STUDIO_PARTS[0];
    const sx = base ? base.sx : def.size[0];
    const sy = base ? base.sy : def.size[1];
    const sz = base ? base.sz : def.size[2];
    const ox = base ? base.x : 0;
    const oy = base ? base.y : sy * 0.5;
    const oz = base ? base.z : 0;
    const col = base ? base.colorIdx : this.colorIdx;
    const mat = base ? base.mat : def.mat;
    const flags = base ? base.flags : def.flags;
    const shape = base ? (base.shape ?? SHAPE_BOX) : (def.shape ?? SHAPE_BOX);
    const rotY = base ? ((base.rotY ?? 0) & 3) : this.placeRotY;
    const rotOdd = (rotY & 1) !== 0;
    const stepX = (rotOdd ? sz : sx) + gap;
    const stepZ = (rotOdd ? sx : sz) + gap;

    const added: SerializedBrick[] = [];
    const startIdx = this.bricks.length;
    for (let ix = 0; ix < cx && added.length < avail && added.length < total; ix++) {
      for (let iy = 0; iy < cy && added.length < avail; iy++) {
        for (let iz = 0; iz < cz && added.length < avail; iz++) {
          if (base && ix === 0 && iy === 0 && iz === 0) continue;
          const nb: SerializedBrick = {
            x: clamp(ox + ix * stepX, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
            y: clamp(oy + iy * (sy + gap), STUDIO_MIN_Y, STUDIO_MAX_Y),
            z: clamp(oz + iz * stepZ, STUDIO_MIN_XZ, STUDIO_MAX_XZ),
            sx, sy, sz,
            colorIdx: col,
            mat,
            flags,
            shape,
            rotY,
            alpha: base?.alpha,
            tag: base?.tag,
            prompt: base?.prompt,
          };
          this.bricks.push(nb);
          added.push({ ...nb });
        }
      }
    }
    if (added.length > 0) {
      this.pushDelta({ kind: 'add', startIdx, bricks: added });
      this.selectedIndices.clear();
      for (let i = startIdx; i < startIdx + added.length; i++) this.selectedIndices.add(i);
      this.markDirty();
    }
    return added.length;
  }

  public nudgeSelected(dx: number, dy: number, dz: number): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      const b = this.bricks[idx];
      b.x = clamp(this.snap(b.x + dx * this.snapGrid), STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      b.y = clamp(this.snap(b.y + dy * this.snapGrid), STUDIO_MIN_Y, STUDIO_MAX_Y);
      b.z = clamp(this.snap(b.z + dz * this.snapGrid), STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      entries.push({ idx, before, after: { ...b } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public resizeSelected(dsx: number, dsy: number, dsz: number): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      const b = this.bricks[idx];
      const rotOdd = ((b.rotY || 0) & 1) !== 0;
      const effX = rotOdd ? dsz : dsx;
      const effZ = rotOdd ? dsx : dsz;
      b.sx = Math.max(0.5, this.snap(b.sx + effX * this.snapGrid));
      b.sy = Math.max(0.5, this.snap(b.sy + dsy * this.snapGrid));
      b.sz = Math.max(0.5, this.snap(b.sz + effZ * this.snapGrid));
      entries.push({ idx, before, after: { ...b } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public paintSelected(colorIdx: number): void {
    this.colorIdx = colorIdx;
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      this.bricks[idx].colorIdx = colorIdx;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public setSelectedPrompt(prompt: string): void {
    if (this.selectedIndices.size === 0) return;
    const clean = prompt.trim().slice(0, 48);
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (clean) this.bricks[idx].prompt = clean;
      else delete this.bricks[idx].prompt;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public setSelectedTag(tag: string): void {
    if (this.selectedIndices.size === 0) return;
    const clean = tag.trim().slice(0, 32);
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (clean) this.bricks[idx].tag = clean;
      else delete this.bricks[idx].tag;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public setSelectedSolid(solid: boolean): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (solid) this.bricks[idx].flags |= BF_SOLID;
      else this.bricks[idx].flags &= ~BF_SOLID;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public setSelectedAlpha(alpha: number): void {
    if (this.selectedIndices.size === 0) return;
    const a = clamp(alpha, 0.1, 1.0);
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      this.bricks[idx].alpha = a;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public setSelectedAnchored(anchored: boolean): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      this.bricks[idx].anchored = anchored;
      if (anchored) this.bricks[idx].flags &= ~BF_DYNAMIC;
      else this.bricks[idx].flags |= BF_DYNAMIC | BF_SOLID;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public setSelectedWater(isWater: boolean): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (isWater) {
        this.bricks[idx].flags = (this.bricks[idx].flags | BF_WATER) & ~BF_SOLID;
        this.bricks[idx].alpha = 0.55;
      } else {
        this.bricks[idx].flags &= ~BF_WATER;
      }
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public setSelectedSeat(isSeat: boolean): void {
    if (this.selectedIndices.size === 0) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      if (isSeat) this.bricks[idx].flags |= BF_SEAT | BF_SOLID;
      else this.bricks[idx].flags &= ~BF_SEAT;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public setSelectedShape(shape: number): void {
    if (this.selectedIndices.size === 0) return;
    const clamped = Math.max(0, Math.min(4, Math.floor(shape)));
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      this.bricks[idx].shape = clamped;
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public joints: JointDef[] = [];

  public addJointBetweenSelected(type: 'weld' | 'hinge', param = 250): number {
    const sel = Array.from(this.selectedIndices).filter((i) => i >= 0 && i < this.bricks.length);
    if (sel.length < 2) return 0;
    let created = 0;
    const base = sel[0];
    for (let k = 1; k < sel.length; k++) {
      this.joints.push(
        type === 'hinge'
          ? { id: `jnt-${Date.now()}-${k}`, type: 'hinge', brickA: base, brickB: sel[k], axis: [0, 0, 1], motorSpeed: param }
          : { id: `jnt-${Date.now()}-${k}`, type: 'weld', brickA: base, brickB: sel[k], breakForce: param }
      );
      created++;
    }
    this.markDirty();
    return created;
  }

  /** Inspector numeric edit: sets one position/size field on every selected part (undoable). */
  public setSelectedField(field: 'x' | 'y' | 'z' | 'sx' | 'sy' | 'sz', value: number): void {
    if (this.selectedIndices.size === 0 || !Number.isFinite(value)) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      const b = this.bricks[idx];
      if (field === 'x' || field === 'z') b[field] = clamp(value, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      else if (field === 'y') b.y = clamp(value, STUDIO_MIN_Y, STUDIO_MAX_Y);
      else b[field] = clamp(value, 0.2, 1024);
      entries.push({ idx, before, after: { ...b } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public duplicateSelected(): void {
    if (this.selectedIndices.size === 0) return;
    const avail = MAX_STUDIO_BRICKS - this.bricks.length;
    if (avail <= 0) return;
    const startIdx = this.bricks.length;
    const added: SerializedBrick[] = [];
    const nextSel = new Set<number>();
    for (const idx of this.selectedIndices) {
      if (added.length >= avail || idx < 0 || idx >= this.bricks.length) continue;
      const orig = this.bricks[idx];
      const copy: SerializedBrick = { ...orig, x: clamp(orig.x + this.snapGrid * 2, STUDIO_MIN_XZ, STUDIO_MAX_XZ) };
      const ni = this.bricks.length;
      this.bricks.push(copy);
      added.push({ ...copy });
      nextSel.add(ni);
    }
    if (added.length > 0) {
      this.pushDelta({ kind: 'add', startIdx, bricks: added });
      this.selectedIndices = nextSel;
      this.markDirty();
    }
  }

  public rotateSelected(): void {
    if (this.selectedIndices.size === 0) {
      if (this.tool === 'place') {
        this.placeRotY = (this.placeRotY + 1) & 3;
        this.onChange();
      }
      return;
    }
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const idx of this.selectedIndices) {
      if (idx < 0 || idx >= this.bricks.length) continue;
      const before = { ...this.bricks[idx] };
      const nextRot = ((before.rotY || 0) + 1) & 3;
      this.bricks[idx] = { ...before, rotY: nextRot };
      entries.push({ idx, before, after: { ...this.bricks[idx] } });
    }
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    }
  }

  public deleteSelected(): void {
    if (this.selectedIndices.size === 0) return;
    const sorted = Array.from(this.selectedIndices).filter((i) => i >= 0 && i < this.bricks.length).sort((a, b) => a - b);
    if (sorted.length === 0) return;
    const entries = sorted.map((idx) => ({ idx, brick: { ...this.bricks[idx] } }));
    this.pushDelta({ kind: 'remove', entries });
    for (let i = sorted.length - 1; i >= 0; i--) {
      this.bricks.splice(sorted[i], 1);
    }
    this.selectedIndices.clear();
    this.markDirty();
  }

  /** Frames the selection (keeping the current view angle) and makes it the camera's orbit pivot. */
  public focusSelected(): void {
    const bb = this.selectionBounds();
    if (!bb) return;
    this.orbitTarget = bb.c;
    if (this.camPitch > -0.15) this.camPitch = -0.45; // look down at the part rather than skimming the ground
    this.placeCameraOnOrbit(clamp(Math.max(bb.h[0], bb.h[1], bb.h[2]) * 3.2, 12, 300));
    this.onChange();
  }

  /** Puts the camera `dist` units behind its view direction from the orbit pivot (so it keeps looking at it). */
  private placeCameraOnOrbit(dist: number): void {
    const t = this.orbitTarget;
    if (!t) return;
    const fX = -Math.sin(this.camYaw) * Math.cos(this.camPitch);
    const fY = Math.sin(this.camPitch);
    const fZ = -Math.cos(this.camYaw) * Math.cos(this.camPitch);
    this.camX = t[0] - fX * dist;
    this.camY = t[1] - fY * dist;
    this.camZ = t[2] - fZ * dist;
  }

  private orbitDistance(): number {
    const t = this.orbitTarget;
    return t ? Math.hypot(this.camX - t[0], this.camY - t[1], this.camZ - t[2]) : 0;
  }

  public captureThumbnail(): { camera: StudioCameraPose; dataUrl: string } {
    const dirX = -Math.sin(this.camYaw) * Math.cos(this.camPitch);
    const dirY = Math.sin(this.camPitch);
    const dirZ = -Math.cos(this.camYaw) * Math.cos(this.camPitch);
    const cam: StudioCameraPose = {
      eye: [+this.camX.toFixed(2), +this.camY.toFixed(2), +this.camZ.toFixed(2)],
      target: [+(this.camX + dirX * 20).toFixed(2), +(this.camY + dirY * 20).toFixed(2), +(this.camZ + dirZ * 20).toFixed(2)],
    };
    this.thumbCamera = cam;
    const dataUrl = renderCustomPlaceThumb(this.bricks, cam.eye, cam.target);
    return { camera: cam, dataUrl };
  }

  private snap(v: number): number {
    return Math.round(v / this.snapGrid) * this.snapGrid;
  }

  private screenRay(clientX: number, clientY: number): { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number } {
    const rect = this.canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ny = 1 - ((clientY - rect.top) / Math.max(1, rect.height)) * 2;
    const inv = this.invViewProjMat;
    const tx = inv[0] * nx + inv[4] * ny + inv[8] * 1 + inv[12];
    const ty = inv[1] * nx + inv[5] * ny + inv[9] * 1 + inv[13];
    const tz = inv[2] * nx + inv[6] * ny + inv[10] * 1 + inv[14];
    const tw = inv[3] * nx + inv[7] * ny + inv[11] * 1 + inv[15] || 1;
    const fx = tx / tw - this.camX;
    const fy = ty / tw - this.camY;
    const fz = tz / tw - this.camZ;
    const len = Math.hypot(fx, fy, fz) || 1;
    return { ox: this.camX, oy: this.camY, oz: this.camZ, dx: fx / len, dy: fy / len, dz: fz / len };
  }

  private raycastBricks(ray: { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number }): { idx: number; t: number; nx: number; ny: number; nz: number } | null {
    let bestT = 1e9;
    let bestIdx = -1;
    let bnx = 0, bny = 1, bnz = 0;

    for (let i = 0; i < this.bricks.length; i++) {
      const b = this.bricks[i];
      const rotOdd = ((b.rotY || 0) & 1) !== 0;
      const hx = (rotOdd ? b.sz : b.sx) * 0.5;
      const hy = b.sy * 0.5;
      const hz = (rotOdd ? b.sx : b.sz) * 0.5;
      const minX = b.x - hx, maxX = b.x + hx;
      const minY = b.y - hy, maxY = b.y + hy;
      const minZ = b.z - hz, maxZ = b.z + hz;

      const invX = ray.dx !== 0 ? 1 / ray.dx : 1e9;
      const invY = ray.dy !== 0 ? 1 / ray.dy : 1e9;
      const invZ = ray.dz !== 0 ? 1 / ray.dz : 1e9;

      const t1 = (minX - ray.ox) * invX, t2 = (maxX - ray.ox) * invX;
      const t3 = (minY - ray.oy) * invY, t4 = (maxY - ray.oy) * invY;
      const t5 = (minZ - ray.oz) * invZ, t6 = (maxZ - ray.oz) * invZ;

      const tmin = Math.max(Math.min(t1, t2), Math.min(t3, t4), Math.min(t5, t6));
      const tmax = Math.min(Math.max(t1, t2), Math.max(t3, t4), Math.max(t5, t6));

      if (tmax >= 0 && tmin <= tmax && tmin > 0 && tmin < bestT) {
        bestT = tmin;
        bestIdx = i;
        const hx = ray.ox + ray.dx * tmin;
        const hy = ray.oy + ray.dy * tmin;
        const hz = ray.oz + ray.dz * tmin;
        const ex = Math.abs((hx - b.x) / Math.max(0.01, (rotOdd ? b.sz : b.sx) * 0.5));
        const ey = Math.abs((hy - b.y) / Math.max(0.01, b.sy * 0.5));
        const ez = Math.abs((hz - b.z) / Math.max(0.01, (rotOdd ? b.sx : b.sz) * 0.5));
        if (ey >= ex && ey >= ez) { bnx = 0; bny = hy > b.y ? 1 : -1; bnz = 0; }
        else if (ex >= ez) { bnx = hx > b.x ? 1 : -1; bny = 0; bnz = 0; }
        else { bnx = 0; bny = 0; bnz = hz > b.z ? 1 : -1; }
      }
    }
    return bestIdx >= 0 ? { idx: bestIdx, t: bestT, nx: bnx, ny: bny, nz: bnz } : null;
  }

  // ---------- Drag gizmo ----------

  private selectionBounds(): { c: [number, number, number]; h: [number, number, number] } | null {
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const idx of this.selectedIndices) {
      const b = this.bricks[idx];
      if (!b) continue;
      const rotOdd = ((b.rotY || 0) & 1) !== 0;
      const hx = (rotOdd ? b.sz : b.sx) * 0.5, hy = b.sy * 0.5, hz = (rotOdd ? b.sx : b.sz) * 0.5;
      minX = Math.min(minX, b.x - hx); maxX = Math.max(maxX, b.x + hx);
      minY = Math.min(minY, b.y - hy); maxY = Math.max(maxY, b.y + hy);
      minZ = Math.min(minZ, b.z - hz); maxZ = Math.max(maxZ, b.z + hz);
    }
    if (minX === Infinity) return null;
    return {
      c: [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5],
      h: [(maxX - minX) * 0.5, (maxY - minY) * 0.5, (maxZ - minZ) * 0.5],
    };
  }

  /** Handle size in world units, kept roughly constant on screen. */
  private gizmoScale(c: readonly number[]): number {
    return clamp(Math.hypot(this.camX - c[0], this.camY - c[1], this.camZ - c[2]) * 0.045, 0.5, 6);
  }

  private gizmoActive(): boolean {
    return (this.tool === 'move' || this.tool === 'resize') && this.selectedIndices.size > 0;
  }

  /** Move: arrow segment [p0,p1]; Resize: handle center p0. */
  private handleGeom(hd: GizmoHandle, c: readonly number[], h: readonly number[], s: number): { p0: [number, number, number]; p1: [number, number, number] } {
    const dir: [number, number, number] = [0, 0, 0];
    dir[hd.axis] = hd.sign;
    const start = h[hd.axis] + (this.tool === 'move' ? 0.4 : 0.55) * s;
    const end = start + 2.3 * s;
    return {
      p0: [c[0] + dir[0] * start, c[1] + dir[1] * start, c[2] + dir[2] * start],
      p1: [c[0] + dir[0] * end, c[1] + dir[1] * end, c[2] + dir[2] * end],
    };
  }

  private raySegDist(ray: StudioRay, p0: readonly number[], p1: readonly number[]): number {
    const ux0 = p1[0] - p0[0], uy0 = p1[1] - p0[1], uz0 = p1[2] - p0[2];
    const len = Math.hypot(ux0, uy0, uz0);
    const ux = len > 0 ? ux0 / len : 0, uy = len > 0 ? uy0 / len : 0, uz = len > 0 ? uz0 / len : 0;
    const wx = p0[0] - ray.ox, wy = p0[1] - ray.oy, wz = p0[2] - ray.oz;
    const b = ux * ray.dx + uy * ray.dy + uz * ray.dz;
    const d = ux * wx + uy * wy + uz * wz;
    const e = ray.dx * wx + ray.dy * wy + ray.dz * wz;
    const den = 1 - b * b;
    const sc = clamp(den > 1e-6 ? (b * e - d) / den : 0, 0, len);
    const px = p0[0] + ux * sc, py = p0[1] + uy * sc, pz = p0[2] + uz * sc;
    const t = Math.max(0, (px - ray.ox) * ray.dx + (py - ray.oy) * ray.dy + (pz - ray.oz) * ray.dz);
    return Math.hypot(px - (ray.ox + ray.dx * t), py - (ray.oy + ray.dy * t), pz - (ray.oz + ray.dz * t));
  }

  private pickHandle(ray: StudioRay): GizmoHandle | null {
    if (!this.gizmoActive()) return null;
    const bb = this.selectionBounds();
    if (!bb) return null;
    const s = this.gizmoScale(bb.c);
    let best: GizmoHandle | null = null;
    let bestD = Infinity;
    for (const axis of [0, 1, 2] as const) {
      for (const sign of [1, -1] as const) {
        const hd: GizmoHandle = { axis, sign };
        const g = this.handleGeom(hd, bb.c, bb.h, s);
        const d = this.raySegDist(ray, g.p0, this.tool === 'move' ? g.p1 : g.p0);
        if (d < 0.42 * s && d < bestD) { bestD = d; best = hd; }
      }
    }
    return best;
  }

  /** Parameter along the world axis line through c closest to the mouse ray (null when looking straight down the axis). */
  private axisParam(ray: StudioRay, c: readonly number[], axis: number): number | null {
    const rd = [ray.dx, ray.dy, ray.dz];
    const w = [c[0] - ray.ox, c[1] - ray.oy, c[2] - ray.oz];
    const b = rd[axis];
    const e = rd[0] * w[0] + rd[1] * w[1] + rd[2] * w[2];
    const den = 1 - b * b;
    if (den < 1e-3) return null;
    return (b * e - w[axis]) / den;
  }

  private beginDrag(mode: DragState['mode'], handle: GizmoHandle | null, ray: StudioRay, hitPoint?: [number, number, number]): boolean {
    const before = new Map<number, SerializedBrick>();
    for (const idx of this.selectedIndices) if (this.bricks[idx]) before.set(idx, { ...this.bricks[idx] });
    if (before.size === 0) return false;
    let startS = 0;
    if (handle) {
      const bb = this.selectionBounds();
      const sp = bb ? this.axisParam(ray, bb.c, handle.axis) : null;
      if (sp === null || !bb) return false;
      startS = sp;
      this.dragAxisOrigin = bb.c;
    }
    this.drag = {
      mode, handle, startS,
      startX: hitPoint ? hitPoint[0] : 0,
      startZ: hitPoint ? hitPoint[2] : 0,
      planeY: hitPoint ? hitPoint[1] : 0,
      before,
    };
    this.canvas.style.cursor = 'grabbing';
    return true;
  }

  private applyDrag(ray: StudioRay): void {
    const dr = this.drag;
    if (!dr) return;
    let info = '';
    if (dr.mode === 'plane') {
      if (Math.abs(ray.dy) < 1e-4) return;
      const t = (dr.planeY - ray.oy) / ray.dy;
      if (t <= 0) return;
      const dx = this.snap(ray.ox + ray.dx * t - dr.startX);
      const dz = this.snap(ray.oz + ray.dz * t - dr.startZ);
      for (const [idx, b0] of dr.before) {
        const b = this.bricks[idx];
        if (!b) continue;
        b.x = clamp(b0.x + dx, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
        b.z = clamp(b0.z + dz, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
      }
      info = 'Move X ' + (dx >= 0 ? '+' : '') + dx + ' · Z ' + (dz >= 0 ? '+' : '') + dz;
    } else if (dr.handle) {
      const sNow = this.axisParam(ray, this.dragAxisOrigin, dr.handle.axis);
      if (sNow === null) return;
      const axis = dr.handle.axis;
      const key = (['x', 'y', 'z'] as const)[axis];
      const label = 'XYZ'[axis];
      if (dr.mode === 'move') {
        const delta = this.snap(sNow - dr.startS);
        const lo = axis === 1 ? STUDIO_MIN_Y : STUDIO_MIN_XZ;
        const hi = axis === 1 ? STUDIO_MAX_Y : STUDIO_MAX_XZ;
        for (const [idx, b0] of dr.before) {
          const b = this.bricks[idx];
          if (b) b[key] = clamp(b0[key] + delta, lo, hi);
        }
        info = 'Move ' + label + ' ' + (delta >= 0 ? '+' : '') + delta;
      } else {
        const raw = (sNow - dr.startS) * dr.handle.sign;
        let shown = 0;
        for (const [idx, b0] of dr.before) {
          const b = this.bricks[idx];
          if (!b) continue;
          const rotOdd = ((b0.rotY || 0) & 1) !== 0;
          const sKey = axis === 1 ? 'sy' : (axis === 0) !== rotOdd ? 'sx' : 'sz';
          const size = Math.max(Math.min(this.snapGrid, 1), this.snap(b0[sKey] + raw));
          const grown = size - b0[sKey];
          b[sKey] = size;
          b[key] = b0[key] + dr.handle.sign * grown * 0.5; // grow only the dragged face
          shown = size;
        }
        info = 'Resize ' + label + ' → ' + shown;
      }
    }
    if (info !== this.dragInfo) {
      this.dragInfo = info;
      this.worldDirty = true;
      this.onChange();
    }
  }

  private endDrag(): void {
    const dr = this.drag;
    this.drag = null;
    this.canvas.style.cursor = '';
    if (!dr) return;
    const entries: Array<{ idx: number; before: SerializedBrick; after: SerializedBrick }> = [];
    for (const [idx, b0] of dr.before) {
      const b = this.bricks[idx];
      if (b && (b.x !== b0.x || b.y !== b0.y || b.z !== b0.z || b.sx !== b0.sx || b.sy !== b0.sy || b.sz !== b0.sz)) {
        entries.push({ idx, before: b0, after: { ...b } });
      }
    }
    this.dragInfo = '';
    if (entries.length > 0) {
      this.pushDelta({ kind: 'modify', entries });
      this.markDirty();
    } else {
      this.onChange();
    }
  }

  private drawBoxEdges(s: SerializedBrick, rgb: readonly number[], t: number, pad: number): void {
    const rotOdd = ((s.rotY || 0) & 1) !== 0;
    const hx = (rotOdd ? s.sz : s.sx) * 0.5 + pad;
    const hy = s.sy * 0.5 + pad;
    const hz = (rotOdd ? s.sx : s.sz) * 0.5 + pad;
    const r = rgb[0], g = rgb[1], b = rgb[2];
    for (const a of [-1, 1]) for (const c of [-1, 1]) {
      this.batches.pushBrick(true, s.x + a * hx, s.y, s.z + c * hz, 0, 0, 0, t, hy * 2 + t, t, r, g, b, 1.0, MAT_NEON);
      this.batches.pushBrick(true, s.x, s.y + a * hy, s.z + c * hz, 0, 0, 0, hx * 2 + t, t, t, r, g, b, 1.0, MAT_NEON);
      this.batches.pushBrick(true, s.x + c * hx, s.y + a * hy, s.z, 0, 0, 0, t, t, hz * 2 + t, r, g, b, 1.0, MAT_NEON);
    }
  }

  private drawGizmo(): void {
    if (!this.gizmoActive()) return;
    const bb = this.selectionBounds();
    if (!bb) return;
    const s = this.gizmoScale(bb.c);
    const HP = Math.PI * 0.5;
    const active = this.drag?.handle ?? this.hoverHandle;
    for (const axis of [0, 1, 2] as const) {
      for (const sign of [1, -1] as const) {
        const lit = !!active && active.axis === axis && active.sign === sign;
        const rgb = lit ? HOVER_RGB : AXIS_RGB[axis];
        const geo = this.handleGeom({ axis, sign }, bb.c, bb.h, s);
        if (this.tool === 'resize') {
          const d = (lit ? 0.62 : 0.52) * s;
          this.batches.pushProp(PROP_SPHERE, geo.p0[0], geo.p0[1], geo.p0[2], 0, 0, 0, d, d, d, rgb[0], rgb[1], rgb[2], MAT_NEON);
          continue;
        }
        // orient the meshes' +Y along the arrow direction
        const rx = axis === 2 ? sign * HP : axis === 1 && sign < 0 ? Math.PI : 0;
        const rz = axis === 0 ? -sign * HP : 0;
        const dirv = [0, 0, 0];
        dirv[axis] = sign;
        const shaftLen = 1.6 * s;
        const w = (lit ? 0.2 : 0.15) * s;
        const mid = shaftLen * 0.5;
        this.batches.pushProp(PROP_CYL, geo.p0[0] + dirv[0] * mid, geo.p0[1] + dirv[1] * mid, geo.p0[2] + dirv[2] * mid, rx, 0, rz, w, shaftLen, w, rgb[0], rgb[1], rgb[2], MAT_NEON);
        const coneH = 0.7 * s;
        const kd = shaftLen + coneH * 0.5;
        const kw = (lit ? 0.62 : 0.52) * s;
        this.batches.pushProp(PROP_CONE, geo.p0[0] + dirv[0] * kd, geo.p0[1] + dirv[1] * kd, geo.p0[2] + dirv[2] * kd, rx, 0, rz, kw, coneH, kw, rgb[0], rgb[1], rgb[2], MAT_NEON);
      }
    }
  }

  private placePartAt(x: number, y: number, z: number): void {
    const def = STUDIO_PARTS.find((p) => p.id === this.partKind) || STUDIO_PARTS[0];
    if (this.bricks.length >= MAX_STUDIO_BRICKS - 8) return;
    const cx = clamp(x, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
    const cy = clamp(y, STUDIO_MIN_Y, STUDIO_MAX_Y);
    const cz = clamp(z, STUDIO_MIN_XZ, STUDIO_MAX_XZ);
    const startIdx = this.bricks.length;
    const added: SerializedBrick[] = [];
    const push = (b: SerializedBrick) => { this.bricks.push(b); added.push({ ...b }); };

    if (def.id === 'prefab_tree') {
      push({ x: cx, y: cy + 3, z: cz, sx: 2, sy: 6, sz: 2, colorIdx: 16, mat: MAT_STUDDED, flags: BF_SOLID });
      push({ x: cx, y: cy + 7.5, z: cz, sx: 7, sy: 3, sz: 7, colorIdx: 7, mat: MAT_STUDDED, flags: BF_SOLID });
      push({ x: cx, y: cy + 10, z: cz, sx: 4.5, sy: 2.5, sz: 4.5, colorIdx: 2, mat: MAT_STUDDED, flags: BF_SOLID });
    } else if (def.id === 'prefab_tower') {
      push({ x: cx, y: cy + 0.5, z: cz, sx: 10, sy: 1, sz: 10, colorIdx: 10, mat: MAT_STUDDED, flags: BF_SOLID | BF_DESTRUCTIBLE });
      for (const ox of [-4, 4]) for (const oz of [-4, 4]) {
        push({ x: cx + ox, y: cy + 5, z: cz + oz, sx: 2, sy: 8, sz: 2, colorIdx: this.colorIdx, mat: MAT_STUDDED, flags: BF_SOLID | BF_DESTRUCTIBLE });
      }
      push({ x: cx, y: cy + 9.5, z: cz, sx: 11, sy: 1, sz: 11, colorIdx: this.colorIdx, mat: MAT_STUDDED, flags: BF_SOLID | BF_DESTRUCTIBLE });
      push({ x: cx, y: cy + 5, z: cz + 5.2, sx: 2, sy: 9, sz: 1, colorIdx: 12, mat: MAT_TRUSS, flags: BF_TRUSS });
    } else {
      const col = (def.id === 'brick' || def.id === 'wedge' || def.id === 'smooth' || def.id === 'neon' || def.id === 'destructible') ? this.colorIdx : def.defaultColor;
      push({
        x: cx, y: cy + def.size[1] * 0.5, z: cz,
        sx: def.size[0], sy: def.size[1], sz: def.size[2],
        colorIdx: col,
        mat: def.mat,
        flags: def.flags,
        shape: def.shape ?? SHAPE_BOX,
        rotY: this.placeRotY,
        moveAxis: def.moveAxis,
        moveAmp: def.moveAxis ? 6 : undefined,
        moveFreq: def.moveAxis ? 1.6 : undefined,
      });
    }
    this.pushDelta({ kind: 'add', startIdx, bricks: added });
    this.selectedIdx = this.bricks.length - 1;
    this.markDirty();
  }

  private bindEvents(): void {
    this.canvas.addEventListener('mousedown', this.onDown);
    this.canvas.addEventListener('contextmenu', this.onCtx);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('mousemove', this.onMove);
    window.addEventListener('mouseup', this.onUp);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('resize', this.onResize);
  }

  private onCtx = (e: MouseEvent) => e.preventDefault();
  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (e.shiftKey) {
      this.flySpeed = clamp(this.flySpeed - e.deltaY * 0.02, 6, 90);
      this.onChange();
      return;
    }
    // dolly the camera along its view direction (Roblox Studio style zoom); Shift+wheel changes fly speed
    const step = -e.deltaY * 0.025 * Math.max(1, this.flySpeed / 22);
    if (this.orbitTarget) {
      this.placeCameraOnOrbit(clamp(this.orbitDistance() - step, 2, 600));
      return;
    }
    this.camX += -Math.sin(this.camYaw) * Math.cos(this.camPitch) * step;
    this.camY += Math.sin(this.camPitch) * step;
    this.camZ += -Math.cos(this.camYaw) * Math.cos(this.camPitch) * step;
  };

  private onDown = (e: MouseEvent) => {
    if (e.button === 2) {
      this.rightDrag = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      return;
    }
    if (e.button !== 0) return;
    const ray = this.screenRay(e.clientX, e.clientY);
    const handle = this.pickHandle(ray);
    if (handle && this.beginDrag(this.tool === 'resize' ? 'resize' : 'move', handle, ray)) return;
    const hit = this.raycastBricks(ray);
    // grab an already-selected part and slide it across its ground plane
    if (hit && !e.shiftKey && (this.tool === 'select' || this.tool === 'move') && this.selectedIndices.has(hit.idx)) {
      const hp: [number, number, number] = [ray.ox + ray.dx * hit.t, ray.oy + ray.dy * hit.t, ray.oz + ray.dz * hit.t];
      if (this.beginDrag('plane', null, ray, hp)) return;
    }

    if (this.tool === 'place') {
      if (hit) {
        const hx = ray.ox + ray.dx * hit.t;
        const hy = ray.oy + ray.dy * hit.t;
        const hz = ray.oz + ray.dz * hit.t;
        this.placePartAt(this.snap(hx), this.snap(hy), this.snap(hz));
      } else if (ray.dy < -0.02) {
        const t = -ray.oy / ray.dy;
        this.placePartAt(this.snap(ray.ox + ray.dx * t), 0, this.snap(ray.oz + ray.dz * t));
      }
    } else if (this.tool === 'select' || this.tool === 'move' || this.tool === 'resize' || this.tool === 'boxfill') {
      if (hit) {
        if (e.shiftKey) {
          if (this.selectedIndices.has(hit.idx)) this.selectedIndices.delete(hit.idx);
          else this.selectedIndices.add(hit.idx);
        } else {
          this.selectedIdx = hit.idx;
        }
      } else if (!e.shiftKey) {
        this.selectedIndices.clear();
      }
      this.onChange();
    } else if (this.tool === 'paint' && hit) {
      this.selectedIdx = hit.idx;
      this.paintSelected(this.colorIdx);
    } else if (this.tool === 'delete' && hit) {
      this.selectedIdx = hit.idx;
      this.deleteSelected();
    }
  };

  private onMove = (e: MouseEvent) => {
    if (this.rightDrag) {
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      const dist = this.orbitDistance();
      this.camYaw -= dx * 0.0055;
      this.camPitch = clamp(this.camPitch - dy * 0.0045, -1.4, 1.4);
      if (this.orbitTarget) this.placeCameraOnOrbit(dist); // orbit around the focused part
      return;
    }
    if (this.drag) {
      this.applyDrag(this.screenRay(e.clientX, e.clientY));
      return;
    }
    const rectH = this.canvas.getBoundingClientRect();
    const inside = e.clientX >= rectH.left && e.clientX <= rectH.right && e.clientY >= rectH.top && e.clientY <= rectH.bottom;
    if (inside && this.tool !== 'place') {
      const ray = this.screenRay(e.clientX, e.clientY);
      this.hoverHandle = this.pickHandle(ray);
      this.hoverIdx = this.hoverHandle ? -1 : (this.raycastBricks(ray)?.idx ?? -1);
      this.canvas.style.cursor = this.hoverHandle ? 'grab'
        : (this.hoverIdx >= 0 && this.selectedIndices.has(this.hoverIdx) && (this.tool === 'select' || this.tool === 'move')) ? 'move' : '';
    } else {
      this.hoverHandle = null;
      this.hoverIdx = -1;
    }
    if (this.tool === 'place') {
      const rect = this.canvas.getBoundingClientRect();
      if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
        const ray = this.screenRay(e.clientX, e.clientY);
        const hit = this.raycastBricks(ray);
        if (hit) {
          this.ghostPos = [this.snap(ray.ox + ray.dx * hit.t), this.snap(ray.oy + ray.dy * hit.t), this.snap(ray.oz + ray.dz * hit.t)];
        } else {
          this.ghostPos = null;
        }
      } else {
        this.ghostPos = null;
      }
    } else {
      this.ghostPos = null;
    }
  };

  private onUp = (e: MouseEvent) => {
    if (e.button === 2) this.rightDrag = false;
    if (e.button === 0 && this.drag) this.endDrag();
  };

  private onKeyDown = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); this.undo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') { e.preventDefault(); this.redo(); return; }
    if (e.code === 'KeyF') { e.preventDefault(); this.focusSelected(); return; }
    if (e.code === 'KeyR') { e.preventDefault(); this.rotateSelected(); return; }
    if (e.code === 'Delete' || e.code === 'Backspace') { this.deleteSelected(); return; }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyD') { e.preventDefault(); this.duplicateSelected(); return; }
    if (e.code === 'Escape') { this.selectedIndices.clear(); this.onChange(); return; }
    if (!e.ctrlKey && !e.metaKey && /^Digit[1-7]$/.test(e.code)) {
      this.tool = STUDIO_TOOL_KEYS[Number(e.code.slice(5)) - 1];
      this.hoverHandle = null;
      this.onChange();
      return;
    }
    if (e.code.startsWith('Arrow') && this.selectedIndices.size > 0) {
      e.preventDefault();
      // camera-relative nudge: Up/Down = away from / toward the camera (Shift: vertical), Left/Right = sideways
      const fX = -Math.sin(this.camYaw), fZ = -Math.cos(this.camYaw);
      const fwd: [number, number] = Math.abs(fX) > Math.abs(fZ) ? [Math.sign(fX), 0] : [0, Math.sign(fZ)];
      const right: [number, number] = [-fwd[1], fwd[0]];
      if (e.shiftKey && (e.code === 'ArrowUp' || e.code === 'ArrowDown')) this.nudgeSelected(0, e.code === 'ArrowUp' ? 1 : -1, 0);
      else if (e.code === 'ArrowUp') this.nudgeSelected(fwd[0], 0, fwd[1]);
      else if (e.code === 'ArrowDown') this.nudgeSelected(-fwd[0], 0, -fwd[1]);
      else if (e.code === 'ArrowRight') this.nudgeSelected(-right[0], 0, -right[1]);
      else if (e.code === 'ArrowLeft') this.nudgeSelected(right[0], 0, right[1]);
      return;
    }
    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent) => this.keys.delete(e.code);

  private onResize = () => {
    if (this.disposed || !this.renderer) return;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, Math.round((rect.width || 900) * dpr));
    const h = Math.max(240, Math.round((rect.height || 540) * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.renderer.resize(w, h);
    }
  };

  private syncWorldFromBricks(): void {
    this.world.resetPools();
    for (let i = 0; i < this.bricks.length; i++) {
      const b = this.bricks[i];
      const rgb = getBrickRGB(b.colorIdx);
      const idx = this.world.addBrick(b.x, b.y, b.z, b.sx, b.sy, b.sz, rgb[0], rgb[1], rgb[2], b.mat, b.flags, b.alpha ?? 1, b.param ?? 0);
      if (idx >= 0) {
        if (b.shape === SHAPE_WEDGE) this.world.bShape[idx] = SHAPE_WEDGE;
        if (b.rotY) this.world.setBrickRotation(idx, b.rotY);
      }
    }
    this.worldDirty = false;
  }

  private loop = (nowMs: number) => {
    if (this.disposed) return;
    const dt = Math.min((nowMs - this.lastMs) / 1000, 0.05);
    this.lastMs = nowMs;

    const fX = -Math.sin(this.camYaw) * Math.cos(this.camPitch);
    const fY = Math.sin(this.camPitch);
    const fZ = -Math.cos(this.camYaw) * Math.cos(this.camPitch);
    const rX = Math.cos(this.camYaw);
    const rZ = -Math.sin(this.camYaw);

    let fwd = 0, right = 0, up = 0;
    if (this.keys.has('KeyW')) fwd += 1;
    if (this.keys.has('KeyS')) fwd -= 1;
    if (this.keys.has('KeyD')) right += 1;
    if (this.keys.has('KeyA')) right -= 1;
    if (this.keys.has('KeyE')) up += 1;
    if (this.keys.has('KeyQ')) up -= 1;

    if (this.orbitTarget && (fwd !== 0 || right !== 0 || up !== 0)) {
      this.orbitTarget = null; // flying hands the camera back to free-look
      this.onChange();
    }
    const spd = this.flySpeed * dt;
    this.camX += (fX * fwd + rX * right) * spd;
    this.camY += (fY * fwd + up) * spd;
    this.camZ += (fZ * fwd + rZ * right) * spd;

    if (this.renderer) {
      if (this.worldDirty) this.syncWorldFromBricks();
      this.world.simTime = nowMs / 1000;

      const aspect = (this.canvas.width || 900) / Math.max(1, this.canvas.height || 540);
      mat4Perspective(this.projMat, (60 * Math.PI) / 180, aspect, 0.3, 640, this.renderer.zeroToOneDepth);
      mat4LookAt(this.viewMat, this.camX, this.camY, this.camZ, this.camX + fX * 10, this.camY + fY * 10, this.camZ + fZ * 10, 0, 1, 0);
      mat4Multiply(this.viewProjMat, this.projMat, this.viewMat);
      mat4Invert(this.invViewProjMat, this.viewProjMat);

      this.batches.buildFromWorld(this.world, -1, this.viewProjMat);

      // SelectionBox wireframe around selected brick(s) (cap wireframe overlays at 24 for speed)
      let shownSel = 0;
      for (const idx of this.selectedIndices) {
        if (shownSel >= 24) break;
        const sb = this.bricks[idx];
        if (!sb) continue;
        shownSel++;
        this.drawBoxEdges(sb, [0.10, 0.92, 1.0], 0.2, 0.14);
      }
      // hover highlight: tool-tinted outline of the part under the cursor
      const hb = this.hoverIdx >= 0 && !this.drag && !this.selectedIndices.has(this.hoverIdx) ? this.bricks[this.hoverIdx] : undefined;
      if (hb) {
        const tint = this.tool === 'delete' ? [1.0, 0.25, 0.2] : this.tool === 'paint' ? getBrickRGB(this.colorIdx) : [0.95, 0.97, 1.0];
        this.drawBoxEdges(hb, tint, 0.1, 0.08);
      }
      this.drawGizmo();

      if (this.ghostPos && this.tool === 'place') {
        const def = STUDIO_PARTS.find((p) => p.id === this.partKind) || STUDIO_PARTS[0];
        const ghostRy = this.placeRotY * (Math.PI * 0.5);
        if (def.shape === SHAPE_WEDGE) {
          this.batches.pushWedge(
            false,
            this.ghostPos[0], this.ghostPos[1] + def.size[1] * 0.5, this.ghostPos[2],
            ghostRy, def.size[0], def.size[1], def.size[2],
            0.25, 0.95, 0.45, 0.42, MAT_NEON
          );
        } else {
          this.batches.pushBrick(
            false,
            this.ghostPos[0], this.ghostPos[1] + def.size[1] * 0.5, this.ghostPos[2],
            0, ghostRy, 0, def.size[0], def.size[1], def.size[2],
            0.25, 0.95, 0.45, 0.42, MAT_NEON
          );
        }
      }

      mat4LookAt(this.lightViewMat, 55, 95, 50, 0, 4, 0, 0, 1, 0);
      mat4Ortho(this.lightProjMat, -90, 90, -90, 90, 5, 240, this.renderer.zeroToOneDepth);
      mat4Multiply(this.lightViewProjMat, this.lightProjMat, this.lightViewMat);

      this.renderer.render(this.viewProjMat, this.invViewProjMat, this.lightViewProjMat, this.camX, this.camY, this.camZ, this.world.simTime, this.batches);
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.canvas.removeEventListener('mousedown', this.onDown);
    this.canvas.removeEventListener('contextmenu', this.onCtx);
    this.canvas.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('mousemove', this.onMove);
    window.removeEventListener('mouseup', this.onUp);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('resize', this.onResize);
    this.renderer?.dispose();
    this.renderer = null;
  }
}

export const BloxStudioEngine = RoadblocksStudioEngine;
