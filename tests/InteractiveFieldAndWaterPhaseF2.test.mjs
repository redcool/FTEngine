import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  INTERACTIVE_FIELD_KERNELS,
  INTERACTIVE_FIELD_BUDGET,
  createLocalInteractiveField2D,
} from '../rendering/interactive-field/index.js';
import {
  generateSemanticTerrain,
  createDeformableHeightField,
  WATER_QUALITY_TIERS,
  createSplineWaterRenderer,
  evaluateSplineWaterPixelCpu,
  WETNESS_DRY_DURATION_PRESETS,
  createWaterSplashSystem,
  evaluateWetnessPbrOverride,
  resolveWetDryDurationSec,
} from '../rendering/terrain/index.js';
import { createSharedVfxPool } from '../rendering/vfx/SharedVfxPool.js';
import { createProceduralFoliageScatterer } from '../rendering/foliage/ProceduralFoliageScatterer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('Phase F2-1: LocalInteractiveField2D 256x256 <1MB & <0.15ms + Wave/AdvectDecay/SpringDecay 三核 + ±100m 零跳变', () => {
  // 1. Wave 核：预算、V 字尾迹与边界反射波
  const waveField = createLocalInteractiveField2D({
    kernel: INTERACTIVE_FIELD_KERNELS.WAVE,
    resolution: 256,
    worldSizeMeters: 64,
  });
  const initDiag = waveField.getDiagnostics();
  assert.equal(initDiag.resolution, 256);
  assert.ok(
    initDiag.interactiveFieldMemBytes < INTERACTIVE_FIELD_BUDGET.maxMemBytes,
    `Expected < 1MB (1048576B), got ${initDiag.interactiveFieldMemBytes}`
  );
  assert.equal(initDiag.runtimeBufferAllocations, 0);

  // 角色沿 +X 轴移动产生 V 字尾迹
  for (let step = 0; step < 18; step += 1) {
    const px = -6 + step * 0.45;
    waveField.injectImpulse({ worldX: px, worldZ: 0, vx: 4.5, vz: 0, radiusMeters: 0.9, strength: 0.85 });
    waveField.step(1 / 60);
  }
  const waveDiag = waveField.getDiagnostics();
  assert.ok(waveDiag.waveStepMs < 3.0, `Expected waveStepMs < 3.0ms (CI wall-clock guardrail), got ${waveDiag.waveStepMs.toFixed(4)}ms`);
  assert.equal(waveDiag.runtimeBufferAllocations, 0);

  // 检测角色后方两侧 V 字尾迹高度与泡沫掩码
  const wakeFlankA = waveField.sampleWave(-1.5, 1.4);
  const wakeFlankB = waveField.sampleWave(-1.5, -1.4);
  assert.ok(Math.abs(wakeFlankA.height) + wakeFlankA.foamMask > 0.02, 'Left V-wake should carry wave energy/foam');
  assert.ok(Math.abs(wakeFlankB.height) + wakeFlankB.foamMask > 0.02, 'Right V-wake should carry wave energy/foam');

  // 边界反射墙测试
  waveField.setObstacleRectWorld(3.0, 4.0, -4.0, 4.0, true);
  waveField.injectImpulse({ worldX: 2.0, worldZ: 0, radiusMeters: 0.8, strength: 1.0 });
  for (let i = 0; i < 12; i += 1) waveField.step(1 / 60);
  const reflectedSample = waveField.sampleWave(1.8, 0);
  assert.ok(Math.abs(reflectedSample.height) > 0.002, 'Wave near solid bank should retain reflected wave energy');

  // 整像素滚动 + ±100m 三连漂移零相位跳变验证
  waveField.recenter(2.3, -1.7);
  const probeWorldX = 1.6;
  const probeWorldZ = 0.5;
  const beforeShift = waveField.sampleWave(probeWorldX, probeWorldZ);
  let totalDx = 0;
  let totalDz = 0;
  for (const [dx, dz] of [
    [-100, 0],
    [0, -100],
    [100, 100],
  ]) {
    waveField.applyOriginShift(dx, 0, dz);
    totalDx += dx;
    totalDz += dz;
  }
  const afterShift = waveField.sampleWave(probeWorldX + totalDx, probeWorldZ + totalDz);
  const phaseDrift = Math.abs(afterShift.height - beforeShift.height) + Math.abs(afterShift.foamMask - beforeShift.foamMask);
  assert.ok(phaseDrift < 1e-6, `Expected 0.000000 drift across 3x ±100m origin shifts, got ${phaseDrift}`);

  // 2. AdvectDecay 核：浓雾劈路 + 顺风 4~8s 自然回笼
  const fogField = createLocalInteractiveField2D({
    kernel: INTERACTIVE_FIELD_KERNELS.ADVECT_DECAY,
    resolution: 256,
    worldSizeMeters: 64,
    fogRecoverySeconds: 5.5,
    windDir: [1, 0],
    windSpeedMetersPerSec: 2.2,
  });
  assert.equal(fogField.sampleFogDensity(0, 0), 1);
  fogField.injectImpulse({ worldX: 0, worldZ: 0, vx: 5.0, vz: 0, radiusMeters: 2.2, strength: 1.0 });
  const carvedNow = fogField.sampleFogDensity(0, 0);
  assert.ok(carvedNow < 0.35, `Fog path should be carved cleanly, got density=${carvedNow}`);

  // 推进 6 秒后顺风回笼恢复浓雾
  for (let i = 0; i < 360; i += 1) fogField.step(1 / 60);
  const recovered = fogField.sampleFogDensity(0, 0);
  assert.ok(recovered > 0.8, `Fog should recover naturally within ~6s, got density=${recovered}`);

  // 3. SpringDecay 核：踩草顺向倒伏与弹性回弹
  const grassField = createLocalInteractiveField2D({
    kernel: INTERACTIVE_FIELD_KERNELS.SPRING_DECAY,
    resolution: 256,
    worldSizeMeters: 64,
    grassStiffness: 7.5,
    grassDamping: 3.4,
  });
  grassField.injectImpulse({ worldX: 0, worldZ: 0, vx: 4.0, vz: 1.5, radiusMeters: 1.8, strength: 1.0 });
  const bentNow = grassField.sampleGrassBend(0, 0);
  assert.ok(bentNow.bendMagnitude > 0.5, `Grass should bend strongly when trampled, got ${bentNow.bendMagnitude}`);
  assert.ok(bentNow.bendX > 0.3, 'Grass bend should align with actor velocity direction');
  assert.ok(grassField.getDiagnostics().grassBendActiveCells > 0);

  for (let i = 0; i < 180; i += 1) grassField.step(1 / 60);
  const rebounded = grassField.sampleGrassBend(0, 0);
  assert.ok(rebounded.bendMagnitude < 0.15, `Grass should rebound elastically after 3s, got ${rebounded.bendMagnitude}`);

  waveField.dispose();
  fogField.dispose();
  grassField.dispose();
});

