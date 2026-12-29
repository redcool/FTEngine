// PhaseK1UnifiedToolsAndCameraFix.test.mjs — 决策 #61 Phase K1 (FTEngine v0.2.1.0) 全量专项验收单测。
// 覆盖：
//   1. L1 core/{NumericGuards, DeviceDispatchTools} 6 标量护栏 + 三端画像 + 统一减动效策略 + Worker/同步透明分发与 AbortToken；
//   2. L2 rendering/common/ComputeShaderTools 防 0 派发 + 管线/BindGroup 缓存复用 + 1,000 次零 GC + WebGPU→WebGL2/CPU 自动降级 + Ping-Pong 双缓冲 0 VRAM 销毁；
//   3. L2 rendering/common/ShaderLibTools 模块化拓扑去重拼装 + 行号段标记 + GlslWgslCommonSnippets 100% 向后兼容；
//   4. L2 rendering/common/GpuTextureAndBufferTools 唯一压缩纹理探测 + RG+BA 双法线禁 BC5/ASTC 8x8 + UNPACK_ALIGNMENT=1 安全上传 + 安全混合（决策#61决议2）+ 失上下文原地重建 +0/+0 + 4 热点改造回归；
//   5. world/camera/SoulsCameraRig.js:129-130, 229 真实双参跟踪与 setMode(mode, modeOptions) 完整透传；
//   6. FTEngine v0.2.1.0 跨仓只读 FTCommonTools 实证 5 大工具保留且 editor/Plugins 严格 0 KB 剥离。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  sanitizeFinite,
  clampScalar,
  clamp01,
  dampScalar,
  ceilDiv,
  alignUp,
  PLATFORM_TIERS,
  detectRuntimeDeviceProfile,
  createReducedMotionPolicy,
  dispatchParallelOrSync,
  createEngineEventBus,
  ENGINE_EVENTS,
  createAbortToken,
} from '../core/index.js';
import {
  computeDispatchDimensions,
  createComputeKernelRegistry,
  dispatchComputeOrFallback,
  createPingPongStorageBuffer,
  CS_LIB_WGSL,
  GLSL300_COMMON_LIB,
  composeShaderSource,
  GPU_TEXTURE_FORMATS,
  SAFE_BLEND_INTENTS,
  probeGpuTextureFormatCapabilities,
  validateDualNormalFormat,
  resolveOptimalTextureFormat,
  uploadSubTextureSafe,
  resolveSafeBlendingMode,
  createManagedGpuResourceRegistry,
} from '../rendering/common/index.js';
import * as LegacySnippets from '../rendering/common/GlslWgslCommonSnippets.js';
import * as ShaderLibTools from '../rendering/common/ShaderLibTools.js';
import {
  createSsprPlanarReflectionPass,
  WGSL_SSPR_HASH_CLEAR,
  WGSL_SSPR_HASH_PROJECT,
  WGSL_SSPR_HASH_RESOLVE,
} from '../rendering/reflections/SsprPlanarReflectionPass.js';
import {
  createTwoStageBvhMeshletCuller,
  WGSL_PASS1_FLAT_BVH_COARSE_CULL,
  WGSL_PASS2_MESHLET_FINE_CULL,
} from '../rendering/meshlet/TwoStageBvhMeshletCuller.js';
import { probeWebgl2TextureCapabilities } from '../rendering/device/GraphicsCapabilityProbe.js';
import {
  detectCompressedTextureSupport,
  selectTranscodeTargetFormat,
} from '../rendering/pbr/Ktx2RuntimeTranscoder.js';
import { validateDualNormalFormat as validateDualNormalPhaseI1 } from '../rendering/pbr/FtPbrPhaseI1Extensions.js';
import { uploadDirtyGlyphsToWebGl2, createSdfTextRenderer } from '../ui/SdfTextRenderer.js';
import { CAMERA_RIG_MODES, createSoulsCameraRig } from '../world/camera/index.js';
import { createFtWorldRenderPipeline } from '../rendering/pipeline/FtWorldRenderPipeline.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(ENGINE_ROOT, '..');
const COMMON_TOOLS_ROOT = path.join(WORKSPACE_ROOT, 'FTCommonTools');

