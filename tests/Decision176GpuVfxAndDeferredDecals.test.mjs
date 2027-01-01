// Decision176GpuVfxAndDeferredDecals.test.mjs — 决策 #176 Wave 1A FT-GPU-Particle 16K GPU 粒子 + 256 OBB 延迟贴花单测（<=240L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_VFX_DEFAULT_CAPACITY, FT_VFX_MODULE_TYPES, FT_VFX_PRESET_GRAPHS, FT_VFX_STORAGE_BUFFER_COUNT,
  WGSL_FT_GPU_VFX_SIM_COMPUTE, WGSL_FT_GPU_VFX_BILLBOARD_RENDER,
  compileVfxGraphSpec, createFtGpuVfxGraph, sampleCurlNoise3DCpu,
  FT_DECAL_DEFAULT_CAPACITY, FT_DECAL_GPU_STRIDE_F32, FT_DECAL_KINDS, FT_DECAL_STORAGE_BUFFER_COUNT,
  WGSL_FT_DEFERRED_DECAL_OBB_EVAL, GLSL_FT_DEFERRED_DECAL_OBB_EVAL,
  createFtDeferredDecalSystem,
} from '../foundation/vfx/index.js';
import * as renderingVfx from '../rendering/vfx/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_ROOT = path.resolve(__dirname, '..');

