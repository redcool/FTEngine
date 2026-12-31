// Decision167ClusteredLighting3D.test.mjs — 决策 #167 Wave 1 专项单测（32×18×24 3D Clustered 照明 + 深度断层隔离 + Depth-Only 轻氛围 BoxLight · <=260L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CLUSTER_GRID_X,
  CLUSTER_GRID_Y,
  CLUSTER_GRID_Z,
  CLUSTER_TOTAL_COUNT,
  CLUSTER_TEX_WIDTH,
  CLUSTER_TEX_HEIGHT,
  CLUSTER_VRAM_BYTES,
  MAX_LIGHTS_PER_CLUSTER,
  WGSL_FT_CLUSTERED_LIGHT_LOOKUP,
  WGSL_VM_CLUSTER_LIGHT_CULL_COMPUTE,
  computeClusterSliceDepthRangeCpu,
  computeClusterSliceIndexCpu,
  computeClusterTexelBaseCpu,
  computeClusterWorldAabbCpu,
  testLightIntersectsClusterAabbCpu,
  createWebGpuTileLightCuller,
} from '../foundation/virtual-mesh/WebGpuTileLightCuller.js';
import { WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE } from '../foundation/virtual-mesh/WebGpuTileMaterialResolve.js';
import { WGSL_UNIFIED_HYBRID_SHADER } from '../foundation/virtual-mesh/WebGpuUnifiedHybridShaders.js';
import { invertMat4 } from '../foundation/virtual-mesh/WebGpuFtTsrPass.js';
import {
  DEPTH_ONLY_BOX_LIGHT_SHAPES,
  DEPTH_ONLY_BOX_LIGHT_STRIDE_BYTES,
  createDepthOnlyBoxLightSpec,
  packDepthOnlyBoxLightFloat32,
  evalDepthOnlyBoxLightCpu,
  WGSL_DEPTH_ONLY_BOX_LIGHT_OVERLAY,
  GLSL300_DEPTH_ONLY_BOX_LIGHT_OVERLAY,
} from '../foundation/pbr-core/FtDepthOnlyBoxLightOverlay.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.GPUBufferUsage ??= { UNIFORM: 64, STORAGE: 128, INDIRECT: 256, COPY_DST: 8, COPY_SRC: 4 };
globalThis.GPUTextureUsage ??= { TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16, COPY_DST: 2 };

function buildTestPerspVp16(camPos, fovYDeg, aspect, near, far) {
  const f = 1.0 / Math.tan((fovYDeg * Math.PI) / 360), nf = 1.0 / (near - far);
  const p = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
  const v = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -camPos[0], -camPos[1], -camPos[2], 1];
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      out[c * 4 + r] = p[r] * v[c * 4] + p[4 + r] * v[c * 4 + 1] + p[8 + r] * v[c * 4 + 2] + p[12 + r] * v[c * 4 + 3];
    }
  }
  return out;
}