test('PhaseK1-1: L1 NumericGuards + DeviceDispatchTools 三端画像、统一减动效策略与 Worker/同步透明分发', async () => {
  assert.equal(sanitizeFinite(NaN, 7), 7);
  assert.equal(sanitizeFinite(3.5, 0), 3.5);
  assert.equal(clampScalar(-2, 0, 10), 0);
  assert.equal(clampScalar(15, 0, 10), 10);
  assert.equal(clamp01(1.4), 1);
  assert.equal(clamp01(-0.2), 0);
  assert.equal(dampScalar(0, 10, 0, 0.016), 10);
  assert.ok(dampScalar(0, 10, 8, 0.016) > 0 && dampScalar(0, 10, 8, 0.016) < 10);
  assert.equal(ceilDiv(0, 64), 0);
  assert.equal(ceilDiv(65, 64), 2);
  assert.equal(alignUp(17, 16), 32);

  // 三端设备画像探测（Desktop / SteamDeck / iOS Mobile）
  const desktop = detectRuntimeDeviceProfile({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    hardwareConcurrency: 12,
    devicePixelRatio: 1.5,
    prefersReducedMotion: false,
  });
  assert.equal(desktop.platformTier, PLATFORM_TIERS.DESKTOP);
  assert.equal(desktop.isMobile, false);
  assert.equal(desktop.isSteamDeck, false);
  assert.equal(Object.isFrozen(desktop), true);

  const deck = detectRuntimeDeviceProfile({
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) SteamOS',
    gamepadId: 'Valve Steam Deck Controller (Neptune)',
    hardwareConcurrency: 8,
  });
  assert.equal(deck.platformTier, PLATFORM_TIERS.STEAMDECK);
  assert.equal(deck.isSteamDeck, true);
  assert.equal(deck.isMobile, false);
  assert.equal(deck.devicePixelRatioCap, 1);

  const iosMobile = detectRuntimeDeviceProfile({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
    maxTouchPoints: 5,
    devicePixelRatio: 3,
    prefersReducedMotion: true,
  });
  assert.equal(iosMobile.platformTier, PLATFORM_TIERS.MOBILE);
  assert.equal(iosMobile.isIos, true);
  assert.equal(iosMobile.isMobile, true);
  assert.equal(iosMobile.hasTouch, true);
  assert.equal(iosMobile.devicePixelRatioCap, 2);

  // 统一减动效策略中心
  const bus = createEngineEventBus();
  let busEvents = 0;
  bus.on('device:reduced_motion_changed', () => {
    busEvents += 1;
  });
  const rmPolicy = createReducedMotionPolicy(iosMobile, bus);
  assert.equal(rmPolicy.getState().enabled, true);
  assert.equal(rmPolicy.applyBloomIntensity(0.4), 0.2);
  assert.equal(rmPolicy.applyHitFlash(0.9), 0.45);
  assert.equal(rmPolicy.applyVfxCount(10), 5);
  assert.equal(rmPolicy.getState().uiTransitionMs, 0);
  rmPolicy.setEnabled(false);
  assert.equal(busEvents, 1);
  assert.equal(rmPolicy.applyHitFlash(0.9), 0.9);
  rmPolicy.dispose();

  // Worker / 同步透明分发与 AbortToken
  const syncRes = await dispatchParallelOrSync(null, {
    taskType: 'test_sync',
    payload: { n: 42 },
    itemCount: 32,
    syncFallback: (p) => p.n * 2,
  });
  assert.equal(syncRes.mode, 'sync');
  assert.equal(syncRes.result, 84);

  const mockWorkerPool = {
    getStats: () => ({ workerMode: 'worker', disposed: false }),
    async submit({ payload }) {
      return { result: payload.n + 100 };
    },
  };
  const workerRes = await dispatchParallelOrSync(mockWorkerPool, {
    taskType: 'test_worker',
    payload: { n: 5 },
    itemCount: 1024,
    minBatchForWorker: 256,
    syncFallback: () => -1,
  });
  assert.equal(workerRes.mode, 'worker');
  assert.equal(workerRes.result, 105);

  const abortToken = createAbortToken();
  abortToken.abort('cancelled_by_test');
  const abortedRes = await dispatchParallelOrSync(mockWorkerPool, {
    taskType: 'test_abort',
    itemCount: 1024,
    abortToken,
    syncFallback: () => 999,
  });
  assert.equal(abortedRes.aborted, true);
  assert.equal(abortedRes.mode, 'aborted');
});

