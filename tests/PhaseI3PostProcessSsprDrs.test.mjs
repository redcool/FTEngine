// PhaseI3PostProcessSsprDrs.test.mjs — 决策 #55 Phase I-3（FTEngine v0.1.8.0）后效全家桶 + WebGPU 任意平面 SSPR / WebGL2 IBL 静默降级 + DRS 奇数视口防黑边 + FtWorldRenderPipeline & QaProbeProtocol 跨仓只读联调全量单测。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { QUALITY_TIERS } from '../quality/index.js';
import {
  INTERIOR_MIN_AMBIENT_FLOOR_GUARD,
  COLOR_GRADING_LUT_PRESETS,
  COLOR_GRADING_LUT_SAMPLER_CONTRACT,
  TONE_MAP_OPERATORS,
  TONE_MAP_PRESETS,
  createToneMappingController,
  generateProceduralStripLut256x16,
  evaluateStripLut256x16Rgb,
  resolveColorGradingLutResource,
  GTAO_TIER_CONFIG,
  computeGtaoDrsHalfResViewport,
  clampGtaoDrsUv,
  evaluateGtaoLiteSample,
  createGtaoLitePass,
  SIMPLE_BLOOM_STAGE_PRESETS,
  SIMPLE_BLOOM_COMPOSITE_CONTRACT,
  computeSimpleBloomPyramid,
  clampBloomDrsUv,
  evaluateBloomPrefilterRgb,
  composeBloomExplicitSumRgb,
  createSimpleBloomPass,
  DOF_MODES,
  evaluateSimpleDofCoc,
  createSimpleDofPass,
} from '../rendering/post-process/index.js';
import {
  SSPR_MODES,
  SSPR_DEFAULT_HORIZONTAL_WATER_PLANE,
  SSPR_DEFAULT_VERTICAL_MIRROR_PLANE,
  projectWorldPointAcrossPlane,
  computeSsprDrsHalfResLayout,
  packSsprAtomicHashKey,
  unpackSsprAtomicHashKey,
  evaluateSsprArbitraryPlaneCpu,
  createSsprPlanarReflectionPass,
} from '../rendering/reflections/index.js';
import {
  createFtWorldRenderPipeline,
  WEBGL2_MAX_TEXTURE_UNITS,
} from '../rendering/pipeline/index.js';
import {
  assertPassTextureUnitsBudget,
  normalizeFtProfilerSnapshot,
} from '../../FTCommonTools/qa-automation-toolkit/QaProbeProtocol.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('PhaseI3-1: 半分辨率 GTAO-lite（仅 High/Ultra 开启）+ 4 级 Dual-Kawase SimpleBloom（禁 AdditiveBlending + 390×844×0.75=292×633 奇数视口防黑边 + 双舞台阈值）+ SimpleDOF（战斗强关）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ENGINE_ROOT, 'package.json'), 'utf8'));
  assert.ok(/^(?:0\.1\.([8-9]|\d{2,})|0\.(?:[2-9]|[1-9]\d+)\.\d+|[1-9]\d*\.\d+\.\d+)\.\d+$/.test(String(pkg.version || '')), `package.json 版本应 >= 0.1.8.0，实际 ${pkg.version}`);

  // 1) GTAO-lite：仅 High/Ultra 启用，Low/Medium 默认关闭 0 DC
  const gtao = createGtaoLitePass({ maxWidth: 390, maxHeight: 844, qualityTier: QUALITY_TIERS.LOW, drsScale: 0.75 });
  assert.equal(gtao.execute().gtaoActive, false);
  assert.equal(gtao.execute().drawCalls, 0);
  gtao.setQualityTier(QUALITY_TIERS.MEDIUM);
  assert.equal(gtao.execute().gtaoActive, false);
  gtao.setQualityTier(QUALITY_TIERS.HIGH);
  const gtaoHigh = gtao.execute();
  assert.equal(gtaoHigh.gtaoActive, true);
  assert.equal(gtaoHigh.totalSamples, GTAO_TIER_CONFIG.high.totalSamples);
  gtao.setQualityTier(QUALITY_TIERS.ULTRA);
  assert.equal(gtao.execute().totalSamples, 6);
  const gtaoLayout = computeGtaoDrsHalfResViewport({ maxWidth: 390, maxHeight: 844, baseWidth: 390, baseHeight: 844, drsScale: 0.75 });
  assert.ok(gtaoLayout.viewport.width >= 1 && gtaoLayout.viewport.height >= 1);
  const clampedGtaoUv = clampGtaoDrsUv(0.99, 0.99, gtaoLayout.halfTexel, gtaoLayout.drsUvMax);
  assert.ok(clampedGtaoUv.u <= gtaoLayout.drsUvMax.u - gtaoLayout.halfTexel.u + 1e-6);
  assert.ok(clampedGtaoUv.v <= gtaoLayout.drsUvMax.v - gtaoLayout.halfTexel.v + 1e-6);
  const gtaoEval = evaluateGtaoLiteSample({ centerDepth: 0.5, neighborDepths: [0.46, 0.45, 0.95] });
  assert.equal(gtaoEval.rejectedEdgeCount, 1);
  assert.ok(gtaoEval.multiBounceAo >= gtaoEval.rawAo && gtaoEval.multiBounceAo <= 1.0);
  assert.equal(gtao.getDiagnostics().rtRebuildCount, 0);
  gtao.dispose();

  // 2) SimpleBloom：4 级 Dual-Kawase + 禁硬件加色混合 + 390×844×0.75=292×633 奇数视口防黑边 + 双舞台高阈值 + prefers-reduced-motion ×0.5
  assert.equal(SIMPLE_BLOOM_COMPOSITE_CONTRACT.usesHardwareAdditiveBlend, false);
  assert.equal(SIMPLE_BLOOM_COMPOSITE_CONTRACT.blendMode, 'fragment_explicit_sum');

  const pyrOdd = computeSimpleBloomPyramid({
    maxWidth: 390,
    maxHeight: 844,
    baseWidth: 390,
    baseHeight: 844,
    drsScale: 0.75,
    activeLevels: 4,
  });
  assert.equal(pyrOdd.baseViewport.width, 292);
  assert.equal(pyrOdd.baseViewport.height, 633);
  for (const lv of pyrOdd.levels) {
    assert.ok(lv.viewport.width >= 1 && lv.viewport.height >= 1, `Mip ${lv.level} viewport 必须 >= 1px`);
    const clampedRightBottom = clampBloomDrsUv(lv.drsUvMax.u + 0.05, lv.drsUvMax.v + 0.05, lv.halfTexel, lv.drsUvMax);
    assert.ok(clampedRightBottom.u <= lv.drsUvMax.u - lv.halfTexel.u + 1e-6);
    assert.ok(clampedRightBottom.v <= lv.drsUvMax.v - lv.halfTexel.v + 1e-6);
  }

  // 清晨高阈值防烧白（0.95 亮外墙几乎 0 溢光，2.4 能源柱产生柔和辉光）
  const morningWall = evaluateBloomPrefilterRgb([0.95, 0.95, 0.95], SIMPLE_BLOOM_STAGE_PRESETS.STEELBONE_MORNING);
  assert.ok(morningWall[0] < 0.05, `清晨外墙不应烧白，实际 ${morningWall[0]}`);
  const duskFlare = evaluateBloomPrefilterRgb([2.6, 1.4, 0.5], SIMPLE_BLOOM_STAGE_PRESETS.WASTELAND_DUSK_BATTLE);
  assert.ok(duskFlare[0] > 1.0 && duskFlare[0] <= 3.5);
  // bloomClamp=3.5 保护 + prefers-reduced-motion ×0.5
  const sumNormal = composeBloomExplicitSumRgb([0.5, 0.5, 0.5], [10.0, 10.0, 10.0], { intensity: 0.42, prefersReducedMotion: false });
  const sumReduced = composeBloomExplicitSumRgb([0.5, 0.5, 0.5], [10.0, 10.0, 10.0], { intensity: 0.42, prefersReducedMotion: true });
  assert.ok(Math.abs((sumNormal[0] - 0.5) - 3.5 * 0.42) < 1e-3);
  assert.ok(Math.abs((sumReduced[0] - 0.5) - 3.5 * 0.21) < 1e-3);

  const bloom = createSimpleBloomPass({ maxWidth: 390, maxHeight: 844, qualityTier: QUALITY_TIERS.LOW, drsScale: 0.75 });
  assert.equal(bloom.execute().bloomLevels, 0);
  bloom.setQualityTier(QUALITY_TIERS.MEDIUM);
  assert.ok(bloom.execute().bloomLevels >= 2 && bloom.execute().bloomLevels <= 3);
  bloom.setQualityTier(QUALITY_TIERS.HIGH);
  assert.equal(bloom.execute().bloomLevels, 4);
  bloom.setPrefersReducedMotion(true);
  assert.equal(bloom.getEffectiveIntensity(), Number((SIMPLE_BLOOM_STAGE_PRESETS.STEELBONE_MORNING.intensity * 0.5).toFixed(5)));
  assert.equal(bloom.getDiagnostics().rtRebuildCount, 0);
  bloom.dispose();

  // 3) SimpleDOF：战斗状态默认强关，望远镜/剧情特写按需开启
  const dof = createSimpleDofPass({ qualityTier: QUALITY_TIERS.HIGH, isInCombat: true });
  dof.enterCutsceneMode({ focusDistance: 8, focusRange: 4 });
  assert.equal(dof.execute().dofEnabled, false, '战斗状态应默认强关剧情景深');
  assert.equal(dof.getDiagnostics().blockedByCombat, true);
  dof.enterOpticsScopeMode();
  assert.equal(dof.execute().dofEnabled, true, '望远镜开镜外缘允许按需激活');
  assert.equal(evaluateSimpleDofCoc({ mode: DOF_MODES.OPTICS_SCOPE, screenUv: [0.5, 0.5] }), 0);
  assert.ok(evaluateSimpleDofCoc({ mode: DOF_MODES.OPTICS_SCOPE, screenUv: [0.98, 0.5] }) > 0.5);
  dof.setCombatState(false);
  dof.enterCutsceneMode({ focusDistance: 10, focusRange: 5 });
  assert.equal(dof.execute().dofEnabled, true);
  assert.equal(dof.getDiagnostics().rtRebuildCount, 0);
  dof.dispose();
});