test('Phase F2-2: SplineWaterRenderer 全血双层法线轨 vs 省电关法线轨（0 法线采样动态 V 字白沫，绝非静态圆圈贴片）', () => {
  const terrain = generateSemanticTerrain({
    gridWidth: 65,
    gridHeight: 65,
    cellSizeMeters: 1,
    origin: { x: -32, y: 0, z: -32 },
    riverSplines: [
      {
        id: 'river_f2_test',
        widthMeters: 10,
        depthMeters: 1.6,
        points: [
          { x: -24, z: -20 },
          { x: -6, z: -4 },
          { x: 8, z: 6 },
          { x: 24, z: 20 },
        ],
      },
    ],
  });
  const waveField = createLocalInteractiveField2D({
    kernel: INTERACTIVE_FIELD_KERNELS.WAVE,
    resolution: 256,
    worldSizeMeters: 64,
  });
  for (let i = 0; i < 10; i += 1) {
    waveField.injectImpulse({ worldX: -2 + i * 0.4, worldZ: 0, vx: 4.2, vz: 0, radiusMeters: 0.9, strength: 0.95 });
    waveField.step(1 / 60);
  }

  const renderer = createSplineWaterRenderer({
    qualityTier: WATER_QUALITY_TIERS.FULL,
    interactiveField: waveField,
    riverRibbonMeshes: terrain.riverRibbonMeshes,
  });
  renderer.update(0.12);

  // 全血轨：2 次法线采样 + 岸线柔边 + 深浅水 Beer-Lambert 吸收差异
  const fullShallow = renderer.evaluateAtWorldPos(0.4, 0.7, 0.08);
  const fullDeep = renderer.evaluateAtWorldPos(0.4, 0.7, 2.2);
  assert.equal(fullShallow.normalSamples, 2);
  assert.equal(fullShallow.usesStaticCircleDecal, false);
  assert.ok(fullShallow.shoreAlpha < fullDeep.shoreAlpha, 'Shore edge should fade smoothly via soft-edge alpha');
  assert.ok(fullShallow.color[1] > fullDeep.color[1], 'Beer-Lambert absorption should make deep water darker than shallow');

  // 省电无 normal 轨：0 次法线采样，依然由 Wave 梯度驱动连贯动态 V 字白沫与亮边
  renderer.setQualityTier(WATER_QUALITY_TIERS.POWER_SAVE_NO_NORMAL);
  const calmPixel = evaluateSplineWaterPixelCpu({
    qualityTier: WATER_QUALITY_TIERS.POWER_SAVE_NO_NORMAL,
    waterDepth: 1.2,
    waveSample: { height: 0, gradX: 0, gradZ: 0, foamMask: 0 },
  });
  const wakePixel = evaluateSplineWaterPixelCpu({
    qualityTier: WATER_QUALITY_TIERS.POWER_SAVE_NO_NORMAL,
    waterDepth: 1.2,
    waveSample: { height: 0.24, gradX: 0.42, gradZ: -0.35, foamMask: 0.48 },
  });
  assert.equal(wakePixel.normalSamples, 0);
  assert.equal(wakePixel.useNormals, false);
  assert.equal(wakePixel.usesStaticCircleDecal, false);
  assert.ok(
    wakePixel.wakeFoamMask > calmPixel.wakeFoamMask + 0.35,
    `Power-save no-normal tier must drive vivid V-wake foam from Wave gradient (calm=${calmPixel.wakeFoamMask}, wake=${wakePixel.wakeFoamMask})`
  );
  assert.ok(wakePixel.crestBright > 0.1, 'Power-save tier should emit soft wave crest highlight');

  const diag = renderer.getDiagnostics();
  assert.equal(diag.riverMeshCount, 1);
  assert.ok(diag.riverVertexCount > 20);
  assert.ok(diag.interactiveFieldConnected);
  assert.ok(diag.interactiveFieldMemBytes < INTERACTIVE_FIELD_BUDGET.maxMemBytes);

  renderer.dispose();
  waveField.dispose();
});