test('PhaseK1-2: ComputeShaderTools 防 0 派发 + 管线缓存 + 1000 次零 GC + WebGPU→WebGL2 自动降级 + 双缓冲 0 VRAM 销毁', () => {
  // 1. 零工作项强制拦截（彻底杜绝 dispatchWorkgroups(0)）
  const outDims = { skipped: false, x: -1, y: -1, z: -1, totalWorkgroups: -1 };
  const zeroRes = computeDispatchDimensions(0, 64, 1, [8, 8, 1], outDims);
  assert.equal(zeroRes, outDims);
  assert.equal(zeroRes.skipped, true);
  assert.equal(zeroRes.x, 0);
  assert.equal(zeroRes.totalWorkgroups, 0);

  // 2. WebGPU 管线缓存复用 + 命令编码派发
  let shaderModuleCreates = 0;
  let pipelineCreates = 0;
  let bindGroupCreates = 0;
  let dispatchedCalls = 0;
  const mockGpuDevice = {
    createShaderModule({ code }) {
      shaderModuleCreates += 1;
      return { code };
    },
    createComputePipeline({ compute }) {
      pipelineCreates += 1;
      return {
        entryPoint: compute.entryPoint,
        getBindGroupLayout: () => ({ id: 'layout0' }),
      };
    },
    createBindGroup({ entries }) {
      bindGroupCreates += 1;
      return { entries };
    },
    createBuffer({ size }) {
      return { size, destroyed: false, destroy() { this.destroyed = true; } };
    },
  };
  const mockEncoder = {
    beginComputePass() {
      return {
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups(x, y, z) {
          assert.ok(x > 0 && y > 0 && z > 0, '严禁向 WebGPU 派发 0 工作组');
          dispatchedCalls += 1;
        },
        end() {},
      };
    },
  };

  const registry = createComputeKernelRegistry(mockGpuDevice, { backend: 'webgpu', labelPrefix: 'k1' });
  const dispatchOut = {
    mode: 'skipped',
    skipped: false,
    workgroupsX: 0,
    workgroupsY: 0,
    workgroupsZ: 0,
    durationMs: 0,
    fallbackResult: null,
  };

  // 0 工作项时严禁调用 GPU dispatchWorkgroups
  dispatchComputeOrFallback(
    registry,
    {
      kernelId: 'k1_empty',
      wgsl: '@compute @workgroup_size(64) fn main() {}',
      entryPoint: 'main',
      workgroupSize: 64,
      dispatchCount: 0,
      commandEncoder: mockEncoder,
    },
    dispatchOut
  );
  assert.equal(dispatchOut.skipped, true);
  assert.equal(dispatchedCalls, 0);

  // 连续 1,000 次热路径调用：管线与 BindGroup 仅创建 1 次，且复用同一 dispatchOut 槽零额外对象分配
  for (let i = 0; i < 1000; i += 1) {
    const ret = dispatchComputeOrFallback(
      registry,
      {
        kernelId: 'k1_hot',
        wgsl: '@compute @workgroup_size(64) fn main() {}',
        entryPoint: 'main',
        workgroupSize: 64,
        dispatchCount: 256,
        commandEncoder: mockEncoder,
        bindGroupKey: 'bg_hot',
        bindGroupEntries: [{ binding: 0, resource: {} }],
      },
      dispatchOut
    );
    assert.equal(ret, dispatchOut);
    assert.equal(ret.mode, 'webgpu');
    assert.equal(ret.workgroupsX, 4);
  }
  assert.equal(shaderModuleCreates, 1);
  assert.equal(pipelineCreates, 1);
  assert.equal(bindGroupCreates, 1);
  assert.equal(dispatchedCalls, 1000);
  assert.equal(registry.getStats().cacheHits, 999);
  assert.equal(registry.getStats().skippedZeroDispatches, 1);

  // 3. 切回 WebGL2 后零 if 自动透明走 cpuFallback
  registry.setBackend('webgl2');
  let cpuCalled = 0;
  dispatchComputeOrFallback(
    registry,
    {
      kernelId: 'k1_hot',
      workgroupSize: 64,
      dispatchCount: 128,
      cpuFallback: (dims) => {
        cpuCalled += 1;
        return dims.x * 10;
      },
    },
    dispatchOut
  );
  assert.equal(dispatchOut.mode, 'cpu_fallback');
  assert.equal(cpuCalled, 1);
  assert.equal(dispatchOut.fallbackResult, 20);
  registry.dispose();

  // 4. Ping-Pong 双缓冲：WebGPU & CPU 回退 + dispose() VRAM 归零
  const ppGpu = createPingPongStorageBuffer(mockGpuDevice, 100, 'pp_gpu');
  assert.equal(ppGpu.isGpuBacked, true);
  assert.equal(ppGpu.byteLengthPerBuffer, 112); // 16B 对齐
  assert.equal(ppGpu.getVramBytes(), 224);
  const firstRead = ppGpu.getReadBuffer();
  const firstWrite = ppGpu.getWriteBuffer();
  ppGpu.swap();
  assert.equal(ppGpu.getReadBuffer(), firstWrite);
  assert.equal(ppGpu.getWriteBuffer(), firstRead);
  ppGpu.dispose();
  assert.equal(ppGpu.getVramBytes(), 0);
  assert.equal(firstRead.destroyed, true);

  const ppCpu = createPingPongStorageBuffer(null, 64, 'pp_cpu');
  assert.equal(ppCpu.isGpuBacked, false);
  assert.ok(ppCpu.getReadBuffer() instanceof ArrayBuffer);
  ppCpu.dispose();
  assert.equal(ppCpu.getVramBytes(), 0);
});

