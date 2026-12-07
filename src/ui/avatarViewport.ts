// Live Interactive 3D R6 Avatar Customizer Viewport.
// Powered by the real engine (WebGL2FallbackRenderer + RenderBatches), supporting
// click-drag rotation and Idle / Wave / Sword Ready poses, with strict zero-leak dispose().
// Shares a single pooled WorldState + RenderBatches across instances and pauses rAF when idle.

import { WebGL2FallbackRenderer } from '../engine/rendererWebGL2';
import { RenderBatches } from '../engine/instanceBuilder';
import { WorldState, MODE_HUB, MAT_STUDDED, MAT_SMOOTH, BF_SOLID } from '../engine/physics';
import { mat4Perspective, mat4LookAt, mat4Ortho, mat4Multiply, mat4Invert, clamp } from '../engine/math';
import { BRICK_COLOR } from '../engine/colors';
import type { AvatarConfig } from '../engine/avatar';

export type AvatarPose = 'idle' | 'wave' | 'sword';

export interface AvatarViewportOptions {
  onAutoSpinChange?: (enabled: boolean) => void;
}

// Shared lightweight preview pool: avoids allocating 23 MiB of 65k-brick TypedArrays per instance,
// and releases back to GC when the last active AvatarViewport disposes.
let sharedWorld: WorldState | null = null;
let sharedBatches: RenderBatches | null = null;
let activeViewportCount = 0;
let lastStagedOwner: AvatarViewport | null = null;

function acquireSharedPool(): { world: WorldState; batches: RenderBatches } {
  if (!sharedWorld) sharedWorld = new WorldState();
  if (!sharedBatches) sharedBatches = new RenderBatches();
  return { world: sharedWorld, batches: sharedBatches };
}

function releaseSharedPool(): void {
  if (activeViewportCount <= 0) {
    activeViewportCount = 0;
    sharedWorld = null;
    sharedBatches = null;
    lastStagedOwner = null;
  }
}

export class AvatarViewport {
  private canvas: HTMLCanvasElement;
  private renderer: WebGL2FallbackRenderer | null = null;
  private avatarConfig: AvatarConfig;
  private customPixels: number[] | null = null;
  private avatarDirty = true;

  private readonly projMat = new Float32Array(16);
  private readonly viewMat = new Float32Array(16);
  private readonly viewProjMat = new Float32Array(16);
  private readonly invViewProjMat = new Float32Array(16);
  private readonly lightViewMat = new Float32Array(16);
  private readonly lightProjMat = new Float32Array(16);
  private readonly lightViewProjMat = new Float32Array(16);

  private yaw = 0.32;
  private pitch = 0.14;
  private autoSpin = true;
  private onAutoSpinChange: ((enabled: boolean) => void) | null = null;
  private dragging = false;
  private activePointerId: number | null = null;
  private lastX = 0;
  private lastY = 0;
  private pose: AvatarPose = 'idle';
  private rafId = 0;
  private needsRender = true;
  private startMs = performance.now();
  private disposed = false;
  private contextLost = false;
  private resizeObs: ResizeObserver | null = null;

