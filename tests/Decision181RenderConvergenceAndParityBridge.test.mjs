// Decision181RenderConvergenceAndParityBridge.test.mjs — 决策 #181 Wave 1A 渲染与环境 FX 五域合流桥 + rendering/ Three 清扫验收（<=240L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_ENV_FX_BRIDGE_SCHEMA,
  FT_ENV_FX_MAX_STORAGE_BUFFERS,
  FT_THERMAL_STATES,
  createFtEnvironmentAndFxRenderBridge,
} from '../rendering/parity/index.js';
import { createFtMockWeb3dDriver } from '../backend-adapter/index.js';
import { createFtWaterFlowMapTexture } from '../rendering/water/FtWaterFlowMap.js';
import { createProceduralPowerTexturePack } from '../rendering/water/FtPowerTexturesLoader.js';
import { createTrailPool, mountTrailPoolToThree } from '../rendering/vfx/TrailPool.js';
import { mountBoxCloudShadowToThree } from '../rendering/box-render/ThreeBoxEffectMounters.js';
import { mountSsprReflectionToThree } from '../rendering/reflections/ThreeSsprMounter.js';
import { createGraphicsResources } from '../rendering/graphics/FtGraphicsResources.js';
import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(HERE, '..');

function createMockWebGpuDevice() {
  let aliveBuffers = 0;
  let totalBindGroups = 0;
  const device = {
    createBuffer(desc) {
      aliveBuffers += 1;
      let destroyed = false;
      return {
        label: desc?.label || '', size: desc?.size || 0,
        destroy() { if (!destroyed) { destroyed = true; aliveBuffers -= 1; } },
      };
    },
    createShaderModule() { return { kind: 'shader_module' }; },
    createComputePipeline() { return { getBindGroupLayout: () => ({ kind: 'bgl' }) }; },
    createBindGroup() { totalBindGroups += 1; return { kind: 'bg', id: totalBindGroups }; },
    queue: { writeBuffer() {} },
  };
  const commandEncoder = {
    beginComputePass() {
      return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
    },
  };
  return {
    device, commandEncoder,
    getAliveBuffers: () => aliveBuffers,
    getTotalBindGroups: () => totalBindGroups,
  };
}

test('D181-01: 五域环境与特效合流桥同帧步进（地形+植被风场+FT-GPU-Particle粒子+OBB贴花+折射WBOIT）与原点漂移', () => {
  const bridge = createFtEnvironmentAndFxRenderBridge({
    backend: 'webgpu', deviceTier: 'high', seed: 18101,
    foliageOptions: { initialCount: 2048 }, vfxOptions: { capacity: 1024 },
  });
  bridge.setWind({ speed: 8.5, dirX: 0.8, dirZ: 0.6, gustStrength: 0.5 });
  assert.equal(bridge.setActorInteractor(0, { x: 4, z: -3, radius: 1.5 }), true);

  const impact = bridge.spawnImpactEffect({ x: 3, z: -2, burstCount: 64, kind: 2 });
  assert.ok(impact.decalHandle > 0, '地形命中点应生成 OBB 延迟贴花');
  assert.equal(impact.spawnedParticles, 64, '地形命中点应同步激发 FT-GPU-Particle 粒子爆发');
  assert.ok(Number.isFinite(impact.surfaceHeight));
  assert.equal(bridge.setRefractionPreset('ice'), 'ice');

  const snap = bridge.stepFrame({ dtSec: 1 / 60, frameMs: 12.5, cameraPos: [0, 8, 12] });
  assert.equal(snap.schema, FT_ENV_FX_BRIDGE_SCHEMA);
  assert.equal(snap.frameIndex, 1);
  assert.ok(snap.domains.terrain.patchCount > 0, '地形 CDLOD 区块应激活');
  assert.ok(snap.domains.foliage.visibleInstances > 0, '植被风场实例应通过距离/视锥剔除');
  assert.ok(snap.domains.vfx.aliveCount >= 64, 'FT-GPU-Particle 粒子池应保持存活粒子');
  assert.ok(snap.domains.decals.activeCount >= 1, 'OBB 延迟贴花应处于激活态');
  assert.ok(snap.domains.refraction.lastWboitWeight > 0, '折射 WBOIT 采样权重应 > 0');
  assert.equal(snap.domains.refraction.preset, 'ice');

  assert.doesNotThrow(() => bridge.applyOriginShift(-100, 5, 100));
  const afterShift = bridge.stepFrame({ dtSec: 1 / 60, frameMs: 12.5, cameraPos: [-100, 13, 112] });
  assert.ok(afterShift.domains.foliage.visibleInstances > 0, '百米原点漂移后植被应持续可见');
  bridge.dispose();
});

