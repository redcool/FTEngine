// Decision191HighFpsPresetsAndPowerBoxPost.test.mjs — 决策 #191 Wave 1A 回归单测（<=240L）。
// 覆盖：120-240Hz 高帧低热 5 档真源 + Power Box_PostEffects 单 Pass 局部后效（0 盒跳过/0 BindGroup/+0/+0）+ 零光源流动云影 + L0/行预算/双零守门。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_HIGH_FPS_QUALITY_SCHEMA,
  DEFAULT_HIGH_FPS_QUALITY_PRESET_ID,
  FT_HEAVY_EFFECT_FLAGS,
  FT_HIGH_FPS_PRESET_ORDER,
  FT_HIGH_FPS_QUALITY_PRESETS,
  resolveHighFpsQualityPreset,
  assertLowThermalDefaults,
  listHighFpsQualityPresets,
} from '../foundation/render-pipeline/index.js';
import {
  FT_CLOUD_SHADOW_DEFAULTS,
  evaluateFtCloudShadowCpu,
  packFtCloudShadowUniforms,
  WGSL_FT_CLOUD_SHADOW_PROJECTION_SNIPPET,
  GLSL300_FT_CLOUD_SHADOW_PROJECTION_SNIPPET,
  createFtCloudShadowController,
} from '../foundation/atmosphere/index.js';
import {
  FT_BOX_POST_EFFECT_PRESETS,
  FT_BOX_POST_UNIFORM_BYTES,
  FT_BOX_POST_STORAGE_BUFFER_COUNT,
  WGSL_FT_BOX_POST_EFFECTS_COMPUTE,
  GLSL300_FT_BOX_POST_EFFECTS_VERT,
  GLSL300_FT_BOX_POST_EFFECTS_FRAG,
  evaluateBoxPostEffectPixelCpu,
  createFtBoxPostEffectsPass,
} from '../rendering/box-render/index.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockWebGpuDevice() {
  const stats = { liveBuffers: 0, createBuffers: 0, destroyBuffers: 0, bindGroups: 0, writeBuffers: 0, dispatches: 0 };
  const device = {
    createBuffer(desc) {
      stats.liveBuffers += 1; stats.createBuffers += 1;
      let destroyed = false;
      return { label: desc?.label, size: desc?.size, destroy() { if (!destroyed) { destroyed = true; stats.liveBuffers -= 1; stats.destroyBuffers += 1; } } };
    },
    createSampler: (desc) => ({ label: desc?.label }),
    createShaderModule: (desc) => ({ label: desc?.label, code: desc?.code }),
    createComputePipeline: (desc) => ({ label: desc?.label, getBindGroupLayout: () => ({ id: 'bgl0' }) }),
    createBindGroup: (desc) => { stats.bindGroups += 1; return { label: desc?.label, entries: desc?.entries }; },
    queue: { writeBuffer: () => { stats.writeBuffers += 1; } },
  };
  const encoder = {
    beginComputePass: () => ({
      setPipeline() {},
      setBindGroup() {},
      dispatchWorkgroups() { stats.dispatches += 1; },
      end() {},
    }),
  };
  return { device, encoder, stats };
}

