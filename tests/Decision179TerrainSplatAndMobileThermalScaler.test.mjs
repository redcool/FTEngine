// Decision179TerrainSplatAndMobileThermalScaler.test.mjs — 决策 #179 Wave 1A 高度场四通道 Splat 地形与移动端 60Hz 热控动态分辨率单测（<=240L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_TERRAIN_SCHEMA, FT_TERRAIN_SPLAT_CHANNELS,
  WGSL_FT_TERRAIN_SPLAT_TRIPLANAR, GLSL300_FT_TERRAIN_SPLAT_TRIPLANAR,
  normalizeSplatWeights4, computeTriplanarBlendWeights, computeCliffTriplanarFactor,
  buildProceduralHeightAndSplatField, createFtTerrainClipmapAndSplatSystem,
} from '../foundation/terrain/index.js';
import {
  FT_THERMAL_SCALER_SCHEMA, FT_THERMAL_STATES, FT_THERMAL_SCALE_LADDER,
  createDynamicResolutionScaler, createFtMobileThermalResolutionScaler,
} from '../quality/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

test('D179-01: 高度场双线性采样连续性、法线精度、陡坡 Triplanar 防拉伸、Splat 归一化与原点漂移', () => {
  // 1. 解析斜坡 h(x,z) = 0.5*(x+50) + 2 验证双线性插值与法线精度
  const grid = 11, world = 100;
  const rampHeights = new Float32Array(grid * grid);
  const rawSplat = new Uint8Array(grid * grid * 4);
  for (let z = 0; z < grid; z += 1) {
    for (let x = 0; x < grid; x += 1) {
      rampHeights[z * grid + x] = 0.5 * (x * 10) + 2.0;
      const o = (z * grid + x) * 4;
      rawSplat[o] = 100; rawSplat[o + 1] = 50; rawSplat[o + 2] = 30; rawSplat[o + 3] = 20;
    }
  }
  const terrain = createFtTerrainClipmapAndSplatSystem({
    gridWidth: grid, gridHeight: grid, worldSizeX: world, worldSizeZ: world,
    originX: -50, originZ: -50, heightField: rampHeights, splatMap: rawSplat,
  });

  const sample = terrain.sampleHeightAndNormal(3.5, -12.25);
  assert.ok(Math.abs(sample.height - (0.5 * 53.5 + 2.0)) < 1e-4, `斜坡插值高度应精确，实际=${sample.height}`);
  const nLen = Math.hypot(sample.normal[0], sample.normal[1], sample.normal[2]);
  assert.ok(Math.abs(nLen - 1.0) < 1e-5, '世界法线必须为单位向量');
  // 斜率 0.5 → 坡度 atan(0.5) ≈ 26.565° (<32°)，平坦区 cliffTriplanarWeight === 0
  assert.ok(Math.abs(sample.slopeDeg - 26.565) < 0.2);
  assert.equal(sample.cliffTriplanarWeight, 0);

  // 4 通道 Splat 归一化校验（sum === 1）
  const splat = terrain.sampleSplatWeights(3.5, -12.25);
  const splatSum = splat.sand + splat.rock + splat.gravel + splat.grass;
  assert.ok(Math.abs(splatSum - 1.0) < 1e-5);
  assert.ok(Math.abs(splat.sand - 0.5) < 1e-3 && Math.abs(splat.rock - 0.25) < 1e-3);
  assert.deepEqual([...FT_TERRAIN_SPLAT_CHANNELS], ['sand', 'rock', 'gravel', 'grass']);
  assert.deepEqual(normalizeSplatWeights4(0, 0, 0, 0), [1, 0, 0, 0]);

  // 2. 陡坡崖壁 h(x) = 2.6 * x (坡度 ~69°) 自动触发 Triplanar 防拉丝
  const cliffHeights = new Float32Array(grid * grid);
  for (let z = 0; z < grid; z += 1) {
    for (let x = 0; x < grid; x += 1) cliffHeights[z * grid + x] = 2.6 * (x * 10);
  }
  const cliffTerrain = createFtTerrainClipmapAndSplatSystem({
    gridSize: grid, worldSize: world, originX: -50, originZ: -50, heightField: cliffHeights,
  });
  const cliffSample = cliffTerrain.sampleHeightAndNormal(0, 0);
  assert.ok(cliffSample.slopeDeg > 60);
  assert.ok(cliffSample.cliffTriplanarWeight > 0.99, `陡坡 Triplanar 权重应接近 1，实际=${cliffSample.cliffTriplanarWeight}`);
  const triSum = cliffSample.triplanarWeights[0] + cliffSample.triplanarWeights[1] + cliffSample.triplanarWeights[2];
  assert.ok(Math.abs(triSum - 1.0) < 1e-5);
  assert.ok(cliffSample.triplanarWeights[0] > cliffSample.triplanarWeights[1], 'X 朝向崖壁应主导 X 侧向投影权重');
  assert.equal(computeCliffTriplanarFactor(1.0), 0);
  assert.equal(computeCliffTriplanarFactor(0.1), 1);
  assert.ok(Math.abs(computeTriplanarBlendWeights(0.8, 0.2, 0.5, 4).reduce((a, b) => a + b, 0) - 1) < 1e-5);

  // 3. 大世界 100m 原点漂移 + Uint16 Houdini 高度场兼容
  const hBefore = terrain.sampleHeight(10, -5);
  terrain.applyOriginShift(-100, 12, 50);
  assert.ok(Math.abs(terrain.sampleHeight(-90, 45) - (hBefore + 12)) < 1e-4);

  const u16 = new Uint16Array(25).fill(32768);
  const u16Terrain = createFtTerrainClipmapAndSplatSystem({ gridSize: 5, worldSize: 40, heightField: u16, heightScale: 100 });
  assert.ok(Math.abs(u16Terrain.sampleHeight(0, 0) - 50) < 0.01);

  terrain.dispose(); cliffTerrain.dispose(); u16Terrain.dispose();
});