test('D181-02: WebGPU vs WebGL2 同场景双轨等价校验、同口径性能对比与 60Hz 热控降档联动', () => {
  const bridge = createFtEnvironmentAndFxRenderBridge({
    backend: 'webgpu', deviceTier: 'high', seed: 18102,
    foliageOptions: { initialCount: 4096 }, vfxOptions: { capacity: 512 },
    thermalOptions: { windowSize: 6, downshiftHoldFrames: 3, cooldownFramesAfterChange: 1 },
  });
  const eq = bridge.verifyDualBackendParityEquivalence();
  assert.equal(eq.equivalent, true, 'WebGPU 与 WebGL2 必须共享 100% 同一 FtDualBackendParityScene 蓝图');

  const gpuSnap = bridge.stepFrame({ dtSec: 1 / 60, frameMs: 10.2, estimatedGpuLoad: 0.45, cameraPos: [0, 6, 10] });
  const gpuMetrics = bridge.buildParityMetricsSample({ frameMs: 10.2, vramMb: 196 });
  assert.deepEqual(gpuSnap.renderStack.requiredTracks, ['FT-VM', 'FT-Instance', 'FT-SRPBatcher']);
  assert.equal(gpuSnap.thermal.policy.renderScale, 1.0);
  assert.equal(gpuSnap.thermal.policy.enableSkyLutDetail, true);

  assert.equal(bridge.switchBackend('webgl2'), 'webgl2');
  const glSnap = bridge.stepFrame({ dtSec: 1 / 60, frameMs: 16.4, estimatedGpuLoad: 0.72, cameraPos: [0, 6, 10] });
  const glMetrics = bridge.buildParityMetricsSample({ frameMs: 16.4, vramMb: 212 });
  assert.deepEqual(glSnap.renderStack.requiredTracks, ['FT-Instance', 'FT-SRPBatcher']);
  assert.equal(glSnap.sceneParityHash, gpuSnap.sceneParityHash, '切换后端 sceneParityHash 必须逐字相等');
  assert.ok(glMetrics.drawCalls > gpuMetrics.drawCalls, 'WebGPU FT-VM 合批 DrawCall 应低于 WebGL2');

  const report = bridge.computeParityReport(gpuMetrics, glMetrics, { pixelDiffPct: 2.5 });
  assert.equal(report.verdict, 'PASS');
  assert.ok(report.comparison.drawCallReductionPct > 0);

  // 模拟持续 60Hz 重载 + critical 热态，验证分辨率阶梯降档、半分辨后效、关 SkyLUT、阴影缩容与植被预算收敛
  let heavySnap = glSnap;
  for (let i = 0; i < 18; i += 1) {
    heavySnap = bridge.stepFrame({ dtSec: 1 / 60, frameMs: 23.5, estimatedGpuLoad: 0.96, cameraPos: [0, 6, 10] });
  }
  assert.ok(heavySnap.thermal.policy.renderScale < 1.0, '持续重载必须自动触发动态分辨率降档');
  assert.equal(heavySnap.thermal.policy.enableSkyLutDetail, false, '降档态必须自动关闭 SkyLUT 细节');

  bridge.setThermalState(FT_THERMAL_STATES.CRITICAL);
  const critSnap = bridge.stepFrame({ dtSec: 1 / 60, frameMs: 24.0, estimatedGpuLoad: 0.98, cameraPos: [0, 6, 10] });
  assert.equal(critSnap.thermal.policy.renderScale, 0.67);
  assert.equal(critSnap.thermal.policy.halfResPostProcess, true);
  assert.equal(critSnap.thermal.policy.shadowAtlasResolution, 2048);
  assert.equal(critSnap.thermal.policy.csmCascadeCount, 1);
  assert.ok(critSnap.domains.foliage.visibleInstances <= Math.round(4096 * 0.67), '热控降档应联动收敛植被可见预算');
  bridge.dispose();
});

