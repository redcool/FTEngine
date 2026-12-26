// V1020AtmosphereDecalsPsoQualityPost.test.mjs — P0(大气LUT/Froxel + Box贴花/地形融合 + 异步PSO预热/KTX2闭环) + P1(Hi-Z SSR + Unity风格FtQualitySettings + SimpleBloom/DoF) 单测。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  ATMOSPHERE_DEFAULTS,
  evaluateAtmosphereDayCycle,
  WGSL_ATMOSPHERE_SKY_VIEW_LUT_COMPUTE,
  WGSL_FROXEL_VOLUMETRIC_FOG_COMPUTE,
  GLSL300_ATMOSPHERE_AERIAL_HELPER,
} from '../foundation/atmosphere/index.js';

import {
  createBoxDecalRingPool,
  evaluateTerrainSeamBlendCpu,
  WGSL_TERRAIN_SEAM_BLEND_HELPER,
  GLSL300_TERRAIN_SEAM_BLEND_HELPER,
  WGSL_WEBGPU_BOX_DECAL_RENDER,
} from '../foundation/decals/index.js';

import {
  PSO_KINDS,
  createStartupPsoPrewarmQueue,
  buildDefaultFtPsoWarmupManifest,
} from '../foundation/pso-prewarm/index.js';

import {
  SSR_DEFAULTS,
  WGSL_BOX_PROJECTED_PROBE_HELPER,
  WGSL_WEBGPU_HIZ_SSR_COMPUTE,
  createWebGpuHiZSsrPass,
} from '../foundation/reflections/index.js';

import {
  FT_QUALITY_LEVELS,
  FT_QUALITY_PRESETS,
  autoDetectQualityLevel,
  createFtQualitySettings,
} from '../foundation/quality-settings/index.js';

import {
  WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER,
  WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE,
  WGSL_WEBGPU_SIMPLE_DOF_COMPUTE,
  createWebGpuSimpleBloomPass,
  createWebGpuSimpleDofPass,
} from '../foundation/post-process/index.js';

const ENGINE_ROOT = path.resolve(import.meta.dirname, '..');

test('TC-V1020-01: 物理大气天空 Sky-View LUT + 24h 日夜物理散射 + 可选 Froxel 体积雾（0 Storage Buffer）', () => {
  assert.deepEqual(ATMOSPHERE_DEFAULTS.skyLutSize, [192, 108]);
  assert.deepEqual(ATMOSPHERE_DEFAULTS.froxelGridSize, [80, 45, 32]);

  const sunrise = evaluateAtmosphereDayCycle({ sunElevationDeg: 4 });
  const noon = evaluateAtmosphereDayCycle({ sunElevationDeg: 62 });
  const night = evaluateAtmosphereDayCycle({ sunElevationDeg: -10 });

  assert.ok(sunrise.sunColor[0] > sunrise.sunColor[2], '低仰角日出/日落时瑞利散射应使太阳偏暖红');
  assert.ok(noon.sunIntensity > sunrise.sunIntensity && sunrise.sunIntensity > night.sunIntensity, '正午 > 日出 > 夜晚太阳强度单调');
  assert.equal(noon.sh9.length, 36, '自动输出的 SH9 球谐系数应为 36 float，直接兼容 setShCoeffs9');

  for (const wgsl of [WGSL_ATMOSPHERE_SKY_VIEW_LUT_COMPUTE, WGSL_FROXEL_VOLUMETRIC_FOG_COMPUTE]) {
    assert.equal((wgsl.match(/var<\s*storage\s*,/g) || []).length, 0, '大气 LUT 与 Froxel 严守 0 Storage Buffer');
  }
  assert.ok(GLSL300_ATMOSPHERE_AERIAL_HELPER.includes('ftApplyAerialPerspective'));
});

