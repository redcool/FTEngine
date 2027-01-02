// Decision189PhysicalLensAndVmDragFix.test.mjs — 决策 #189 P0 动态实例拖轴修复 + FTPhysicalLensCamera + 双端物理透镜后效专项验证（<=240L）。
// 覆盖：动态实例 position/rotation 更新防旧字段覆写与立即刷 GPU、6 套透镜预设/Panini 抗拉伸/16 帧光圈抖动焦平面零偏移、0 StorageBuffer/稳态 0 BindGroup 与 4 轮 +0/+0。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { createVirtualMeshDynamicInstancePool } from '../foundation/virtual-mesh/VirtualMeshDynamicInstancePool.js';
import { VM_INSTANCE_STRIDE_BYTES, VM_INSTANCE_STRIDE_F32 } from '../foundation/virtual-mesh/VmWgslCommon.js';
import {
  FT_LENS_PROJECTION_MODELS,
  FT_PHYSICAL_LENS_PRESETS,
  FT_PHYSICAL_LENS_SCHEMA,
  FTPhysicalLensCamera,
  computePhysicalFovDegrees,
  computeThinLensCoCDiameter,
  createFtCameraStack,
  createFtPhysicalLensCamera,
  projectPointWithLensModel,
} from '../foundation/render-pipeline/index.js';
import {
  GLSL300_PHYSICAL_LENS_FRAG,
  GLSL300_PHYSICAL_LENS_VERT,
  PHYSICAL_LENS_STORAGE_BUFFER_COUNT,
  WGSL_PHYSICAL_LENS_OPTICAL_COMPUTE,
  createWebGpuPhysicalLensPass,
  evaluatePhysicalLensPixelCpu,
} from '../rendering/post-process/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('D189-01 [P0]: 动态实例 spawn({x,y,z}) 后拖轴 updateAnyInstanceTransform({position,rotation}) 100% 生效并立即刷 GPU', () => {
  const instData = new ArrayBuffer(10 * VM_INSTANCE_STRIDE_BYTES);
  const f32 = new Float32Array(instData);
  const pool = createVirtualMeshDynamicInstancePool({ instData, baseSlot: 2, capacity: 8, meshCount: 4 });
  const writes = [];
  const mockDev = { queue: { writeBuffer: (_buf, off, data) => writes.push({ off, len: data.byteLength }) } };
  const mockGpu = { label: 'instanceGpu' };

  const slot = pool.spawnInstance({ x: 1, y: 2, z: 3, quaternion: [0, 0, 0, 1], scale: 1, assetIndex: 1 });
  assert.equal(slot, 2);
  pool.flushToGpu(mockDev, mockGpu);
  writes.length = 0;

  // 模拟 Gizmo 拖轴传入 position + rotation，旧 prev.x/y/z 与 quaternion 绝不能覆盖新值，且立即 flushToGpu
  const ok = pool.updateAnyInstanceTransform(mockDev, mockGpu, slot, {
    position: [7.5, 4.25, -2.5],
    rotation: [0, Math.PI * 0.5, 0],
    scale: [2, 3, 4],
  });
  assert.equal(ok, true);
  assert.equal(writes.length, 1, '动态实例 updateAnyInstanceTransform 必须立即写回 GPU 零延迟跟手');
  assert.equal(pool.getStats().hasPendingDirty, false);
  const base = slot * VM_INSTANCE_STRIDE_F32;
  assert.deepEqual([f32[base], f32[base + 1], f32[base + 2]], [7.5, 4.25, -2.5]);
  assert.ok(Math.abs(f32[base + 5] - Math.SQRT1_2) < 1e-4 && Math.abs(f32[base + 7] - Math.SQRT1_2) < 1e-4);
  assert.deepEqual([f32[base + 8], f32[base + 9], f32[base + 10]], [2, 3, 4]);

  // 反向：传 x/y/z + quaternion 时同样清空旧 rotation 并同步 position
  assert.equal(pool.updateAnyInstanceTransform(mockDev, mockGpu, slot, { x: -3, y: 5, z: 9, quaternion: [0, 0, 0, 1] }), true);
  const readBack = pool.getAnyInstanceTransform(slot);
  assert.deepEqual(readBack.position, [-3, 5, 9]);
  assert.ok(Math.abs(readBack.quat[3] - 1) < 1e-5);
});