  private static prefersReducedMotion(): boolean {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  constructor(
    canvas: HTMLCanvasElement,
    initialAvatar: AvatarConfig,
    customPixels?: number[] | null,
    options?: AvatarViewportOptions
  ) {
    this.canvas = canvas;
    this.avatarConfig = { ...initialAvatar };
    this.customPixels = customPixels ? [...customPixels] : null;
    this.onAutoSpinChange = options?.onAutoSpinChange ?? null;
    this.autoSpin = !AvatarViewport.prefersReducedMotion();
    this.init();
    activeViewportCount++;
    this.bindEvents();
    this.requestRender();
  }

  private stageSharedWorld(world: WorldState): void {
    if (lastStagedOwner !== this) {
      world.resetPools();
      world.mode = MODE_HUB;
      world.pConnected.fill(0);
      world.pAlive.fill(0);
      // Classic sunlit studded baseplate + display pedestal
      world.addBrick(0, -1.0, 0, 36, 2.0, 36, BRICK_COLOR.BRIGHT_GREEN[0], BRICK_COLOR.BRIGHT_GREEN[1], BRICK_COLOR.BRIGHT_GREEN[2], MAT_STUDDED, BF_SOLID);
      world.addBrick(0, 0.15, 0, 6.4, 0.4, 6.4, BRICK_COLOR.LIGHT_STONE_GREY[0], BRICK_COLOR.LIGHT_STONE_GREY[1], BRICK_COLOR.LIGHT_STONE_GREY[2], MAT_STUDDED, BF_SOLID);
      world.addBrick(0, 0.45, 0, 4.4, 0.25, 4.4, BRICK_COLOR.MED_STONE_GREY[0], BRICK_COLOR.MED_STONE_GREY[1], BRICK_COLOR.MED_STONE_GREY[2], MAT_SMOOTH, BF_SOLID);

      world.pConnected[0] = 1;
      world.pAlive[0] = 1;
      world.pPosX[0] = 0;
      world.pPosY[0] = 0.58;
      world.pPosZ[0] = 0;
      world.pGrounded[0] = 1;
      world.pSquashY[0] = 1;
      this.avatarDirty = true;
      lastStagedOwner = this;
    }

    if (this.avatarDirty) {
      world.setPlayerAvatar(0, this.avatarConfig);
      world.setPlayerCustomTShirt(0, this.customPixels);
      this.avatarDirty = false;
    }
  }

  private init(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(240, Math.round((rect.width || 380) * dpr));
    const h = Math.max(240, Math.round((rect.height || 380) * dpr));
    this.canvas.width = w;
    this.canvas.height = h;
    this.renderer = WebGL2FallbackRenderer.create(this.canvas, false);
    if (!this.renderer) {
      throw new Error('WebGL2 context unavailable for AvatarViewport');
    }
    this.renderer.resize(w, h);
  }

  private isContinuous(): boolean {
    return this.autoSpin || this.dragging || this.pose !== 'idle';
  }

  public requestRender(): void {
    if (this.disposed || this.contextLost) return;
    this.needsRender = true;
    if (this.rafId === 0) {
      this.rafId = requestAnimationFrame(this.loop);
    }
  }

  public setAvatar(cfg: AvatarConfig, customPixels?: number[] | null): void {
    this.avatarConfig = { ...cfg };
    this.customPixels = customPixels ? [...customPixels] : null;
    this.avatarDirty = true;
    this.requestRender();
  }

  public setPose(pose: AvatarPose): void {
    this.pose = pose;
    this.requestRender();
  }

  public setOnAutoSpinChange(cb: ((enabled: boolean) => void) | null): void {
    this.onAutoSpinChange = cb;
  }

  private updateAutoSpin(enabled: boolean): void {
    if (this.autoSpin === enabled) return;
    this.autoSpin = enabled;
    this.onAutoSpinChange?.(enabled);
  }

  public setAutoSpin(enabled: boolean): void {
    this.updateAutoSpin(enabled);
    this.requestRender();
  }

  public isAutoSpin(): boolean {
    return this.autoSpin;
  }

  public resetView(): void {
    this.yaw = 0.32;
    this.pitch = 0.14;
    this.updateAutoSpin(!AvatarViewport.prefersReducedMotion());
    this.requestRender();
  }

  private bindEvents(): void {
    this.canvas.style.touchAction = 'none';
    if (!this.canvas.hasAttribute('tabindex')) {
      this.canvas.setAttribute('tabindex', '0');
    }
    if (!this.canvas.hasAttribute('aria-label')) {
      this.canvas.setAttribute('aria-label', '3D avatar preview. Use Left and Right arrow keys to rotate.');
    }
    this.canvas.addEventListener('pointerdown', this.onDown);
    this.canvas.addEventListener('pointermove', this.onMove);
    this.canvas.addEventListener('pointerup', this.onUp);
    this.canvas.addEventListener('pointercancel', this.onUp);
    this.canvas.addEventListener('keydown', this.onKeyDown);
    this.canvas.addEventListener('webglcontextlost', this.onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    window.addEventListener('resize', this.onResize);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver(() => this.onResize());
      this.resizeObs.observe(this.canvas);
    }
  }

  private onContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  };