test('PhaseI3-2: ColorGrading 256×16 Strip LUT 零额外 Pass 并入 GTTone（CLAMP_TO_EDGE + LINEAR 无 Mip AF=1 + 0.4s 过渡 + --no-commercial 零 404 + interiorMinAmbientFloor >= 0.26）', async () => {
  assert.equal(COLOR_GRADING_LUT_SAMPLER_CONTRACT.width, 256);
  assert.equal(COLOR_GRADING_LUT_SAMPLER_CONTRACT.height, 16);
  assert.equal(COLOR_GRADING_LUT_SAMPLER_CONTRACT.wrapS, 'CLAMP_TO_EDGE');
  assert.equal(COLOR_GRADING_LUT_SAMPLER_CONTRACT.wrapT, 'CLAMP_TO_EDGE');
  assert.equal(COLOR_GRADING_LUT_SAMPLER_CONTRACT.minFilter, 'LINEAR');
  assert.equal(COLOR_GRADING_LUT_SAMPLER_CONTRACT.magFilter, 'LINEAR');
  assert.equal(COLOR_GRADING_LUT_SAMPLER_CONTRACT.generateMipmaps, false);
  assert.equal(COLOR_GRADING_LUT_SAMPLER_CONTRACT.anisotropy, 1);
  assert.equal(COLOR_GRADING_LUT_SAMPLER_CONTRACT.extraPasses, 0);
  assert.equal(COLOR_GRADING_LUT_SAMPLER_CONTRACT.extraRenderTargets, 0);

  // 4 套预设全部具备恒等/风格化 LUT 数据，且 neutral 恒等误差 < 0.01
  const neutralLut = generateProceduralStripLut256x16(COLOR_GRADING_LUT_PRESETS.NEUTRAL.id);
  const idEval = evaluateStripLut256x16Rgb([0.42, 0.63, 0.28], neutralLut, 1.0);
  assert.ok(Math.abs(idEval[0] - 0.42) < 0.01 && Math.abs(idEval[1] - 0.63) < 0.01 && Math.abs(idEval[2] - 0.28) < 0.01);

  // --no-commercial 零网络请求、零 404 程序化兜底
  let fetchCalled = 0;
  const noCommRes = await resolveColorGradingLutResource('wasteland_dusk_battle', {
    mode: 'no-commercial',
    fetcher: async () => { fetchCalled += 1; return { ok: true }; },
  });
  assert.equal(fetchCalled, 0);
  assert.equal(noCommRes.networkFetched, false);
  assert.equal(noCommRes.source, 'procedural_fallback');
  assert.equal(noCommRes.width, 256);
  assert.equal(noCommRes.height, 16);

  // 0.4s 平滑 LUT 过渡 + 死守 interiorMinAmbientFloor >= 0.26 不压暗室内
  const tm = createToneMappingController({ initialPreset: TONE_MAP_PRESETS.STEEL_VILLAGE_DAWN });
  assert.equal(tm.getState().operator, TONE_MAP_OPERATORS.GT_TONE);
  assert.ok(tm.getState().interiorMinAmbientFloor >= INTERIOR_MIN_AMBIENT_FLOOR_GUARD);
  assert.equal(tm.setInteriorMinAmbientFloor(0.05), 0.26, '严禁将室内底光降至 0.26 以下');

  tm.transitionLutPreset('wasteland_dusk_battle', 0.4);
  const mid = tm.update(0.2);
  assert.equal(mid.colorGrading.lutTransitioning, true);
  assert.ok(mid.colorGrading.lutBlend > 0.3 && mid.colorGrading.lutBlend < 0.7);
  const done = tm.update(0.25);
  assert.equal(done.colorGrading.lutTransitioning, false);
  assert.equal(done.colorGrading.activeLutId, 'wasteland_dusk_battle');

  const darkInterior = tm.evaluateRgb([0, 0, 0], { isInterior: true });
  assert.ok(darkInterior[0] >= 0.08 && darkInterior[1] >= 0.08 && darkInterior[2] >= 0.08, `室内保底亮度不可压黑: ${JSON.stringify(darkInterior)}`);
});