test('D167-01: 32×18×24 对数切片单调性 + 128×432 展平显存严格 884,736 B (4K 降幅 -89.3%) + 稳态 0-BindGroup', () => {
  assert.equal(CLUSTER_GRID_X, 32);
  assert.equal(CLUSTER_GRID_Y, 18);
  assert.equal(CLUSTER_GRID_Z, 24);
  assert.equal(CLUSTER_TOTAL_COUNT, 13824);
  assert.equal(CLUSTER_TEX_WIDTH, 128);
  assert.equal(CLUSTER_TEX_HEIGHT, 432);
  assert.equal(CLUSTER_VRAM_BYTES, 884736);
  assert.equal(MAX_LIGHTS_PER_CLUSTER, 60);

  const old4kTileBytes = Math.ceil(3840 / 8) * Math.ceil(2160 / 8) * 64; // 8,294,400 B
  assert.equal(old4kTileBytes, 8294400);
  const savingsPct = (1 - CLUSTER_VRAM_BYTES / old4kTileBytes) * 100;
  assert.ok(savingsPct > 89.3 && savingsPct < 89.4, `4K 显存降幅应约 89.3%，实测 ${savingsPct.toFixed(2)}%`);

  // 对数深度切片严格单调递增且首尾精准对齐 [zNear, zFar]
  let prevZ1 = 0.5;
  for (let cz = 0; cz < CLUSTER_GRID_Z; cz += 1) {
    const { z0, z1 } = computeClusterSliceDepthRangeCpu(cz, 0.5, 600.0, 24);
    assert.ok(Math.abs(z0 - prevZ1) < 1e-6, `切片 ${cz} 必须首尾连续`);
    assert.ok(z1 > z0, `切片 ${cz} 必须严格递增`);
    const midCz = computeClusterSliceIndexCpu((z0 + z1) * 0.5, 0.5, 600.0, 24);
    assert.equal(midCz, cz, `中点深度必须反查回同一切片 ${cz}`);
    prevZ1 = z1;
  }
  assert.ok(Math.abs(prevZ1 - 600.0) < 1e-4);

  // GPU Culler：固定 128×432 纹理不随分辨率重建，0 占 Storage Buffer，稳态 0 createBindGroup
  const createdTextures = [];
  const dispatches = [];
  let createBgCount = 0;
  const mockDevice = {
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: () => ({ destroy() {} }),
    createTexture: (desc) => { createdTextures.push(desc); return { createView: () => ({}), destroy() {} }; },
    createBindGroup: () => { createBgCount += 1; return {}; },
    queue: { writeBuffer() {}, writeTexture() {} },
  };
  const mockEnc = {
    beginComputePass: () => ({
      setPipeline() {}, setBindGroup() {},
      dispatchWorkgroups(x, y, z) { dispatches.push([x, y, z]); },
      end() {},
    }),
  };
  const culler = createWebGpuTileLightCuller({ device: mockDevice });
  assert.deepEqual(createdTextures[0].size, [128, 432, 1]);
  assert.equal(createdTextures[0].format, 'rgba32uint');
  assert.deepEqual(createdTextures[1].size, [4, 256, 1]);
  assert.equal(createdTextures[1].format, 'rgba32float');

  culler.setLights([{ type: 'point', enabled: true, x: 0, y: 4, z: -8, radius: 10, intensity: 12 }]);
  const stats = culler.getClusteredStats();
  assert.equal(stats.mode, '3d_clustered');
  assert.deepEqual(stats.gridDims, [32, 18, 24]);
  assert.equal(stats.clusterCount, 13824);
  assert.equal(stats.vramBytes, 884736);
  assert.equal(stats.storageBufferSlotsUsed, 0);

  const invVp = invertMat4(buildTestPerspVp16([0, 5, 0], 60, 16 / 9, 0.5, 1000));
  const hwV = {}, swB = {}, mdV = {};
  culler.encode(mockEnc, { width: 1920, height: 1080, invVp16: invVp, hwDepthView: hwV, swDepthBuf: swB, mergedDepthView: mdV, camPos3: [0, 5, 0], camForward3: [0, 0, -1], nearPlane: 0.5 });
  const bgAfterFirst = createBgCount;
  assert.deepEqual(dispatches[1], [32, 18, 24], 'Cluster Pass 必须严格派发 (32, 18, 24) 工作组');
  // 切换至 4K 分辨率（同深度视图）不重建 3D 集群纹理、0 新建 BindGroup，且派发仍恒为 (32, 18, 24)！
  culler.encode(mockEnc, { width: 3840, height: 2160, invVp16: invVp, hwDepthView: hwV, swDepthBuf: swB, mergedDepthView: mdV, camPos3: [0, 5, 0], camForward3: [0, 0, -1], nearPlane: 0.5 });
  assert.equal(createdTextures.length, 2, '分辨率从 1080p 升至 4K 严禁重建 3D 集群纹理');
  assert.equal(createBgCount, bgAfterFirst, '稳态运行严禁新建 BindGroup');
  assert.deepEqual(dispatches[3], [32, 18, 24]);
  culler.dispose();
});

