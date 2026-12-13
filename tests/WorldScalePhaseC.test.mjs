// WorldScalePhaseC.test.mjs — 大世界架构 Phase C 运行期量化验收单测。
// 覆盖：
//   1. ThreeRingStreamingController：0~200m 近环 / 200~800m 中环 HLOD / 800m~5km 远环地标、滞回防抖无空洞、
//      跨区块流式帧耗时峰值 < 16.6ms、100m 漂移 0.000000m 误差与非开发态 HLOD 烘焙钩子 0 加载；
//   2. EventDrivenCsmShadowSystem：Texel Snapping 纹素相位 0 抖动、太阳静止 10 帧 staticShadowDrawCalls === 0、
//      太阳转动 >1° / 区块变更 / 建筑炸毁 3 类事件触发 2~3 帧切片重绘后归零、近景 0~35m 动态阴影与 min(static, dynamic) 合成；
//   3. ProceduralFoliageScatterer：>= 10,000 确定性实例、建筑/道路遮罩 0 误长、外圈 50~60m 沉地与 ditherAlpha 单调归零、
//      entersBvh===false && entersPhysics===false 与 100m 原点漂移零跳跃。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createHlodBakeEditorHook,
  createThreeRingStreamingController,
} from '../core/streaming/ThreeRingStreamingController.js';
import {
  DAY_NIGHT_PHASES,
  SHADOW_UPDATE_REASONS,
  combineStaticDynamicShadow,
  computePracticalCascadeSplits,
  computeSnappedCascadeLightMatrix,
  createEventDrivenCsmShadowSystem,
  lightDirectionFromAngles,
} from '../rendering/shadows/EventDrivenCsmShadowSystem.js';
import {
  createProceduralFoliageScatterer,
  evaluateFoliageEdgeFade,
} from '../rendering/foliage/ProceduralFoliageScatterer.js';