test('PhaseI3-3: WebGPU 任意平面 SSPR（水平水面+垂直镜墙 + atomicMin 哈希 + 2~3 步补洞 + DRS 0.75× 对齐）与 WebGL2 IBL 静默降级', () => {
  // 1) 任意平面镜像数学：水平水面 + 垂直镜墙
  const waterProj = projectWorldPointAcrossPlane([2, 3, -5], SSPR_DEFAULT_HORIZONTAL_WATER_PLANE);
  assert.equal(waterProj.abovePlane, true);
  assert.deepEqual(waterProj.reflectedWorldPos, [2, -3, -5]);

  const mirrorProj = projectWorldPointAcrossPlane([1, 2, 4], SSPR_DEFAULT_VERTICAL_MIRROR_PLANE);
  assert.equal(mirrorProj.abovePlane, true);
  assert.deepEqual(mirrorProj.reflectedWorldPos, [1, 2, -4]);

  // 2) atomicMin 哈希键近平面优先消歧 + 2~3 步补洞 + DRS 0.75× 坐标对齐
  const kNear = packSsprAtomicHashKey(120, 88, 0.1);
  const kFar = packSsprAtomicHashKey(121, 89, 0.6);
  assert.ok(kNear < kFar, '距离更近的反射源必须拥有更小哈希键供 atomicMin 胜出');
  const unpacked = unpackSsprAtomicHashKey(kNear);
  assert.equal(unpacked.srcX, 120);
  assert.equal(unpacked.srcY, 88);

  const cpuSim = evaluateSsprArbitraryPlaneCpu({
    plane: SSPR_DEFAULT_VERTICAL_MIRROR_PLANE,
    width: 64,
    height: 36,
    drsScale: 0.75,
    holeFillSteps: 3,
    samples: [
      { worldPos: [0, 2, 3], screenUv: [0.5, 0.5], reflectedScreenUv: [0.5, 0.5] },
      { worldPos: [0.2, 2, 3], screenUv: [0.55, 0.5], reflectedScreenUv: [0.56, 0.5] },
    ],
  });
  assert.equal(cpuSim.projectedHits, 2);
  assert.ok(cpuSim.holeFilledCount > 0, '2~3 步邻域补洞应填补相邻空洞像素');
  assert.equal(cpuSim.holeFillSteps, 3);

  // 3) WebGPU 增强轨 WGSL 完整契约（含 atomic<u32> 与 atomicMin）+ ±100m 漂移同步平面 d
  const gpuSspr = createSsprPlanarReflectionPass({
    backend: 'webgpu',
    qualityTier: QUALITY_TIERS.HIGH,
    maxWidth: 1280,
    maxHeight: 800,
    drsScale: 0.75,
  });
  gpuSspr.registerPlane('glass_wall', [0, 0, 1, -2]);
  assert.equal(gpuSspr.shaders.wgslHashClear.includes('array<atomic<u32>>'), true);
  assert.equal(gpuSspr.shaders.wgslHashProject.includes('atomicMin'), true);
  assert.equal(gpuSspr.shaders.wgslHashResolve.includes('holeFillSteps'), true);
  const gpuExec = gpuSspr.execute();
  assert.equal(gpuExec.ssprMode, SSPR_MODES.WEBGPU_ARBITRARY_PLANE);
  assert.equal(gpuExec.computeErrorCount, 0);
  assert.equal(gpuExec.computeDispatches, 6); // 2 planes * 3 stages
  gpuSspr.applyOriginShift(100, 0, -100);
  gpuSspr.applyOriginShift(-100, 0, 100);
  assert.equal(gpuSspr.getDiagnostics().planes.find((p) => p.id === 'glass_wall').plane[3], -2);
  assert.equal(gpuSspr.getDiagnostics().rtRebuildCount, 0);
  gpuSspr.dispose();

  // 4) WebGL2 保底轨：0 Compute 报错、0 额外 Pass、0 独立显存、静默降级至 Box-Projected IBL
  const glSspr = createSsprPlanarReflectionPass({
    backend: 'webgl2',
    qualityTier: QUALITY_TIERS.HIGH,
    maxWidth: 1280,
    maxHeight: 800,
    drsScale: 0.75,
  });
  const glExec = glSspr.execute();
  assert.equal(glExec.ssprMode, SSPR_MODES.WEBGL2_IBL_FALLBACK);
  assert.equal(glExec.computeDispatches, 0);
  assert.equal(glExec.extraPasses, 0);
  assert.equal(glExec.computeErrorCount, 0);
  assert.equal(glExec.iblFallback.boxProjected, true);
  assert.equal(glSspr.getDiagnostics().gpuVramBytes, 0);
  assert.equal(glSspr.getDiagnostics().rtRebuildCount, 0);
  glSspr.dispose();

  const oddLayout = computeSsprDrsHalfResLayout({ maxWidth: 390, maxHeight: 844, baseWidth: 390, baseHeight: 844, drsScale: 0.75 });
  assert.equal(oddLayout.viewport.width, 146);
  assert.equal(oddLayout.viewport.height, 316);
});

