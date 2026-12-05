// Minimal ambient WebGPU types for strict TypeScript checking with zero external @webgpu/types dependency.

interface GPUAdapterLimits {
  readonly maxTextureDimension2D?: number;
  readonly maxStorageBufferBindingSize?: number;
}

interface GPUAdapter {
  readonly features: ReadonlySet<string>;
  readonly limits?: GPUAdapterLimits;
  readonly isFallbackAdapter?: boolean;
  requestDevice(desc?: { requiredFeatures?: string[] }): Promise<GPUDevice>;
}

interface GPU {
  requestAdapter(opts?: { powerPreference?: string; forceFallbackAdapter?: boolean }): Promise<GPUAdapter | null>;
  getPreferredCanvasFormat(): GPUTextureFormat;
}

interface Navigator {
  readonly gpu?: GPU;
}

type GPUTextureFormat = string;
type GPUFeatureName = string;

interface GPUCanvasContext {
  configure(config: { device: GPUDevice; format: GPUTextureFormat; alphaMode?: string }): void;
  unconfigure?(): void;
  getCurrentTexture(): GPUTexture;
}

interface GPUBuffer {
  mapAsync(mode: number): Promise<void>;
  getMappedRange(offset?: number, size?: number): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

interface GPUTextureView {}

interface GPUTexture {
  readonly width: number;
  readonly height: number;
  createView(): GPUTextureView;
  destroy(): void;
}

interface GPUSampler {}

interface GPUCompilationMessage {
  readonly message: string;
  readonly type: 'error' | 'warning' | 'info';
  readonly lineNum?: number;
  readonly linePos?: number;
}

interface GPUCompilationInfo {
  readonly messages: ReadonlyArray<GPUCompilationMessage>;
}

interface GPUShaderModule {
  getCompilationInfo?(): Promise<GPUCompilationInfo>;
}

interface GPUBindGroupLayout {}
interface GPUBindGroup {}
interface GPUQuerySet {}

interface GPURenderPipeline {
  getBindGroupLayout(index: number): GPUBindGroupLayout;
}

interface GPUVertexBufferLayout {
  arrayStride: number;
  attributes: Array<{ shaderLocation: number; offset: number; format: string }>;
}

interface GPURenderPassColorAttachment {
  view: GPUTextureView;
  resolveTarget?: GPUTextureView;
  clearValue?: { r: number; g: number; b: number; a: number };
  loadOp: 'clear' | 'load';
  storeOp: 'store' | 'discard';
}

interface GPURenderPassDepthStencilAttachment {
  view: GPUTextureView;
  depthClearValue: number;
  depthLoadOp: 'clear' | 'load';
  depthStoreOp: 'store' | 'discard';
}

interface GPURenderPassDescriptor {
  colorAttachments: GPURenderPassColorAttachment[];
  depthStencilAttachment?: GPURenderPassDepthStencilAttachment;
  timestampWrites?: GPURenderPassTimestampWrites;
}

interface GPURenderPassTimestampWrites {
  querySet: GPUQuerySet;
  beginningOfPassWriteIndex?: number;
  endOfPassWriteIndex?: number;
}

interface GPURenderPassEncoder {
  setPipeline(p: GPURenderPipeline): void;
  setBindGroup(index: number, bg: GPUBindGroup): void;
  setVertexBuffer(slot: number, buf: GPUBuffer): void;
  setIndexBuffer(buf: GPUBuffer, format: 'uint16' | 'uint32'): void;
  draw(vertexCount: number, instanceCount?: number): void;
  drawIndexed(indexCount: number, instanceCount?: number): void;
  end(): void;
}

interface GPUCommandBuffer {}

interface GPUCommandEncoder {
  beginRenderPass(desc: GPURenderPassDescriptor): GPURenderPassEncoder;
  resolveQuerySet(qs: GPUQuerySet, first: number, count: number, dest: GPUBuffer, offset: number): void;
  copyBufferToBuffer(src: GPUBuffer, srcOff: number, dst: GPUBuffer, dstOff: number, size: number): void;
  finish(): GPUCommandBuffer;
}

interface GPUQueue {
  writeBuffer(
    buf: GPUBuffer,
    offset: number,
    data: ArrayBufferView | ArrayBuffer,
    dataOffset?: number,
    size?: number
  ): void;
  writeTexture(
    destination: { texture: GPUTexture },
    data: ArrayBufferView | ArrayBuffer,
    dataLayout: { bytesPerRow: number; rowsPerImage?: number },
    size: { width: number; height: number; depthOrArrayLayers?: number }
  ): void;
  submit(cmds: GPUCommandBuffer[]): void;
}

interface GPUDeviceLostInfo {
  readonly reason?: string;
  readonly message: string;
}

interface GPUError {
  readonly message: string;
}

interface GPUUncapturedErrorEvent extends Event {
  readonly error: GPUError;
}

interface GPUDevice {
  readonly queue: GPUQueue;
  readonly lost?: Promise<GPUDeviceLostInfo>;
  createBuffer(desc: { size: number; usage: number }): GPUBuffer;
  createTexture(desc: {
    size: [number, number];
    format: GPUTextureFormat;
    sampleCount?: number;
    usage: number;
  }): GPUTexture;
  createSampler(desc: { compare?: string; magFilter?: string; minFilter?: string }): GPUSampler;
  createShaderModule(desc: { code: string }): GPUShaderModule;
  createRenderPipeline(desc: unknown): GPURenderPipeline;
  createBindGroup(desc: {
    layout: GPUBindGroupLayout;
    entries: Array<{ binding: number; resource: unknown }>;
  }): GPUBindGroup;
  createQuerySet(desc: { type: string; count: number }): GPUQuerySet;
  createCommandEncoder(): GPUCommandEncoder;
  pushErrorScope?(filter: 'validation' | 'out-of-memory' | 'internal'): void;
  popErrorScope?(): Promise<GPUError | null>;
  addEventListener?(type: 'uncapturederror', listener: (ev: GPUUncapturedErrorEvent) => void): void;
  destroy?(): void;
}

declare const GPUBufferUsage: {
  readonly MAP_READ: number;
  readonly COPY_SRC: number;
  readonly COPY_DST: number;
  readonly INDEX: number;
  readonly VERTEX: number;
  readonly UNIFORM: number;
  readonly STORAGE: number;
  readonly QUERY_RESOLVE: number;
};

declare const GPUTextureUsage: {
  readonly COPY_DST: number;
  readonly TEXTURE_BINDING: number;
  readonly RENDER_ATTACHMENT: number;
};

declare const GPUMapMode: {
  readonly READ: number;
};