  private onContextRestored = (): void => {
    if (this.disposed) return;
    this.contextLost = false;
    try {
      this.renderer?.dispose();
      this.renderer = null;
      this.init();
      this.avatarDirty = true;
      lastStagedOwner = null;
      this.requestRender();
    } catch {
      this.contextLost = true;
    }
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      this.yaw -= 0.22;
      this.updateAutoSpin(false);
      this.requestRender();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      this.yaw += 0.22;
      this.updateAutoSpin(false);
      this.requestRender();
    }
  };

  private onDown = (e: PointerEvent): void => {
    this.dragging = true;
    this.activePointerId = e.pointerId;
    this.updateAutoSpin(false);
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without an active pointer
    }
    this.requestRender();
  };

  private onMove = (e: PointerEvent): void => {
    if (!this.dragging || (this.activePointerId !== null && e.pointerId !== this.activePointerId)) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.yaw += dx * 0.012;
    this.pitch = clamp(this.pitch + dy * 0.008, -0.35, 0.72);
    this.requestRender();
  };

  private onUp = (e: PointerEvent): void => {
    if (this.activePointerId !== null && e.pointerId !== this.activePointerId) return;
    this.dragging = false;
    this.activePointerId = null;
    try {
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore if pointer capture already released
    }
    this.requestRender();
  };

  private onResize = (): void => {
    if (this.disposed || !this.renderer) return;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(200, Math.round((rect.width || 360) * dpr));
    const h = Math.max(200, Math.round((rect.height || 360) * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.renderer.resize(w, h);
      this.requestRender();
    }
  };

  private loop = (nowMs: number): void => {
    this.rafId = 0;
    if (this.disposed) return;

    const continuous = this.isContinuous();
    if (!continuous && !this.needsRender) return;
    this.needsRender = false;

    const { world, batches } = acquireSharedPool();
    this.stageSharedWorld(world);

    const t = (nowMs - this.startMs) / 1000;
    world.simTime = t;
    if (this.autoSpin) {
      this.yaw = 0.25 + Math.sin(t * 0.55) * 0.45;
    }
    world.pYaw[0] = this.yaw;

    // Apply pose animation
    if (this.pose === 'idle') {
      world.pGrounded[0] = 1;
      world.pClimbing[0] = 0;
      world.pToolSlot[0] = 0;
      world.pVelX[0] = 0;
      world.pVelZ[0] = 0;
      world.pSwingTimer[0] = 0;
      world.pLungeTimer[0] = 0;
      world.pAnimPhase[0] = 0;
    } else if (this.pose === 'wave') {
      world.pGrounded[0] = 0; // raises classic R6 arms happily!
      world.pClimbing[0] = 1;
      world.pToolSlot[0] = 0;
      world.pAnimPhase[0] = t * 4.2;
      world.pSwingTimer[0] = 0;
    } else {
      // Sword Ready pose
      world.pGrounded[0] = 1;
      world.pClimbing[0] = 0;
      world.pToolSlot[0] = 1;
      world.pVelX[0] = 3.5;
      world.pVelZ[0] = 0;
      world.pAnimPhase[0] = t * 2.2;
      world.pSwingTimer[0] = (Math.sin(t * 2.5) > 0.7) ? 0.14 : 0;
    }

    if (this.renderer) {
      const aspect = (this.canvas.width || 360) / Math.max(1, this.canvas.height || 360);
      mat4Perspective(this.projMat, (46 * Math.PI) / 180, aspect, 0.2, 120.0, this.renderer.zeroToOneDepth);
      const dist = 10.4;
      const ex = Math.sin(0.08) * dist * Math.cos(this.pitch);
      const ey = 4.15 + Math.sin(this.pitch) * dist * 0.65;
      const ez = Math.cos(0.08) * dist * Math.cos(this.pitch);
      mat4LookAt(this.viewMat, ex, ey, ez, 0, 3.65, 0, 0, 1, 0);
      mat4Multiply(this.viewProjMat, this.projMat, this.viewMat);
      mat4Invert(this.invViewProjMat, this.viewProjMat);

      mat4LookAt(this.lightViewMat, 12, 24, 14, 0, 2, 0, 0, 1, 0);
      mat4Ortho(this.lightProjMat, -12, 12, -12, 12, 2, 60, this.renderer.zeroToOneDepth);
      mat4Multiply(this.lightViewProjMat, this.lightProjMat, this.lightViewMat);

      batches.buildFromWorld(world, -1);
      this.renderer.render(
        this.viewProjMat,
        this.invViewProjMat,
        this.lightViewProjMat,
        ex, ey, ez,
        t,
        batches
      );
    }

    if (continuous || this.needsRender) {
      this.rafId = requestAnimationFrame(this.loop);
    }
  };

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointercancel', this.onUp);
    this.canvas.removeEventListener('keydown', this.onKeyDown);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    window.removeEventListener('resize', this.onResize);
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    this.renderer?.dispose();
    this.renderer = null;
    if (lastStagedOwner === this) lastStagedOwner = null;
    activeViewportCount = Math.max(0, activeViewportCount - 1);
    releaseSharedPool();
  }
}