test('D179-02: 同心环 CDLOD Clipmap 区块选择、T-Junction 边缘缝合掩码与 4 轮 +0/+0 释放', () => {
  const proc = buildProceduralHeightAndSplatField({ gridSize: 65, worldSize: 256, maxHeight: 36 });
  assert.equal(proc.heightField.length, 65 * 65);
  assert.equal(proc.splatMap.length, 65 * 65 * 4);

  for (let round = 0; round < 4; round += 1) {
    const sys = createFtTerrainClipmapAndSplatSystem({
      gridWidth: proc.gridWidth, gridHeight: proc.gridHeight, worldSize: proc.worldSize,
      heightField: new Float32Array(proc.heightField), splatMap: new Uint8Array(proc.splatMap),
      clipmapRings: 5, basePatchSizeMeters: 16,
    });
    const diagBefore = sys.getTerrainDiagnostics();
    assert.equal(diagBefore.schema, FT_TERRAIN_SCHEMA);
    assert.ok(diagBefore.vramBytes > 0);

    const sel = sys.selectClipmapPatches({ x: 18.4, y: 12, z: -27.2 });
    assert.equal(sel.patchCount, 16 + 4 * 12, '5 环标准同心 Clipmap 应包含 16 + 4*12 = 64 块');
    assert.deepEqual(sel.lodHistogram, [16, 12, 12, 12, 12]);
    assert.equal(sel.maxLodUsed, 4);

    // 内环外缘必带非零 stitchMask 消除 T-Junction，最外环 stitchMask === 0
    const lod0Stitched = sel.patches.filter((p) => p.lod === 0 && p.stitchMask > 0);
    const lod4Stitched = sel.patches.filter((p) => p.lod === 4 && p.stitchMask > 0);
    assert.equal(lod0Stitched.length, 12, 'LOD0 外圈 12 块必须启用 T-Junction 缝合掩码');
    assert.equal(lod4Stitched.length, 0, '最外环无更粗邻块，缝合掩码必须为 0');
    for (const p of sel.patches) {
      assert.ok(p.morphFactor >= 0 && p.morphFactor <= 1);
      assert.equal(p.patchSize, 16 * (1 << p.lod));
    }
    sys.dispose();
    assert.equal(sys.getTerrainDiagnostics().vramBytes, 0);
    assert.equal(sys.getTerrainDiagnostics().disposed, true);
  }
});

