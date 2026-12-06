import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WorldState,
  BF_SOLID,
  MAT_SMOOTH,
  SHAPE_SPHERE,
  SHAPE_CYLINDER,
} from './physics';
import { RenderBatches, PROP_CYL } from './instanceBuilder';
import { WebGL2FallbackRenderer } from './rendererWebGL2';
import { WebGPURenderer } from './rendererWebGPU';
import { mat4Perspective, mat4LookAt, mat4Ortho, mat4Multiply } from './math';

function makeMatrices(
  camX: number, camY: number, camZ: number,
  sunOffX = 0, sunFarOffX = 0, z01 = false
) {
  const proj = new Float32Array(16);
  const view = new Float32Array(16);
  const vp = new Float32Array(16);
  const invVp = new Float32Array(16);
  const lView = new Float32Array(16);
  const lProj = new Float32Array(16);
  const lProjFar = new Float32Array(16);
  const lvpNear = new Float32Array(16);
  const lvpFar = new Float32Array(16);

  mat4Perspective(proj, (65 * Math.PI) / 180, 16 / 9, 0.45, 2400, z01);
  mat4LookAt(view, camX, camY, camZ, 0, 2, 0, 0, 1, 0);
  mat4Multiply(vp, proj, view);

  mat4LookAt(lView, 60 + sunOffX, 110, 50, sunOffX, 0, 0, 0, 1, 0);
  mat4Ortho(lProj, -42, 42, -42, 42, 4, 480, z01);
  mat4Multiply(lvpNear, lProj, lView);

  mat4LookAt(lView, 60 + sunFarOffX, 110, 50, sunFarOffX, 0, 0, 0, 1, 0);
  mat4Ortho(lProjFar, -165, 165, -165, 165, 4, 540, z01);
  mat4Multiply(lvpFar, lProjFar, lView);

  return { vp, invVp, lvpNear, lvpFar, camX, camY, camZ };
}