test('D191-01: 5档高帧低热画质真源、默认出厂档零重型特效与 2P/4P 分屏共享主影红线', () => {
  assert.equal(FT_HIGH_FPS_QUALITY_SCHEMA, 'ft.quality.high-fps-presets/v1');
  assert.equal(DEFAULT_HIGH_FPS_QUALITY_PRESET_ID, 'high_fps_cool');
  assert.equal(FT_HIGH_FPS_PRESET_ORDER.length, 5);
  assert.equal(listHighFpsQualityPresets().length, 5);

  const def = resolveHighFpsQualityPreset();
  assert.equal(def.id, 'high_fps_cool');
  assert.equal(def.isDefaultFactory, true);
  assert.equal(def.targetFps, 120);
  assert.equal(def.maxFps, 240);
  assert.ok(def.frameBudgetMs <= 8.33);
  assert.ok(def.thermalHeadroomPct >= 25);
  assert.equal(def.fogMode, 'sphere');
  assert.equal(def.csmStaticDynamicSplit, true);
  assert.equal(def.sharedPrimaryCsm, true);

  for (const flag of FT_HEAVY_EFFECT_FLAGS) {
    assert.equal(def.features[flag], false, `默认档 ${flag} 必须严格关闭`);
    assert.equal(def.heavyEffects[flag], false);
  }
  for (const runtimeId of ['esports_240hz', 'high_fps_cool', 'split_screen_120hz', 'balanced_quality']) {
    const chk = assertLowThermalDefaults(FT_HIGH_FPS_QUALITY_PRESETS[runtimeId]);
    assert.equal(chk.valid, true, `${runtimeId} 必须通过低热宪法校验: ${chk.issues.join(';')}`);
  }

  const ultraCheck = assertLowThermalDefaults('photo_ultra');
  assert.equal(ultraCheck.valid, false);
  assert.ok(ultraCheck.issues.length >= 6);
  assert.throws(() => assertLowThermalDefaults('photo_ultra', { throwOnViolation: true }), /违反高帧低热默认档宪法/);

  // 分屏档位与 4P 分屏覆写必须强制 sharedPrimaryCsm=true 且 secondaryPostScale<=0.5 且重型全关
  const splitDirect = resolveHighFpsQualityPreset('split_screen_120hz');
  assert.equal(splitDirect.sharedPrimaryCsm, true);
  assert.ok(splitDirect.secondaryPostScale <= 0.5);

  const forced4p = resolveHighFpsQualityPreset('photo_ultra', { splitScreenViewports: 4 });
  assert.equal(forced4p.splitScreenViewports, 4);
  assert.equal(forced4p.sharedPrimaryCsm, true);
  assert.ok(forced4p.secondaryPostScale <= 0.5);
  for (const flag of FT_HEAVY_EFFECT_FLAGS) assert.equal(forced4p.features[flag], false);

  // 语义别名零摩擦解析
  assert.equal(resolveHighFpsQualityPreset('ultra_240').id, 'esports_240hz');
  assert.equal(resolveHighFpsQualityPreset('high_120_default').id, 'high_fps_cool');
  assert.equal(resolveHighFpsQualityPreset('split_screen_4p_120').id, 'split_screen_120hz');
  assert.equal(resolveHighFpsQualityPreset('handheld_60_cool').id, 'balanced_quality');
  assert.equal(resolveHighFpsQualityPreset('showcase_quality').id, 'photo_ultra');
});

