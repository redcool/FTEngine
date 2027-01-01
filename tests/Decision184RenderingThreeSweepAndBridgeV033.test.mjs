// Decision184RenderingThreeSweepAndBridgeV033.test.mjs — 决策 #184 Wave 1B rendering/+foundation/ 裸 THREE 清零（<=15）+ FTWater 2.2 × 双端粒子物理合流桥验收（<=220L）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runThreeUsageAudit } from '../tools/audit-three-usage.mjs';
import { createFtMockWeb3dDriver } from '../backend-adapter/index.js';
import { createWorkerJobSystem } from '../core/WorkerJobSystem.js';
import { mountFoliageWindToThree } from '../rendering/foliage/ThreeFoliageWindMounter.js';
import { mountShellFurToThree } from '../rendering/foliage/ThreeShellFurMounter.js';
import { mountFtWater2ToThree } from '../rendering/water/FtWater2ThreeMounter.js';
import { mountOceanWaterToThree } from '../rendering/water/ThreeOceanWaterMounter.js';
import { createWebGl2CdlodTerrain, createWebGl2VdmNatureInstancer } from '../rendering/terrain/ThreeCdlodTerrainAndVdmRenderer.js';
import { createThreeTerrainAndWaterAdapter } from '../rendering/terrain/ThreeTerrainAndWaterAdapter.js';
import { createThreeSkyAndProbeAdapter } from '../rendering/sky/ThreeSkyAndProbeAdapter.js';
import { allocatePostProcessGpuResources, disposePostProcessGpuResources } from '../rendering/post-process/PostProcessShaderSources.js';
import { createFtSky1CloudDome } from '../foundation/atmosphere/FtSky1CloudDome.js';
import { createThreeFtInstanceRenderer } from '../foundation/ft-instance/ThreeFtInstanceAdapter.js';
import {
  FT_ENV_FX_MAX_STORAGE_BUFFERS, FT_PARTICLE_STEPPER_BACKENDS,
  FT_WATER_BODY_PRESETS, FT_WATER_FLOW_PRESETS,
  createFtEnvironmentAndFxRenderBridge,
} from '../rendering/parity/index.js';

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
  return { device, commandEncoder, getAliveBuffers: () => aliveBuffers, getTotalBindGroups: () => totalBindGroups };
}

test('D184-01: audit:three 压至 <=15 文件，且 rendering/ 与 foundation/ 100% 达成 0 裸 THREE.*', () => {
  const audit = runThreeUsageAudit({ rootDir: ENGINE_ROOT });
  assert.equal(audit.passed, true, `audit:three 必须 PASS: ${JSON.stringify(audit.regressions)}`);
  const remainingFiles = Object.keys(audit.scan.files);
  assert.ok(remainingFiles.length <= 15, `裸 THREE.* 文件须 <=15，实得 ${remainingFiles.length}`);
  assert.ok(audit.scan.totalGlobalRefs <= 394, `裸 THREE.* globalRefs 须锁定 <=394，实得 ${audit.scan.totalGlobalRefs}`);

  const clearedThisWave = [
    'rendering/foliage/ThreeFoliageWindMounter.js', 'rendering/foliage/ThreeShellFurMounter.js',
    'rendering/post-process/PostProcessShaderSources.js', 'rendering/sky/ThreeSkyAndProbeAdapter.js',
    'rendering/terrain/ThreeCdlodTerrainAndVdmRenderer.js', 'rendering/terrain/ThreeTerrainAndWaterAdapter.js',
    'rendering/water/FtWater2ThreeMounter.js', 'rendering/water/ThreeOceanWaterMounter.js',
    'foundation/atmosphere/FtSky1CloudDome.js', 'foundation/ft-instance/ThreeFtInstanceAdapter.js',
    'foundation/virtual-mesh/ThreeVirtualMeshAdapter.js',
  ];
  for (const rel of clearedThisWave) {
    assert.equal(audit.scan.files[rel], undefined, `${rel} 必须达成 0 裸 THREE.*`);
  }
  assert.equal(remainingFiles.some((f) => f.startsWith('rendering/') || f.startsWith('foundation/')), false, 'rendering/ 与 foundation/ 必须全军清零裸 THREE.*');
});

