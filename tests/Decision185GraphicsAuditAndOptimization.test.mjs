// Decision185GraphicsAuditAndOptimization.test.mjs — 决策 #185 Wave 1A 图形与渲染域深度白盒审计优化验收（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { createFtMockWeb3dDriver } from '../backend-adapter/index.js';
import { createWorkerJobSystem } from '../core/WorkerJobSystem.js';
import {
  SPLAT_CHANNEL_SEMANTICS, TERRAIN_TEXTURE_MODES, TERRAIN_AND_WATER_TEXTURE_UNITS,
  THREE_GLSL3_DYNAMIC_WATER_VERT, THREE_GLSL3_DYNAMIC_WATER_FRAG,
  createThreeTerrainAndWaterAdapter,
} from '../rendering/terrain/index.js';
import {
  FT_PARITY_COLOR_CALIBRATION_DEFAULTS, FT_LEGACY_UNALIGNED_BACKEND_PRESETS,
  FT_ENV_FX_MAX_STORAGE_BUFFERS,
  measureDualBackendColorDrift, createFtDualBackendParitySceneDescriptor,
  validateParitySceneEquivalence, createFtEnvironmentAndFxRenderBridge,
} from '../rendering/parity/index.js';
import { createWebGpuHdrGammaBlitPass } from '../foundation/virtual-mesh/WebGpuHdrGammaBlitPass.js';
import {
  FT_PARTICLE_PHYSICS_BENCHMARK_SCHEMA,
  createDeterministicWebGpuComputeProbeDevice,
  runFtParticlePhysicsDualBenchmark,
} from '../foundation/physics-core/index.js';
import { createFtTerrainClipmapAndSplatSystem } from '../foundation/terrain/index.js';
import { createFtInstancedFoliageAndWindSystem } from '../foundation/foliage/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(HERE, '..');

test('D185-01: ThreeTerrainAndWaterAdapter 瘦身拆分 (<=320L)、旧 API 100% 兼容、4 轮 +0/+0 与 audit:three 零回流', () => {
  const splitCaps = [
    ['rendering/terrain/ThreeTerrainAndWaterAdapter.js', 320],
    ['rendering/terrain/TerrainDynamicWaterMountHelper.js', 220],
    ['rendering/terrain/TerrainSurfaceMeshHelper.js', 160],
  ];
  for (const [rel, cap] of splitCaps) {
    const lines = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8').split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
  }
  assert.equal(SPLAT_CHANNEL_SEMANTICS.R, 'road');
  assert.equal(TERRAIN_TEXTURE_MODES.RVT, 'rvt');
  assert.equal(TERRAIN_AND_WATER_TEXTURE_UNITS.TOTAL, 4);
  assert.ok(THREE_GLSL3_DYNAMIC_WATER_VERT.includes('uWaveFieldTex') && THREE_GLSL3_DYNAMIC_WATER_FRAG.includes('fragColor'));

  const driver = createFtMockWeb3dDriver();
  for (let round = 0; round < 4; round += 1) {
    const activeBefore = driver.getResourceLedger().active;
    const scene = driver.createGroup('TerrainTestScene');
    const adapter = createThreeTerrainAndWaterAdapter({
      backendAdapter: driver, scene, terrainRecipe: { gridResolution: 9, worldSizeMeters: 64 },
    });
    assert.ok(adapter.terrainMesh && adapter.waterMesh && adapter.waterWaveDataTexture);
    const crater = adapter.stampCrater({ x: 0, z: 0, radius: 6, depth: 0.8 });
    assert.ok(crater.updatedVertices > 0, '局部弹坑刷新应命中顶点');
    const up = adapter.update(1 / 60, { isWading: true, playerSpeedMetersPerSec: 2.5, sunDirection: [0.4, 0.8, 0.4] });
    assert.equal(up.terrainDrawCalls, 1);
    assert.equal(up.waterDrawCalls, 1);
    assert.equal(adapter.setWaterEnabled(false), false);
    assert.equal(adapter.waterMesh, null);
    assert.equal(adapter.setWaterEnabled(true), true);
    assert.ok(adapter.waterMesh);
    assert.equal(adapter.setTerrainTextureMode(TERRAIN_TEXTURE_MODES.RVT), TERRAIN_TEXTURE_MODES.RVT);
    adapter.applyOriginShift(-100, 0, 100);
    assert.deepEqual(adapter.getDiagnostics().originShiftTotal, [-100, 0, 100]);
    adapter.dispose();
    assert.equal(adapter.getDiagnostics().disposed, true);
    assert.equal(adapter.getMemoryBytes(), 0);
    assert.equal(driver.getResourceLedger().active, activeBefore, `第 ${round + 1} 轮 MockDriver 资源必须严格 +0/+0`);
  }

  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true);
  const rem = Object.keys(audit.scan.files);
  assert.ok(rem.length <= 14, `audit:three 裸 THREE 文件不得回流，实得 ${rem.length}`);
  assert.equal(rem.some((f) => f.startsWith('rendering/') || f.startsWith('foundation/')), false);
});