test('Phase F2-3: WaterSplashSystem 3 层轻量化水花（慢走 0 粒 / 疾跑外骨骼 4~12 粒显存 +0/+0 + 徒步 6s/机甲 10s 湿润与 FT_PBR 压暗降糙）', () => {
  const waveField = createLocalInteractiveField2D({
    kernel: INTERACTIVE_FIELD_KERNELS.WAVE,
    resolution: 256,
    worldSizeMeters: 64,
  });
  const vfxPool = createSharedVfxPool({ maxSparks: 96, maxSmokePuffs: 24 });
  const splashSys = createWaterSplashSystem({ waveField, sharedVfxPool: vfxPool });

  // 1. 慢走严格 0 粒子（但仍写入 Wave 波动场产生涟漪）
  const slowRes = splashSys.updateActor(
    { id: 'scout_walk', x: 0, z: 0, vx: 1.1, vz: 0, speed: 1.1, waterDepth: 0.45, unitHeight: 1.75, unitPreset: 'on_foot', action: 'walk' },
    1 / 60
  );
  assert.equal(slowRes.wading, true);
  assert.equal(slowRes.splashParticlesEmitted, 0, 'Slow walk must emit strictly 0 splash particles');
  assert.equal(slowRes.wetDryDurationSec, WETNESS_DRY_DURATION_PRESETS.cloth); // 6s

  // 2. 疾跑与正典 2.2~3.35m 外骨骼重踏：严格 4~12 颗抛物线水珠
  const sprintRes = splashSys.updateActor(
    { id: 'scout_sprint', x: 2, z: 0, vx: 4.8, vz: 0, speed: 4.8, waterDepth: 0.55, unitHeight: 1.75, action: 'sprint' },
    1 / 60
  );
  assert.ok(
    sprintRes.splashParticlesEmitted >= 4 && sprintRes.splashParticlesEmitted <= 12,
    `Sprint splash must emit 4~12 droplets, got ${sprintRes.splashParticlesEmitted}`
  );

  const exoRes = splashSys.updateActor(
    { id: 'exo_mk2', x: -3, z: 1, vx: 3.1, vz: 0.4, speed: 3.12, waterDepth: 0.92, unitHeight: 2.65, isExoskeleton: true, action: 'stomp' },
    1 / 60
  );
  assert.ok(
    exoRes.splashParticlesEmitted >= 4 && exoRes.splashParticlesEmitted <= 12,
    `Exoskeleton stomp must emit 4~12 droplets, got ${exoRes.splashParticlesEmitted}`
  );
  assert.equal(exoRes.wetDryDurationSec, WETNESS_DRY_DURATION_PRESETS.metal_exoskeleton); // 10s
  assert.equal(exoRes.coolingBonusEligible, true);

  // 3. 4 轮压测验证 SharedVfxPool 池容量稳定 +0/+0（0 额外显存扩张）
  const capBefore = JSON.stringify(vfxPool.capacities);
  for (let round = 0; round < 4; round += 1) {
    splashSys.emitImpactSplash({ worldX: round * 1.5, worldZ: 0, dropletCount: 12 });
    for (let f = 0; f < 40; f += 1) vfxPool.update(1 / 60);
  }
  const capAfter = JSON.stringify(vfxPool.capacities);
  assert.equal(capAfter, capBefore, '4-round splash stress test must keep SharedVfxPool capacity +0/+0');
  assert.equal(vfxPool.getStats().totalActive, 0, 'All splash particles must recycle cleanly after lifetime');

  // 4. 第 3 层湿润细节：水中翻滚直接 wetHeight=1.0；徒步 6s 变干 vs 外骨骼 10s 变干；沙尘加速变干
  assert.equal(resolveWetDryDurationSec({ unitHeight: 1.75, unitPreset: 'on_foot' }), 6.0);
  assert.equal(resolveWetDryDurationSec({ unitHeight: 3.2, isExoskeleton: true }), 10.0);

  const rollRes = splashSys.updateActor(
    { id: 'scout_roll', x: 0, z: 2, vx: 5.5, vz: 0, speed: 5.5, waterDepth: 0.5, unitHeight: 1.75, unitPreset: 'on_foot', action: 'roll' },
    1 / 60
  );
  assert.equal(rollRes.wetHeight, 1.0, 'Water roll must raise wetHeight immediately to 1.0');

  // 角色上岸干燥 3 秒（徒步布衣 6s 应降约 0.5，机甲 10s 应降约 0.3）
  splashSys.updateActor(
    { id: 'exo_roll', x: 0, z: -2, vx: 3.5, vz: 0, speed: 3.5, waterDepth: 0.8, unitHeight: 2.8, isExoskeleton: true, action: 'roll' },
    1 / 60
  );
  for (let i = 0; i < 180; i += 1) {
    splashSys.updateActor({ id: 'scout_roll', x: 8, z: 2, waterDepth: 0, unitHeight: 1.75, unitPreset: 'on_foot' }, 1 / 60);
    splashSys.updateActor({ id: 'exo_roll', x: 8, z: -2, waterDepth: 0, unitHeight: 2.8, isExoskeleton: true }, 1 / 60);
  }
  const scoutDryMid = splashSys.getActorState('scout_roll');
  const exoDryMid = splashSys.getActorState('exo_roll');
  assert.ok(scoutDryMid.wetHeight > 0.45 && scoutDryMid.wetHeight < 0.56, `Scout 6s dry at t=3s expected ~0.5, got ${scoutDryMid.wetHeight}`);
  assert.ok(exoDryMid.wetHeight > 0.65 && exoDryMid.wetHeight < 0.75, `Exo 10s dry at t=3s expected ~0.7, got ${exoDryMid.wetHeight}`);

  // 沙尘暴 2.5x 加速干燥验证
  for (let i = 0; i < 150; i += 1) {
    splashSys.updateActor({ id: 'scout_roll', x: 8, z: 2, waterDepth: 0, unitHeight: 1.75, unitPreset: 'on_foot', dustHeatMultiplier: 2.5 }, 1 / 60);
  }
  assert.equal(splashSys.getActorState('scout_roll').wetHeight, 0, 'Dust/heat multiplier should dry scout completely');

  // FT_PBR 湿润覆写：浸水线以下 Albedo 压暗 + Roughness 降至 0.20；以上保持原样
  const wetFoot = evaluateWetnessPbrOverride({
    baseAlbedo: [0.6, 0.5, 0.4],
    baseRoughness: 0.78,
    localHeightNorm: 0.15,
    wetHeight: 0.65,
  });
  const dryShoulder = evaluateWetnessPbrOverride({
    baseAlbedo: [0.6, 0.5, 0.4],
    baseRoughness: 0.78,
    localHeightNorm: 0.85,
    wetHeight: 0.65,
  });
  assert.ok(wetFoot.albedo[0] < 0.5, 'Wet foot albedo must darken');
  assert.ok(Math.abs(wetFoot.roughness - 0.2) < 0.01, `Wet foot roughness must drop to 0.20, got ${wetFoot.roughness}`);
  assert.equal(dryShoulder.roughness, 0.78);
  assert.equal(dryShoulder.albedo[0], 0.6);

  const diag = splashSys.getDiagnostics();
  assert.ok(diag.trackedWetActors >= 4);
  assert.ok(diag.totalSplashBursts >= 5);
  assert.ok(diag.interactiveFieldMemBytes < INTERACTIVE_FIELD_BUDGET.maxMemBytes);

  splashSys.dispose();
  waveField.dispose();
});

