// Live Interactive 3D R6 Avatar Customizer Viewport.
// Powered by the real engine (WebGL2FallbackRenderer + RenderBatches), supporting
// click-drag rotation and Idle / Wave / Sword Ready poses, with strict zero-leak dispose().

import { WebGL2FallbackRenderer } from '../engine/rendererWebGL2';
import { RenderBatches } from '../engine/instanceBuilder';
import { WorldState, MODE_HUB, MAT_STUDDED, MAT_SMOOTH, BF_SOLID } from '../engine/physics';
import { mat4Perspective, mat4LookAt, mat4Ortho, mat4Multiply, mat4Invert, clamp } from '../engine/math';
import { BRICK_COLOR } from '../engine/colors';
import type { AvatarConfig } from '../engine/avatar';

export type AvatarPose = 'idle' | 'wave' | 'sword';

export class AvatarViewport {
  private canvas: HTMLCanvasElement;
  private renderer: WebGL2FallbackRenderer | null = null;
  private readonly world = new WorldState();
  private readonly batches = new RenderBatches();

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
  private dragging = false;
  private activePointerId: number | null = null;
  private lastX = 0;
  private lastY = 0;
  private pose: AvatarPose = 'idle';
  private rafId = 0;
  private startMs = performance.now();
  private disposed = false;

  constructor(canvas: HTMLCanvasElement, initialAvatar: AvatarConfig, customPixels?: number[] | null) {
    this.canvas = canvas;
    this.setupPedestal();
    this.setAvatar(initialAvatar, customPixels);
    this.init();
    this.bindEvents();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private setupPedestal(): void {
    this.world.resetPools();
    this.world.mode = MODE_HUB;
    this.world.pConnected.fill(0);
    this.world.pAlive.fill(0);
    // Classic sunlit studded baseplate + display pedestal
    this.world.addBrick(0, -1.0, 0, 36, 2.0, 36, BRICK_COLOR.BRIGHT_GREEN[0], BRICK_COLOR.BRIGHT_GREEN[1], BRICK_COLOR.BRIGHT_GREEN[2], MAT_STUDDED, BF_SOLID);
    this.world.addBrick(0, 0.15, 0, 6.4, 0.4, 6.4, BRICK_COLOR.LIGHT_STONE_GREY[0], BRICK_COLOR.LIGHT_STONE_GREY[1], BRICK_COLOR.LIGHT_STONE_GREY[2], MAT_STUDDED, BF_SOLID);
    this.world.addBrick(0, 0.45, 0, 4.4, 0.25, 4.4, BRICK_COLOR.MED_STONE_GREY[0], BRICK_COLOR.MED_STONE_GREY[1], BRICK_COLOR.MED_STONE_GREY[2], MAT_SMOOTH, BF_SOLID);

    this.world.pConnected[0] = 1;
    this.world.pAlive[0] = 1;
    this.world.pPosX[0] = 0;
    this.world.pPosY[0] = 0.58;
    this.world.pPosZ[0] = 0;
    this.world.pGrounded[0] = 1;
    this.world.pSquashY[0] = 1;
  }

  private init(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(240, Math.round((rect.width || 380) * dpr));
    const h = Math.max(240, Math.round((rect.height || 380) * dpr));
    this.canvas.width = w;
    this.canvas.height = h;
    this.renderer = WebGL2FallbackRenderer.create(this.canvas, false);
    this.renderer?.resize(w, h);
  }

  public setAvatar(cfg: AvatarConfig, customPixels?: number[] | null): void {
    this.world.setPlayerAvatar(0, cfg);
    this.world.setPlayerCustomTShirt(0, customPixels || null);
  }

  public setPose(pose: AvatarPose): void {
    this.pose = pose;
  }

  private bindEvents(): void {
    this.canvas.style.touchAction = 'none';
    this.canvas.addEventListener('pointerdown', this.onDown);
    this.canvas.addEventListener('pointermove', this.onMove);
    this.canvas.addEventListener('pointerup', this.onUp);
    this.canvas.addEventListener('pointercancel', this.onUp);
    window.addEventListener('resize', this.onResize);
  }

  private onDown = (e: PointerEvent): void => {
    this.dragging = true;
    this.activePointerId = e.pointerId;
    this.autoSpin = false;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without an active pointer
    }
  };

  private onMove = (e: PointerEvent): void => {
    if (!this.dragging || (this.activePointerId !== null && e.pointerId !== this.activePointerId)) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.yaw += dx * 0.012;
    this.pitch = clamp(this.pitch + dy * 0.008, -0.35, 0.72);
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
    }
  };

  private loop = (nowMs: number): void => {
    if (this.disposed) return;
    const t = (nowMs - this.startMs) / 1000;
    this.world.simTime = t;
    if (this.autoSpin) {
      this.yaw = 0.25 + Math.sin(t * 0.55) * 0.45;
    }
    this.world.pYaw[0] = this.yaw;

    // Apply pose animation
    if (this.pose === 'idle') {
      this.world.pGrounded[0] = 1;
      this.world.pClimbing[0] = 0;
      this.world.pToolSlot[0] = 0;
      this.world.pVelX[0] = 0;
      this.world.pVelZ[0] = 0;
      this.world.pSwingTimer[0] = 0;
      this.world.pLungeTimer[0] = 0;
      this.world.pAnimPhase[0] = 0;
    } else if (this.pose === 'wave') {
      this.world.pGrounded[0] = 0; // raises classic R6 arms happily!
      this.world.pClimbing[0] = 1;
      this.world.pToolSlot[0] = 0;
      this.world.pAnimPhase[0] = t * 4.2;
      this.world.pSwingTimer[0] = 0;
    } else {
      // Sword Ready pose
      this.world.pGrounded[0] = 1;
      this.world.pClimbing[0] = 0;
      this.world.pToolSlot[0] = 1;
      this.world.pVelX[0] = 3.5;
      this.world.pVelZ[0] = 0;
      this.world.pAnimPhase[0] = t * 2.2;
      this.world.pSwingTimer[0] = (Math.sin(t * 2.5) > 0.7) ? 0.14 : 0;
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

      this.batches.buildFromWorld(this.world, -1);
      this.renderer.render(
        this.viewProjMat,
        this.invViewProjMat,
        this.lightViewProjMat,
        ex, ey, ez,
        t,
        this.batches
      );
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointermove', this.onMove);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.canvas.removeEventListener('pointercancel', this.onUp);
    window.removeEventListener('resize', this.onResize);
    this.renderer?.dispose();
    this.renderer = null;
  }
}