test('PhaseK1-3: ShaderLibTools 模块化去重拼装 + 源码段标记 + GlslWgslCommonSnippets 100% 向后兼容', () => {
  // 100% 引用等价向后兼容
  assert.equal(LegacySnippets.GLSL300_COMMON_IGN_SNIPPET, ShaderLibTools.GLSL300_COMMON_IGN_SNIPPET);
  assert.equal(LegacySnippets.GLSL300_COMMON_OCT_NORMAL_SNIPPET, ShaderLibTools.GLSL300_COMMON_OCT_NORMAL_SNIPPET);
  assert.equal(LegacySnippets.GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET, ShaderLibTools.GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET);
  assert.equal(LegacySnippets.GLSL300_COMMON_LUMA_SMOOTHSTEP_SNIPPET, ShaderLibTools.GLSL300_COMMON_LUMA_SMOOTHSTEP_SNIPPET);
  assert.equal(LegacySnippets.WGSL_COMMON_IGN_SNIPPET, ShaderLibTools.WGSL_COMMON_IGN_SNIPPET);
  assert.equal(LegacySnippets.WGSL_COMMON_OCT_NORMAL_SNIPPET, ShaderLibTools.WGSL_COMMON_OCT_NORMAL_SNIPPET);
  assert.equal(LegacySnippets.WGSL_COMMON_DRS_UV_CLAMP_SNIPPET, ShaderLibTools.WGSL_COMMON_DRS_UV_CLAMP_SNIPPET);
  assert.equal(LegacySnippets.WGSL_COMMON_LUMA_SMOOTHSTEP_SNIPPET, ShaderLibTools.WGSL_COMMON_LUMA_SMOOTHSTEP_SNIPPET);

  // WGSL 补齐 ftEncodeOctNormal，CS_LIB_WGSL 5 组齐备
  assert.ok(CS_LIB_WGSL.normal.includes('fn ftEncodeOctNormal'));
  assert.ok(CS_LIB_WGSL.normal.includes('fn ftDecodeOctNormal'));
  assert.ok(CS_LIB_WGSL.thread.includes('fn ftIsOutOfBounds2D'));
  assert.ok(CS_LIB_WGSL.culling.includes('fn ftAabbOutsideFrustum'));
  assert.ok(GLSL300_COMMON_LIB.viewport.includes('ftLinearToSrgb'));

  // 重复模块与重复共享结构体自动去重 + 源码段标记
  const shared = 'struct MyUniforms { val: vec4<f32>, };';
  const composed = composeShaderSource({
    target: 'wgsl',
    modules: ['culling', 'thread', 'culling', 'viewport', 'thread'],
    sharedStructs: [shared, shared],
    body: '@compute @workgroup_size(64) fn main() {}',
  });
  assert.equal((composed.match(/struct MyUniforms/g) || []).length, 1);
  assert.equal((composed.match(/\/\/ \[FTShaderLib: thread\]/g) || []).length, 1);
  assert.equal((composed.match(/\/\/ \[FTShaderLib: culling\]/g) || []).length, 1);
  assert.ok(composed.indexOf('[FTShaderLib: thread]') < composed.indexOf('[FTShaderLib: culling]'));
});