test('D191-02: FtBoxPostEffectsPass 无活跃盒 0ms 跳过 + 稳态 0 BindGroup + 4 轮 +0/+0 与双端着色器', () => {
  assert.equal(FT_BOX_POST_STORAGE_BUFFER_COUNT, 0);
  assert.equal(FT_BOX_POST_UNIFORM_BYTES, 112);
  assert.deepEqual(Object.keys(FT_BOX_POST_EFFECT_PRESETS).sort(), ['blink_vignette', 'poison_mist', 'portal_warp', 'underwater']);
  assert.ok(WGSL_FT_BOX_POST_EFFECTS_COMPUTE.includes('csBoxPostEffects'));
  assert.ok(GLSL300_FT_BOX_POST_EFFECTS_VERT.includes('#version 300 es'));
  assert.ok(GLSL300_FT_BOX_POST_EFFECTS_FRAG.includes('#version 300 es'));

  const { device, encoder, stats } = createMockWebGpuDevice();
  const hdrSrc = { tag: 'hdrSrc' }, depthV = { tag: 'depth' }, hdrOut = { tag: 'hdrOut' };
  const pass = createFtBoxPostEffectsPass({ backend: 'webgpu', gpuDevice: device });

  // 1) 无活跃盒体：严格 0 GPU 派发、0 缓冲上传、0 BindGroup
  const skipRes = pass.execute({ commandEncoder: encoder, hdrSrcView: hdrSrc, depthView: depthV, hdrOutView: hdrOut, cameraPos3: [0, 0, 0] });
  assert.equal(skipRes.executed, false);
  assert.equal(skipRes.skippedZeroCost, true);
  assert.equal(skipRes.gpuMs, 0);
  assert.equal(stats.dispatches, 0);
  assert.equal(stats.bindGroups, 0);
  assert.equal(stats.writeBuffers, 0);

  // 2) 添加盒体但在盒体之外：依旧 0 GPU 派发
  pass.addVolume({ id: 'cave_water', preset: 'underwater', center: [0, 0, 0], halfExtents: [6, 4, 6], screenRect: [0.1, 0.1, 0.9, 0.9] });
  const farRes = pass.execute({ commandEncoder: encoder, hdrSrcView: hdrSrc, depthView: depthV, hdrOutView: hdrOut, cameraPos3: [50, 0, 0] });
  assert.equal(farRes.executed, false);
  assert.equal(stats.dispatches, 0);

  // 3) 进入盒体连跑 10 帧：WebGPU Compute 执行 10 次，仅首帧建 1 次 BindGroup（稳态 0）
  for (let i = 0; i < 10; i += 1) {
    const r = pass.execute({ commandEncoder: encoder, hdrSrcView: hdrSrc, depthView: depthV, hdrOutView: hdrOut, cameraPos3: [1, 0, 1], width: 1280, height: 720, timeSec: i * 0.016 });
    assert.equal(r.executed, true);
    assert.equal(r.mode, 'webgpu');
    assert.equal(r.workgroupsX, 160);
    assert.equal(r.workgroupsY, 90);
  }
  assert.equal(stats.dispatches, 10);
  assert.equal(stats.bindGroups, 1);
  assert.equal(pass.getDiagnostics().steadyStateBindGroupCreations, 0);

  // 4) ±100m 原点漂移后与平移后的相机仍精确命中
  pass.applyOriginShift(-100, 0, 100);
  assert.equal(pass.resolveActiveVolume([-99, 0, 101])?.volume.id, 'cave_water');

  // 5) WebGL2 Uniform 与 CPU 像素裁剪区/眨眼暗角校验
  const glUniforms = pass.getWebGl2Uniforms(1280, 720, [-99, 0, 101], 1.25);
  assert.ok(glUniforms && glUniforms.uDimsWeightTime[2] > 0.99);
  assert.equal(evaluateBoxPostEffectPixelCpu({ uv: [0.02, 0.5], screenRect: [0.1, 0.1, 0.9, 0.9] }).insideRect, false);
  const blinkCenter = evaluateBoxPostEffectPixelCpu({ uv: [0.5, 0.5], preset: FT_BOX_POST_EFFECT_PRESETS.blink_vignette });
  const blinkTop = evaluateBoxPostEffectPixelCpu({ uv: [0.5, 0.95], preset: FT_BOX_POST_EFFECT_PRESETS.blink_vignette });
  assert.ok(blinkTop.vignetteAlpha > blinkCenter.vignetteAlpha + 0.5);

  pass.dispose();
  assert.equal(stats.liveBuffers, 0);

  // 6) 4 轮创建/运行/销毁 GPU 显存严格 +0/+0
  for (let round = 0; round < 4; round += 1) {
    const p = createFtBoxPostEffectsPass({ backend: 'webgpu', gpuDevice: device });
    p.addVolume({ id: `v_${round}`, preset: 'portal_warp', center: [0, 0, 0], halfExtents: [5, 5, 5] });
    p.execute({ commandEncoder: encoder, hdrSrcView: hdrSrc, depthView: depthV, hdrOutView: hdrOut, cameraPos3: [0, 0, 0] });
    p.dispose();
    assert.equal(p.getDiagnostics().allocatedGpuResources, 0);
  }
  assert.equal(stats.liveBuffers, 0);
});