test('PhaseI3-4: FtWorldRenderPipeline 全线并轨 + FtProfiler.postProcess 零 GC + 跨仓只读 QaProbeProtocol 端到端解析 + 4 轮切档/DRS/失上下文显存 +0/+0', async () => {
  const pipeline = createFtWorldRenderPipeline({
    backend: 'webgl2',
    qualityTier: QUALITY_TIERS.HIGH,
    drsOptions: { maxWidth: 390, maxHeight: 844, cssWidth: 390, cssHeight: 844, initialScale: 0.75 },
    phaseI2Options: {
      enableOceanWater: true,
      enableFoliage: true,
      enableBoxScan: true,
      enableBoxCloudShadow: true,
      enableSixCoreVfx: true,
    },
  });

  pipeline.update(1 / 60, { playerPosition: [0, 0, 0] });
  const snap1 = pipeline.profiler.getSnapshot();
  const snap2 = pipeline.profiler.getSnapshot();
  assert.strictEqual(snap1, snap2, 'FtProfiler.getSnapshot() 必须零 GC 返回常驻同一引用');
  assert.strictEqual(snap1.postProcess, snap2.postProcess, 'postProcess 子对象必须零 GC 常驻原地刷新');

  // 跨仓只读调用 FTCommonTools QaProbeProtocol 校验 passTextureUnits <= 16 与 postProcess 无损解析
  const normalized = normalizeFtProfilerSnapshot(snap1);
  assert.ok(normalized, 'QaProbeProtocol 应成功识别 FtProfiler v2 快照');
  const budgetCheck = assertPassTextureUnitsBudget(normalized.passTextureUnits, WEBGL2_MAX_TEXTURE_UNITS);
  assert.equal(budgetCheck.passed, true, `分 Pass 纹理槽超限: ${JSON.stringify(budgetCheck)}`);
  assert.ok(budgetCheck.maxUsedUnits <= 16);
  assert.equal(normalized.postProcess.bloomLevels, 4);
  assert.equal(normalized.postProcess.gtaoActive, true);
  assert.equal(normalized.postProcess.ssprMode, SSPR_MODES.WEBGL2_IBL_FALLBACK);
  assert.equal(normalized.postProcess.rtRebuildCount, 0);
  assert.equal(normalized.postProcess.drsUvClampActive, true);

  // 4 轮 Low→Med→High→Ultra→Low + DRS 0.75↔1.0 + 失上下文恢复：rtRebuildCount===0 & VRAM +0/+0
  const baselineMem = pipeline.getMemoryBytes();
  const tiers = [QUALITY_TIERS.LOW, QUALITY_TIERS.MEDIUM, QUALITY_TIERS.HIGH, QUALITY_TIERS.ULTRA, QUALITY_TIERS.LOW];
  for (let round = 0; round < 4; round += 1) {
    for (const tier of tiers) {
      pipeline.setQualityTier(tier);
      pipeline.setDrsScale(0.75);
      pipeline.update(1 / 60);
      pipeline.setDrsScale(1.0);
      pipeline.update(1 / 60);
    }
  }
  await pipeline.contextRecovery.simulateContextLossAndRestore({ restoreDelayMs: 5, useRealWebglExtension: false });
  pipeline.update(1 / 60);

  const afterDiag = pipeline.getDiagnostics();
  assert.equal(pipeline.getMemoryBytes() - baselineMem, 0, '4 轮切档+DRS+失上下文恢复显存必须严格 +0/+0');
  assert.equal(afterDiag.profilerSnapshot.postProcess.rtRebuildCount, 0);
  assert.equal(afterDiag.gtaoLite.rtRebuildCount, 0);
  assert.equal(afterDiag.simpleBloom.rtRebuildCount, 0);
  assert.equal(afterDiag.simpleDof.rtRebuildCount, 0);
  assert.equal(afterDiag.ssprReflection.rtRebuildCount, 0);
  assert.equal(afterDiag.phaseI2Modules.oceanWaterEnabled, true);
  assert.equal(afterDiag.phaseI2Modules.boxCloudShadowEnabled, true);
  assert.equal(afterDiag.textureBudgetPassed, true);

  pipeline.dispose();
});