test('D189-02: 保留原小孔 FTCamera 不动 + FTPhysicalLensCamera 6 预设 / Panini 抗边缘拉伸 / 16 帧光圈抖动焦平面零偏移', () => {
  const pinholeStack = createFtCameraStack();
  pinholeStack.registerCamera({ id: 'main_pinhole', role: 'game' });
  assert.equal(pinholeStack.listCameras().length, 1);

  const presetIds = Object.keys(FT_PHYSICAL_LENS_PRESETS);
  assert.deepEqual(presetIds, [
    '24mm_wide_panini', '50mm_anamorphic_cinema', '85mm_portrait_bokeh',
    '14mm_fisheye_dome', 'sniper_scope_lens', 'convex_rear_mirror',
  ]);

  const cam = new FTPhysicalLensCamera({ preset: '24mm_wide_panini' });
  for (const pid of presetIds) {
    const snap = cam.setPreset(pid);
    assert.equal(snap.schema, FT_PHYSICAL_LENS_SCHEMA);
    assert.equal(snap.presetId, pid);
    assert.ok(snap.optics.vFovDeg > 5 && snap.optics.hFovDeg > 5);
  }

  // 高斯薄透镜 CoC 校验：焦平面 CoC 严格为 0，前景为负，f/1.4 比 f/16 弥散圆大 >8 倍
  const atFocus = computeThinLensCoCDiameter({ depthMeters: 3.2, focusDistanceMeters: 3.2, focalLengthMm: 85, apertureFStop: 1.4 });
  const nearFg = computeThinLensCoCDiameter({ depthMeters: 1.6, focusDistanceMeters: 3.2, focalLengthMm: 85, apertureFStop: 1.4 });
  const wideOpen = computeThinLensCoCDiameter({ depthMeters: 10, focusDistanceMeters: 3.2, focalLengthMm: 85, apertureFStop: 1.4 });
  const stoppedDown = computeThinLensCoCDiameter({ depthMeters: 10, focusDistanceMeters: 3.2, focalLengthMm: 85, apertureFStop: 16.0 });
  assert.equal(atFocus.cocMm, 0);
  assert.equal(nearFg.isForeground, true);
  assert.ok(wideOpen.cocMm > stoppedDown.cocMm * 8);

  // 超广角 130° Panini 投影：垂直柱体 X 保持严格笔直且边缘拉伸率远低于小孔投影
  const commonWide = { hFovDeg: 130, vFovDeg: 85, aspect: 16 / 9, paniniCompression: 0.85 };
  const pPin = projectPointWithLensModel([12, 2, -7], { ...commonWide, projectionModel: FT_LENS_PROJECTION_MODELS.PINHOLE });
  const pPanBot = projectPointWithLensModel([12, -3, -7], { ...commonWide, projectionModel: FT_LENS_PROJECTION_MODELS.PANINI });
  const pPanTop = projectPointWithLensModel([12, 4, -7], { ...commonWide, projectionModel: FT_LENS_PROJECTION_MODELS.PANINI });
  assert.ok(Math.abs(pPanBot.ndcX - pPanTop.ndcX) < 1e-6, 'Panini 必须严格保持垂直直线笔直');
  assert.ok(pPanTop.stretchFactor < pPin.stretchFactor * 0.55, 'Panini 必须大幅抑制超广角边缘水平拉伸');
  assert.ok(Number.isFinite(projectPointWithLensModel([5, 2, -5], { ...commonWide, projectionModel: FT_LENS_PROJECTION_MODELS.FISHEYE }).ndcX));
  assert.ok(Number.isFinite(projectPointWithLensModel([5, 2, -5], { ...commonWide, projectionModel: FT_LENS_PROJECTION_MODELS.CYLINDRICAL }).ndcX));

  // 16 帧 Halton 光圈圆盘抖动：焦平面任意点投影绝对零位移，前景点随帧偏移实现零光追穿透景深
  cam.setPreset('85mm_portrait_bokeh');
  cam.setPose({ position: [0, 0, 0], forward: [0, 0, -1], up: [0, 1, 0], aspect: 16 / 9 });
  const focusD = cam.getSnapshot().optics.focusDistanceMeters;
  const fov = computePhysicalFovDegrees({ focalLengthMm: 85, sensorFormat: 'full_frame', aspect: 16 / 9 });
  const tanH = Math.tan((fov.hFovDeg * Math.PI) / 360);
  const fgSamples = new Set();
  const focusWorld = [0.6, 0.25, -focusD];
  const fgWorld = [0.1, 0.05, -1.2];
  for (let f = 0; f < 16; f += 1) {
    const jp = cam.computeFrameJitterPose(f);
    assert.ok(jp.apertureRadiusMeters > 0.01);
    const dxFocus = focusWorld[0] - jp.position[0];
    const dzFocus = -(focusWorld[2] - jp.position[2]);
    const projFocusX = (dxFocus / dzFocus + jp.frustumShear[0]) / tanH;
    const baseFocusX = (focusWorld[0] / focusD) / tanH;
    assert.ok(Math.abs(projFocusX - baseFocusX) < 1e-6, `第 ${f} 帧焦平面发生漂移: ${projFocusX} vs ${baseFocusX}`);
    const fgX = ((fgWorld[0] - jp.position[0]) / (-(fgWorld[2] - jp.position[2])) + jp.frustumShear[0]) / tanH;
    fgSamples.add(fgX.toFixed(5));
  }
  assert.ok(fgSamples.size >= 12, '16 帧光圈抖动应对前景物体产生丰富多视点偏移');
  cam.dispose();

  for (let r = 0; r < 4; r += 1) {
    const c = createFtPhysicalLensCamera({ preset: '50mm_anamorphic_cinema' });
    const unsub = c.onChange(() => {});
    c.updateParams({ focalLengthMm: 40 + r * 5 });
    unsub();
    c.dispose();
    assert.equal(c.getSnapshot().disposed, true);
  }
});