test('D184-02: 迁移模块在零 Three.js 的 FtMockWeb3dDriver 下全链路构造、更新与 4 轮 dispose (+0/+0)', () => {
  const driver = createFtMockWeb3dDriver();
  for (let round = 0; round < 4; round += 1) {
    const beforeActive = driver.getResourceLedger().active;
    const scene = driver.createGroup('MockScene');
    const grass = mountFoliageWindToThree({ backendAdapter: driver, scene, instanceCount: 32 });
    assert.ok(grass.mesh && grass.getDiagnostics().usesInstancedMesh);
    grass.update(1 / 60); grass.dispose();

    const fur = mountShellFurToThree({ backendAdapter: driver, scene, shellLayers: 4 });
    assert.ok(fur.group && fur.shellInstancedMesh);
    fur.update(1 / 60); fur.dispose();

    const water2 = mountFtWater2ToThree({ backendAdapter: driver, scene });
    assert.ok(water2.mesh && water2.getDiagnostics().drawCalls === 1);
    water2.update(1 / 60); water2.dispose();

    const ocean = mountOceanWaterToThree({ backendAdapter: driver, scene, resolution: 16, layerCount: 8 });
    assert.ok(ocean.mesh && ocean.getDiagnostics().usesDataArrayTexture);
    ocean.update(1 / 60); ocean.dispose();

    const cdlod = createWebGl2CdlodTerrain({ backendAdapter: driver, heightSize: 64, patchGridN: 4 });
    const vdm = createWebGl2VdmNatureInstancer({ backendAdapter: driver, maxInstances: 32 });
    assert.ok(cdlod.mesh && vdm.mesh);
    cdlod.dispose(); vdm.dispose();

    const tw = createThreeTerrainAndWaterAdapter({ backendAdapter: driver, scene, terrainRecipe: { gridResolution: 9 } });
    assert.ok(tw.terrainMesh && tw.waterMesh);
    tw.update(1 / 60, { isWading: true, playerSpeedMetersPerSec: 2.0 }); tw.dispose();

    const skyProbe = createThreeSkyAndProbeAdapter({ backendAdapter: driver, scene, cloudResolution: 32 });
    assert.ok(skyProbe.skyMesh);
    skyProbe.update(1 / 60); skyProbe.dispose();

    const postGpu = allocatePostProcessGpuResources({
      backendAdapter: driver, renderer: { capabilities: { isWebGL2: true, maxSamples: 4 } },
      allocMaxW: 64, allocMaxH: 64, blendDecision: { blending: 0 }, interiorBlend: 0, interiorPreviewRect: false, lutIntensity: 0.8,
    });
    assert.ok(postGpu.sceneRt && postGpu.finalCompositeMat);
    disposePostProcessGpuResources(postGpu);

    const sky1 = createFtSky1CloudDome({ backendAdapter: driver, scene });
    assert.ok(sky1.mesh); sky1.update(1 / 60); sky1.dispose();

    const instGeo = driver.createBufferGeometry();
    const instMat = driver.createShaderMaterial();
    const inst = createThreeFtInstanceRenderer({ backendAdapter: driver, scene, geometries: [instGeo], materials: [instMat], maxInstances: 16 });
    assert.equal(inst.meshes.length, 1);
    inst.dispose({ disposeGeometries: true, disposeMaterials: true });

    assert.equal(driver.getResourceLedger().active, beforeActive, `第 ${round + 1} 轮 MockDriver 资源台账必须严格 +0/+0`);
  }
});