test('ThreeRingStreamingController: 三环分区精准、滞回防抖无空洞、5km 地标可见、帧峰值 < 16.6ms 与 100m 漂移 0 误差', () => {
  const mountedNear = new Set();
  const mountedMid = new Set();
  const streaming = createThreeRingStreamingController({
    chunkSizeMeters: 100,
    nearEnterMeters: 200,
    nearExitMeters: 225,
    midEnterMeters: 800,
    midExitMeters: 850,
    farLandmarkMaxMeters: 5000,
    frameMountBudgetMs: 2.5,
    maxMountsPerFrame: 12,
    onMountNearChunk: ({ chunkKey }) => { mountedNear.add(chunkKey); return { ok: true }; },
    onUnmountNearChunk: ({ chunkKey }) => { mountedNear.delete(chunkKey); },
    onMountMidHlod: ({ chunkKey }) => { mountedMid.add(chunkKey); return { ok: true }; },
    onUnmountMidHlod: ({ chunkKey }) => { mountedMid.delete(chunkKey); },
  });

  // 登记兼容 AssetDev hlod-bake-pipeline 格式的 .hlod.json
  streaming.registerChunkHlodManifest([
    {
      chunkKey: '3_0',
      tier: 1,
      ringRangeMeters: [200, 800],
      drawCallCount: 2,
      sourceTriangles: 18500,
      hlodTriangles: 4200,
      reductionRatio: 0.77,
      hlodGlbUrl: 'SharedAssets/hlod/steelbone/chunk_3_0.hlod.glb',
      sharedTextureKtx2: 'SharedAssets/hlod/steelbone/chunk_3_0.ktx2',
    },
  ]);

  // 登记 4.2km 远景巨型地标（MIL-05 巨炮）与 1.6km 高架主塔
  streaming.registerLandmark({
    id: 'mil_05_megacannon',
    name: 'MIL-05 巨炮',
    x: 4200, y: 0, z: 300,
    heightMeters: 165,
    radiusMeters: 90,
  });
  streaming.registerLandmark({
    id: 'broken_viaduct_tower',
    name: '东线高架主塔',
    x: 1550, y: 0, z: -220,
    heightMeters: 110,
    radiusMeters: 50,
  });

  // 多帧热身将初始近环+中环平滑挂载完毕，监控每帧耗时峰值严格 < 16.6ms
  let frameRes;
  for (let f = 0; f < 30; f += 1) {
    frameRes = streaming.update({ x: 50, y: 2, z: 50 });
    assert.ok(frameRes.elapsedMs < 16.6, `跨区块流式单帧耗时 ${frameRes.elapsedMs}ms 超出 16.6ms 红线`);
  }

  // 校验三环分区精准
  assert.ok(frameRes.nearChunkKeys.includes('0_0'), '脚下 0_0 必须在近环');
  assert.ok(frameRes.midHlodChunkKeys.includes('3_0'), '350m 处 3_0 必须在中环 HLOD');
  assert.equal(frameRes.nearChunkKeys.includes('3_0'), false);
  assert.ok(
    frameRes.visibleLandmarks.some((lm) => lm.id === 'mil_05_megacannon' && lm.representation === 'octahedral-impostor'),
    '4.2km 处 MIL-05 巨炮必须常驻可见且自动走八面体 Impostor'
  );
  assert.equal(frameRes.clipmapRings.length, 5);

  // 滞回防抖与零视觉空洞测试：相机向东推进穿过 210m（滞回区内保持近环不震荡），继续到 310m 降级为中环 HLOD（零空洞切换）
  const atHysteresis = streaming.update({ x: 260, y: 2, z: 50 });
  assert.ok(atHysteresis.nearChunkKeys.includes('0_0'), '0_0 距相机 210m 处于 200~225m 滞回区应保持近环防抖');

  let holeObserved = false;
  for (let step = 0; step < 12; step += 1) {
    const r = streaming.update({ x: 350, y: 2, z: 50 });
    const coveredByNearOrMid = r.nearChunkKeys.includes('0_0') || r.midHlodChunkKeys.includes('0_0');
    if (!coveredByNearOrMid) holeObserved = true;
  }
  assert.equal(holeObserved, false, '近环切换至中环 HLOD 期间绝不可出现 0_0 空白洞');
  assert.ok(mountedMid.has('0_0') && !mountedNear.has('0_0'), '0_0 300m 后应无缝交接至中环 HLOD');

  // 100m 整格原点漂移 0.000000m 误差验证
  const lmBefore = streaming.getLandmarkRenderPosition('mil_05_megacannon');
  streaming.applyOriginShift(-100, 0, 200);
  const lmAfter = streaming.getLandmarkRenderPosition('mil_05_megacannon');
  assert.equal(lmAfter.x - lmBefore.x, -100);
  assert.equal(lmAfter.z - lmBefore.z, 200);
  const resAfterShift = streaming.update({ x: 250, y: 2, z: 250 });
  const lmVis = resAfterShift.visibleLandmarks.find((l) => l.id === 'mil_05_megacannon');
  assert.ok(lmVis && Math.abs(lmVis.distanceMeters - Math.hypot(4200 - 350, 300 - 50)) < 1e-12);

  // 非开发态 HLOD 烘焙钩子严格 0 加载，开发态输出标准命令契约
  const prodHook = createHlodBakeEditorHook({ isDevMode: false });
  assert.equal(prodHook.enabled, false);
  assert.equal(prodHook.requestChunkHlodBake('0_0').accepted, false);

  const devHook = createHlodBakeEditorHook({ isDevMode: true });
  assert.equal(devHook.enabled, true);
  const cmd = devHook.requestChunkHlodBake('0_0', { targetRatio: 0.25 });
  assert.equal(cmd.accepted, true);
  assert.equal(cmd.command.action, 'bake-chunk-hlod');
  assert.equal(cmd.command.textureProfile, 'etc1s');

  console.log(
    `[BENCH] ThreeRingStreaming: near=${streaming.getStats().nearCount}, midHLOD=${streaming.getStats().midHlodCount}, maxFrame=${streaming.getStats().maxUpdateDurationMs.toFixed(4)}ms (<16.6ms)`
  );
});