test('D167-02: 深度断层隔离数理验证（前景 z=8m 近灯绝不污染同屏幕坐标 z=240m 远山切片）', () => {
  const camPos = [0, 5, 0];
  const camFwd = [0, 0, -1];
  const invVp = invertMat4(buildTestPerspVp16(camPos, 60, 16 / 9, 0.5, 1000));
  const nearLight = { type: 'point', enabled: true, x: 0, y: 5, z: -8, radius: 6, intensity: 14 };
  const disabledNearLight = { ...nearLight, enabled: false };

  const nearCell = computeClusterTexelBaseCpu([0.5, 0.5], 8.0, { zNear: 0.5, zFar: 600.0 });
  const farCell = computeClusterTexelBaseCpu([0.5, 0.5], 240.0, { zNear: 0.5, zFar: 600.0 });
  assert.equal(nearCell.cx, farCell.cx, '前景与远山位于完全相同屏幕 X 格');
  assert.equal(nearCell.cy, farCell.cy, '前景与远山位于完全相同屏幕 Y 格');
  assert.ok(farCell.cz > nearCell.cz + 8, `前景 cz=${nearCell.cz} 与远山 cz=${farCell.cz} 必须落在不同深度切片`);
  assert.ok(nearCell.tx >= 0 && nearCell.tx <= 124 && farCell.ty >= 0 && farCell.ty < 432);

  const aabbNear = computeClusterWorldAabbCpu(nearCell.cx, nearCell.cy, nearCell.cz, invVp, camPos, camFwd, { zNear: 0.5, zFar: 600.0 });
  const aabbFar = computeClusterWorldAabbCpu(farCell.cx, farCell.cy, farCell.cz, invVp, camPos, camFwd, { zNear: 0.5, zFar: 600.0 });
  assert.equal(testLightIntersectsClusterAabbCpu(nearLight, aabbNear), true, '前景 z=8m 灯光必须命中前景切片');
  assert.equal(testLightIntersectsClusterAabbCpu(nearLight, aabbFar), false, '前景 z=8m 灯光严禁污染同屏坐标 z=240m 远山切片！');
  assert.equal(testLightIntersectsClusterAabbCpu(disabledNearLight, aabbNear), false, '禁用光源严禁命中任何切片');
});

test('D167-03: 共享 WGSL_FT_CLUSTERED_LIGHT_LOOKUP 被 Deferred Resolve 与 Forward+ 四轨统一复用且守住 8/8 Storage', () => {
  for (const fn of ['fn ftComputeClusterSliceZ(', 'fn ftComputeClusterTexelBase(', 'fn ftLoadClusterLightRow(', 'fn ftLoadClusterLightPacket(']) {
    assert.ok(WGSL_FT_CLUSTERED_LIGHT_LOOKUP.includes(fn), `共享查表库缺少 ${fn}`);
  }
  assert.equal((WGSL_VM_CLUSTER_LIGHT_CULL_COMPUTE.match(/var<storage,/g) || []).length, 0, '3D Cluster Compute Pass 严禁占用任何 Storage Buffer');
  for (const wgsl of [WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE, WGSL_UNIFIED_HYBRID_SHADER]) {
    assert.ok(wgsl.includes('ftComputeClusterTexelBase('), '着色器必须改用共享 3D Cluster 查表');
    assert.ok(wgsl.includes('ftLoadClusterLightPacket('), '着色器必须读取共享 3D Cluster 光包');
  }
  assert.equal((WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.match(/var<storage,/g) || []).length, 8, 'Tile Resolve 必须严守 8/8 Storage Buffer 红线');
});