test('D185-02: WebGPU/WebGL2 同场景曝光与 Gamma 校准对齐、防篡改拦截、HdrGammaBlitPass 零扩张写入与热路径 0 泄漏', () => {
  const legacyDrift = measureDualBackendColorDrift(FT_LEGACY_UNALIGNED_BACKEND_PRESETS.webgpu, FT_LEGACY_UNALIGNED_BACKEND_PRESETS.webgl2);
  assert.equal(legacyDrift.withinTolerance, false);
  assert.ok(legacyDrift.midGrayDrift > 0.05, `未校准旧基线中灰色偏应 >5%，实得 ${legacyDrift.midGrayDrift}`);

  const calibratedDrift = measureDualBackendColorDrift(FT_PARITY_COLOR_CALIBRATION_DEFAULTS, FT_PARITY_COLOR_CALIBRATION_DEFAULTS);
  assert.equal(calibratedDrift.withinTolerance, true);
  assert.equal(calibratedDrift.maxChannelDrift, 0);

  const gpuDesc = createFtDualBackendParitySceneDescriptor({ backend: 'webgpu', seed: 18501 });
  const glDesc = createFtDualBackendParitySceneDescriptor({ backend: 'webgl2', seed: 18501 });
  const eqOk = validateParitySceneEquivalence(gpuDesc, glDesc);
  assert.equal(eqOk.equivalent, true);
  assert.equal(eqOk.summary.colorDrift.maxChannelDrift, 0);

  const tamperedGl = createFtDualBackendParitySceneDescriptor({ backend: 'webgl2', seed: 18501, colorCalibration: { exposure: 1.15 } });
  const eqBad = validateParitySceneEquivalence(gpuDesc, tamperedGl);
  assert.equal(eqBad.equivalent, false);
  assert.ok(eqBad.violations.includes('color_calibration_mismatch'));

  // 验证 WebGpuHdrGammaBlitPass 16B Uniform 原位承载 exposure 与 1/gamma 且稳态不重复 writeBuffer
  let writeCount = 0;
  let lastWrittenF32 = null;
  const mockBlitDev = {
    createSampler: () => ({}),
    createBuffer: () => ({ destroy() {} }),
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer(_b, _o, buf) {
        writeCount += 1;
        lastWrittenF32 = new Float32Array(buf.slice(0));
      },
    },
  };
  const prevUsage = globalThis.GPUBufferUsage;
  const prevTexUsage = globalThis.GPUTextureUsage;
  globalThis.GPUBufferUsage = { UNIFORM: 0x40, COPY_DST: 0x08 };
  globalThis.GPUTextureUsage = { RENDER_ATTACHMENT: 0x10, TEXTURE_BINDING: 0x04, STORAGE_BINDING: 0x08, COPY_SRC: 0x01, COPY_DST: 0x02 };
  try {
    const blit = createWebGpuHdrGammaBlitPass(mockBlitDev, 'bgra8unorm', { exposure: 1.0, gamma: 2.2 });
    blit.ensureSize(320, 180);
    const enc = { beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }) };
    blit.encodeHdrToGamma(enc);
    blit.encodeHdrToGamma(enc);
    assert.equal(writeCount, 1, '稳态相同参数仅上传 1 次 16B Uniform');
    assert.ok(Math.abs(lastWrittenF32[2] - 1.0) < 1e-6 && Math.abs(lastWrittenF32[3] - 1 / 2.2) < 1e-6);
    blit.setColorCalibration({ exposure: 1.25, gamma: 2.4 });
    blit.encodeHdrToGamma(enc);
    assert.equal(writeCount, 2);
    assert.ok(Math.abs(lastWrittenF32[2] - 1.25) < 1e-6 && Math.abs(lastWrittenF32[3] - 1 / 2.4) < 1e-5);
    blit.dispose();
  } finally {
    globalThis.GPUBufferUsage = prevUsage;
    globalThis.GPUTextureUsage = prevTexUsage;
  }

  // 合流桥透出校准契约、<=8 SB、稳态 0 BG 与 4 轮 +0/+0
  const probe = createDeterministicWebGpuComputeProbeDevice();
  for (let r = 0; r < 4; r += 1) {
    const bridge = createFtEnvironmentAndFxRenderBridge({
      backend: 'webgpu', gpuDevice: probe.device, foliageOptions: { initialCount: 128 }, vfxOptions: { capacity: 64 },
    });
    let steadyBg = 0;
    for (let f = 0; f < 8; f += 1) {
      const snap = bridge.stepFrame({ dtSec: 1 / 60, frameMs: 12, foliageBindGroupLayout: { kind: 'bgl' } });
      assert.equal(snap.colorCalibration.exposure, 1.0);
      assert.equal(snap.colorCalibration.gamma, 2.2);
      assert.ok(snap.storageBuffers.maxPassTotal <= FT_ENV_FX_MAX_STORAGE_BUFFERS);
      if (f >= 1) steadyBg += snap.bindGroupCreatesThisFrame;
    }
    assert.equal(steadyBg, 0);
    bridge.dispose();
    assert.equal(probe.getStats().aliveBuffers, 0);
  }
});