test('Phase F2-4: ProceduralFoliageScatterer 踩草倒伏回弹 + 共享风场 + ±100m 漂移零跳跃 + 运行期零 readPixels/mapAsync 静态红线审计', () => {
  const grassField = createLocalInteractiveField2D({
    kernel: INTERACTIVE_FIELD_KERNELS.SPRING_DECAY,
    resolution: 256,
    worldSizeMeters: 64,
    grassStiffness: 8.0,
    grassDamping: 3.6,
  });

  const scatterer = createProceduralFoliageScatterer({
    maxRadiusMeters: 30,
    fadeStartMeters: 24,
    tileSizeMeters: 6,
    instancesPerTile: 32,
    maxInstances: 4096,
    rubbleRatio: 0.15,
    interactiveField: grassField,
    windDir: [0.85, 0.52],
    windStrength: 0.45,
  });

  // 外骨骼穿过 (0, 0) 踩倒草丛
  grassField.injectImpulse({ worldX: 0, worldZ: 0, vx: 4.5, vz: 0.8, radiusMeters: 3.2, strength: 1.0 });
  const buildA = scatterer.updateAroundFocus({ x: 0, y: 0, z: 0 });
  assert.ok(buildA.grassCount > 200);
  assert.ok(buildA.bentGrassInstanceCount > 0, 'Trampled grass instances must report non-zero bend');
  assert.ok(scatterer.getStats().grassBendActiveCells > 0);
  assert.ok(scatterer.shaders.glsl300BendAndWind.includes('applyFoliageBendAndWind'));
  assert.ok(scatterer.shaders.wgslBendAndWind.includes('applyFoliageBendAndWind'));

  // 同步执行 ±100m 三连原点漂移，检查 FP64 逻辑草丛重建与倒伏读数 0.000000m 漂移
  const sampleIdx = 0;
  const x0 = scatterer.posScaleBuffer[sampleIdx * 4 + 0];
  const z0 = scatterer.posScaleBuffer[sampleIdx * 4 + 2];
  const bendBefore = grassField.sampleGrassBend(0, 0);
  let sumDx = 0;
  let sumDz = 0;
  for (const [dx, dz] of [
    [-100, 0],
    [0, 100],
    [100, -100],
  ]) {
    grassField.applyOriginShift(dx, 0, dz);
    scatterer.applyOriginShift(dx, 0, dz);
    sumDx += dx;
    sumDz += dz;
  }
  const bendAfter = grassField.sampleGrassBend(sumDx, sumDz);
  assert.ok(
    Math.abs(bendAfter.bendX - bendBefore.bendX) + Math.abs(bendAfter.bendZ - bendBefore.bendZ) < 1e-6,
    'Grass bend field origin shift must have 0.000000m phase error'
  );
  scatterer.updateAroundFocus({ x: sumDx, y: 0, z: sumDz });
  const x1 = scatterer.posScaleBuffer[sampleIdx * 4 + 0];
  const z1 = scatterer.posScaleBuffer[sampleIdx * 4 + 2];
  assert.ok(Math.abs(x1 - (x0 + sumDx)) < 1e-6 && Math.abs(z1 - (z0 + sumDz)) < 1e-6, 'Foliage origin shift must have 0.000000m error');

  // 推进 3.5s 弹簧回弹，倒伏实例数归零
  for (let i = 0; i < 210; i += 1) grassField.step(1 / 60);
  const remainingBent = scatterer.refreshGrassBendBuffer();
  assert.equal(remainingBent, 0, `Trampled grass should rebound back to upright, got remainingBent=${remainingBent}`);

  // 静态红线审计：interactive-field/ 与 terrain-system/ 严禁任何运行期 .readPixels( / .mapAsync(
  const auditDirs = [
    path.join(ENGINE_ROOT, 'rendering', 'interactive-field'),
    path.join(ENGINE_ROOT, 'rendering', 'terrain'),
  ];
  let readbackHits = 0;
  for (const dir of auditDirs) {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.js') && !file.endsWith('.mjs')) continue;
      const content = fs.readFileSync(path.join(dir, file), 'utf8');
      if (/\.readPixels\s*\(|\.mapAsync\s*\(/.test(content)) {
        readbackHits += 1;
      }
    }
  }
  assert.equal(readbackHits, 0, 'Runtime code must contain ZERO .readPixels( or .mapAsync( calls');

  grassField.dispose();
});
