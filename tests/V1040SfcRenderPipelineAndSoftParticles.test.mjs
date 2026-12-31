// V1040SfcRenderPipelineAndSoftParticles.test.mjs — SFC 数据驱动渲染流程调度器（FtRenderPipelineControl + DrawObjectsPass + Blackboard + CommandBuffer）+ WebGPU 软粒子 + F9 管线剖面器 + 大峡谷全特性开关综合门禁单测。

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderPipeline, simplePost, atmosphere } from '../foundation/index.js';
import {
  foundation as rootFoundation,
  createFtGraphicsBootstrap as rootCreateBootstrap,
} from '../index.js';
import {
  FT_RT_KEYS,
  FT_DRAW_TRACKS,
  FT_BUILTIN_PASS_TYPES,
  DEFAULT_SFC_PIPELINE_RECIPE,
  createFtRenderTargetBlackboard,
  createFtCommandBuffer,
  createFtRenderPassRegistry,
  registerBuiltinSfcPasses,
  createFtRenderPipelineControl,
  createDefaultFtRenderPipeline,
  createFtGraphicsBootstrap,
} from '../foundation/render-pipeline/index.js';
import { createVirtualMeshRenderGraph, VM_GRAPH_STAGES } from '../foundation/virtual-mesh/VirtualMeshRenderGraph.js';
import {
  WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE,
  createWebGpuAtmosphereCompositePass,
} from '../foundation/atmosphere/index.js';
import {
  SOFT_PARTICLES_DEFAULTS,
  WGSL_WEBGPU_SOFT_PARTICLES_RENDER,
  createWebGpuSoftParticlesPass,
} from '../foundation/post-process/index.js';
import {
  SHADER_LIBRARY_MODULES,
  WGSL_SHADER_LIBRARY_INTEGRATION_FRAG,
  GLSL300_SHADER_LIBRARY_INTEGRATION_FRAG,
} from '../foundation/ft-shader-compiler/index.js';
import {
  WGSL_UNIFIED_BOX_DECAL_FRAG,
  GLSL300_UNIFIED_BOX_DECAL_FRAG,
} from '../foundation/decals/index.js';
import { createFtPassProfilerOverlay } from '../editor/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function makeMockGpuDevice() {
  let createdTex = 0, destroyedTex = 0, createdBuf = 0, destroyedBuf = 0, drawCalls = 0, computeDispatches = 0;
  const device = {
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createTexture: (desc) => {
      createdTex += 1;
      return {
        desc,
        createView: () => ({ isView: true, format: desc.format }),
        destroy: () => { destroyedTex += 1; },
      };
    },
    createBuffer: (desc) => {
      createdBuf += 1;
      return { desc, destroy: () => { destroyedBuf += 1; } };
    },
    queue: {
      writeBuffer: () => {},
      writeTexture: () => {},
    },
  };
  const encoder = {
    beginRenderPass: () => ({
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => { drawCalls += 1; },
      end: () => {},
    }),
    beginComputePass: () => ({
      setPipeline: () => {},
      setBindGroup: () => {},
      dispatchWorkgroups: () => { computeDispatches += 1; },
      end: () => {},
    }),
  };
  return {
    device,
    encoder,
    stats: () => ({ createdTex, destroyedTex, createdBuf, destroyedBuf, drawCalls, computeDispatches }),
  };
}

