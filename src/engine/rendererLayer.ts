// Unified WebGPU Graphics & Compatibility Layer.
// Negotiates hardware WebGPU (with 4x MSAA, 2048px PCF shadows, GPU timestamp queries),
// software/fallback WebGPU, and seamless WebGL2 compatibility fallback—including automatic
// WebGPU device-lost recovery without crashing or losing game state.

import { RenderBatches } from './instanceBuilder';
import type { AtmosphereState } from './atmosphere';
import {
  WebGPURenderer,
  type IRenderer,
  type RendererStats,
  type GraphicsTier,
} from './rendererWebGPU';
import { WebGL2FallbackRenderer } from './rendererWebGL2';

export type RendererPreference = 'auto' | 'webgpu' | 'webgl2';

export class GraphicsLayer implements IRenderer {
  private active: IRenderer;
  private canvas: HTMLCanvasElement;
  private onCanvasReplaced?: (newCanvas: HTMLCanvasElement) => void;
  private width: number;
  private height: number;
  private recovering = false;
  private disposed = false;
  private webgpuRecoveryAttempts = 0;
  private static readonly MAX_WEBGPU_RECOVERY_ATTEMPTS = 1;

  private constructor(
    canvas: HTMLCanvasElement,
    active: IRenderer,
    onCanvasReplaced?: (newCanvas: HTMLCanvasElement) => void
  ) {
    this.canvas = canvas;
    this.active = active;
    this.onCanvasReplaced = onCanvasReplaced;
    this.width = canvas.width || 1280;
    this.height = canvas.height || 720;
  }

  public get backend(): 'WebGPU' | 'WebGL2' {
    return this.active.backend;
  }

  public get tier(): GraphicsTier {
    return this.active.tier;
  }

  public get zeroToOneDepth(): boolean {
    return this.active.zeroToOneDepth;
  }

  public get shadowRes(): number {
    return this.active.shadowRes;
  }

  private static cloneCanvas(src: HTMLCanvasElement, w: number, h: number): HTMLCanvasElement {
    const dst = document.createElement('canvas');
    if (src.attributes) {
      for (let i = 0; i < src.attributes.length; i++) {
        const attr = src.attributes[i];
        if (attr && attr.name !== 'width' && attr.name !== 'height') {
          dst.setAttribute(attr.name, attr.value);
        }
      }
    }
    if (src.id && !dst.id) dst.id = src.id;
    if (src.className && !dst.className) dst.className = src.className;
    if (src.style?.cssText && !dst.style.cssText) dst.style.cssText = src.style.cssText;
    if (typeof src.tabIndex === 'number' && src.tabIndex >= 0) dst.tabIndex = src.tabIndex;
    dst.width = w;
    dst.height = h;
    return dst;
  }

  public static async create(
    canvas: HTMLCanvasElement,
    preference: RendererPreference = 'auto',
    onCanvasReplaced?: (newCanvas: HTMLCanvasElement) => void
  ): Promise<GraphicsLayer | null> {
    let layer: GraphicsLayer | null = null;
    let earlyLost = false;
    const onLost = () => {
      if (layer) {
        void layer.handleWebGPULost();
      } else {
        earlyLost = true;
      }
    };

    let active: IRenderer | null = null;
    if (preference !== 'webgl2') {
      active = await WebGPURenderer.create(canvas, onLost);
      if (active && earlyLost) {
        active.dispose();
        active = null;
        earlyLost = false;
      }
    }
    if (!active && preference !== 'webgpu') {
      active = WebGL2FallbackRenderer.create(canvas);
      // If canvas was already locked to another context, replace it with a clean canvas for WebGL2
      if (!active && canvas.parentElement) {
        const replacement = GraphicsLayer.cloneCanvas(canvas, canvas.width || 1280, canvas.height || 720);
        const glRenderer = WebGL2FallbackRenderer.create(replacement);
        if (glRenderer) {
          canvas.parentElement.replaceChild(replacement, canvas);
          canvas = replacement;
          active = glRenderer;
          onCanvasReplaced?.(replacement);
        }
      }
    }
    if (!active) return null;

    layer = new GraphicsLayer(canvas, active, onCanvasReplaced);
    layer.resize(canvas.width || 1280, canvas.height || 720);
    if (earlyLost) {
      void layer.handleWebGPULost();
    }
    return layer;
  }

  private async handleWebGPULost(): Promise<void> {
    if (this.disposed || this.recovering) return;
    this.recovering = true;
    try {
      // Attempt a bounded WebGPU device rebuild first before falling back to WebGL2
      if (this.webgpuRecoveryAttempts < GraphicsLayer.MAX_WEBGPU_RECOVERY_ATTEMPTS) {
        this.webgpuRecoveryAttempts++;
        const rebuilt = await WebGPURenderer.create(this.canvas, () => this.handleWebGPULost());
        if (this.disposed) {
          rebuilt?.dispose();
          return;
        }
        if (rebuilt) {
          const prev = this.active;
          this.active = rebuilt;
          if (prev instanceof WebGPURenderer) {
            prev.dispose(false);
          } else {
            prev.dispose();
          }
          this.active.resize(this.width, this.height);
          return;
        }
      }
      // Compatibility fallback to WebGL2 on a freshly cloned canvas if WebGPU cannot recover
      const parent = this.canvas.parentElement;
      if (parent) {
        const replacement = GraphicsLayer.cloneCanvas(this.canvas, this.width, this.height);
        const glRenderer = WebGL2FallbackRenderer.create(replacement);
        if (glRenderer) {
          this.active.dispose();
          parent.replaceChild(replacement, this.canvas);
          this.canvas = replacement;
          this.active = glRenderer;
          this.active.resize(this.width, this.height);
          this.onCanvasReplaced?.(replacement);
          return;
        }
      }
      // Detached canvas or WebGL2 fallback unavailable: dispose the dead WebGPU renderer cleanly
      this.disposed = true;
      this.active.dispose();
    } finally {
      this.recovering = false;
    }
  }

  public resize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    if (!this.recovering) {
      this.active.resize(this.width, this.height);
    }
  }

  public render(
    viewProj: Float32Array,
    invViewProj: Float32Array,
    lightViewProj: Float32Array,
    camX: number, camY: number, camZ: number,
    simTime: number,
    batches: RenderBatches,
    atmosphere?: Readonly<AtmosphereState>,
    lightViewProjFar?: Float32Array
  ): void {
    if (this.recovering || this.disposed) return;
    this.active.render(viewProj, invViewProj, lightViewProj, camX, camY, camZ, simTime, batches, atmosphere, lightViewProjFar);
  }

  public getStats(): RendererStats {
    return this.active.getStats();
  }

  public dispose(): void {
    this.disposed = true;
    this.active.dispose();
  }
}