test('TC-V1020-02: WebGPU 1-DC Box-Volume 实例化贴花池（±100m 原点漂移 + 0-discard）与地形接缝软融合', () => {
  const pool = createBoxDecalRingPool({ capacity: 16 });
  for (let i = 0; i < 20; i += 1) {
    pool.spawn({ position: [i * 2, 0.5, -i], size: [2, 1, 2], opacity: 0.85 });
  }
  assert.equal(pool.activeCount, 16, '环形池满载后应循环覆写不越界、零 GC');
  assert.equal(pool.consumeDirty(), true);
  assert.equal(pool.consumeDirty(), false);

  const beforeX = pool.transformsFloat32[12];
  pool.applyOriginShift(-100, 0, 100);
  assert.equal(pool.consumeDirty(), true);
  assert.ok(Math.abs(pool.transformsFloat32[12] - (beforeX - 100)) < 1e-5, '±100m 大世界原点漂移必须零误差');

  assert.equal(/\bdiscard\s*;/.test(WGSL_WEBGPU_BOX_DECAL_RENDER), false, 'BoxDecal WGSL 采用透明混合 0-discard 保 Early-Z');
  assert.ok(WGSL_TERRAIN_SEAM_BLEND_HELPER.includes('fn ftEvalTerrainSeamBlend'));
  assert.ok(GLSL300_TERRAIN_SEAM_BLEND_HELPER.includes('float ftEvalTerrainSeamBlend'));

  const baseW = evaluateTerrainSeamBlendCpu({ worldY: 10.0, terrainHeightY: 10.0, blendHeightMeters: 0.65 });
  const topW = evaluateTerrainSeamBlendCpu({ worldY: 11.2, terrainHeightY: 10.0, blendHeightMeters: 0.65 });
  assert.equal(baseW, 1, '地表交界处接缝混合权重应为 1.0');
  assert.equal(topW, 0, '高于混合带顶部处接缝混合权重应平滑归 0');
});

test('TC-V1020-03: StartupPsoPrewarmQueue 异步并发预热、去重、进度上报与 KTX2 离线工具链存在校验', async () => {
  const progressEvents = [];
  const q = createStartupPsoPrewarmQueue({
    maxConcurrency: 2,
    onProgress: (ev) => progressEvents.push(ev),
  });

  assert.equal(q.enqueue({ key: 'vm_cull', kind: PSO_KINDS.WEBGPU_COMPUTE, factory: async () => ({ id: 'cull' }) }), true);
  assert.equal(q.enqueue({ key: 'vm_cull', kind: PSO_KINDS.WEBGPU_COMPUTE, factory: async () => ({ id: 'dup' }) }), false, '重复 key 必须幂等去重');
  q.enqueue({ key: 'vm_resolve', kind: PSO_KINDS.WEBGPU_COMPUTE, factory: async () => ({ id: 'resolve' }) });
  q.enqueue({ key: 'bad_pso', kind: PSO_KINDS.WEBGPU_RENDER, factory: async () => { throw new Error('mock_err'); } });

  const summary = await q.warmupAll();
  assert.equal(summary.totalEnqueued, 3);
  assert.equal(summary.completed, 2);
  assert.equal(summary.failed, 1, '单条 PSO 异常应安全隔离不中断整体预热队列');
  assert.deepEqual(q.getPipeline('vm_resolve'), { id: 'resolve' });
  assert.equal(q.getPipeline('bad_pso'), null);
  assert.equal(progressEvents[progressEvents.length - 1].progress, 1);

  const manifest = buildDefaultFtPsoWarmupManifest({ giMode: 'ssrc', reflectionMode: 'sspr' });
  assert.ok(manifest.includes('gi_ssrc_trace_merge') && manifest.includes('refl_sspr_project'));

  // 确认 FTCommonTools 现有 KTX2 离线压图管线完整在位
  const ktx2Cli = path.resolve(ENGINE_ROOT, '..', 'FTCommonTools', 'ktx2-pipeline', 'pack-ktx2.mjs');
  assert.equal(fs.existsSync(ktx2Cli), true, 'FTCommonTools/ktx2-pipeline/pack-ktx2.mjs 应完整就绪');
});

test('TC-V1020-04: 独立多角度 Hi-Z SSR 反射组件（与 SSPR 互补 · 0 Storage Buffer · 默认关闭零分配）', () => {
  assert.equal(SSR_DEFAULTS.maxRoughnessCutoff, 0.45);
  assert.equal((WGSL_WEBGPU_HIZ_SSR_COMPUTE.match(/var<\s*storage\s*,/g) || []).length, 0);
  assert.ok(WGSL_BOX_PROJECTED_PROBE_HELPER.includes('fn ftBoxProjectCubemapDir'));

  const ssr = createWebGpuHiZSsrPass({ device: null, enabled: false });
  assert.equal(ssr.isEnabled, false);
  assert.equal(ssr.encode({}, { width: 1920, height: 1080 }), false, '关闭状态零 GPU 创建与零开销');
});