test('PhaseK1-4: GpuTextureAndBufferTools 唯一探测/双法线红线/UNPACK_ALIGNMENT/安全混合/失上下文 + 4 热点改造回归', () => {
  // 1. 唯一压缩纹理探测：GraphicsCapabilityProbe 与 Ktx2RuntimeTranscoder 同源一致
  const mockGl = {
    getExtension(name) {
      if (name === 'EXT_texture_compression_bptc') return {};
      if (name === 'WEBGL_compressed_texture_astc') return {};
      if (name === 'EXT_texture_filter_anisotropic') return { MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84ff };
      return null;
    },
    getParameter() {
      return 8;
    },
  };
  const unified = probeGpuTextureFormatCapabilities(mockGl);
  const viaProbe = probeWebgl2TextureCapabilities(mockGl);
  const viaKtx2 = detectCompressedTextureSupport(mockGl);
  assert.equal(unified.hasBc7, true);
  assert.equal(viaProbe.hasBc7, unified.hasBc7);
  assert.equal(viaProbe.maxAnisotropy, 8);
  assert.equal(viaKtx2.bc7, unified.bc7);
  assert.equal(viaKtx2.astc, unified.astc);

  // 2. RG+BA 双法线严禁 BC5 / ASTC 8x8（单源真源）
  assert.equal(validateDualNormalFormat(GPU_TEXTURE_FORMATS.BC5_RG).valid, false);
  assert.equal(validateDualNormalFormat(GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA).valid, false);
  assert.equal(validateDualNormalPhaseI1(GPU_TEXTURE_FORMATS.ASTC_8X8_RGBA).valid, false);
  assert.equal(validateDualNormalFormat(GPU_TEXTURE_FORMATS.BC7_RGBA).valid, true);
  assert.equal(
    selectTranscodeTargetFormat({ bc7: false, bc5: true, astc: true, etc2: true }, {
      channelLayout: 'dual_normal_rg_ba_linear',
      preferredAstcBlock: '8x8',
    }),
    GPU_TEXTURE_FORMATS.ASTC_4X4_RGBA
  );
  assert.equal(
    resolveOptimalTextureFormat({ bc7: false, bc5: false, astc: true, etc2: false }, {
      channelLayout: 'rgba_srgb',
      preferredAstcBlock: '6x6',
    }),
    GPU_TEXTURE_FORMATS.ASTC_6X6_SRGB
  );

  // 3. UNPACK_ALIGNMENT=1 安全上传与恢复（SdfTextRenderer 复用同源）
  const pixelStoreCalls = [];
  let subImageCalls = 0;
  const glUploadMock = {
    TEXTURE_2D: 0x0de1,
    UNPACK_ALIGNMENT: 0x0cf5,
    RED: 0x1903,
    UNSIGNED_BYTE: 0x1401,
    getParameter: () => 4,
    bindTexture() {},
    pixelStorei(pname, val) {
      pixelStoreCalls.push([pname, val]);
    },
    texSubImage2D() {
      subImageCalls += 1;
    },
  };
  const up = uploadDirtyGlyphsToWebGl2(glUploadMock, { id: 'tex' }, [
    { x: 0, y: 0, width: 16, height: 16, pixels: new Uint8Array(256) },
  ]);
  assert.equal(up.uploadedRects, 1);
  assert.equal(up.unpackAlignmentApplied, true);
  assert.equal(subImageCalls, 1);
  assert.deepEqual(pixelStoreCalls, [
    [0x0cf5, 1],
    [0x0cf5, 4],
  ]);

  const directUp = uploadSubTextureSafe(glUploadMock, { id: 'tex' }, {
    format: 'r8',
    xOffset: 4,
    yOffset: 4,
    width: 8,
    height: 8,
    pixels: new Uint8Array(64),
  });
  assert.equal(directUp.uploadedRects, 1);
  assert.equal(directUp.restoredAlignment, 4);

  // 4. 安全混合模式（决策 #61 决议 2）
  const mockThree = { NormalBlending: 1, AdditiveBlending: 2 };
  const bloomBlend = resolveSafeBlendingMode(mockThree, SAFE_BLEND_INTENTS.POST_BLOOM_COMPOSITE, { isMobile: false });
  assert.equal(bloomBlend.blending, 1);
  assert.equal(bloomBlend.hardwareAdditiveForbidden, true);

  const coldIronBlend = resolveSafeBlendingMode(mockThree, SAFE_BLEND_INTENTS.COLD_IRON_OPAQUE, { isMobile: false });
  assert.equal(coldIronBlend.blending, 1);
  assert.equal(coldIronBlend.hardwareAdditiveForbidden, true);

  const mobileSpark = resolveSafeBlendingMode(
    mockThree,
    SAFE_BLEND_INTENTS.LOCAL_SPARK,
    { isMobile: true, isIos: true },
    { allowDesktopControlledAdditive: true }
  );
  assert.equal(mobileSpark.blending, 1, '移动端/iOS 必须强制禁止硬件 AdditiveBlending');
  assert.equal(mobileSpark.premultipliedAlpha, true);

  const desktopSparkControlled = resolveSafeBlendingMode(
    mockThree,
    SAFE_BLEND_INTENTS.LOCAL_SPARK,
    { isMobile: false, isIos: false },
    { allowDesktopControlledAdditive: true }
  );
  assert.equal(desktopSparkControlled.blending, 2);

  // 5. 受管 GPU 资源注册表 + SdfTextRenderer 4 轮失上下文原地重建 +0/+0
  const eventBus = createEngineEventBus();
  const sdf = createSdfTextRenderer({ enabled: true, eventBus });
  const initialVram = sdf.getDiagnostics().memoryBytes;
  for (let i = 0; i < 4; i += 1) {
    eventBus.emit(ENGINE_EVENTS.GRAPHICS_CONTEXT_RESTORED, { round: i });
  }
  assert.equal(sdf.getDiagnostics().contextRestoredCount, 4);
  assert.equal(sdf.getDiagnostics().memoryBytes, initialVram);
  sdf.dispose();

  const reg = createManagedGpuResourceRegistry(eventBus);
  const restoreOrder = [];
  reg.register('a', { rebuildInPlace: () => { restoreOrder.push('a'); return { geometriesDelta: 0, texturesDelta: 0 }; }, getVramBytes: () => 1024 });
  reg.register('b', { rebuildInPlace: () => { restoreOrder.push('b'); return { geometriesDelta: 0, texturesDelta: 0 }; }, getVramBytes: () => 2048 });
  const restored = reg.restoreAll();
  assert.deepEqual(restoreOrder, ['a', 'b']);
  assert.equal(restored.totalVramBytes, 3072);
  assert.equal(restored.geometriesDelta, 0);
  reg.disposeAll();

  // 6. SSPR 与 TwoStageBvhMeshletCuller 热点改造校验
  assert.ok(WGSL_SSPR_HASH_CLEAR.includes('[FTShaderLib: thread]'));
  assert.ok(WGSL_SSPR_HASH_PROJECT.includes('ftPackPixelKey10_10_12'));
  assert.ok(WGSL_SSPR_HASH_RESOLVE.includes('ftUnpackPixelKeyXY'));
  assert.ok(WGSL_PASS1_FLAT_BVH_COARSE_CULL.includes('ftAabbOutsideFrustum'));
  assert.ok(WGSL_PASS2_MESHLET_FINE_CULL.includes('ftBackfaceConeCulled'));

  const ssprWebgl2 = createSsprPlanarReflectionPass({ backend: 'webgl2', enabled: true });
  const fbRes = ssprWebgl2.execute({ cameraPosition: [0, 2, 5] });
  assert.equal(fbRes.executed, false);
  assert.equal(fbRes.iblFallback.boxProjected, true);
  assert.equal(ssprWebgl2.getComputeStats().fallbackCount, 1);
  ssprWebgl2.dispose();

  const culler = createTwoStageBvhMeshletCuller();
  const emptyPlans = culler.computePassDispatchPlans(0, 0);
  assert.equal(emptyPlans.pass1.skipped, true);
  assert.equal(emptyPlans.pass2.skipped, true);
  const activePlans = culler.computePassDispatchPlans(130, 640);
  assert.equal(activePlans.pass1.workgroupsX, 3);
  assert.equal(activePlans.pass2.workgroupsX, 10);
  culler.dispose();
});