test('D181-03: StorageBuffers <= 8、WebGPU 稳态 0 BindGroup/帧 与 4 轮创建销毁 +0/+0 无泄漏', () => {
  const gpu = createMockWebGpuDevice();
  const layout = { kind: 'foliage_bgl' };
  let lastSnap = null;

  for (let round = 0; round < 4; round += 1) {
    const bridge = createFtEnvironmentAndFxRenderBridge({
      backend: 'webgpu', deviceTier: 'high', seed: 18110 + round,
      gpuDevice: gpu.device, foliageOptions: { initialCount: 512 }, vfxOptions: { capacity: 256 },
    });
    bridge.spawnImpactEffect({ x: 1, z: 1, burstCount: 32 });
    let steadyFrameBgCreates = 0;
    for (let f = 0; f < 30; f += 1) {
      const snap = bridge.stepFrame({
        dtSec: 1 / 60, frameMs: 12, cameraPos: [0, 5, 8],
        foliageBindGroupLayout: layout, commandEncoder: gpu.commandEncoder,
      });
      if (f === 0) {
        assert.equal(snap.storageBuffers.total, 6);
        assert.ok(snap.storageBuffers.total <= FT_ENV_FX_MAX_STORAGE_BUFFERS);
        assert.equal(snap.storageBuffers.withinBudget, true);
      } else {
        steadyFrameBgCreates += snap.bindGroupCreatesThisFrame;
      }
    }
    assert.equal(steadyFrameBgCreates, 0, `第 ${round + 1} 轮稳态帧 2..30 必须严格 0 createBindGroup`);
    bridge.dispose();
    lastSnap = bridge.getBridgeSnapshot();
    assert.equal(lastSnap.disposed, true);
    assert.equal(lastSnap.domains.terrain.disposed, true);
    assert.equal(lastSnap.domains.terrain.vramBytes, 0);
    assert.equal(lastSnap.domains.foliage.disposed, true);
    assert.equal(lastSnap.domains.foliage.cpuBytes, 0);
    assert.equal(lastSnap.domains.vfx.disposed, true);
    assert.equal(lastSnap.thermal.disposed, true);
    assert.equal(gpu.getAliveBuffers(), 0, `第 ${round + 1} 轮 dispose() 后 GPU 缓冲必须严格归零 (+0/+0)`);
  }
});

test('D181-04: rendering/ 裸 THREE.* 持续清扫 (>=8 文件归零)、Mock 驱动冒烟与工程纪律红线全绿', () => {
  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true, `audit:three 必须 PASS: ${JSON.stringify(audit.regressions)}`);
  assert.ok(Object.keys(audit.scan.files).length <= 25, `锁低水位后裸 THREE 文件须 <=25，实得 ${Object.keys(audit.scan.files).length}`);

  const expectedCleared = [
    'rendering/water/FtWaterFlowMap.js', 'rendering/water/FtPowerTexturesLoader.js',
    'rendering/vfx/TrailPool.js', 'rendering/vfx/TrailRenderer.js',
    'rendering/box-render/ThreeBoxEffectMounters.js', 'rendering/sky/PmremReflectionProbeBaker.js',
    'rendering/reflections/ThreeSsprMounter.js', 'rendering/graphics/FtGraphicsResources.js',
  ];
  for (const rel of expectedCleared) {
    assert.equal(audit.scan.files[rel], undefined, `迁移文件 ${rel} 应达成 0 裸 THREE.*`);
  }

  // 验证 6 组迁移渲染模块在零 Three.js 的 FtMockWeb3dDriver 上直接构造与释放
  const driver = createFtMockWeb3dDriver();
  const scene = driver.createGroup('MockScene');
  const flowTex = createFtWaterFlowMapTexture(driver, { size: 16 });
  assert.ok(flowTex); flowTex.dispose?.();
  const powerPack = createProceduralPowerTexturePack({ backendAdapter: driver, size: 16 });
  assert.equal(powerPack.source, 'procedural_fallback'); powerPack.dispose();
  const pool = createTrailPool({ maxTrails: 2, maxPointsPerTrail: 8 });
  const trailMount = mountTrailPoolToThree({ backendAdapter: driver, scene, trailPool: pool });
  assert.ok(trailMount.mesh); trailMount.dispose();
  const cloudMount = mountBoxCloudShadowToThree({ backendAdapter: driver, scene });
  assert.ok(cloudMount.mesh); cloudMount.dispose();
  const ssprMount = mountSsprReflectionToThree({ backendAdapter: driver, scene });
  assert.ok(ssprMount.mesh); ssprMount.dispose();
  const gfx = createGraphicsResources({ backendAdapter: driver, renderBackend: 'webgl2' });
  const tex2d = gfx.createTexture2D({ id: 'probe', width: 4, height: 4 });
  assert.ok(tex2d.threeTexture); gfx.dispose();

  // 行数预算 + 零空 catch + 零盘符 + 零 innerHTML + 桥接文件零 DOM/Three
  const lineCaps = [
    ['rendering/parity/FtEnvironmentAndFxRenderBridge.js', 320],
    ['backend-adapter/three-driver/FtThreeGeometryAndProbeHelpers.js', 150],
    ['tests/Decision181RenderConvergenceAndParityBridge.test.mjs', 240],
  ];
  for (const [rel, cap] of lineCaps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 不得含空 catch`);
    assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} 不得含盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 不得含 .innerHTML`);
  }
  const bridgeSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering/parity/FtEnvironmentAndFxRenderBridge.js'), 'utf8');
  assert.equal(/\b(window|document|HTMLElement|THREE)\b/.test(bridgeSrc), false, '合流桥严禁耦合 DOM 或裸 THREE');
});