test('D191-03: FtCloudShadowProjection 双层流动云影、室内遮蔽、远距淡出与 ±100m 零跳变', () => {
  assert.equal(FT_CLOUD_SHADOW_DEFAULTS.enabled, true);
  assert.ok(WGSL_FT_CLOUD_SHADOW_PROJECTION_SNIPPET.includes('ftEvalProceduralCloudShadow'));
  assert.ok(GLSL300_FT_CLOUD_SHADOW_PROJECTION_SNIPPET.includes('ftEvalProceduralCloudShadow'));

  const u = packFtCloudShadowUniforms(FT_CLOUD_SHADOW_DEFAULTS, 12.5);
  assert.equal(u.byteLength, 48);
  assert.equal(u[2], 12.5);

  // 室内屋顶 isInterior=1 与超过 fadeEndMeters 必须恒返回 1.0（绝不污染室内与远景天空）
  const indoor = evaluateFtCloudShadowCpu({ worldPos: [18, 2, 24], cameraPos: [18, 2, 24], timeSec: 5, isInterior: 1 });
  assert.equal(indoor.attenuation, 1.0);
  const farSky = evaluateFtCloudShadowCpu({ worldPos: [900, 10, 900], cameraPos: [0, 10, 0], timeSec: 5 });
  assert.equal(farSky.attenuation, 1.0);
  const disabled = evaluateFtCloudShadowCpu({ worldPos: [18, 2, 24], params: { enabled: false } });
  assert.equal(disabled.attenuation, 1.0);

  // 随时间平滑流动且落在 [baseShadowIntensity, 1.0] 物理边界内
  const samples = [0, 10, 25, 45].map((t) => evaluateFtCloudShadowCpu({ worldPos: [32, 4, -18], cameraPos: [30, 4, -20], timeSec: t }).attenuation);
  for (const a of samples) assert.ok(a >= FT_CLOUD_SHADOW_DEFAULTS.baseShadowIntensity - 1e-6 && a <= 1.0 + 1e-6);
  assert.ok(new Set(samples.map((x) => x.toFixed(4))).size >= 2, '流动云影随时间必须产生平滑变化');

  // ±100m 原点漂移后逻辑云影零跳变
  const ctrl = createFtCloudShadowController();
  ctrl.update(0.2);
  const before = ctrl.evaluateAt([120, 5, -80], { cameraPos: [110, 5, -75] });
  ctrl.applyOriginShift(-100, 0, 100);
  const after = ctrl.evaluateAt([20, 5, 20], { cameraPos: [10, 5, 25] });
  assert.ok(Math.abs(before.attenuation - after.attenuation) < 1e-12);
  assert.equal(ctrl.getStats().storageBufferCount, 0);
  ctrl.dispose();
});

test('D191-04: 行预算、L0 纯度、零裸 THREE、零空 catch、零裸 dispatchWorkgroups 与零盘符守门', () => {
  const checked = [
    { rel: 'foundation/render-pipeline/FtHighFpsQualityPresets.js', maxLines: 240, l0: true },
    { rel: 'foundation/atmosphere/FtCloudShadowProjection.js', maxLines: 220, l0: true },
    { rel: 'rendering/box-render/FtBoxPostEffectsShaders.js', maxLines: 220, l0: false },
    { rel: 'rendering/box-render/FtBoxPostEffectsPass.js', maxLines: 260, l0: false },
    { rel: 'tests/Decision191HighFpsPresetsAndPowerBoxPost.test.mjs', maxLines: 240, l0: false },
  ];
  const forbiddenTm = ['nia', 'gara'].join('');
  for (const item of checked) {
    const src = fs.readFileSync(path.join(ROOT_DIR, item.rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= item.maxLines, `${item.rel} 行数 ${lines} 超出预算 ${item.maxLines}`);
    assert.ok(!/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), `${item.rel} 禁止空 catch`);
    assert.ok(!/\bTHREE\./.test(src) && !/from\s+['"]three['"]/.test(src), `${item.rel} 禁止裸 THREE`);
    assert.ok(!/[A-Za-z]:\\/.test(src), `${item.rel} 禁止绝对盘符`);
    assert.ok(!src.toLowerCase().includes(forbiddenTm), `${item.rel} 禁止外部粒子商标词`);
    if (item.rel.startsWith('rendering/')) {
      assert.ok(!/\.dispatchWorkgroups\s*\(/.test(src), `${item.rel} 禁止裸 dispatchWorkgroups`);
    }
    if (item.l0) {
      assert.ok(!/from\s+['"]\.\.\//.test(src), `${item.rel} L0 禁止跨目录 ../ 导入`);
      assert.ok(!/\b(document|window)\./.test(src), `${item.rel} L0 禁止 DOM`);
    }
  }
});