test('EventDrivenCsmShadowSystem: Texel Snapping 零抖动、太阳静止 10 帧 0 DrawCall、3 类事件切片刷新与 min(static,dynamic)', () => {
  // 1. 校验 2~3 级 Practical Split 单调递增 + Texel Snapping 纹素相位零抖动
  const splits3 = computePracticalCascadeSplits(0.5, 280, 3, 0.65);
  assert.equal(splits3.length, 4);
  assert.ok(splits3[0] < splits3[1] && splits3[1] < splits3[2] && splits3[2] < splits3[3]);

  const sunDir = lightDirectionFromAngles(125, 42);
  for (const offset of [0, 0.13, 0.47, 1.89, 13.71]) {
    const snap = computeSnappedCascadeLightMatrix({ x: offset, y: 2, z: offset * 0.7 }, 32, sunDir, 1024);
    assert.ok(snap.texelPhaseRemainderX < 1e-9, `Texel Snapping X 相位余数必须为 0，实得 ${snap.texelPhaseRemainderX}`);
    assert.ok(snap.texelPhaseRemainderY < 1e-9, `Texel Snapping Y 相位余数必须为 0，实得 ${snap.texelPhaseRemainderY}`);
  }

  // 2. 初始化 3 级静动分离 CSM（每次事件分 3 帧切片刷完）
  const csm = createEventDrivenCsmShadowSystem({
    cascadeCount: 3,
    staticCascadesPerFrame: 1,
    dynamicRangeMeters: 35,
    sunAngleThresholdDeg: 1.0,
  });

  // 首次构建分 3 帧完成
  for (let f = 0; f < 3; f += 1) {
    const r = csm.updateFrame({ cameraPos: { x: f * 2, y: 2, z: 0 }, staticCasterBatchCount: 8, dynamicCasterCount: 3 });
    assert.equal(r.refreshedStaticCascades.length, 1);
    assert.equal(r.staticShadowDrawCalls, 8);
    assert.equal(r.dynamicShadowDrawCalls, 3);
    assert.equal(r.dynamicRangeMeters, 35);
  }

  // 3. 太阳静止（或微动 < 0.5°）连续 10 帧：staticShadowDrawCalls 严格 === 0！
  const minorDelta = csm.setSunDirection(lightDirectionFromAngles(DAY_NIGHT_PHASES.MORNING.azimuthDeg + 0.3, DAY_NIGHT_PHASES.MORNING.elevationDeg));
  assert.equal(minorDelta.triggeredStaticUpdate, false);

  for (let f = 0; f < 10; f += 1) {
    const r = csm.updateFrame({ cameraPos: { x: 10 + f * 1.5, y: 2, z: f }, staticCasterBatchCount: 8, dynamicCasterCount: 3 });
    assert.equal(r.staticShadowDrawCalls, 0, `太阳静止第 ${f + 1} 帧静态阴影 DrawCall 必须严格为 0`);
    assert.equal(r.dynamicShadowDrawCalls, 3);
  }

  // 4. 触发事件 ①：昼夜切至傍晚（>1° 转动）-> 精确触发 3 帧切片刷新，完成后立即回落 0 DrawCall
  const phaseRes = csm.setDayNightPhase('dusk');
  assert.equal(phaseRes.triggeredStaticUpdate, true);
  assert.equal(csm.getStats().lastTriggerReason, SHADOW_UPDATE_REASONS.PHASE_CHANGED);
  for (let f = 0; f < 3; f += 1) {
    assert.equal(csm.updateFrame({ staticCasterBatchCount: 6, dynamicCasterCount: 2 }).staticShadowDrawCalls, 6);
  }
  assert.equal(csm.updateFrame({ staticCasterBatchCount: 6, dynamicCasterCount: 2 }).staticShadowDrawCalls, 0);

  // 5. 触发事件 ②：区块流式装卸载 / 100m 漂移
  csm.notifyChunkStreamingChanged();
  assert.equal(csm.getStats().lastTriggerReason, SHADOW_UPDATE_REASONS.STREAMING_CHANGED);
  for (let f = 0; f < 3; f += 1) csm.updateFrame({ staticCasterBatchCount: 5 });
  assert.equal(csm.updateFrame({ staticCasterBatchCount: 5 }).staticShadowDrawCalls, 0);

  // 6. 触发事件 ③：静态建筑炸毁/新建
  csm.markStaticBuildingMutated('chunk_0_0');
  assert.equal(csm.getStats().lastTriggerReason, SHADOW_UPDATE_REASONS.BUILDING_MUTATED);
  for (let f = 0; f < 3; f += 1) csm.updateFrame({ staticCasterBatchCount: 5 });
  assert.equal(csm.updateFrame({ staticCasterBatchCount: 5 }).staticShadowDrawCalls, 0);

  // 7. 静动阴影合成与双轨 Shader 片段校验
  assert.equal(combineStaticDynamicShadow(0.4, 0.9), 0.4);
  assert.equal(combineStaticDynamicShadow(1.0, 0.2), 0.2);
  assert.ok(csm.shaders.glsl300.includes('min(staticShadow, dynamicShadow)'));
  assert.ok(csm.shaders.wgsl.includes('min(staticShadow, dyn)'));
});