test('PhaseI3-5: 静态工程红线校验（SimpleBloom 严禁 AdditiveBlending / Blend One One、0 refs/PowerXXX、0 商业二进制）', () => {
  const phaseI3Files = [
    path.join(ENGINE_ROOT, 'rendering', 'post-process', 'GtaoLitePass.js'),
    path.join(ENGINE_ROOT, 'rendering', 'post-process', 'SimpleBloomPass.js'),
    path.join(ENGINE_ROOT, 'rendering', 'post-process', 'SimpleDofPass.js'),
    path.join(ENGINE_ROOT, 'rendering', 'post-process', 'ToneMapping.js'),
    path.join(ENGINE_ROOT, 'rendering', 'reflections', 'SsprPlanarReflectionPass.js'),
    path.join(ENGINE_ROOT, 'examples', 'phase-i3-postprocess-sspr-drs-demo.html'),
  ];

  for (const filePath of phaseI3Files) {
    const src = fs.readFileSync(filePath, 'utf8');
    assert.equal(/\bAdditiveBlending\b|Blend\s+One\s+One/i.test(src), false, `严禁使用 AdditiveBlending 或 Blend One One: ${filePath}`);
    assert.equal(/refs\/PowerXXX|PowerXXX/i.test(src), false, `严禁运行期引用 refs/PowerXXX: ${filePath}`);
    assert.equal(/\b(?:readPixels|mapAsync)\s*\(/.test(src), false, `严禁 GPU 回读: ${filePath}`);
  }
});