test('D185-03: 粒子物理双端 Compute 吞吐压测核 (1,024 / 4,096 / 10,000 粒子)：<=8 SB、0 稳态 BG、偏差 <1e-4、释放 +0/+0', async () => {
  const jobSys = createWorkerJobSystem({ workerCount: 0 });
  try {
    const report = await runFtParticlePhysicsDualBenchmark({
      particleCounts: [1024, 4096, 10000], frames: 6, substeps: 2, chunkSize: 256, workerJobSystem: jobSys,
    });
    assert.equal(report.schema, FT_PARTICLE_PHYSICS_BENCHMARK_SCHEMA);
    assert.equal(report.summary.verdict, 'PASS');
    assert.equal(report.summary.peakParticleCount, 10000);
    assert.equal(report.summary.allWithinStorageBudget, true);
    assert.equal(report.summary.allZeroSteadyBindGroups, true);
    assert.equal(report.summary.allWithinNumericalDrift, true);
    assert.equal(report.summary.allZeroBufferLeaks, true);
    assert.ok(report.summary.maxObservedDrift < 1e-4);
    for (const row of report.rows) {
      assert.ok(row.storageBufferCount <= 8);
      assert.equal(row.steadyBindGroupCreates, 0);
      assert.ok(row.gpuDispatches > 0 && row.workerChunkDispatches > 0);
      assert.equal(row.aliveBuffersAfterDispose, 0);
    }
  } finally {
    jobSys.dispose();
  }
});

test('D185-04: 健壮性热路径 NaN 守卫、审计报告完备性（0 盘符/0 外部商标词）与全量代码卫生红线', () => {
  // 验证地形脏 NaN 纹素免疫 & 植被求值零污染
  const dirtyHeights = new Float32Array(25);
  dirtyHeights[12] = Number.NaN;
  const terrain = createFtTerrainClipmapAndSplatSystem({ gridSize: 5, worldSize: 16, heightField: dirtyHeights });
  const sample = terrain.sampleHeightAndNormal(0, 0);
  assert.ok(Number.isFinite(sample.height) && sample.normal.every(Number.isFinite));
  terrain.dispose();

  const foliage = createFtInstancedFoliageAndWindSystem({ maxInstances: 256 });
  foliage.upsertInteractor(0, { x: 0, y: 0, z: 0, radius: 2, strength: 1 });
  const d1 = foliage.evaluateAt({ x: 0.4, y: 0, z: 0.2, heightT: 1.0 });
  const d2 = foliage.evaluateAt({ x: 0.4, y: 0, z: 0.2, heightT: 1.0 });
  assert.deepEqual(d1, d2);
  foliage.dispose();

  // 审计报告必含 P0/P1/P2 与实测数据，严禁盘符或外部粒子商标词
  const reportPath = path.join(ENGINE_ROOT, 'docs/plan/AUDIT_2027_GRAPHICS_OPTIMIZATION.md');
  const reportMd = fs.readFileSync(reportPath, 'utf8');
  assert.ok(reportMd.includes('P0') && reportMd.includes('P1') && reportMd.includes('P2') && reportMd.includes('10,000'));
  assert.equal(/[A-Za-z]:\\/.test(reportMd), false, '审计报告不得含绝对盘符');
  const forbiddenBrandRe = new RegExp(`\\b${['nia', 'gara'].join('')}\\b`, 'i');
  assert.equal(forbiddenBrandRe.test(reportMd), false, '审计报告不得含外部粒子商标词');

  const caps = [
    ['rendering/parity/FtParityColorCalibration.js', 160],
    ['rendering/parity/FtDualBackendParityScene.js', 280],
    ['rendering/parity/FtEnvironmentAndFxRenderBridge.js', 320],
    ['rendering/parity/FtWaterAndParticleBridgeExt.js', 180],
    ['foundation/physics-core/FtParticlePhysicsBenchmark.js', 195],
    ['foundation/foliage/FtInstancedFoliageAndWindSystem.js', 320],
    ['tests/Decision185GraphicsAuditAndOptimization.test.mjs', 240],
  ];
  for (const [rel, cap] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 不得含空 catch`);
    assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} 不得含盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 不得含 .innerHTML`);
  }
  const benchSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'foundation/physics-core/FtParticlePhysicsBenchmark.js'), 'utf8');
  assert.equal(/from\s+['"]\.\.\//.test(benchSrc), false, 'L0 FtParticlePhysicsBenchmark 严禁跨模块 ../ import');
});