describe('V1040 · SFC 数据驱动渲染管线 + WebGPU 软粒子 + F9 剖面器 + 大峡谷全特性开关', () => {
  it('TC-V1040-01: FtRenderTargetBlackboard 支持声明/自适应重建/外部 HDR 乒乓挂载与 0 泄漏逆序销毁', () => {
    const mock = makeMockGpuDevice();
    const bb = createFtRenderTargetBlackboard({ device: mock.device });
    bb.declareTarget('_HalfGlow', { format: 'rgba16float', scale: 0.5 });
    bb.declareTarget('_CustomMask', { format: 'rgba8unorm', scale: 1.0 });

    const g1 = bb.ensureTargets(1920, 1080);
    assert.equal(g1, 1);
    assert.equal(bb.getTarget('_HalfGlow').width, 960);
    assert.equal(bb.getTarget('_HalfGlow').height, 540);
    assert.equal(mock.stats().createdTex, 2);

    // 尺寸不变不应重建纹理
    const g2 = bb.ensureTargets(1920, 1080);
    assert.equal(g2, 1);
    assert.equal(mock.stats().createdTex, 2);

    // 分辨率切换自动销毁旧纹理并重建
    const g3 = bb.ensureTargets(2560, 1440);
    assert.equal(g3, 2);
    assert.equal(mock.stats().createdTex, 4);
    assert.equal(mock.stats().destroyedTex, 2);

    // 外部 HDR Ping-Pong 同步
    let swapHits = 0;
    let ping = 0;
    bb.bindExternalHdrPingPong({
      getHdrView: () => (ping === 0 ? 'VIEW_A' : 'VIEW_B'),
      getScratchHdrView: () => (ping === 0 ? 'VIEW_B' : 'VIEW_A'),
      swapHdrPingPong: () => { ping ^= 1; swapHits += 1; },
    });
    assert.equal(bb.getActiveHdrView(), 'VIEW_A');
    assert.equal(bb.getNextHdrView(), 'VIEW_B');
    bb.swapHdr();
    assert.equal(swapHits, 1);
    assert.equal(bb.getActiveHdrView(), 'VIEW_B');

    bb.dispose();
    assert.equal(bb.isDisposed, true);
    assert.equal(mock.stats().destroyedTex, 4);
  });

  it('TC-V1040-02: FtCommandBuffer 统一封装 setRenderTarget / dispatchCompute / drawInstanced / blitToTarget(自动乒乓)', () => {
    const mock = makeMockGpuDevice();
    const bb = createFtRenderTargetBlackboard({ device: mock.device });
    bb.setExternalTarget(FT_RT_KEYS.CAMERA_COLOR_ATTACHMENT_A, { view: 'HDR_A_VIEW' });
    bb.setExternalTarget(FT_RT_KEYS.CAMERA_COLOR_ATTACHMENT_B, { view: 'HDR_B_VIEW' });
    bb.setExternalTarget(FT_RT_KEYS.CAMERA_DEPTH_TEXTURE, { view: 'DEPTH_VIEW' });

    const cmd = createFtCommandBuffer({ backend: 'webgpu', blackboard: bb });
    cmd.beginFrame({ encoder: mock.encoder, backend: 'webgpu', trace: true });

    const bound = cmd.setRenderTarget([FT_RT_KEYS.CAMERA_COLOR_TEXTURE], FT_RT_KEYS.CAMERA_DEPTH_TEXTURE);
    assert.equal(bound.colorViews[0], 'HDR_A_VIEW');
    assert.equal(bound.depthView, 'DEPTH_VIEW');

    assert.equal(cmd.dispatchCompute({ pipeline: {}, bindGroup: {}, wgX: 8, wgY: 4, label: 'test_cs' }), true);
    assert.equal(cmd.drawInstanced({ pipeline: {}, bindGroup: {}, vertexCount: 6, instanceCount: 10, label: 'test_draw' }), true);

    let blitArgs = null;
    const drew = cmd.blitToTarget({
      blitToNextPostTarget: true,
      label: 'bloom_pingpong',
      customBlitFn: (args) => { blitArgs = args; return true; },
    });
    assert.equal(drew, true);
    assert.equal(blitArgs.srcView, 'HDR_A_VIEW');
    assert.equal(blitArgs.dstView, 'HDR_B_VIEW');
    assert.equal(bb.getActiveHdrView(), 'HDR_B_VIEW');

    const stats = cmd.getStats();
    assert.equal(stats.computeDispatches, 1);
    assert.equal(stats.drawCalls, 1);
    assert.equal(stats.blits, 1);
    assert.equal(cmd.getTrace().length, 4);
  });

  it('TC-V1040-03: DrawObjectsPass 数据驱动四轨分发 + 默认 JSON 配方 + 动态重排 moveFeature + interrupt 单步断点 + frameInterval 分帧', () => {
    const order = [];
    let blitOnceCount = 0;
    const { pipeline } = createDefaultFtRenderPipeline({
      backend: 'webgpu',
      services: {
        trackRenderers: {
          [FT_DRAW_TRACKS.FT_VM]: ({ renderTrack, queue }) => order.push(`${renderTrack}:${queue}`),
          [FT_DRAW_TRACKS.FT_INSTANCE]: ({ renderTrack, queue }) => order.push(`${renderTrack}:${queue}`),
          [FT_DRAW_TRACKS.FT_STATIC_BATCH]: ({ renderTrack, queue }) => order.push(`${renderTrack}:${queue}`),
          [FT_DRAW_TRACKS.FT_SINGLE_OBJECT]: ({ renderTrack, queue }) => order.push(`${renderTrack}:${queue}`),
        },
        callbacks: {
          atmosphere_sky: () => order.push('atmosphere_sky'),
          soft_particles: () => order.push('soft_particles'),
          final_gamma_blit: () => { order.push('final_gamma_blit'); return true; },
        },
      },
    });

    assert.ok(DEFAULT_SFC_PIPELINE_RECIPE.features.length >= 10);
    // 默认配方中全部新增可选扩展 Pass 均处于关闭态（零基线回归开销）
    for (const optId of ['atmosphere_sky', 'box_decals', 'soft_particles', 'dynamic_gi', 'hiz_ssr', 'simple_bloom', 'simple_dof']) {
      assert.equal(pipeline.getFeature(optId).enabled, false, `${optId} should default to disabled`);
    }

    // 第 1 帧：四轨 + final_gamma_blit 严格按默认配方顺序执行
    const r1 = pipeline.executeFrame({ backend: 'webgpu', width: 1280, height: 720, sceneId: 'canyon_a' });
    assert.deepEqual(order, [
      'ft_vm:opaque',
      'ft_instance:opaque',
      'ft_static_batch:opaque',
      'ft_single_object:opaque',
      'final_gamma_blit',
    ]);
    assert.equal(r1.executedCount, 5);
    assert.equal(r1.interruptedAtId, null);

    // 动态重排：将 ft_instance 挪到 ft_vm 之前
    order.length = 0;
    assert.equal(pipeline.moveFeature('draw_instance_opaque', 0), true);
    pipeline.executeFrame({ backend: 'webgpu', width: 1280, height: 720, sceneId: 'canyon_a' });
    assert.equal(order[0], 'ft_instance:opaque');
    assert.equal(order[1], 'ft_vm:opaque');

    // SFC interrupt 单步断点调试：停在 draw_vm_opaque，后续全部 Pass 立即中断不执行
    order.length = 0;
    pipeline.setFeatureInterrupt('draw_vm_opaque', true);
    const rBrk = pipeline.executeFrame({ backend: 'webgpu', width: 1280, height: 720, sceneId: 'canyon_a' });
    assert.equal(rBrk.interruptedAtId, 'draw_vm_opaque');
    assert.deepEqual(order, ['ft_instance:opaque', 'ft_vm:opaque']);
    pipeline.setFeatureInterrupt('draw_vm_opaque', false);

    // frameInterval 分帧 + BlitToTarget.isBlitOnce 单次烘焙 & 切场景重触发验证
    pipeline.setFeatureEnabled('atmosphere_sky', true);
    pipeline.setFeatureFrameInterval('atmosphere_sky', 2);
    pipeline.addFeature({
      id: 'bake_once_lut',
      type: FT_BUILTIN_PASS_TYPES.BLIT_TO_TARGET,
      label: '单次烘焙 LUT',
      enabled: true,
      params: { isBlitOnce: true, callbackKey: 'bake_once_cb' },
    });
    const extraCbs = {
      bake_once_cb: () => { blitOnceCount += 1; return true; },
    };

    // 连续跑 3 帧（同一场景）
    let atmoRuns = 0;
    for (let k = 0; k < 3; k += 1) {
      order.length = 0;
      pipeline.executeFrame({ backend: 'webgpu', width: 1280, height: 720, sceneId: 'canyon_a', frameData: { callbacks: extraCbs } });
      if (order.includes('atmosphere_sky')) atmoRuns += 1;
    }
    assert.ok(atmoRuns >= 1 && atmoRuns <= 2, 'frameInterval=2 should time-slice executions');
    assert.equal(blitOnceCount, 1, 'isBlitOnce should run exactly once per scene');

    // 切换 sceneId 后 isBlitOnce 自动重新触发 1 次
    pipeline.executeFrame({ backend: 'webgpu', width: 1280, height: 720, sceneId: 'lucy_b', frameData: { callbacks: extraCbs } });
    assert.equal(blitOnceCount, 2, 'isBlitOnce should re-arm on scene change');

    pipeline.dispose();
  });

  it('TC-V1040-04: WebGL2 后端自动过滤仅支持 WebGPU 的 Pass（双端零崩溃兼容）', () => {
    const hits = [];
    const { pipeline } = createDefaultFtRenderPipeline({
      backend: 'webgl2',
      services: {
        trackRenderers: {
          dispatch: ({ renderTrack }) => hits.push(renderTrack),
        },
        callbacks: {
          final_gamma_blit: () => { hits.push('final_blit'); return true; },
        },
      },
    });
    pipeline.setFeatureEnabled('soft_particles', true); // webgpu-only
    const res = pipeline.executeFrame({ backend: 'webgl2', width: 800, height: 600 });
    assert.equal(hits.includes('ft_vm'), false, 'ft_vm is webgpu-only and must be skipped on webgl2');
    assert.deepEqual(hits, ['ft_instance', 'ft_static_batch', 'ft_single_object', 'final_blit']);
    const spTiming = res.timings.find((t) => t.id === 'soft_particles');
    assert.equal(spTiming.status, 'skipped');
    assert.equal(spTiming.reason, 'backend_webgl2_unsupported');
    pipeline.dispose();
  });

  it('TC-V1040-05: WebGpuSoftParticlesPass 满足 0 Storage Buffer、0-discard、默认关闭 0 显存分配与逆序销毁', () => {
    assert.ok(WGSL_WEBGPU_SOFT_PARTICLES_RENDER.includes('mergedDepthTex'));
    assert.ok(WGSL_WEBGPU_SOFT_PARTICLES_RENDER.includes('ssShadowTex'));
    assert.ok(WGSL_WEBGPU_SOFT_PARTICLES_RENDER.includes('invViewProj'));
    assert.equal(/\bvar<\s*storage\b/.test(WGSL_WEBGPU_SOFT_PARTICLES_RENDER), false, 'Soft particles must use 0 storage buffers');
    assert.equal(/\bdiscard\s*;/.test(WGSL_WEBGPU_SOFT_PARTICLES_RENDER), false, 'Soft particles must be 0-discard');
    assert.equal(simplePost.SOFT_PARTICLES_DEFAULTS, SOFT_PARTICLES_DEFAULTS);

    const mock = makeMockGpuDevice();
    const pass = createWebGpuSoftParticlesPass({ device: mock.device, enabled: false });
    assert.equal(pass.isEnabled, false);
    assert.equal(pass.isGpuAllocated, false);

    // 关闭态编码返回 false 且不分配任何 GPU 资源
    const vp = new Float32Array(16); vp[0] = vp[5] = vp[10] = vp[15] = 1;
    assert.equal(pass.encode(mock.encoder, { width: 1280, height: 720, vp16: vp, invVp16: vp, hdrView: {}, mergedDepthView: {} }), false);
    assert.equal(mock.stats().createdBuf, 0);
    assert.equal(mock.stats().createdTex, 0);

    // 开启后惰性分配 1 Uniform Buffer + 1x1 fallback 阴影纹理，并发射 1 次实例化绘制
    pass.setEnabled(true);
    pass.setParticleCount(160);
    pass.setIntensity(0.9);
    assert.equal(pass.encode(mock.encoder, { width: 1280, height: 720, vp16: vp, invVp16: vp, hdrView: {}, mergedDepthView: {}, ssShadowView: {} }), true);
    assert.equal(pass.isGpuAllocated, true);
    assert.equal(mock.stats().drawCalls, 1);
    assert.equal(mock.stats().createdBuf, 1);
    assert.equal(mock.stats().createdTex, 1);

    pass.dispose();
    assert.equal(mock.stats().destroyedBuf, 1);
    assert.equal(mock.stats().destroyedTex, 1);
  });

  it('TC-V1040-06: FtPassProfilerOverlay (F9) 在无头 Node 下完整支持瀑布快照、开关、断点与重排', () => {
    const reg = registerBuiltinSfcPasses(createFtRenderPassRegistry());
    const ctrl = createFtRenderPipelineControl({
      passRegistry: reg,
      features: [
        { id: 'p_a', type: 'custom_callback', label: 'Pass A', enabled: true },
        { id: 'p_b', type: 'custom_callback', label: 'Pass B', enabled: true },
        { id: 'p_c', type: 'custom_callback', label: 'Pass C', enabled: false },
      ],
      services: { callbacks: { p_a: () => {}, p_b: () => {}, p_c: () => {} } },
    });

    const overlay = createFtPassProfilerOverlay({ pipelineControl: ctrl, container: null, windowObj: null, initiallyOpen: false });
    ctrl.executeFrame({ width: 640, height: 360 });

    const s0 = overlay.getSnapshot();
    assert.equal(s0.totalPassCount, 3);
    assert.equal(s0.executedCount, 2);

    assert.equal(overlay.togglePassInterrupt('p_a'), true);
    ctrl.executeFrame({ width: 640, height: 360 });
    const s1 = overlay.getSnapshot();
    assert.equal(s1.interruptedAtId, 'p_a');
    assert.equal(s1.executedCount, 1);

    assert.equal(overlay.movePass('p_c', 0), true);
    assert.equal(ctrl.listFeatures()[0].id, 'p_c');
    assert.equal(overlay.togglePassEnabled('p_c'), true);
    assert.equal(ctrl.getFeature('p_c').enabled, true);

    overlay.open();
    assert.equal(overlay.isOpen, true);
    overlay.toggle();
    assert.equal(overlay.isOpen, false);
    overlay.dispose();
    ctrl.dispose();
  });

  it('TC-V1040-07: 大峡谷展示页 v0920 完整挂载 SFC 管线、F9 剖面器与全部新特性独立开关（默认关）', () => {
    const html = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v0920-real-nanite-scans-lucy-valley-benchmark.html'), 'utf8');
    for (const token of [
      'createDefaultFtRenderPipeline',
      'createFtPassProfilerOverlay',
      'createFtQualitySettings',
      'createWebGpuAtmosphericSkyLutSystem',
      'createUnifiedBoxDecalSystem',
      'createWebGpuSoftParticlesPass',
      'createWebGpuHiZSsrPass',
      'id="sel-quality"',
      'createV0920UnifiedLightsStore',
      'id="btn-add-dir"',
      'id="btn-atmo"',
      'id="btn-froxel"',
      'id="btn-decals"',
      'id="btn-stamp-decal"',
      'id="btn-particles"',
      'id="btn-ssr"',
      'id="btn-bloom"',
      'id="btn-dof"',
      'getSfcPassTimings',
      'qualitySettings.setQualityLevel(',
      'atmosphere: atmoSystem',
    ]) {
      assert.ok(html.includes(token), `v0920 showcase must contain "${token}"`);
    }
    assert.equal(html.includes('qualitySettings.setLevel('), false, 'v0920 must not call nonexistent setLevel()');
    assert.equal(renderPipeline.DEFAULT_SFC_PIPELINE_RECIPE, DEFAULT_SFC_PIPELINE_RECIPE);
  });

  it('TC-V1040-08: 中间 RT 全部采用 Unity 规范无缩写命名 + 无 ft 前缀驼峰跨平台 Shader 抽象库双端等价生成', () => {
    // 1. 验证 Unity 规范 RT 命名（零神秘缩写）
    assert.equal(FT_RT_KEYS.CAMERA_COLOR_ATTACHMENT_A, '_CameraColorAttachmentA');
    assert.equal(FT_RT_KEYS.CAMERA_COLOR_ATTACHMENT_B, '_CameraColorAttachmentB');
    assert.equal(FT_RT_KEYS.CAMERA_COLOR_TEXTURE, '_CameraColorTexture');
    assert.equal(FT_RT_KEYS.CAMERA_DEPTH_ATTACHMENT, '_CameraDepthAttachment');
    assert.equal(FT_RT_KEYS.CAMERA_DEPTH_TEXTURE, '_CameraDepthTexture');
    assert.equal(FT_RT_KEYS.MAIN_LIGHT_SHADOWMAP_TEXTURE, '_MainLightShadowmapTexture');
    assert.equal(FT_RT_KEYS.SCREEN_SPACE_SHADOWMAP_TEXTURE, '_ScreenSpaceShadowmapTexture');
    assert.equal(FT_RT_KEYS.SCREEN_SPACE_OCCLUSION_TEXTURE, '_ScreenSpaceOcclusionTexture');

    // 2. 验证 Shader 抽象库无 ft 前缀、纯驼峰命名，且双端平台常量自动隔离
    assert.deepEqual(SHADER_LIBRARY_MODULES, ['core', 'space_depth', 'color', 'lighting', 'fragment_utils']);
    assert.ok(WGSL_SHADER_LIBRARY_INTEGRATION_FRAG.includes('const PLATFORM_REVERSED_Z : f32 = 1.0;'));
    assert.ok(WGSL_SHADER_LIBRARY_INTEGRATION_FRAG.includes('const PLATFORM_UV_STARTS_AT_TOP : f32 = 1.0;'));
    assert.ok(GLSL300_SHADER_LIBRARY_INTEGRATION_FRAG.includes('const float PLATFORM_REVERSED_Z = 0.0;'));
    assert.ok(GLSL300_SHADER_LIBRARY_INTEGRATION_FRAG.includes('const float PLATFORM_UV_STARTS_AT_TOP = 0.0;'));

    const expectedCamelFns = [
      'Saturate', 'SafeRcp', 'SafeNormalize', 'PositivePow', 'ClampHdr', 'InterleavedGradientNoise',
      'ScreenUvToNdc', 'ClipToScreenUv', 'RawDepthToNdcZ', 'IsSkyDepth', 'CompareCloserDepth',
      'LinearEyeDepth', 'ComputeWorldSpacePosition', 'ReconstructWorldNormalFromPosition',
      'Luminance', 'SRGBToLinear', 'LinearToSRGB', 'ACESToneMapping', 'UnpackNormalRG', 'EncodeOctNormal', 'DecodeOctNormal',
      'DistributionGGX', 'GeometrySchlickGGX', 'GeometrySmith', 'FresnelSchlick', 'FresnelSchlickRoughness', 'ComputeDirectionalPbr',
    ];
    for (const fnName of expectedCamelFns) {
      assert.ok(WGSL_SHADER_LIBRARY_INTEGRATION_FRAG.includes(`fn ${fnName}(`), `WGSL ShaderLibrary missing ${fnName}`);
      assert.ok(GLSL300_SHADER_LIBRARY_INTEGRATION_FRAG.includes(` ${fnName}(`), `GLSL300 ShaderLibrary missing ${fnName}`);
    }
    assert.equal(/\bfn\s+ft[A-Z]/.test(WGSL_SHADER_LIBRARY_INTEGRATION_FRAG), false, 'ShaderLibrary functions must not carry ft prefix');

    // 3. 验证 UnifiedBoxDecalSystem 已通过抽象层屏蔽平台深度/法线差异
    assert.ok(WGSL_UNIFIED_BOX_DECAL_FRAG.includes('ComputeWorldSpacePosition('));
    assert.ok(GLSL300_UNIFIED_BOX_DECAL_FRAG.includes('ComputeWorldSpacePosition('));
    assert.ok(WGSL_UNIFIED_BOX_DECAL_FRAG.includes('ReconstructWorldNormalFromPosition('));
    assert.ok(GLSL300_UNIFIED_BOX_DECAL_FRAG.includes('ReconstructWorldNormalFromPosition('));
  });

  it('TC-V1040-09: SFC 回调钩子系统 + VirtualMeshRenderGraph 单层接管 + WebGpuAtmosphereCompositePass + createFtGraphicsBootstrap 一行门面 + F9 保存配方', async () => {
    // 1. VirtualMeshRenderGraph 底层 100% 由 FtRenderPipelineControl 驱动，支持插入自定义 Pass、单步断点与硬件 gpuMs 回填
    const log = [];
    const rg = createVirtualMeshRenderGraph({ backend: 'webgpu' });
    rg.addPass({ name: 'p_cull', stage: VM_GRAPH_STAGES.L3_CULL, encode: () => log.push('cull') });
    rg.addPass({ name: 'p_resolve', stage: VM_GRAPH_STAGES.L5_RESOLVE, encode: () => log.push('resolve') });
    rg.addPass({ name: 'p_blit', stage: VM_GRAPH_STAGES.L6_POST, encode: () => log.push('blit') });

    const sfc = rg.getSfcPipelineControl();
    sfc.registerCallback('game_outline', () => log.push('game_outline'));
    sfc.insertFeatureBefore('p_blit', { id: 'game_outline', type: 'custom_callback', label: '游戏自定义描边', enabled: true });
    const unsubHook = sfc.addPassHook('p_resolve', {
      before: () => log.push('before_resolve'),
      after: () => log.push('after_resolve'),
    });
    const unsubFrame = sfc.onBeforeFrame(() => log.push('before_frame'));

    let interruptedSeen = null;
    rg.execute(null, { rtW: 1280, rtH: 720, gpuTimingsByPassId: { p_resolve: 1.42 } });
    assert.deepEqual(log, ['before_frame', 'cull', 'before_resolve', 'resolve', 'after_resolve', 'game_outline', 'blit']);
    assert.equal(sfc.getPassTimings().find((t) => t.id === 'p_resolve').gpuMs, 1.42);

    // 断点中断在 p_resolve 时自动触发 onInterruptedPresent
    log.length = 0;
    sfc.setFeatureInterrupt('p_resolve', true);
    rg.execute(null, { rtW: 1280, rtH: 720, onInterruptedPresent: (_e, id) => { interruptedSeen = id; } });
    assert.equal(interruptedSeen, 'p_resolve');
    assert.equal(log.includes('blit'), false);

    unsubHook();
    unsubFrame();
    rg.dispose();

    // 2. WebGpuAtmosphereCompositePass: 0 Storage Buffer、复用 ShaderLibrary、惰性分配与释放
    assert.ok(WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE.includes('ComputeWorldSpacePosition'));
    assert.ok(WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE.includes('IsSkyDepth'));
    assert.equal(/\bvar<\s*storage\b/.test(WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE), false);
    assert.equal(atmosphere.WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE, WGSL_WEBGPU_ATMOSPHERE_COMPOSITE_COMPUTE);

    const mock = makeMockGpuDevice();
    mock.device.createSampler = () => ({});
    const atmoComp = createWebGpuAtmosphereCompositePass({ device: mock.device, enabled: false });
    const invVp = new Float32Array(16); invVp[0] = invVp[5] = invVp[10] = invVp[15] = 1;
    assert.equal(atmoComp.encode(mock.encoder, { width: 640, height: 360, invVp16: invVp, hdrSrcView: {}, depthView: {}, skyLutView: {}, hdrDstView: {} }), false);
    assert.equal(atmoComp.isGpuAllocated, false);
    atmoComp.setEnabled(true);
    assert.equal(atmoComp.encode(mock.encoder, { width: 640, height: 360, invVp16: invVp, hdrSrcView: {}, depthView: {}, skyLutView: {}, hdrDstView: {} }), true);
    assert.equal(mock.stats().computeDispatches, 1);
    atmoComp.dispose();

    // 3. createFtGraphicsBootstrap 一行门面 + 根入口导出 + F9 保存管线 JSON
    assert.equal(rootCreateBootstrap, createFtGraphicsBootstrap);
    assert.equal(rootFoundation.renderPipeline.createFtGraphicsBootstrap, createFtGraphicsBootstrap);
    const bootLog = [];
    const boot = createFtGraphicsBootstrap({
      backend: 'webgpu',
      qualityLevel: 'high',
      recipe: DEFAULT_SFC_PIPELINE_RECIPE,
      trackRenderers: { dispatch: ({ renderTrack }) => bootLog.push(renderTrack) },
      callbacks: { final_gamma_blit: () => { bootLog.push('final'); return true; } },
      passHooks: { draw_vm_opaque: { after: () => bootLog.push('after_vm') } },
    });
    boot.pipeline.executeFrame({ width: 1280, height: 720 });
    assert.ok(bootLog.includes('ft_vm') && bootLog.includes('after_vm'));
    const report = boot.getStartupReport();
    assert.equal(report.qualityLevel, 'high');
    assert.equal(report.pipeline.hookCounts.targetedPass, 1);

    let savedPayload = null;
    const prof = createFtPassProfilerOverlay({
      pipelineControl: boot.pipeline,
      container: null,
      windowObj: null,
      saveBridge: { saveJson: async (p, data) => { savedPayload = { p, data }; return { ok: true }; } },
    });
    const saveRes = await prof.savePipelineRecipe();
    assert.equal(saveRes.ok, true);
    assert.ok(savedPayload.p.endsWith('render-pipeline.json'));
    assert.equal(savedPayload.data.features.length, DEFAULT_SFC_PIPELINE_RECIPE.features.length);
    prof.dispose();
    boot.dispose();
  });

  it('TC-V1040-10: 本次新增全部运行时源码严守 <=450L、L0 零 Three/DOM、0 空 catch、0 盘符残留', () => {
    const files = [
      'foundation/render-pipeline/FtRenderTargetBlackboard.js',
      'foundation/render-pipeline/FtCommandBuffer.js',
      'foundation/render-pipeline/FtRenderPassRegistry.js',
      'foundation/render-pipeline/FtBuiltinSfcPasses.js',
      'foundation/render-pipeline/FtRenderPipelineControl.js',
      'foundation/render-pipeline/FtGraphicsBootstrap.js',
      'foundation/render-pipeline/index.js',
      'foundation/ft-shader-compiler/shader-library/ShaderApiPlatform.js',
      'foundation/ft-shader-compiler/shader-library/CoreShaderLibrary.js',
      'foundation/ft-shader-compiler/shader-library/SpaceDepthShaderLibrary.js',
      'foundation/ft-shader-compiler/shader-library/ColorShaderLibrary.js',
      'foundation/ft-shader-compiler/shader-library/LightingShaderLibrary.js',
      'foundation/ft-shader-compiler/shader-library/ShaderLibraryAuditFixture.js',
      'foundation/ft-shader-compiler/shader-library/index.js',
      'foundation/atmosphere/WebGpuAtmosphereCompositePass.js',
      'foundation/post-process/WebGpuSoftParticlesPass.js',
      'foundation/virtual-mesh/VirtualMeshRenderGraph.js',
      'foundation/virtual-mesh/WebGpuTimestampProfiler.js',
      'editor/FtPassProfilerOverlay.js',
    ];
    for (const rel of files) {
      const full = path.join(ENGINE_ROOT, rel);
      const src = fs.readFileSync(full, 'utf8');
      const lines = src.split('\n').length;
      assert.ok(lines <= 450, `${rel} exceeds 450L (${lines}L)`);
      assert.equal(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} must have 0 empty catch`);
      assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} must have 0 drive-letter paths`);
      if (rel.startsWith('foundation/')) {
        assert.equal(/from\s+['"]three['"]/.test(src), false, `L0 ${rel} must not import three`);
        assert.equal(/\bdocument\./.test(src), false, `L0 ${rel} must not touch document`);
      }
    }
  });
});