test('ProceduralFoliageScatterer: 0~60m 万棵植被确定性散布、遮罩 0 误长、外圈沉地淡隐与 100m 漂移零跳跃', () => {
  const scatterer = createProceduralFoliageScatterer({
    maxRadiusMeters: 60,
    fadeStartMeters: 50,
    tileSizeMeters: 10,
    instancesPerTile: 120,
    maxInstances: 16384,
    seed: 20261209,
  });

  // 硬红线契约：绝不进 BVH、不进物理、不存逐棵 JSON
  assert.equal(scatterer.entersBvh, false);
  assert.equal(scatterer.entersPhysics, false);
  assert.equal(scatterer.serializedPerInstanceJson, false);

  // 排除一条贯穿中央的废土柏油路 [-4..4, -60..60] 与一栋 B01 建筑 [12..24, 10..22]
  scatterer.addExclusionRect(-4, 4, -60, 60);
  scatterer.addExclusionRect(12, 24, 10, 22);

  const res1 = scatterer.updateAroundFocus({ x: 0, y: 0, z: 0 });
  console.log(
    `[BENCH] ProceduralFoliageScatterer 0~60m: instances=${res1.activeInstanceCount} (草=${res1.grassCount}, 碎石=${res1.rubbleCount}), 遮罩排除=${res1.excludedSkipCount}, 耗时=${res1.elapsedMs.toFixed(3)}ms`
  );
  assert.ok(res1.activeInstanceCount >= 10000, `0~60m 散布实例数必须 >= 10,000，实得 ${res1.activeInstanceCount}`);
  assert.ok(res1.excludedSkipCount > 200);

  // 校验 0 棵草误长进道路或建筑内部，且 60m 外 0 实例
  for (let i = 0; i < res1.activeInstanceCount; i += 1) {
    const wx = res1.posScaleBuffer[i * 4 + 0];
    const wz = res1.posScaleBuffer[i * 4 + 2];
    const dist = Math.hypot(wx, wz);
    assert.ok(dist < 60.0001);
    assert.equal(wx >= -4 && wx <= 4 && wz >= -60 && wz <= 60, false, '柏油道路内不可长草');
    assert.equal(wx >= 12 && wx <= 24 && wz >= 10 && wz <= 22, false, '建筑室内不可长草');
  }

  // 外圈 50~60m 高度沉地与 ditherAlpha 严格单调平滑归零
  let prevSink = -1;
  let prevAlpha = 2;
  for (let d = 50; d <= 60; d += 1) {
    const f = evaluateFoliageEdgeFade(d, 50, 60);
    assert.ok(f.heightSink >= prevSink, 'heightSink 必须随距离单调递增沉地');
    assert.ok(f.ditherAlpha <= prevAlpha, 'ditherAlpha 必须随距离单调递减淡隐');
    prevSink = f.heightSink;
    prevAlpha = f.ditherAlpha;
  }
  assert.equal(evaluateFoliageEdgeFade(60, 50, 60).ditherAlpha, 0);

  // 确定性复现 + 100m 整格原点漂移零跳跃验证
  const sampleBefore = [
    res1.posScaleBuffer[0],
    res1.posScaleBuffer[1],
    res1.posScaleBuffer[2],
    res1.posScaleBuffer[3],
  ];
  scatterer.applyOriginShift(-100, 0, 200);
  const resAfter = scatterer.updateAroundFocus({ x: -100, y: 0, z: 200 });
  assert.equal(resAfter.activeInstanceCount, res1.activeInstanceCount);
  assert.equal(Math.abs((resAfter.posScaleBuffer[0] + 100) - sampleBefore[0]), 0);
  assert.equal(Math.abs(resAfter.posScaleBuffer[1] - sampleBefore[1]), 0);
  assert.equal(Math.abs((resAfter.posScaleBuffer[2] - 200) - sampleBefore[2]), 0);
});
