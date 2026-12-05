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

  public static async create(
    canvas: HTMLCanvasElement,
    preference: RendererPreference = 'auto',
    onCanvasReplaced?: (newCanvas: HTMLCanvasElement) => void
  ): Promise<GraphicsLayer | null> {
    let layer: GraphicsLayer | null = null;
    const onLost = () => {
      layer?.handleWebGPULost();
    };

    let active: IRenderer | null = null;
    if (preference !== 'webgl2') {
      active = await WebGPURenderer.create(canvas, onLost);
    }
    if (!active && preference !== 'webgpu') {
      active = WebGL2FallbackRenderer.create(canvas);
      // If canvas was already locked to another context, replace it with a clean canvas for WebGL2
      if (!active && canvas.parentElement) {
        const replacement = document.createElement('canvas');
        replacement.className = canvas.className;
        replacement.width = canvas.width || 1280;
        replacement.height = canvas.height || 720;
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
    return layer;
  }

  private async handleWebGPULost(): Promise<void> {
    if (this.disposed || this.recovering) return;
    this.recovering = true;
    try {
      // Attempt one clean WebGPU device rebuild first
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
      // Compatibility fallback to WebGL2 on a freshly cloned canvas if WebGPU cannot recover
      const parent = this.canvas.parentElement;
      if (parent) {
        const replacement = document.createElement('canvas');
        replacement.className = this.canvas.className;
        replacement.width = this.width;
        replacement.height = this.height;
        const glRenderer = WebGL2FallbackRenderer.create(replacement);
        if (glRenderer) {
          this.active.dispose();
          parent.replaceChild(replacement, this.canvas);
          this.canvas = replacement;
          this.active = glRenderer;
          this.active.resize(this.width, this.height);
          this.onCanvasReplaced?.(replacement);
        }
      }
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