test('D189-03: WebGpuPhysicalLensPass 0 StorageBuffer / 稳态 0 BindGroup / 双端着色器与 Eyebox 视差 / 4 轮 +0/+0', () => {
  assert.equal(PHYSICAL_LENS_STORAGE_BUFFER_COUNT, 0);
  assert.match(WGSL_PHYSICAL_LENS_OPTICAL_COMPUTE, /fn csPhysicalLensPost/);
  assert.match(GLSL300_PHYSICAL_LENS_VERT, /#version 300 es/);
  assert.match(GLSL300_PHYSICAL_LENS_FRAG, /ftLensApertureMask/);

  let liveGpuBuffers = 0;
  let totalBindGroups = 0;
  let totalDispatches = 0;
  const mockDevice = {
    queue: { writeBuffer() {} },
    createBuffer: () => { liveGpuBuffers += 1; return { destroy() { liveGpuBuffers -= 1; } }; },
    createSampler: () => ({ label: 'linSamp' }),
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => { totalBindGroups += 1; return { id: totalBindGroups }; },
  };
  const mockEncoder = {
    beginComputePass: () => ({
      setPipeline() {}, setBindGroup() {},
      dispatchWorkgroups() { totalDispatches += 1; }, end() {},
    }),
  };

  for (let round = 0; round < 4; round += 1) {
    const bgBefore = totalBindGroups;
    const pass = createWebGpuPhysicalLensPass({ backend: 'webgpu', gpuDevice: mockDevice, preset: '50mm_anamorphic_cinema' });
    const srcView = { tag: 'src' }, depthView = { tag: 'depth' }, outView = { tag: 'out' };
    for (let f = 0; f < 10; f += 1) {
      const res = pass.execute({ commandEncoder: mockEncoder, hdrSrcView: srcView, depthView, hdrOutView: outView, width: 640, height: 360 });
      assert.equal(res.mode, 'webgpu');
      if (f > 0) assert.equal(res.bindGroupCreatedThisFrame, false);
    }
    assert.equal(totalBindGroups - bgBefore, 1, '10 帧稳态仅允许首帧建 1 次 BindGroup');
    assert.equal(pass.getDiagnostics().steadyStateBindGroupCreations, 0);
    assert.equal(pass.getDiagnostics().storageBufferCount, 0);

    // WebGL2 诚实降级与狙击镜 Eyebox 视差暗圈验证
    pass.setPreset('sniper_scope_lens');
    pass.setParams({ eyeboxParallax: [0.35, 0] });
    pass.setBackend('webgl2');
    const fb = pass.execute({ width: 640, height: 360 });
    assert.equal(fb.mode, 'cpu_fallback');
    assert.equal(fb.fallbackResult.webgl2Uniforms.uLensDimsAndMode[3], 1);
    const centerSample = evaluatePhysicalLensPixelCpu({ uv: [0.5, 0.5], localLensMode: 1, localLensRadius: 0.36, eyeboxParallax: [0.35, 0] });
    const edgeDarkSample = evaluatePhysicalLensPixelCpu({ uv: [0.32, 0.5], localLensMode: 1, localLensRadius: 0.36, eyeboxParallax: [0.35, 0] });
    assert.ok(centerSample.eyeboxMask > 0.9 && edgeDarkSample.eyeboxMask < 0.25);

    pass.dispose();
    assert.equal(pass.getDiagnostics().allocatedGpuResources, 0);
  }
  assert.equal(liveGpuBuffers, 0, '4 轮创建/销毁后 GPU Buffer 必须严格 +0/+0');
  assert.equal(totalDispatches, 40);
});

test('D189-04: 决策 #189 新增与修改文件行数预算、L0 纯净、0 裸 THREE、0 空 catch 与 0 商标词守门', () => {
  const specs = [
    ['foundation/virtual-mesh/VirtualMeshDynamicInstancePool.js', 260, true],
    ['foundation/render-pipeline/FtPhysicalLensMath.js', 240, true],
    ['foundation/render-pipeline/FtPhysicalLensCamera.js', 300, true],
    ['rendering/post-process/PhysicalLensWgslAndGlsl.js', 240, false],
    ['rendering/post-process/WebGpuPhysicalLensPass.js', 280, false],
    ['tests/Decision189PhysicalLensAndVmDragFix.test.mjs', 240, false],
  ];
  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const bareThreeRe = /\bTHREE\.[A-Za-z0-9_]+/;
  const driveRe = /\b[A-Za-z]:\\/;
  const legacyVfxRe = new RegExp(`\\b${['nia', 'gara'].join('')}\\b`, 'i');

  for (const [rel, maxL, isL0] of specs) {
    const src = readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.trimEnd().split(/\r?\n/).length;
    assert.ok(lines <= maxL, `${rel} 超 ${maxL}L 预算: ${lines}L`);
    assert.ok(!emptyCatchRe.test(src), `${rel} 含空 catch`);
    assert.ok(!bareThreeRe.test(src), `${rel} 含裸 THREE.*`);
    assert.ok(!driveRe.test(src), `${rel} 含本地盘符`);
    assert.ok(!legacyVfxRe.test(src), `${rel} 含禁用外部粒子商标词`);
    if (isL0) {
      assert.ok(!/from\s+['"]\.\.\//.test(src), `L0 ${rel} 禁跨上级目录导入`);
      assert.ok(!/\b(?:document|window)\./.test(src), `L0 ${rel} 禁 DOM`);
    }
    if (rel.startsWith('rendering/')) {
      assert.ok(!/\.dispatchWorkgroups\s*\(/.test(src), `${rel} 禁止裸 dispatchWorkgroups(`);
    }
  }
});