test('D179-03: 移动端 60Hz 热控动态分辨率滞回防震荡、阶梯降升档、热档位封顶与 4 轮 +0/+0', () => {
  assert.deepEqual([...FT_THERMAL_SCALE_LADDER], [1.0, 0.85, 0.75, 0.67]);

  for (let round = 0; round < 4; round += 1) {
    const drs = createDynamicResolutionScaler({ maxWidth: 1920, maxHeight: 1080, minScale: 0.67, maxScale: 1.0 });
    const policyEvents = [];
    const scaler = createFtMobileThermalResolutionScaler({
      targetFps: 60, deviceTier: 'mobile_mid',
      windowSize: 8, downshiftHoldFrames: 6, upshiftHoldFrames: 12, cooldownFramesAfterChange: 6,
      dynamicResolutionScaler: drs,
      onPolicyChange: (ev) => policyEvents.push(ev),
    });

    // 1. 中低端默认自动关闭 SkyLUT 细节并设 2048 阴影图集
    const initSnap = scaler.getTelemetrySnapshot();
    assert.equal(initSnap.schema, FT_THERMAL_SCALER_SCHEMA);
    assert.equal(initSnap.targetFrameMs, 16.67);
    assert.equal(initSnap.renderScale, 1.0);
    assert.equal(initSnap.policy.enableSkyLutDetail, false);
    assert.equal(initSnap.policy.shadowAtlasResolution, 2048);

    // 2. 滞回防震荡测试：40 帧高低交替抖动严禁触发分辨率来回震荡
    for (let i = 0; i < 40; i += 1) {
      scaler.recordFrame({ frameMs: i % 2 === 0 ? 19.2 : 12.0, estimatedGpuLoad: i % 2 === 0 ? 0.94 : 0.58 });
    }
    assert.equal(scaler.getTelemetrySnapshot().renderScale, 1.0, '高频抖动下滞回窗口必须阻止无谓震荡');
    assert.equal(scaler.getTelemetrySnapshot().stats.downshiftCount, 0);

    // 3. 持续高压 22ms → 阶梯平滑降至 1.0 → 0.85 → 0.75 → 0.67 并开启半分辨后效
    const observedScales = new Set([1.0]);
    for (let i = 0; i < 80; i += 1) {
      const s = scaler.recordFrame({ frameMs: 22.0, estimatedGpuLoad: 0.96 });
      observedScales.add(s.renderScale);
    }
    assert.deepEqual([...observedScales], [1.0, 0.85, 0.75, 0.67]);
    const heavySnap = scaler.getTelemetrySnapshot();
    assert.equal(heavySnap.renderScale, 0.67);
    assert.equal(heavySnap.policy.halfResPostProcess, true);
    assert.equal(drs.currentScale, 0.67);
    assert.equal(drs.getState().rtRebuildCount, 0, 'DRS 联动严禁重建 RenderTarget');

    // 4. 持续轻载 10.5ms → 平滑回升至 1.0；切换 serious / critical 强制热控封顶
    for (let i = 0; i < 120; i += 1) {
      scaler.recordFrame({ frameMs: 10.5, estimatedGpuLoad: 0.42 });
    }
    assert.equal(scaler.getTelemetrySnapshot().renderScale, 1.0);
    assert.ok(scaler.getTelemetrySnapshot().stats.upshiftCount >= 3);

    scaler.setThermalState(FT_THERMAL_STATES.SERIOUS);
    assert.ok(scaler.getRecommendedRenderPolicy().renderScale <= 0.75);
    assert.equal(scaler.getRecommendedRenderPolicy().halfResPostProcess, true);

    scaler.setThermalState(FT_THERMAL_STATES.CRITICAL);
    assert.equal(scaler.getRecommendedRenderPolicy().renderScale, 0.67);
    assert.equal(scaler.getRecommendedRenderPolicy().csmCascadeCount, 1);
    assert.ok(policyEvents.length >= 4);

    scaler.dispose();
    drs.dispose();
    assert.equal(drs.getState().activeRtCount, 0);
  }
});

test('D179-04: WGSL/GLSL 着色器契约、L0/L1 零 DOM/Three 隔离与代码纪律红线审计', () => {
  assert.ok(WGSL_FT_TERRAIN_SPLAT_TRIPLANAR.includes('fn fsTerrainSplatTriplanar'));
  assert.equal(/var<\s*storage\b/.test(WGSL_FT_TERRAIN_SPLAT_TRIPLANAR), false, '地形片元严禁额外占用 StorageBuffer');
  assert.ok(GLSL300_FT_TERRAIN_SPLAT_TRIPLANAR.includes('ftEvalTerrainSplat4TriplanarGlsl'));

  const files = [
    ['foundation/terrain/FtTerrainSplatShaders.js', 180],
    ['foundation/terrain/FtTerrainClipmapAndSplatSystem.js', 320],
    ['quality/FtMobileThermalResolutionScaler.js', 320],
    ['tests/Decision179TerrainSplatAndMobileThermalScaler.test.mjs', 240],
  ];
  for (const [rel, maxLines] of files) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${rel} 行数超预算: ${lines} > ${maxLines}`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(/\b[A-Za-z]:\\/.test(src), false, `${rel} 含硬编码盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 含动态 .innerHTML`);
    if (!rel.startsWith('tests/')) {
      assert.equal(/\b(?:window|document)\b/.test(src), false, `${rel} 严禁引用 DOM`);
      assert.equal(/\bTHREE\./.test(src), false, `${rel} 严禁引用 THREE.*`);
    }
  }
});