test('PhaseK1-5: 根治 SoulsCameraRig.js:129-130, 229 双位置参位置/注视点跟踪与 setMode(modeOptions) 完整透传', () => {
  const rig = createSoulsCameraRig({
    mountPreset: 'on_foot',
    mode: CAMERA_RIG_MODES.EXPLORATION,
  });

  // 1. 验证 update 正确传入 2 位置参 (dt, { position, aimTarget })：主角移至 (15, 2, -10) 时探索模式零滞后精准跟随
  const snap1 = rig.update({
    deltaSeconds: 1 / 60,
    targetPosition: { x: 15, y: 2, z: -10 },
  });
  assert.ok(
    Math.abs(snap1.target.x - 15) < 1e-4 && Math.abs(snap1.target.z - (-10)) < 1e-4,
    `SoulsCameraRig 应真实跟随 targetPosition=(15,2,-10)，实得 target=(${snap1.target.x}, ${snap1.target.z})`
  );

  // 2. 验证 focusTargetPosition 正确路由至 aimTarget
  const snapFocus = rig.update({
    deltaSeconds: 1 / 60,
    targetPosition: { x: 15, y: 2, z: -10 },
    focusTargetPosition: { x: 25, y: 4, z: -18 },
  });
  assert.ok(
    Math.abs(snapFocus.target.x - 25) < 1e-4 && Math.abs(snapFocus.target.z - (-18)) < 1e-4,
    `focusTargetPosition 应准确驱动注视点，实得 target=(${snapFocus.target.x}, ${snapFocus.target.z})`
  );

  // 3. 验证 setMode(mode, modeOptions) 完整透传 focusTarget / distance / yawRadians / pitchRadians 及 playDefaultTrack
  rig.setMode(CAMERA_RIG_MODES.PART_AIM_CLOSEUP, {
    focusTarget: { x: 30, y: 5, z: -20 },
    distance: 2.6,
    yawRadians: 0.4,
    pitchRadians: 0.15,
    playDefaultTrack: true,
  });
  let snapAim = null;
  for (let i = 0; i < 60; i += 1) {
    snapAim = rig.update({
      deltaSeconds: 1 / 60,
      targetPosition: { x: 15, y: 2, z: -10 },
    });
  }
  assert.equal(snapAim.mode, CAMERA_RIG_MODES.PART_AIM_CLOSEUP);
  assert.ok(
    Math.abs(snapAim.target.x - 30) < 0.05 && Math.abs(snapAim.target.z - (-20)) < 0.05,
    `setMode 透传 focusTarget=(30,5,-20) 应生效，实得 (${snapAim.target.x.toFixed(3)}, ${snapAim.target.z.toFixed(3)})`
  );
  // 校验 part_aim_closeup +0.35m UI 抬升仍完好保留
  assert.ok(
    snapAim.target.y >= 5.3,
    `part_aim_closeup 应保留 +0.35m UI 抬升，实得 y=${snapAim.target.y.toFixed(3)}`
  );
  rig.dispose();
});