function createMockGpuDeviceTracker() {
  let buffersCreated = 0, buffersDestroyed = 0, bindGroupsCreated = 0, dispatches = 0;
  const device = {
    createBuffer(desc) {
      buffersCreated += 1;
      let destroyed = false;
      return {
        label: desc.label, size: desc.size,
        destroy() { if (!destroyed) { destroyed = true; buffersDestroyed += 1; } },
      };
    },
    createShaderModule: (desc) => ({ label: desc.label }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => { bindGroupsCreated += 1; return { id: bindGroupsCreated }; },
    queue: { writeBuffer() {} },
  };
  const makeEncoder = () => ({
    beginComputePass: () => ({
      setPipeline() {}, setBindGroup() {},
      dispatchWorkgroups(x) { dispatches += x; },
      end() {},
    }),
  });
  return {
    device, makeEncoder,
    getMetrics: () => ({ buffersCreated, buffersDestroyed, liveBuffers: buffersCreated - buffersDestroyed, bindGroupsCreated, dispatches }),
  };
}

test('D176-01: 16K FT-GPU-Particle 粒子 60 帧步进 0 NaN、发射消亡回收、稳态 0-BindGroup 与 4 轮 +0/+0', () => {
  assert.equal(FT_VFX_DEFAULT_CAPACITY, 16384);
  assert.ok(FT_VFX_STORAGE_BUFFER_COUNT <= 8, 'VFX StorageBuffer 必须 <= 8');

  const tracker = createMockGpuDeviceTracker();
  const customSpec = {
    name: 'Test_16K_FtGpuParticle',
    lifetimeMin: 0.25, lifetimeMax: 0.65, baseSizeMin: 0.2, baseSizeMax: 0.5,
    floorEnabled: true, floorY: 0, bounceRestitution: 0.4,
    modules: [
      { type: FT_VFX_MODULE_TYPES.SPAWN_RATE, rate: 8000 },
      { type: FT_VFX_MODULE_TYPES.SPAWN_BURST, count: 4000, time: 0 },
      { type: FT_VFX_MODULE_TYPES.INIT_SPHERE, radius: 1.5 },
      { type: FT_VFX_MODULE_TYPES.INIT_CONE_VELOCITY, direction: [0, 1, 0], halfAngleDeg: 35, speedMin: 2, speedMax: 6 },
      { type: FT_VFX_MODULE_TYPES.GRAVITY, vector: [0, -9.8, 0] },
      { type: FT_VFX_MODULE_TYPES.CURL_NOISE_WIND, wind: [1.2, 0, -0.5], strength: 2.0, frequency: 0.8 },
      { type: FT_VFX_MODULE_TYPES.DRAG, coefficient: 0.3 },
      { type: FT_VFX_MODULE_TYPES.SIZE_OVER_LIFE, stops: [0.3, 1.0, 0.7, 0.05] },
      { type: FT_VFX_MODULE_TYPES.COLOR_OVER_LIFE, stops: [[1, 0.8, 0.2, 1], [0.2, 0.2, 0.2, 0]] },
    ],
  };

  const vfx = createFtGpuVfxGraph({ capacity: 16384, graphSpec: customSpec, seed: 42, gpuDevice: tracker.device });
  vfx.emitBurst(12384, [0, 1, 0]);
  for (let frame = 0; frame < 60; frame += 1) {
    vfx.step(1 / 60, { origin: [0, 1, 0], commandEncoder: tracker.makeEncoder() });
  }
  const stats = vfx.getStats();
  assert.ok(stats.aliveCount > 0 && stats.aliveCount <= 16384, `活跃粒子应在 (0, 16384]，实得 ${stats.aliveCount}`);
  assert.ok(stats.totalExpired > 1000, `60 帧后应有粒子到期回收，实得 totalExpired=${stats.totalExpired}`);
  assert.equal(stats.bindGroupCreatesThisFrame, 0, '稳态每帧新建 BindGroup 必须为 0');
  assert.equal(tracker.getMetrics().bindGroupsCreated, 1, '60 帧全周期仅允许初始化创建 1 个缓存 BindGroup');
  assert.ok(tracker.getMetrics().dispatches >= 60 * 256);

  // 全量 16K 粒子 0 NaN / 0 Infinity 校验
  const { posSize, velScale, lifeState, colorRgba } = vfx.getSoaBuffers();
  for (const arr of [posSize, velScale, lifeState, colorRgba]) {
    for (let i = 0; i < arr.length; i += 1) {
      assert.equal(Number.isFinite(arr[i]), true, `检测到非有限数值 NaN/Inf at index ${i}`);
    }
  }
  vfx.dispose();

  // 解析 CurlNoise 有界确定性校验 + 4 轮创建/销毁严格 +0/+0
  const curlA = new Float32Array(3), curlB = new Float32Array(3);
  sampleCurlNoise3DCpu(1.2, 2.3, -0.7, 0.75, 1.5, curlA);
  sampleCurlNoise3DCpu(1.2, 2.3, -0.7, 0.75, 1.5, curlB);
  assert.deepEqual(Array.from(curlA), Array.from(curlB));
  assert.ok(Math.hypot(curlA[0], curlA[1], curlA[2]) <= 3.0);

  const leakTracker = createMockGpuDeviceTracker();
  for (let round = 0; round < 4; round += 1) {
    const inst = createFtGpuVfxGraph({ capacity: 1024, graphSpec: FT_VFX_PRESET_GRAPHS.smoke, gpuDevice: leakTracker.device });
    inst.emitBurst(256);
    inst.step(1 / 60, { commandEncoder: leakTracker.makeEncoder() });
    inst.dispose();
  }
  assert.equal(leakTracker.getMetrics().liveBuffers, 0, '4 轮创建/销毁后 GPU 缓冲净残留必须为 +0/+0');
});

test('D176-02: 256 OBB 延迟贴花任意朝向投影、法线防侧面拉丝、LRU 淘汰与平滑淡出回收', () => {
  assert.equal(FT_DECAL_DEFAULT_CAPACITY, 256);
  assert.equal(FT_DECAL_STORAGE_BUFFER_COUNT, 1);

  const decals = createFtDeferredDecalSystem({ capacity: 256, lruFadeDurationSec: 1.0, defaultNormalFadeCos: 0.45 });
  // 1) 地面弹孔 + 垂直墙面焦痕 + 45° 斜坡油渍三向投影校验
  const floorId = decals.spawnDecal({ kind: FT_DECAL_KINDS.BULLET_HOLE, position: [0, 0, 0], normal: [0, 1, 0], size: [1, 0.5, 1], opacity: 0.9, lifetimeSec: 10 });
  const wallId = decals.spawnDecal({ kind: FT_DECAL_KINDS.SCORCH, position: [5, 2, 0], normal: [1, 0, 0], size: [1.2, 0.6, 1.2], opacity: 0.85, lifetimeSec: 10 });
  const slopeId = decals.spawnDecal({ kind: FT_DECAL_KINDS.OIL_STAIN, position: [-4, 1, 0], normal: [0, 0.7071, 0.7071], size: [1.5, 0.6, 1.5], opacity: 0.8, lifetimeSec: 10 });

  const hitFloor = decals.evaluateAtPoint([0, 0, 0], [0, 1, 0]);
  assert.equal(hitFloor.handleId, floorId);
  assert.ok(Math.abs(hitFloor.u - 0.5) < 1e-3 && Math.abs(hitFloor.v - 0.5) < 1e-3 && hitFloor.alpha > 0.8);

  // 垂直 90° 墙面采样地面贴花必须被 normalFadeCos 彻底裁剪防拉丝
  const stretchedSide = decals.evaluateAtPoint([0, 0, 0], [1, 0, 0]);
  assert.equal(stretchedSide.alpha, 0, '90° 侧面法线采样必须被 normalFadeCos 裁剪为 0');

  const hitWall = decals.evaluateAtPoint([5, 2, 0], [1, 0, 0]);
  assert.equal(hitWall.handleId, wallId);
  assert.ok(hitWall.alpha > 0.75, '垂直墙面朝向贴花中心应清晰可见');

  const hitSlope = decals.evaluateAtPoint([-4, 1, 0], [0, 0.7071, 0.7071]);
  assert.equal(hitSlope.handleId, slopeId);
  assert.ok(hitSlope.alpha > 0.7, '45° 斜坡朝向贴花中心应清晰可见');

  // 2) GPU 打包矩阵逆变换与 CPU 投影精确一致
  const gpuPack = decals.getGpuPack();
  assert.equal(gpuPack.strideFloats, FT_DECAL_GPU_STRIDE_F32);
  assert.equal(gpuPack.activeCount, 3);
  const lx = gpuPack.data[0] * 0 + gpuPack.data[1] * 0 + gpuPack.data[2] * 0 + gpuPack.data[3];
  assert.ok(Math.abs(lx) < 1e-5, '中心点 GPU 逆变换局部 X 应为 0');

  // 3) 刷新 floorId LRU 并压入 320 枚贴花（>256 上限），验证精确淘汰 67 枚且 floorId 留存
  assert.equal(decals.touchDecal(floorId), true);
  for (let i = 0; i < 320; i += 1) {
    decals.spawnDecal({ kind: FT_DECAL_KINDS.BLOOD, position: [100 + i * 2, 0, 0], normal: [0, 1, 0], lifetimeSec: 2.0 });
  }
  const afterFlood = decals.getStats();
  assert.equal(afterFlood.activeCount, 256, '池容量硬上限必须锁死在 256');
  assert.equal(afterFlood.lruEvictedCount, 67, '3 + 320 - 256 应精确触发 67 次 LRU 淘汰');

  // 4) 生命周期末尾平滑淡出与到期回收
  decals.update(1.5); // 剩余 0.5s < 1.0s fadeWindow
  const midFadeHit = decals.evaluateAtPoint([100 + 319 * 2, 0, 0], [0, 1, 0]);
  assert.ok(midFadeHit.lruFade > 0.4 && midFadeHit.lruFade < 0.6, `淡出期 lruFade 应平滑衰减，实得 ${midFadeHit.lruFade}`);
  decals.update(1.0); // 全部超时回收
  assert.equal(decals.getStats().activeCount, 0);
  assert.ok(decals.getStats().expiredCount >= 256);
  decals.dispose();
});

test('D176-03: WGSL/GLSL 1:1 着色器契约完备、StorageBuffer <=8 与 L2 rendering/vfx 统一导出', () => {
  assert.equal(WGSL_FT_GPU_VFX_SIM_COMPUTE.includes('@compute @workgroup_size(64, 1, 1)'), true);
  assert.equal(WGSL_FT_GPU_VFX_SIM_COMPUTE.includes('ftSampleCurlNoise3D'), true);
  assert.equal(WGSL_FT_GPU_VFX_BILLBOARD_RENDER.includes('@vertex') && WGSL_FT_GPU_VFX_BILLBOARD_RENDER.includes('@fragment'), true);
  assert.equal(WGSL_FT_DEFERRED_DECAL_OBB_EVAL.includes('ftEvaluateDeferredDecalObb'), true);
  assert.equal(GLSL_FT_DEFERRED_DECAL_OBB_EVAL.includes('ftEvaluateDeferredDecalObb'), true);
  assert.equal(compileVfxGraphSpec(FT_VFX_PRESET_GRAPHS.fire).spawnRate, 1800);
  assert.strictEqual(renderingVfx.createFtGpuVfxGraph, createFtGpuVfxGraph);
  assert.strictEqual(renderingVfx.createFtDeferredDecalSystem, createFtDeferredDecalSystem);
});

test('D176-04: 行预算、L0 零 DOM/Three、0 空 catch、0 盘符与 0 动态 HTML 卫生门禁', () => {
  const budgets = [
    ['foundation/vfx/FtVfxGraphSchema.js', 140],
    ['foundation/vfx/FtGpuVfxWgsl.js', 240],
    ['foundation/vfx/FtGpuVfxGraph.js', 300],
    ['foundation/vfx/FtDeferredDecalSystem.js', 260],
    ['tests/Decision176GpuVfxAndDeferredDecals.test.mjs', 240],
  ];
  for (const [relPath, maxLines] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, relPath), 'utf8');
    const lines = src.trimEnd().split(/\r?\n/).length;
    assert.ok(lines <= maxLines, `${relPath} 行数 ${lines} 超出预算 ${maxLines}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${relPath} 禁止空 catch`);
    assert.equal(/(?:[A-Z]:\\Users\\|[A-Z]:\\Works\\|H:\\aiworks)/i.test(src), false, `${relPath} 禁止硬编码盘符`);
    assert.equal(/\.innerHTML\s*=/.test(src), false, `${relPath} 禁止动态 .innerHTML`);
    if (relPath.startsWith('foundation/vfx/')) {
      assert.equal(/\b(?:document|window)\./.test(src), false, `${relPath} L0 禁止 DOM 依赖`);
      assert.equal(/\bfrom\s+['"]three|\bTHREE\./.test(src), false, `${relPath} L0 禁止 Three.js 依赖`);
    }
  }
});