function makeTestWorld(): WorldState {
  const w = new WorldState();
  // Static bricks
  for (let i = 0; i < 20; i++) {
    w.addBrick((i % 5) * 4 - 8, 1, Math.floor(i / 5) * 4 - 6, 3, 2, 3, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  // Static wedges
  for (let i = 0; i < 3; i++) {
    w.addWedge(i * 4 - 4, 3, 0, 2, 2, 2, 0.2, 0.7, 0.4, i % 4, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  // Static sphere + static cylinder prop
  const sp = w.addBrick(-6, 3, 6, 2, 2, 2, 0.9, 0.2, 0.2, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.bShape[sp] = SHAPE_SPHERE;
  const cy = w.addBrick(6, 3, 6, 2, 4, 2, 0.2, 0.4, 0.9, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.bShape[cy] = SHAPE_CYLINDER;

  // Dynamic casters: moving brick + moving wedge + 1 player (head + limbs)
  const db = w.addBrick(0, 6, 0, 2, 2, 2, 1, 0, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.setBrickMotion(db, 0, 2, 1, 0);
  const dw = w.addWedge(4, 6, 0, 2, 2, 2, 0, 1, 0, 0, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  w.setBrickMotion(dw, 0, 2, 1, 0);

  w.pConnected[0] = 1;
  w.pAlive[0] = 1;
  w.pGrounded[0] = 1;
  w.pPosX[0] = 0;
  w.pPosY[0] = 4;
  w.pPosZ[0] = 2;
  return w;
}

test('WebGL2 static shadow depth cache: warm-frame dynamic-only pass + strict invalidation + webglcontextrestored + dispose', () => {
  interface DrawRecord { fbo: number; vao: number; instanceCount: number }
  interface BlitRecord { srcFbo: number; dstFbo: number; w: number; h: number }

  let nextFbo = 1;
  let nextTex = 1;
  let nextVao = 1;
  let boundDrawFbo = 0;
  let boundReadFbo = 0;
  let boundVao = 0;

  const draws: DrawRecord[] = [];
  const clears: number[] = [];
  const blits: BlitRecord[] = [];
  const deletedFbos: number[] = [];
  const deletedTexs: number[] = [];
  const listeners = new Map<string, (...args: unknown[]) => void>();

  const mockGl: Record<string, unknown> = {
    VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, COMPILE_STATUS: 0x8b81, LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, STATIC_DRAW: 0x88e4, DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406, UNSIGNED_SHORT: 0x1403, UNSIGNED_BYTE: 0x1401, TRIANGLES: 0x0004,
    DEPTH_TEST: 0x0b71, CULL_FACE: 0x0b44, BACK: 0x0405, LEQUAL: 0x0203, LESS: 0x0201, BLEND: 0x0be2,
    SRC_ALPHA: 0x0302, ONE_MINUS_SRC_ALPHA: 0x0303, POLYGON_OFFSET_FILL: 0x8037,
    COLOR_BUFFER_BIT: 0x4000, DEPTH_BUFFER_BIT: 0x0100, TEXTURE_2D: 0x0de1, TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1, TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, CLAMP_TO_EDGE: 0x812f, NEAREST: 0x2600,
    LINEAR: 0x2601, DEPTH_COMPONENT24: 0x81a6, DEPTH_COMPONENT: 0x1902, UNSIGNED_INT: 0x1405,
    FRAMEBUFFER: 0x8d40, READ_FRAMEBUFFER: 0x8ca8, DRAW_FRAMEBUFFER: 0x8ca9,
    DEPTH_ATTACHMENT: 0x8d00, NONE: 0, RGBA: 0x1908,
    TEXTURE_COMPARE_MODE: 0x884c, COMPARE_REF_TO_TEXTURE: 0x884e, TEXTURE_COMPARE_FUNC: 0x884d,
    drawingBufferWidth: 1280, drawingBufferHeight: 720,
    createShader: () => ({}), shaderSource: () => {}, compileShader: () => {},
    getShaderParameter: () => true, getShaderInfoLog: () => '',
    createProgram: () => ({}), attachShader: () => {}, linkProgram: () => {},
    getProgramParameter: () => true, getProgramInfoLog: () => '', deleteShader: () => {},
    getUniformLocation: () => ({}),
    createVertexArray: () => nextVao++,
    bindVertexArray: (vao: number | null) => { boundVao = vao ?? 0; },
    createBuffer: () => ({}), bindBuffer: () => {}, bufferData: () => {}, bufferSubData: () => {},
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {},
    createTexture: () => nextTex++,
    bindTexture: () => {}, texImage2D: () => {}, texParameteri: () => {},
    createFramebuffer: () => nextFbo++,
    bindFramebuffer: (target: number, fb: number | null) => {
      const id = fb ?? 0;
      if (target === 0x8d40) { boundDrawFbo = id; boundReadFbo = id; }
      else if (target === 0x8ca8) { boundReadFbo = id; }
      else if (target === 0x8ca9) { boundDrawFbo = id; }
    },
    blitFramebuffer: (_sx0: number, _sy0: number, sx1: number, sy1: number) => {
      blits.push({ srcFbo: boundReadFbo, dstFbo: boundDrawFbo, w: sx1, h: sy1 });
    },
    framebufferTexture2D: () => {}, drawBuffers: () => {}, readBuffer: () => {},
    enable: () => {}, disable: () => {}, depthFunc: () => {}, cullFace: () => {},
    blendFunc: () => {}, viewport: () => {}, colorMask: () => {}, depthMask: () => {},
    clear: (mask: number) => { if (mask === 0x0100) clears.push(boundDrawFbo); },
    clearColor: () => {}, polygonOffset: () => {}, useProgram: () => {},
    uniformMatrix4fv: () => {}, uniform2f: () => {}, uniform4f: () => {}, uniform4fv: () => {},
    uniform1f: () => {}, uniform1i: () => {}, activeTexture: () => {},
    drawElementsInstanced: (_m: number, _c: number, _t: number, _o: number, instanceCount: number) => {
      draws.push({ fbo: boundDrawFbo, vao: boundVao, instanceCount });
    },
    drawArrays: () => {},
    getExtension: () => null,
    deleteProgram: () => {}, deleteBuffer: () => {}, deleteVertexArray: () => {},
    deleteTexture: (t: number) => { deletedTexs.push(t); },
    deleteFramebuffer: (f: number) => { deletedFbos.push(f); },
  };

  const mockCanvas = {
    width: 1280, height: 720,
    getContext: () => mockGl,
    addEventListener: (ev: string, fn: (...args: unknown[]) => void) => listeners.set(ev, fn),
    removeEventListener: () => {},
  } as unknown as HTMLCanvasElement;

  const renderer = WebGL2FallbackRenderer.create(mockCanvas);
  assert.ok(renderer);
  // FBO 1 = shadowFbo, FBO 2 = staticShadowFbo
  const shadowFbo = 1;
  const staticFbo = 2;

  const w = makeTestWorld();
  const batches = new RenderBatches();
  const m = makeMatrices(0, 20, 35);
  batches.buildFromWorld(w, -1, m.vp, m.camX, m.camY, m.camZ, m.lvpFar);

  const staticBrickCount = batches.staticBrickOpaqueCount - batches.staticBrickShadowStart;
  const dynBrickCount = batches.brickOpaqueCount - batches.staticBrickOpaqueCount;
  assert.ok(staticBrickCount >= 20, 'expected static bricks');
  assert.ok(dynBrickCount >= 1 && batches.headCount === 1, 'expected dynamic casters');

  const resetTrace = () => { draws.length = 0; clears.length = 0; blits.length = 0; };

  // 1. Cold frame (CSM ON): renders static to staticFbo (cleared), blits half-height to shadowFbo, renders ONLY dynamics to shadowFbo (NO clear!)
  resetTrace();
  renderer.render(m.vp, m.invVp, m.lvpNear, m.camX, m.camY, m.camZ, 0, batches, undefined, m.lvpFar);
  assert.deepEqual(clears, [staticFbo], 'only staticFbo should be depth-cleared on cold frame');
  assert.equal(blits.length, 1);
  assert.deepEqual(blits[0], { srcFbo: staticFbo, dstFbo: shadowFbo, w: 2048, h: 1024 });
  assert.equal(boundReadFbo, 0, 'READ_FRAMEBUFFER must be unbound after blit');
  const coldStaticDraws = draws.filter((d) => d.fbo === staticFbo);
  const coldDynDraws = draws.filter((d) => d.fbo === shadowFbo);
  assert.ok(coldStaticDraws.some((d) => d.instanceCount === staticBrickCount), 'staticFbo must draw static bricks');
  assert.ok(coldDynDraws.every((d) => d.instanceCount !== staticBrickCount), 'shadowFbo must draw ONLY dynamic casters');
  assert.ok(coldDynDraws.some((d) => d.instanceCount === dynBrickCount), 'shadowFbo must draw dynamic bricks');

  // 2. Warm frame with currDynCount > 0 (static unchanged): ZERO draws to staticFbo, ZERO clears, 1 blit, ONLY dynamic draws!
  resetTrace();
  renderer.render(m.vp, m.invVp, m.lvpNear, m.camX, m.camY, m.camZ, 0.016, batches, undefined, m.lvpFar);
  assert.equal(clears.length, 0, 'warm frame must NOT depth-clear shadowFbo or staticFbo');
  assert.equal(draws.filter((d) => d.fbo === staticFbo).length, 0, 'warm frame must skip static shadow rasterization');
  assert.equal(blits.length, 1, 'warm frame must blit static depth into shadowFbo');
  assert.ok(draws.filter((d) => d.fbo === shadowFbo).length > 0, 'warm frame must still draw dynamic casters');

  // 3. Invalidation: lightViewProj (Near) changes -> re-renders staticFbo
  const mNearMoved = makeMatrices(0, 20, 35, 2.0, 0);
  resetTrace();
  renderer.render(m.vp, m.invVp, mNearMoved.lvpNear, m.camX, m.camY, m.camZ, 0.032, batches, undefined, m.lvpFar);
  assert.deepEqual(clears, [staticFbo], 'Near lightViewProj change must invalidate static cache');
  assert.ok(draws.filter((d) => d.fbo === staticFbo).length > 0);

  // 4. Invalidation: lightViewProjFar (Far) changes -> re-renders staticFbo
  const mFarMoved = makeMatrices(0, 20, 35, 2.0, 5.0);
  resetTrace();
  renderer.render(m.vp, m.invVp, mNearMoved.lvpNear, m.camX, m.camY, m.camZ, 0.048, batches, undefined, mFarMoved.lvpFar);
  assert.deepEqual(clears, [staticFbo], 'Far lightViewProjFar change must invalidate static cache');

  // 5. Invalidation: CSM toggle ON -> OFF (full 2048x2048 blit) and OFF -> ON (2048x1024 blit)
  resetTrace();
  renderer.render(m.vp, m.invVp, mNearMoved.lvpNear, m.camX, m.camY, m.camZ, 0.064, batches, undefined, undefined);
  assert.deepEqual(clears, [staticFbo], 'CSM ON -> OFF must invalidate static cache');
  assert.deepEqual(blits[0], { srcFbo: staticFbo, dstFbo: shadowFbo, w: 2048, h: 2048 });

  resetTrace();
  renderer.render(m.vp, m.invVp, mNearMoved.lvpNear, m.camX, m.camY, m.camZ, 0.08, batches, undefined, mFarMoved.lvpFar);
  assert.deepEqual(clears, [staticFbo], 'CSM OFF -> ON must invalidate static cache');
  assert.deepEqual(blits[0], { srcFbo: staticFbo, dstFbo: shadowFbo, w: 2048, h: 1024 });

  // 6. Invalidation: quakeOffset change
  batches.quakeOffsetX = 0.75;
  resetTrace();
  renderer.render(m.vp, m.invVp, mNearMoved.lvpNear, m.camX, m.camY, m.camZ, 0.096, batches, undefined, mFarMoved.lvpFar);
  assert.deepEqual(clears, [staticFbo], 'quakeOffset change must invalidate static cache');
  batches.quakeOffsetX = 0;
  renderer.render(m.vp, m.invVp, mNearMoved.lvpNear, m.camX, m.camY, m.camZ, 0.112, batches, undefined, mFarMoved.lvpFar);

  // 7. Invalidation: each static version bump (brick, wedge, sphere, prop)
  for (const [label, mutate] of [
    ['staticBrickOpaqueVersion', () => { batches.staticBrickOpaqueVersion++; }],
    ['staticWedgeOpaqueVersion', () => { batches.staticWedgeOpaqueVersion++; }],
    ['spheresStaticVersion', () => { batches.spheresStaticVersion++; }],
    ['propsStaticVersion', () => { batches.propsStaticVersion[PROP_CYL]++; }],
  ] as const) {
    mutate();
    resetTrace();
    renderer.render(m.vp, m.invVp, mNearMoved.lvpNear, m.camX, m.camY, m.camZ, 0.128, batches, undefined, mFarMoved.lvpFar);
    assert.deepEqual(clears, [staticFbo], `${label} bump must invalidate static cache`);
  }

  // 8. Dynamic casters disappear (currDynCount -> 0): blits static cache WITHOUT static redraw to erase stale dyn shadows;
  //    then next idle frame with currDynCount === 0 skips EVERYTHING (0 blits, 0 draws)!
  const prevBrickCount = batches.brickOpaqueCount;
  const prevWedgeCount = batches.wedgeOpaqueCount;
  const prevHeadCount = batches.headCount;
  batches.brickOpaqueCount = batches.staticBrickOpaqueCount;
  batches.wedgeOpaqueCount = batches.staticWedgeOpaqueCount;
  batches.headCount = 0;
  batches.sphereCount = batches.spheresStaticCount;
  for (let k = 0; k < batches.propCount.length; k++) batches.propCount[k] = batches.propsStaticCount[k];

  resetTrace();
  renderer.render(m.vp, m.invVp, mNearMoved.lvpNear, m.camX, m.camY, m.camZ, 0.144, batches, undefined, mFarMoved.lvpFar);
  assert.equal(draws.filter((d) => d.fbo === staticFbo).length, 0, 'dyn->0 transition must not redraw staticFbo');
  assert.equal(draws.filter((d) => d.fbo === shadowFbo).length, 0, 'dyn->0 transition has 0 dynamic draws');
  assert.equal(blits.length, 1, 'dyn->0 transition must blit staticFbo to erase stale dynamic shadows');

  resetTrace();
  renderer.render(m.vp, m.invVp, mNearMoved.lvpNear, m.camX, m.camY, m.camZ, 0.16, batches, undefined, mFarMoved.lvpFar);
  assert.equal(blits.length, 0, 'idle static-only frame must skip blit');
  assert.equal(draws.filter((d) => d.fbo === staticFbo || d.fbo === shadowFbo).length, 0, 'idle static-only frame must skip all shadow draws');

  // Restore dynamic counts for map-switch & context-restore tests
  batches.brickOpaqueCount = prevBrickCount;
  batches.wedgeOpaqueCount = prevWedgeCount;
  batches.headCount = prevHeadCount;

  // 9. Invalidation: map switch (new RenderBatches instance even with matching versions)
  const batches2 = new RenderBatches();
  batches2.buildFromWorld(w, -1, m.vp, m.camX, m.camY, m.camZ, m.lvpFar);
  batches2.staticBrickOpaqueVersion = batches.staticBrickOpaqueVersion;
  batches2.staticWedgeOpaqueVersion = batches.staticWedgeOpaqueVersion;
  batches2.spheresStaticVersion = batches.spheresStaticVersion;
  batches2.propsStaticVersion.set(batches.propsStaticVersion);
  resetTrace();
  renderer.render(m.vp, m.invVp, mNearMoved.lvpNear, m.camX, m.camY, m.camZ, 0.176, batches2, undefined, mFarMoved.lvpFar);
  assert.deepEqual(clears, [staticFbo], 'map switch (different RenderBatches) must invalidate static cache');

  // 10. Invalidation: webglcontextrestored recreates FBOs and forces static cache rebuild
  listeners.get('webglcontextrestored')?.();
  const restoredShadowFbo = 3;
  const restoredStaticFbo = 4;
  resetTrace();
  renderer.render(m.vp, m.invVp, mNearMoved.lvpNear, m.camX, m.camY, m.camZ, 0.192, batches2, undefined, mFarMoved.lvpFar);
  assert.deepEqual(clears, [restoredStaticFbo], 'webglcontextrestored must rebuild static shadow cache on new FBO');
  assert.equal(blits.length, 1);
  assert.deepEqual(blits[0], { srcFbo: restoredStaticFbo, dstFbo: restoredShadowFbo, w: 2048, h: 1024 });

  // 11. dispose() deletes both shadowFbo/staticShadowFbo and shadowTex/staticShadowTex
  deletedFbos.length = 0;
  deletedTexs.length = 0;
  renderer.dispose();
  assert.ok(deletedFbos.includes(restoredShadowFbo) && deletedFbos.includes(restoredStaticFbo), 'dispose must delete both shadow FBOs');
  assert.ok(deletedTexs.length >= 2, 'dispose must delete both shadow textures');
});

test('WebGPU static shadow depth cache: warm-frame copyTextureToTexture + depthLoadOp=load + strict invalidation + dispose', async () => {
  interface PassRecord {
    kind: 'static' | 'dyn' | 'main';
    loadOp?: string;
    draws: Array<{ bufId: number; instanceCount: number; firstInstance: number }>;
  }
  interface CopyRecord { srcId: number; dstId: number; w: number; h: number }

  let nextBufId = 1;
  let nextTexId = 1;
  const destroyedTexIds: number[] = [];
  const passes: PassRecord[] = [];
  const copies: CopyRecord[] = [];
  const viewToTexId = new Map<object, number>();
  let shadowTexId = 0;
  let staticShadowTexId = 0;

  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevBufUsage = (globalThis as Record<string, unknown>).GPUBufferUsage;
  const prevTexUsage = (globalThis as Record<string, unknown>).GPUTextureUsage;
  const prevMapMode = (globalThis as Record<string, unknown>).GPUMapMode;

  (globalThis as Record<string, unknown>).GPUBufferUsage = {
    UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x08, VERTEX: 0x20, INDEX: 0x10,
    QUERY_RESOLVE: 0x200, COPY_SRC: 0x04, MAP_READ: 0x01,
  };
  (globalThis as Record<string, unknown>).GPUTextureUsage = {
    COPY_SRC: 0x01, COPY_DST: 0x02, TEXTURE_BINDING: 0x04, RENDER_ATTACHMENT: 0x10,
  };
  (globalThis as Record<string, unknown>).GPUMapMode = { READ: 0x01 };

  const mockDevice = {
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: (desc: { size: number; usage: number }) => ({ id: nextBufId++, size: desc.size, destroy: () => {} }),
    createTexture: (desc: { size: [number, number]; format: string; usage: number }) => {
      const id = nextTexId++;
      if (desc.format === 'depth32float' && desc.size[0] === 2048) {
        if (!shadowTexId) {
          shadowTexId = id;
          assert.ok((desc.usage & 0x02) !== 0, 'shadowTex must have COPY_DST usage');
        } else if (!staticShadowTexId) {
          staticShadowTexId = id;
          assert.ok((desc.usage & 0x01) !== 0, 'staticShadowTex must have COPY_SRC usage');
        }
      }
      return {
        id,
        width: desc.size[0],
        height: desc.size[1],
        createView: () => {
          const v = { texId: id };
          viewToTexId.set(v, id);
          return v;
        },
        destroy: () => { destroyedTexIds.push(id); },
      };
    },
    createSampler: () => ({}),
    createBindGroup: (desc: { entries: Array<{ binding: number; resource: { buffer?: { id: number } } }> }) => {
      const instEntry = desc.entries.find((e) => e.binding === 1);
      return { instBufId: instEntry?.resource?.buffer?.id ?? 0 };
    },
    createCommandEncoder: () => ({
      copyTextureToTexture: (src: { texture: { id: number } }, dst: { texture: { id: number } }, size: { width: number; height: number }) => {
        copies.push({ srcId: src.texture.id, dstId: dst.texture.id, w: size.width, h: size.height });
      },
      beginRenderPass: (desc: { colorAttachments: unknown[]; depthStencilAttachment?: { view: object; depthLoadOp: string } }) => {
        const isShadow = desc.colorAttachments.length === 0;
        const texId = desc.depthStencilAttachment ? viewToTexId.get(desc.depthStencilAttachment.view) : 0;
        const kind: 'static' | 'dyn' | 'main' = !isShadow ? 'main' : (texId === staticShadowTexId ? 'static' : 'dyn');
        const rec: PassRecord = { kind, loadOp: desc.depthStencilAttachment?.depthLoadOp, draws: [] };
        passes.push(rec);
        let curBgBufId = 0;
        return {
          setPipeline: () => {},
          setViewport: () => {},
          setBindGroup: (_slot: number, bg: { instBufId: number }) => { curBgBufId = bg.instBufId; },
          setVertexBuffer: () => {},
          setIndexBuffer: () => {},
          drawIndexed: (_idxCount: number, instCount = 1, _fi = 0, _bv = 0, firstInstance = 0) => {
            rec.draws.push({ bufId: curBgBufId, instanceCount: instCount, firstInstance });
          },
          draw: () => {},
          end: () => {},
        };
      },
      finish: () => ({}),
    }),
    queue: { writeBuffer: () => {}, writeTexture: () => {}, submit: () => {} },
    destroy: () => {},
  };

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      gpu: {
        requestAdapter: async () => ({
          isFallbackAdapter: false,
          features: { has: () => false },
          limits: { maxTextureDimension2D: 4096 },
          requestDevice: async () => mockDevice,
        }),
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    },
  });

  try {
    const mockCanvas = {
      width: 1280, height: 720,
      getContext: (id: string) => id === 'webgpu' ? {
        configure: () => {},
        unconfigure: () => {},
        getCurrentTexture: () => ({ width: 1280, height: 720, createView: () => ({}) }),
      } : null,
    } as unknown as HTMLCanvasElement;

    const renderer = await WebGPURenderer.create(mockCanvas);
    assert.ok(renderer);
    assert.ok(shadowTexId > 0 && staticShadowTexId > 0, 'both shadowTex and staticShadowTex must be created');

    const w = makeTestWorld();
    const batches = new RenderBatches();
    const m = makeMatrices(0, 20, 35, 0, 0, true);
    batches.buildFromWorld(w, -1, m.vp, m.camX, m.camY, m.camZ, m.lvpFar, true);

    const staticBrickCount = batches.staticBrickOpaqueCount - batches.staticBrickShadowStart;
    const dynBrickCount = batches.brickOpaqueCount - batches.staticBrickOpaqueCount;
    const resetTrace = () => { passes.length = 0; copies.length = 0; };

    // 1. Cold frame (CSM ON): static pass (clear) -> copyTextureToTexture (full 2048x2048) -> dyn pass (load) -> main
    resetTrace();
    renderer.render(m.vp, m.invVp, m.lvpNear, m.camX, m.camY, m.camZ, 0, batches, undefined, m.lvpFar);
    assert.equal(copies.length, 1);
    assert.deepEqual(copies[0], { srcId: staticShadowTexId, dstId: shadowTexId, w: 2048, h: 1024 });
    const staticPass1 = passes.find((p) => p.kind === 'static');
    const dynPass1 = passes.find((p) => p.kind === 'dyn');
    assert.ok(staticPass1 && staticPass1.loadOp === 'clear', 'static shadow pass must clear');
    assert.ok(dynPass1 && dynPass1.loadOp === 'load', 'dynamic shadow pass must load copied static depth');
    assert.ok(staticPass1.draws.some((d) => d.instanceCount === staticBrickCount), 'static pass draws static bricks');
    assert.ok(dynPass1.draws.some((d) => d.instanceCount === dynBrickCount && d.firstInstance === batches.staticBrickOpaqueCount), 'dyn pass draws dynamic bricks at static offset');

    // 2. Warm frame with currDynCount > 0: NO static pass, 1 copy, 1 dyn pass (load)!
    resetTrace();
    renderer.render(m.vp, m.invVp, m.lvpNear, m.camX, m.camY, m.camZ, 0.016, batches, undefined, m.lvpFar);
    assert.equal(passes.filter((p) => p.kind === 'static').length, 0, 'warm frame must skip static shadow pass');
    assert.equal(copies.length, 1, 'warm frame must copy static shadow depth');
    assert.equal(passes.filter((p) => p.kind === 'dyn').length, 1, 'warm frame must run dynamic shadow pass');

    // 3. Invalidation matrix: Near/Far LVP, CSM toggle, quakeOffset, static versions, map switch
    const mNear2 = makeMatrices(0, 20, 35, 3.0, 0, true);
    resetTrace();
    renderer.render(m.vp, m.invVp, mNear2.lvpNear, m.camX, m.camY, m.camZ, 0.032, batches, undefined, m.lvpFar);
    assert.equal(passes.filter((p) => p.kind === 'static').length, 1, 'Near LVP change invalidates static cache');

    const mFar2 = makeMatrices(0, 20, 35, 3.0, 6.0, true);
    resetTrace();
    renderer.render(m.vp, m.invVp, mNear2.lvpNear, m.camX, m.camY, m.camZ, 0.048, batches, undefined, mFar2.lvpFar);
    assert.equal(passes.filter((p) => p.kind === 'static').length, 1, 'Far LVP change invalidates static cache');

    resetTrace();
    renderer.render(m.vp, m.invVp, mNear2.lvpNear, m.camX, m.camY, m.camZ, 0.064, batches, undefined, undefined);
    assert.equal(passes.filter((p) => p.kind === 'static').length, 1, 'CSM ON->OFF invalidates static cache');

    resetTrace();
    renderer.render(m.vp, m.invVp, mNear2.lvpNear, m.camX, m.camY, m.camZ, 0.08, batches, undefined, mFar2.lvpFar);
    assert.equal(passes.filter((p) => p.kind === 'static').length, 1, 'CSM OFF->ON invalidates static cache');

    batches.quakeOffsetZ = -1.5;
    resetTrace();
    renderer.render(m.vp, m.invVp, mNear2.lvpNear, m.camX, m.camY, m.camZ, 0.096, batches, undefined, mFar2.lvpFar);
    assert.equal(passes.filter((p) => p.kind === 'static').length, 1, 'quakeOffset change invalidates static cache');
    batches.quakeOffsetZ = 0;
    renderer.render(m.vp, m.invVp, mNear2.lvpNear, m.camX, m.camY, m.camZ, 0.112, batches, undefined, mFar2.lvpFar);

    for (const [label, mutate] of [
      ['staticBrickOpaqueVersion', () => { batches.staticBrickOpaqueVersion++; }],
      ['staticWedgeOpaqueVersion', () => { batches.staticWedgeOpaqueVersion++; }],
      ['spheresStaticVersion', () => { batches.spheresStaticVersion++; }],
      ['propsStaticVersion', () => { batches.propsStaticVersion[PROP_CYL]++; }],
    ] as const) {
      mutate();
      resetTrace();
      renderer.render(m.vp, m.invVp, mNear2.lvpNear, m.camX, m.camY, m.camZ, 0.128, batches, undefined, mFar2.lvpFar);
      assert.equal(passes.filter((p) => p.kind === 'static').length, 1, `${label} bump invalidates static cache`);
    }

    // 4. Dynamic casters disappear -> copies static depth without static/dyn render pass; next idle frame does nothing!
    batches.brickOpaqueCount = batches.staticBrickOpaqueCount;
    batches.wedgeOpaqueCount = batches.staticWedgeOpaqueCount;
    batches.headCount = 0;
    batches.sphereCount = batches.spheresStaticCount;
    for (let k = 0; k < batches.propCount.length; k++) batches.propCount[k] = batches.propsStaticCount[k];

    resetTrace();
    renderer.render(m.vp, m.invVp, mNear2.lvpNear, m.camX, m.camY, m.camZ, 0.144, batches, undefined, mFar2.lvpFar);
    assert.equal(passes.filter((p) => p.kind !== 'main').length, 0, 'dyn->0 transition runs 0 shadow render passes');
    assert.equal(copies.length, 1, 'dyn->0 transition copies static depth to erase stale dynamic shadows');

    resetTrace();
    renderer.render(m.vp, m.invVp, mNear2.lvpNear, m.camX, m.camY, m.camZ, 0.16, batches, undefined, mFar2.lvpFar);
    assert.equal(copies.length, 0, 'idle static-only frame skips copyTextureToTexture');
    assert.equal(passes.filter((p) => p.kind !== 'main').length, 0, 'idle static-only frame skips all shadow passes');

    // 5. Map switch (different RenderBatches instance)
    const batches2 = new RenderBatches();
    batches2.buildFromWorld(w, -1, m.vp, m.camX, m.camY, m.camZ, m.lvpFar, true);
    resetTrace();
    renderer.render(m.vp, m.invVp, mNear2.lvpNear, m.camX, m.camY, m.camZ, 0.176, batches2, undefined, mFar2.lvpFar);
    assert.equal(passes.filter((p) => p.kind === 'static').length, 1, 'map switch invalidates static cache');

    // 6. dispose() destroys staticShadowTex
    renderer.dispose();
    assert.ok(destroyedTexIds.includes(shadowTexId) && destroyedTexIds.includes(staticShadowTexId), 'dispose must destroy both shadow textures');
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete (globalThis as Record<string, unknown>).navigator;
    (globalThis as Record<string, unknown>).GPUBufferUsage = prevBufUsage;
    (globalThis as Record<string, unknown>).GPUTextureUsage = prevTexUsage;
    (globalThis as Record<string, unknown>).GPUMapMode = prevMapMode;
  }
});

test('CSM Near vs Far cascade integration: WebGL2 & WebGPU draw strictly Near range in Cascade 0 and Far range in Cascade 1', async () => {
  // Build a world with >64 bricks where Near (42 studs) has fewer bricks than Far (165 studs)
  const w = new WorldState();
  for (let i = 0; i < 60; i++) {
    w.addBrick((i % 10) * 2 - 9, 2, -10 - Math.floor(i / 10) * 2, 1.5, 1.5, 1.5, 0.5, 0.5, 0.5, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  for (let i = 0; i < 15; i++) {
    w.addBrick((i % 5) * 4 - 8, 2, -100 - Math.floor(i / 5) * 4, 2, 2, 2, 0.3, 0.5, 0.8, MAT_SMOOTH, BF_SOLID, 1.0, 0);
  }
  w.pConnected[0] = 1; w.pAlive[0] = 1; w.pPosX[0] = 0; w.pPosY[0] = 4; w.pPosZ[0] = -12;

  const m = makeMatrices(0, 22, 18, 0, 0, false);
  const batches = new RenderBatches();
  batches.buildFromWorld(w, -1, m.vp, m.camX, m.camY, m.camZ, m.lvpFar, false, 0, 2, 0, m.lvpNear);

  const nearCount = batches.staticBrickNearShadowEnd - batches.staticBrickNearShadowStart;
  const farCount = batches.staticBrickOpaqueCount - batches.staticBrickShadowStart;
  assert.ok(nearCount > 0 && nearCount < farCount, `Expected 0 < nearCount (${nearCount}) < farCount (${farCount})`);

  // WebGL2 check: track drawElementsInstanced counts per viewport on staticShadowFbo (id=2)
  let nextFbo = 1;
  let boundFbo = 0;
  let curVpX = 0;
  const staticBrickDraws: Array<{ vpX: number; count: number }> = [];
  const mockGl: Record<string, unknown> = {
    VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, COMPILE_STATUS: 0x8b81, LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, STATIC_DRAW: 0x88e4, DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406, UNSIGNED_SHORT: 0x1403, UNSIGNED_BYTE: 0x1401, TRIANGLES: 0x0004,
    DEPTH_TEST: 0x0b71, CULL_FACE: 0x0b44, BACK: 0x0405, LEQUAL: 0x0203, LESS: 0x0201, BLEND: 0x0be2,
    SRC_ALPHA: 0x0302, ONE_MINUS_SRC_ALPHA: 0x0303, POLYGON_OFFSET_FILL: 0x8037,
    COLOR_BUFFER_BIT: 0x4000, DEPTH_BUFFER_BIT: 0x0100, TEXTURE_2D: 0x0de1, TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1, TEXTURE2: 0x84c2, TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, CLAMP_TO_EDGE: 0x812f, NEAREST: 0x2600,
    LINEAR: 0x2601, DEPTH_COMPONENT24: 0x81a6, DEPTH_COMPONENT: 0x1902, UNSIGNED_INT: 0x1405,
    FRAMEBUFFER: 0x8d40, READ_FRAMEBUFFER: 0x8ca8, DRAW_FRAMEBUFFER: 0x8ca9,
    DEPTH_ATTACHMENT: 0x8d00, NONE: 0, RGBA: 0x1908,
    TEXTURE_COMPARE_MODE: 0x884c, COMPARE_REF_TO_TEXTURE: 0x884e, TEXTURE_COMPARE_FUNC: 0x884d,
    drawingBufferWidth: 1280, drawingBufferHeight: 720,
    createShader: () => ({}), shaderSource: () => {}, compileShader: () => {},
    getShaderParameter: () => true, getShaderInfoLog: () => '',
    createProgram: () => ({}), attachShader: () => {}, linkProgram: () => {},
    getProgramParameter: () => true, getProgramInfoLog: () => '', deleteShader: () => {},
    getUniformLocation: () => ({}),
    createVertexArray: () => ({}), bindVertexArray: () => {},
    createBuffer: () => ({}), bindBuffer: () => {}, bufferData: () => {}, bufferSubData: () => {},
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {},
    createTexture: () => ({}), bindTexture: () => {}, texImage2D: () => {}, texParameteri: () => {},
    createFramebuffer: () => nextFbo++,
    bindFramebuffer: (t: number, fb: number | null) => { if (t === 0x8d40 || t === 0x8ca9) boundFbo = fb ?? 0; },
    blitFramebuffer: () => {},
    framebufferTexture2D: () => {}, drawBuffers: () => {}, readBuffer: () => {},
    enable: () => {}, disable: () => {}, depthFunc: () => {}, cullFace: () => {},
    blendFunc: () => {}, viewport: (x: number) => { curVpX = x; }, colorMask: () => {}, depthMask: () => {},
    clear: () => {}, clearColor: () => {}, polygonOffset: () => {}, useProgram: () => {},
    uniformMatrix4fv: () => {}, uniform2f: () => {}, uniform4f: () => {}, uniform4fv: () => {},
    uniform1f: () => {}, uniform1i: () => {}, activeTexture: () => {},
    drawElementsInstanced: (_m: number, _c: number, _t: number, _o: number, instCount: number) => {
      if (boundFbo === 2) staticBrickDraws.push({ vpX: curVpX, count: instCount });
    },
    drawArrays: () => {}, getExtension: () => null,
    deleteProgram: () => {}, deleteBuffer: () => {}, deleteVertexArray: () => {},
    deleteTexture: () => {}, deleteFramebuffer: () => {},
  };
  const glRenderer = WebGL2FallbackRenderer.create({
    width: 1280, height: 720, getContext: () => mockGl, addEventListener: () => {}, removeEventListener: () => {},
  } as unknown as HTMLCanvasElement);
  assert.ok(glRenderer);

  glRenderer.render(m.vp, m.invVp, m.lvpNear, m.camX, m.camY, m.camZ, 0, batches, undefined, m.lvpFar);
  assert.ok(staticBrickDraws.some((d) => d.vpX === 0 && d.count === nearCount), `Near cascade must draw exactly ${nearCount} bricks`);
  assert.ok(staticBrickDraws.some((d) => d.vpX === 1024 && d.count === farCount), `Far cascade must draw exactly ${farCount} bricks`);

  // Mutating staticBrickNearShadowEnd must invalidate static shadow cache
  staticBrickDraws.length = 0;
  batches.staticBrickNearShadowEnd = Math.max(batches.staticBrickNearShadowStart + 1, batches.staticBrickNearShadowEnd - 1);
  glRenderer.render(m.vp, m.invVp, m.lvpNear, m.camX, m.camY, m.camZ, 0.016, batches, undefined, m.lvpFar);
  assert.ok(staticBrickDraws.length > 0, 'Changing staticBrickNearShadowEnd must invalidate static shadow cache');
  glRenderer.dispose();

  // WebGPU parity + regression check: zero frame.lightMeta in WGSL + Near/Far cascade draw counts
  const { readFileSync } = await import('node:fs');
  const gpuSrc = readFileSync(new URL('./rendererWebGPU.ts', import.meta.url), 'utf8');
  assert.ok(!gpuSrc.includes('frame.lightMeta'), 'WGSL must not reference nonexistent frame.lightMeta');

  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevBufUsage = (globalThis as Record<string, unknown>).GPUBufferUsage;
  const prevTexUsage = (globalThis as Record<string, unknown>).GPUTextureUsage;
  const prevMapMode = (globalThis as Record<string, unknown>).GPUMapMode;
  (globalThis as Record<string, unknown>).GPUBufferUsage = {
    UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x08, VERTEX: 0x20, INDEX: 0x10,
    QUERY_RESOLVE: 0x200, COPY_SRC: 0x04, MAP_READ: 0x01,
  };
  (globalThis as Record<string, unknown>).GPUTextureUsage = {
    COPY_SRC: 0x01, COPY_DST: 0x02, TEXTURE_BINDING: 0x04, RENDER_ATTACHMENT: 0x10,
  };
  (globalThis as Record<string, unknown>).GPUMapMode = { READ: 0x01 };
  try {
    const gpuStaticDraws: Array<{ vpX: number; count: number }> = [];
    let staticTexId = 0;
    let nextTexId = 1;
    const viewToTex = new Map<object, number>();
    const mockDev = {
      createShaderModule: () => ({}),
      createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createBuffer: () => ({ destroy: () => {} }),
      createTexture: (desc: { size: [number, number]; format: string }) => {
        const id = nextTexId++;
        if (desc.format === 'depth32float' && desc.size[0] === 2048) staticTexId = id;
        return {
          id, width: desc.size[0], height: desc.size[1],
          createView: () => { const v = {}; viewToTex.set(v, id); return v; },
          destroy: () => {},
        };
      },
      createSampler: () => ({}),
      createBindGroup: () => ({}),
      createCommandEncoder: () => ({
        copyTextureToTexture: () => {},
        beginRenderPass: (desc: { colorAttachments: unknown[]; depthStencilAttachment?: { view: object } }) => {
          const isStatic = desc.colorAttachments.length === 0 && desc.depthStencilAttachment && viewToTex.get(desc.depthStencilAttachment.view) === staticTexId;
          let vpX = 0;
          return {
            setPipeline: () => {},
            setViewport: (x: number) => { vpX = x; },
            setBindGroup: () => {}, setVertexBuffer: () => {}, setIndexBuffer: () => {},
            drawIndexed: (_ic: number, instCount = 1) => { if (isStatic) gpuStaticDraws.push({ vpX, count: instCount }); },
            draw: () => {}, end: () => {},
          };
        },
        finish: () => ({}),
      }),
      queue: { writeBuffer: () => {}, writeTexture: () => {}, submit: () => {} },
      destroy: () => {},
    };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        gpu: {
          requestAdapter: async () => ({
            isFallbackAdapter: false,
            features: { has: () => false },
            limits: { maxTextureDimension2D: 4096 },
            requestDevice: async () => mockDev,
          }),
          getPreferredCanvasFormat: () => 'bgra8unorm',
        },
      },
    });
    const gpuRenderer = await WebGPURenderer.create({
      width: 1280, height: 720,
      getContext: (id: string) => id === 'webgpu' ? {
        configure: () => {}, unconfigure: () => {},
        getCurrentTexture: () => ({ width: 1280, height: 720, createView: () => ({}) }),
      } : null,
    } as unknown as HTMLCanvasElement);
    assert.ok(gpuRenderer);
    const mGpu = makeMatrices(0, 22, 18, 0, 0, true);
    const bGpu = new RenderBatches();
    bGpu.buildFromWorld(w, -1, mGpu.vp, mGpu.camX, mGpu.camY, mGpu.camZ, mGpu.lvpFar, true, 0, 2, 0, mGpu.lvpNear);
    const gpuNearCount = bGpu.staticBrickNearShadowEnd - bGpu.staticBrickNearShadowStart;
    const gpuFarCount = bGpu.staticBrickOpaqueCount - bGpu.staticBrickShadowStart;
    gpuRenderer.render(mGpu.vp, mGpu.invVp, mGpu.lvpNear, mGpu.camX, mGpu.camY, mGpu.camZ, 0, bGpu, undefined, mGpu.lvpFar);
    assert.ok(gpuStaticDraws.some((d) => d.vpX === 0 && d.count === gpuNearCount), `WebGPU Near cascade must draw ${gpuNearCount} bricks`);
    assert.ok(gpuStaticDraws.some((d) => d.vpX === 1024 && d.count === gpuFarCount), `WebGPU Far cascade must draw ${gpuFarCount} bricks`);
    gpuRenderer.dispose();
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete (globalThis as Record<string, unknown>).navigator;
    (globalThis as Record<string, unknown>).GPUBufferUsage = prevBufUsage;
    (globalThis as Record<string, unknown>).GPUTextureUsage = prevTexUsage;
    (globalThis as Record<string, unknown>).GPUMapMode = prevMapMode;
  }
});