test('D167-04: Depth-Only 轻氛围 BoxLight（0 G-Buffer / 盒内渐变 / 盒外归零）与全改动文件行预算/L0 卫生门禁', () => {
  const box = createDepthOnlyBoxLightSpec({
    id: 'mood_hall', shape: 'box', position: [10, 3, -5], halfExtents: [4, 2, 4],
    color: [1.0, 0.6, 0.2], intensity: 0.8, edgeSoftness: 0.4, falloffPower: 1.5,
  });
  assert.equal(box.gBufferRequired, false);
  assert.equal(box.blendMode, 'additive');
  assert.equal(box.shapeId, DEPTH_ONLY_BOX_LIGHT_SHAPES.BOX);

  const center = evalDepthOnlyBoxLightCpu(box, [10, 3, -5]);
  const mid = evalDepthOnlyBoxLightCpu(box, [12, 3, -5]);
  const nearEdge = evalDepthOnlyBoxLightCpu(box, [13.6, 3, -5]);
  const outside = evalDepthOnlyBoxLightCpu(box, [14.05, 3, -5]);
  assert.ok(center.inside && center.weight > 0.99);
  assert.ok(center.weight > mid.weight && mid.weight > nearEdge.weight && nearEdge.weight > 0, '盒内必须单调柔和渐变');
  assert.equal(outside.inside, false);
  assert.equal(outside.weight, 0, '盒外必须严格归零');
  assert.deepEqual(outside.color, [0, 0, 0]);

  // 球形氛围灯 + 负 qw 四元数规范化 + 禁用归零校验
  const sphere = createDepthOnlyBoxLightSpec({
    shape: 'sphere', position: [0, 2, 0], radius: 5, color: [0.2, 0.7, 1.0], intensity: 1.0, rotationQuat: [0, 0, 0, -1],
  });
  assert.ok(evalDepthOnlyBoxLightCpu(sphere, [0, 2, 0]).weight > 0.99);
  assert.equal(evalDepthOnlyBoxLightCpu(sphere, [5.1, 2, 0]).weight, 0);
  const packedOff = packDepthOnlyBoxLightFloat32({ ...box, enabled: false });
  assert.equal(packedOff.byteLength, DEPTH_ONLY_BOX_LIGHT_STRIDE_BYTES);
  assert.equal(packedOff[11], 0);
  assert.ok(WGSL_DEPTH_ONLY_BOX_LIGHT_OVERLAY.includes('fn ftEvalDepthOnlyBoxLight('));
  assert.ok(GLSL300_DEPTH_ONLY_BOX_LIGHT_OVERLAY.includes('vec3 ftEvalDepthOnlyBoxLight('));

  const budgets = [
    ['foundation/virtual-mesh/FtClusteredLightWgsl.js', 260],
    ['foundation/virtual-mesh/WebGpuTileLightCuller.js', 320],
    ['foundation/virtual-mesh/WebGpuTileMaterialResolve.js', 450],
    ['foundation/virtual-mesh/WebGpuUnifiedHybridShaders.js', 240],
    ['foundation/virtual-mesh/VirtualMeshRenderGraph.js', 420],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js', 450],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js', 420],
    ['foundation/pbr-core/FtDepthOnlyBoxLightOverlay.js', 220],
    ['tests/Decision167ClusteredLighting3D.test.mjs', 260],
  ];
  const driveRe = new RegExp('(?:^|[\\s(\'"`])[A-Za-z]:[\\\\/]');
  const htmlRe = new RegExp('\\.inner' + 'HTML\\b');
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出预算 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    assert.equal(driveRe.test(src), false, `${rel} 含硬编码盘符`);
    const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(htmlRe.test(noComments), false, `${rel} 含动态 HTML`);
    if (rel.startsWith('foundation/')) {
      assert.equal(/\bfrom\s+['"]three['"]|\bdocument\./.test(noComments), false, `${rel} L0 违禁引用 DOM/Three`);
    }
  }
});