test('TC-V1020-05: 对标 Unity QualitySettings 的 FtQualitySettings（5 档自动定档 + 单键覆写 + 一键下发全管线）', () => {
  assert.equal(autoDetectQualityLevel({ isMobile: true, isWebGpu: false }), FT_QUALITY_LEVELS.MOBILE_ECO);
  assert.equal(autoDetectQualityLevel({ isMobile: false, isWebGpu: true, hasSubgroups: true, hasTimestampQuery: true, screenPixels: 1920 * 1080 }), FT_QUALITY_LEVELS.ULTRA);
  assert.equal(autoDetectQualityLevel({ isMobile: false, isWebGpu: true, hasSubgroups: true, hasTimestampQuery: true, screenPixels: 3840 * 2160 }), FT_QUALITY_LEVELS.HIGH);

  const qs = createFtQualitySettings({ initialLevel: FT_QUALITY_LEVELS.HIGH });
  assert.equal(qs.getQualityName(), 'high');
  assert.equal(qs.getSettings().reflectionMode, 'sspr', 'High 档优先使用极速稳健的平面 SSPR');

  const events = [];
  const off = qs.onQualityChanged((snap, reason) => events.push({ name: snap.name, reason }));
  qs.setQualityLevel('mobile_eco');
  assert.equal(qs.getSettings().giMode, 'color_mipmap', 'Mobile-Eco 档默认启用低开销 ColorMipmap GI');
  assert.equal(qs.getSettings().simpleBloomLevel, 0, 'Mobile-Eco 档自动关闭重后效');
  qs.overrideSetting('shadowFilter', 'pcss_fast3');
  assert.equal(qs.getSettings().shadowFilter, 'pcss_fast3');
  off();
  assert.equal(events.length, 2);

  // 一键下发至全管线所有独立子系统
  const applied = {};
  qs.setQualityLevel('ultra', { resetOverrides: true });
  qs.applyToWebGpuPipeline({
    vmRenderer: { setShadowFilterMode: (v) => { applied.shadowFilter = v; }, setErrorThresholdPx: (v) => { applied.tau = v; } },
    giSwitcher: { setMode: (v) => { applied.giMode = v; } },
    ssrPass: { setEnabled: (v) => { applied.ssr = v; } },
    atmosphere: { setFroxelEnabled: (v) => { applied.froxel = v; } },
    bloomPass: { setEnabled: (v) => { applied.bloom = v; } },
    dofPass: { setEnabled: (v) => { applied.dof = v; } },
    streamingScheduler: { setThermalThrottle: (v) => { applied.thermal = v; } },
  });
  assert.equal(applied.shadowFilter, FT_QUALITY_PRESETS.ultra.shadowFilter);
  assert.equal(applied.giMode, 'ssrc');
  assert.equal(applied.ssr, true);
  assert.equal(applied.froxel, true);
  assert.equal(applied.bloom, true);
  assert.equal(applied.dof, true);
  assert.equal(applied.thermal, false);
});

test('TC-V1020-06: PowerPost 风格 WebGPU SimpleBloom/SimpleDoF 备选组件 + 全新增 L0 文件规模/0空catch/0Three 红线', () => {
  for (const wgsl of [WGSL_WEBGPU_SIMPLE_BLOOM_PREFILTER, WGSL_WEBGPU_SIMPLE_BLOOM_COMPOSITE, WGSL_WEBGPU_SIMPLE_DOF_COMPUTE]) {
    assert.equal((wgsl.match(/var<\s*storage\s*,/g) || []).length, 0, 'SimpleBloom/SimpleDoF 严守 0 Storage Buffer');
  }
  const bloom = createWebGpuSimpleBloomPass({ device: null, enabled: false });
  const dof = createWebGpuSimpleDofPass({ device: null, enabled: false });
  assert.equal(bloom.encode({}, { width: 1920, height: 1080 }), false);
  assert.equal(dof.encode({}, { width: 1920, height: 1080 }), false);

  const newFiles = [
    'foundation/atmosphere/AtmosphericSkyLutSystem.js',
    'foundation/decals/WebGpuBoxDecalAndSeamSystem.js',
    'foundation/pso-prewarm/StartupPsoPrewarmQueue.js',
    'foundation/reflections/WebGpuHiZSsrPass.js',
    'foundation/quality-settings/FtQualitySettings.js',
    'foundation/post-process/WebGpuSimplePostPasses.js',
  ];
  for (const rel of newFiles) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.trim().split(/\r?\n/).length;
    assert.ok(lines <= 450, `${rel} 超出 450L 规模红线: ${lines}L`);
    assert.equal((src.match(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g) || []).length, 0, `${rel} 不得含空 catch`);
    assert.equal(/from\s+['"]three['"]/.test(src), false, `L0 ${rel} 严禁静态导入 three`);
    assert.equal(/file:\/\/\/[A-Za-z]:|[A-Za-z]:\\/.test(src), false, `${rel} 严禁含本机绝对盘符`);
  }
});