test('D184-03: FtEnvironmentAndFxRenderBridge 纳管 FTWater 2.2 双开关与双端粒子物理步进器（<=8 SB / 0 BG / 4 轮 +0/+0）', async () => {
  const gpu = createMockWebGpuDevice();
  const jobSys = createWorkerJobSystem({ workerCount: 0 });
  const layout = { kind: 'foliage_bgl' };

  for (let round = 0; round < 4; round += 1) {
    const bridge = createFtEnvironmentAndFxRenderBridge({
      backend: 'webgpu', deviceTier: 'high', seed: 18400 + round,
      gpuDevice: gpu.device, workerJobSystem: jobSys,
      foliageOptions: { initialCount: 256 }, vfxOptions: { capacity: 128 },
      waterOptions: { flowPreset: FT_WATER_FLOW_PRESETS.RIVER_CURRENT, flowStrength: 0.85, flowSpeedMps: 3.5, waterLevelY: 0 },
      particlePhysicsOptions: { capacity: 128, maxConstraints: 256, chunkSize: 16 },
    });

    const { water22, particlePhysics } = bridge.getSubsystems();
    const body = bridge.registerFloatingBody({ id: 'crate_1', kind: FT_WATER_BODY_PRESETS.CRATE, position: [0, -0.35, 0] });
    assert.ok(body);
    const imp = bridge.injectWaterImpulse(0.5, -0.5, 0.9, 1.5);
    assert.equal(imp.injected, true);

    const rigid = particlePhysics.addRigidBoxCluster({ center: [0, -0.25, 0], halfExtents: [0.3, 0.3, 0.3], buoyant: true });
    assert.ok(rigid.bodyId >= 0);

    // 稳态 WebGPU Compute 模式步进，验证 0 BindGroup/帧 与 <=8 StorageBuffers
    let steadyBg = 0;
    for (let f = 0; f < 20; f += 1) {
      const snap = bridge.stepFrame({ dtSec: 1 / 60, frameMs: 12, cameraPos: [0, 5, 8], foliageBindGroupLayout: layout, commandEncoder: gpu.commandEncoder });
      assert.ok(snap.storageBuffers.maxPassTotal <= FT_ENV_FX_MAX_STORAGE_BUFFERS);
      assert.equal(snap.storageBuffers.withinBudget, true);
      assert.equal(snap.domains.particlePhysics.activeBackend, FT_PARTICLE_STEPPER_BACKENDS.WEBGPU_COMPUTE);
      if (f >= 1) steadyBg += snap.bindGroupCreatesThisFrame;
    }
    assert.equal(steadyBg, 0, `第 ${round + 1} 轮 WebGPU 稳态帧必须严格 0 createBindGroup`);
    assert.ok(water22.getFloatingBody('crate_1').position[1] > -0.35, 'FTWater 2.2 浮力应抬升水下木箱');

    // 热切 cpu_worker_job + stepFrameAsync 验证 WorkerJobSystem 分块派发
    assert.equal(bridge.setParticlePhysicsBackend(FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB), FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB);
    const asyncSnap = await bridge.stepFrameAsync({ dtSec: 1 / 60, frameMs: 12, cameraPos: [0, 5, 8], foliageBindGroupLayout: layout });
    assert.equal(asyncSnap.domains.particlePhysics.activeBackend, FT_PARTICLE_STEPPER_BACKENDS.CPU_WORKER_JOB);
    assert.ok(asyncSnap.domains.particlePhysics.workerChunkDispatches > 0, 'stepFrameAsync 应触发 WorkerJobSystem 分块派发');

    // 验证双开关全关严格 0 开销并联动关闭粒子水体耦合
    const swOff = bridge.setWaterSwitches({ enableInteraction: false, enableWaterPhysics: false });
    assert.deepEqual(swOff, { enableInteraction: false, enableWaterPhysics: false });
    const offSnap = bridge.stepFrame({ dtSec: 1 / 60, frameMs: 12, cameraPos: [0, 5, 8], foliageBindGroupLayout: layout });
    assert.equal(offSnap.domains.water22.interactionStepMs, 0);
    assert.equal(offSnap.domains.water22.physicsStepMs, 0);
    assert.equal(offSnap.domains.particlePhysics.waterCouplingEnabled, false);

    bridge.applyOriginShift(-100, 10, 100);
    assert.equal(bridge.getBridgeSnapshot().domains.water22.waterLevelY, 10);

    bridge.dispose();
    const dead = bridge.getBridgeSnapshot();
    assert.equal(dead.domains.water22.disposed, true);
    assert.equal(dead.domains.particlePhysics.disposed, true);
    assert.equal(gpu.getAliveBuffers(), 0, `第 ${round + 1} 轮 dispose() 后 GPU 缓冲必须严格归零 (+0/+0)`);
  }
  jobSys.dispose();
});

test('D184-04: 行数预算、L0 纯净度与工程纪律护栏（0 空 catch / 0 盘符 / 0 innerHTML）', () => {
  const caps = [
    ['backend-adapter/three-driver/FtThreeSceneAndRtHelpers.js', 160],
    ['rendering/parity/FtWaterAndParticleBridgeExt.js', 180],
    ['rendering/parity/FtEnvironmentAndFxRenderBridge.js', 320],
    ['rendering/water/FtWater2ThreeMounter.js', 400],
    ['rendering/terrain/ThreeTerrainAndWaterAdapter.js', 660],
    ['foundation/atmosphere/FtSky1CloudDome.js', 320],
    ['foundation/ft-instance/ThreeFtInstanceAdapter.js', 290],
    ['foundation/virtual-mesh/ThreeVirtualMeshAdapter.js', 320],
    ['tests/Decision184RenderingThreeSweepAndBridgeV033.test.mjs', 220],
  ];
  for (const [rel, cap] of caps) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出上限 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 不得含空 catch`);
    assert.equal(/[A-Za-z]:\\/.test(src), false, `${rel} 不得含盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${rel} 不得含 .innerHTML`);
  }
  for (const rel of ['foundation/atmosphere/FtSky1CloudDome.js', 'foundation/ft-instance/ThreeFtInstanceAdapter.js', 'foundation/virtual-mesh/ThreeVirtualMeshAdapter.js']) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    assert.equal(/from\s+['"]\.\.\//.test(src), false, `L0 ${rel} 严禁跨模块 ../ import`);
  }
  const extSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'rendering/parity/FtWaterAndParticleBridgeExt.js'), 'utf8');
  assert.equal(/\b(window|document|HTMLElement|THREE)\b/.test(extSrc), false, '合流扩展桥严禁耦合 DOM 或裸 THREE');
});