test('PhaseK1-6: v0.2.1.0 版本对齐与跨仓只读 FTCommonTools 实证 5 工具保留且 editor/Plugins 0 KB 剥离', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^0\.(?:[2-9]|[1-9]\d+)\.\d+\.\d+$/);
  const pipeline = createFtWorldRenderPipeline({ enableShadows: false });
  assert.equal(pipeline.getDiagnostics().pipelineVersion, pkg.version);
  pipeline.dispose();

  const { packageReleaseWebBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'cross-platform-shell', 'WebBundlePackager.js').replace(/\\/g, '/')}`).href
  );
  const { auditReleaseBundle } = await import(
    new URL(`file:///${path.join(COMMON_TOOLS_ROOT, 'qa-automation-toolkit', 'ReleaseBundleAuditor.js').replace(/\\/g, '/')}`).href
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-k1-bundle-'));
  const fakeProject = path.join(tmpRoot, 'proj');
  const distOut = path.join(tmpRoot, 'dist');
  try {
    fs.mkdirSync(path.join(fakeProject, 'FTEngine', 'core'), { recursive: true });
    fs.mkdirSync(path.join(fakeProject, 'FTEngine', 'rendering', 'common'), { recursive: true });
    fs.mkdirSync(path.join(fakeProject, 'FTEngine', 'editor'), { recursive: true });
    fs.mkdirSync(path.join(fakeProject, 'FTEngine', 'Plugins', 'rapier3d'), { recursive: true });
    fs.writeFileSync(path.join(fakeProject, 'index.html'), '<!doctype html><html><body>ok</body></html>');

    for (const rel of [
      'core/NumericGuards.js',
      'core/DeviceDispatchTools.js',
      'core/GpuResourceLifecycleContract.js',
      'rendering/common/ComputeShaderTools.js',
      'rendering/common/ShaderLibTools.js',
      'rendering/common/GpuTextureAndBufferTools.js',
    ]) {
      fs.copyFileSync(path.join(ENGINE_ROOT, rel), path.join(fakeProject, 'FTEngine', rel));
    }
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'editor', 'AiDebugGizmosOverlay.js'),
      path.join(fakeProject, 'FTEngine', 'editor', 'AiDebugGizmosOverlay.js')
    );
    fs.copyFileSync(
      path.join(ENGINE_ROOT, 'Plugins', 'rapier3d', 'index.js'),
      path.join(fakeProject, 'FTEngine', 'Plugins', 'rapier3d', 'index.js')
    );

    await packageReleaseWebBundle({
      projectRootDirectory: fakeProject,
      outputDirectory: distOut,
      engineRootDirectory: ENGINE_ROOT,
      commonToolsRootDirectory: COMMON_TOOLS_ROOT,
      shellConfig: {
        projectId: 'ftengine-k1-bundle',
        productName: 'FTEngine Phase K1 Bundle',
        appIdentifier: 'com.feitu.k1',
        version: '0.2.1.0',
        semverVersion: '0.2.1',
        commercialMode: 'no-commercial',
        entryHtml: 'index.html',
        runtimeEntries: ['index.html', 'FTEngine'],
      },
    });

    assert.equal(fs.existsSync(path.join(distOut, 'FTEngine', 'core', 'DeviceDispatchTools.js')), true);
    assert.equal(fs.existsSync(path.join(distOut, 'FTEngine', 'rendering', 'common', 'ComputeShaderTools.js')), true);
    assert.equal(fs.existsSync(path.join(distOut, 'FTEngine', 'editor')), false);
    assert.equal(fs.existsSync(path.join(distOut, 'FTEngine', 'Plugins')), false);

    const audit = auditReleaseBundle({ bundleDirectory: distOut, targetPlatform: 'web' });
    assert.equal(audit.passed, true, `正式包审计失败: ${JSON.stringify(audit.issues)}`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
