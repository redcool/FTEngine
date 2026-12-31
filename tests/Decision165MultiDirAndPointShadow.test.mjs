// Decision165MultiDirAndPointShadow.test.mjs — 决策 #165 Wave 1 专项单测（多平行光全生效 + 局部光 Enabled 过滤 + 点光 360°×360° 无盲区双抛物面阴影 · <=260L）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DYNAMIC_LIGHT_STRIDE_F32,
  packDynamicLightsToFloat32,
  createWebGpuTileLightCuller,
} from '../foundation/virtual-mesh/WebGpuTileLightCuller.js';
import {
  buildDualParaboloidLightMatrix,
  buildHemisphereBoundsPlanes6,
  computeDualSpotAxes,
  evalDualParaboloidCoverageCpu,
  allocateAdditionalLightShadowSlices,
  WGSL_ADDITIONAL_LIGHT_SHADOW_HELPER,
  createWebGpuAdditionalLightShadowPass,
} from '../foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js';
import { WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE } from '../foundation/virtual-mesh/WebGpuTileMaterialResolve.js';
import { WGSL_VIRTUAL_MESH_SHADOW_VERT } from '../foundation/virtual-mesh/VirtualMeshPbrResolveWgsl.js';
import {
  MAX_VM_ADDITIONAL_DIR_LIGHTS,
  packAdditionalDirLightsToFloat32,
  writeVmResolveUniforms,
} from '../foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

globalThis.GPUBufferUsage ??= { UNIFORM: 64, STORAGE: 128, INDIRECT: 256, COPY_DST: 8, COPY_SRC: 4 };
globalThis.GPUTextureUsage ??= { TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16, COPY_DST: 2 };

test('D165-01: 局部光 enabled===false 严格光照与阴影双清零，重新开启后立即恢复', () => {
  const lights = [
    { id: 'pt_off', type: 'point', enabled: false, x: 2, y: 4, z: 1, radius: 22, intensity: 18, color: [1, 0.5, 0.2], castShadow: true },
    { id: 'sp_off', type: 'spot', enabled: false, x: -3, y: 9, z: 2, radius: 28, intensity: 24, direction: [0, -1, 0], outerAngleDeg: 55, castShadow: true },
    { id: 'pt_on', type: 'point', enabled: true, x: 5, y: 5, z: -2, radius: 20, intensity: 14, color: [0.2, 0.8, 1], castShadow: true },
  ];
  const packed = packDynamicLightsToFloat32(lights, null, [
    { layerIndex: 3, packedModeStrength: 2.9 },
    { layerIndex: 5, packedModeStrength: 0.9 },
    { layerIndex: 6, packedModeStrength: 2.9 },
  ]);
  assert.equal(packed.count, 3);
  for (const idx of [0, 1]) {
    const o = idx * DYNAMIC_LIGHT_STRIDE_F32;
    assert.equal(packed.data[o + 3], 0, `禁用光源 #${idx} radius 必须为 0`);
    assert.equal(packed.data[o + 7], 0, `禁用光源 #${idx} intensity 必须为 0`);
    assert.equal(packed.data[o + 14], -1, `禁用光源 #${idx} layerIndex 必须为 -1`);
    assert.equal(packed.data[o + 15], 0, `禁用光源 #${idx} packedModeStrength 必须为 0`);
    assert.equal(packed.activeLights[idx], null);
  }
  const o2 = 2 * DYNAMIC_LIGHT_STRIDE_F32;
  assert.equal(packed.data[o2 + 3], 20);
  assert.equal(packed.data[o2 + 7], 14);
  assert.equal(packed.data[o2 + 14], 6);

  // 全部禁用时阴影分配严格 0 切片
  const allOffPlan = allocateAdditionalLightShadowSlices([lights[0], lights[1]], [0, 2, 0]);
  assert.equal(allOffPlan.usedSliceCount, 0);
  assert.equal(allOffPlan.assignments[0].layerIndex, -1);
  assert.equal(allOffPlan.assignments[1].layerIndex, -1);

  // 混合启禁时仅启用的点光占 2 层
  const mixPlan = allocateAdditionalLightShadowSlices(lights, [0, 2, 0]);
  assert.equal(mixPlan.usedSliceCount, 2);
  assert.equal(mixPlan.assignments[0].layerIndex, -1);
  assert.equal(mixPlan.assignments[1].layerIndex, -1);
  assert.equal(mixPlan.assignments[2].layerIndex, 3);

  // 重新开启后 3 盏均参与分配（2+1+2 = 5 层）
  lights[0].enabled = true; lights[1].enabled = true;
  const allOnPlan = allocateAdditionalLightShadowSlices(lights, [0, 2, 0]);
  assert.equal(allOnPlan.usedSliceCount, 5);
});

test('D165-02: 多平行光（最多 4 盏：1 主光 + 3 附加平行光）GPU 打包与 WGSL 多平行光循环及 8/8 Storage 底线', () => {
  assert.equal(MAX_VM_ADDITIONAL_DIR_LIGHTS, 3);
  const { data: dirF32, activeCount } = packAdditionalDirLightsToFloat32([
    { enabled: false, direction: [1, 0, 0], color: [1, 0, 0], intensity: 5.0 },
    { enabled: true, direction: [3, 4, 0], color: [0.2, 0.5, 1.0], intensity: 2.2 },
    { enabled: true, direction: [0, 1, 0], color: [1.0, 0.4, 0.1], intensity: 0.0 },
    { enabled: true, direction: [-1, 2, -2], color: [0.9, 0.8, 0.3], intensity: 1.8 },
    { enabled: true, direction: [0, 0.6, 0.8], color: [0.4, 1.0, 0.6], intensity: 1.4 },
    { enabled: true, direction: [1, 1, 1], color: [1, 1, 1], intensity: 9.0 }, // 第 4 盏附加光应被上限 3 截断
  ]);
  assert.equal(activeCount, 3);
  assert.ok(Math.abs(dirF32[0] - 0.6) < 1e-5 && Math.abs(dirF32[1] - 0.8) < 1e-5 && Math.abs(dirF32[3] - 2.2) < 1e-5);
  assert.ok(Math.abs(dirF32[12] - 0.2) < 1e-5 && Math.abs(dirF32[13] - 0.5) < 1e-5 && Math.abs(dirF32[14] - 1.0) < 1e-5);
  assert.ok(Math.abs(dirF32[7] - 1.8) < 1e-5 && Math.abs(dirF32[11] - 1.4) < 1e-5);

  const resolveBuf = new ArrayBuffer(1456);
  const resolveF32 = new Float32Array(resolveBuf);
  const resolveU32 = new Uint32Array(resolveBuf);
  let writtenBytes = 0;
  writeVmResolveUniforms({
    device: { queue: { writeBuffer(_g, _o, ab) { writtenBytes = ab.byteLength; } } },
    resolveUniformGpu: {}, resolveBuf, resolveF32, resolveU32,
    effVp: new Float32Array(16), csmMats: null,
    csm: { lastHalfExtents: [30, 100, 300], lastZSpans: [120, 400, 800], shadowMapSize: 1024, splits: [52, 165, 440] },
    rtW: 1280, rtH: 720, curViewMode: 0, csmEnabled: true, curShadowFilter: 2,
    camPos3: [0, 5, 10], curFog: 0.002, curSunDir: [0.5, 0.7, 0.5], curSunInt: 3.0,
    sunColor: [1, 0.9, 0.8], curPcfRad: 1.15, curTimeSec: 1.0, ssShadowEnabled: true,
    curPcssSoftness: 1.0, curPcssMaxPen: 6.0, camFwdScratch: [0, 0, -1], orthoFlag: false,
    addDirLights: dirF32,
  });
  assert.equal(writtenBytes, 1456);
  assert.equal(resolveF32[75], 3.0, '主平行光强度必须写入');
  assert.ok(Math.abs(resolveF32[343] - 2.2) < 1e-5, '附加平行光 #1 强度必须写入 offset 343');
  assert.ok(Math.abs(resolveF32[347] - 1.8) < 1e-5, '附加平行光 #2 强度必须写入 offset 347');
  assert.ok(Math.abs(resolveF32[351] - 1.4) < 1e-5, '附加平行光 #3 强度必须写入 offset 351');

  assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('addDirLightDirs : array<vec4<f32>, 3>'));
  assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('addDirLightCols : array<vec4<f32>, 3>'));
  assert.ok(WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.includes('for (var di : u32 = 0u; di < 4u; di = di + 1u)'));
  assert.equal((WGSL_VIRTUAL_MESH_TILE_MATERIAL_COMPUTE.match(/var<storage,/g) || []).length, 8, '严守 WebGPU 8/8 Storage Buffer 底线');
});

test('D165-03: 点光双抛物面 360°×360° 零赤道盲区 + 微移 0.001m 稳定重绘与零误杀大地形', () => {
  const lightPos = [4.0, 5.0, -2.0];
  const { dir0, dir1 } = computeDualSpotAxes(null);

  // 1. 赤道 dy=0 全 360° + 原 ±16° 盲带 + 全仰角 (-85°..+85°) 覆盖权重恒 > 0.99
  for (const elevDeg of [-85, -45, -16, -8, -2, -0.5, 0, 0.5, 2, 8, 16, 45, 85]) {
    const elev = (elevDeg * Math.PI) / 180;
    const ce = Math.cos(elev), se = Math.sin(elev);
    for (let azDeg = 0; azDeg < 360; azDeg += 10) {
      const az = (azDeg * Math.PI) / 180;
      const wp = [lightPos[0] + 7.5 * ce * Math.cos(az), lightPos[1] + 7.5 * se, lightPos[2] + 7.5 * ce * Math.sin(az)];
      const res = evalDualParaboloidCoverageCpu(wp, lightPos, dir0, dir1, 0.2, 25.0);
      assert.ok(res.coverage > 0.99, `elev=${elevDeg}° az=${azDeg}° 覆盖权重=${res.coverage} 出现盲区!`);
      if (elevDeg === 0) {
        assert.ok(res.w0 > 0.5 && res.w1 > 0.5, `赤道 dy=0 双半球必须同时平滑重叠 (w0=${res.w0}, w1=${res.w1})`);
      }
    }
  }
  // 2. 沿赤道附近每 0.01m 微移，覆盖权重全程无跳变
  for (let dy = -0.3; dy <= 0.3001; dy += 0.01) {
    const res = evalDualParaboloidCoverageCpu([lightPos[0] + 6.0, lightPos[1] + dy, lightPos[2] + 1.5], lightPos, dir0, dir1, 0.2, 25.0);
    assert.ok(res.coverage > 0.99, `赤道微移 dy=${dy.toFixed(2)}m 出现覆盖跌落: ${res.coverage}`);
  }

  // 3. 半球 6 包围平面校验（赤道含 0.2*R 背后物体均须通过剔除）
  const planes = buildHemisphereBoundsPlanes6(lightPos, dir0, 20.0);
  const testInside = (p) => {
    for (let i = 0; i < 6; i += 1) {
      if (planes[i * 4] * p[0] + planes[i * 4 + 1] * p[1] + planes[i * 4 + 2] * p[2] + planes[i * 4 + 3] < 0) return false;
    }
    return true;
  };
  assert.equal(testInside([lightPos[0] + 12, lightPos[1], lightPos[2]]), true, '赤道面物体不得被剔除');
  assert.equal(testInside([lightPos[0] + 12, lightPos[1] + 4.0, lightPos[2]]), true, '赤道上方 0.2R 重叠区不得被剔除');
  assert.equal(testInside([lightPos[0] + 25, lightPos[1], lightPos[2]]), false, '超出半径 R 物体应被剔除');

  // 4. 核查 GPU 阴影 Pass：cullMode='none'、instCpu[70]===0（不跳大地形）、0.001m 微移仅重绘该点光 2 层且 0 BindGroup
  const dpMat = buildDualParaboloidLightMatrix(lightPos, dir0);
  assert.equal(dpMat.length, 16);
  const writtenInst = [], writtenCam = [];
  let dpCullMode = null, createBgCount = 0;
  const mockDevice = {
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: (desc) => { dpCullMode = desc.primitive?.cullMode; return { getBindGroupLayout: () => ({ tag: 'dp' }) }; },
    createBuffer: (desc) => ({ size: desc.size, destroy() {} }),
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    createBindGroup: () => { createBgCount += 1; return {}; },
    queue: {
      writeBuffer(buf, _off, data) {
        if (buf.size === 304) writtenInst.push(new Float32Array(data));
        if (buf.size === 80) writtenCam.push(new Float32Array(data));
      },
      writeTexture() {},
    },
  };
  const mockEnc = {
    beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {}, end() {} }),
    beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, drawIndirect() {}, end() {} }),
  };
  const lights = [
    { id: 'pt_hero', type: 'point', enabled: true, x: 4, y: 5, z: -2, radius: 22, intensity: 16, castShadow: true },
    { id: 'sp_side', type: 'spot', enabled: true, x: -8, y: 10, z: 3, radius: 28, intensity: 18, direction: [0, -1, 0], outerAngleDeg: 55, castShadow: true },
  ];
  const culler = createWebGpuTileLightCuller({ device: mockDevice });
  culler.setLights(lights);
  const fakeCsm = {
    shadowMapSize: 1024,
    additionalLayerViews: Array.from({ length: 8 }, () => ({})),
    shadowCullPipeline: { getBindGroupLayout: () => ({}) },
    shadowRenderPipeline: { getBindGroupLayout: () => ({ tag: 'csm' }) },
  };
  const addPass = createWebGpuAdditionalLightShadowPass({
    device: mockDevice, csm: fakeCsm, instanceCullPipeline: { getBindGroupLayout: () => ({}) },
    meshesGpu: {}, instancesGpu: {}, clustersGpu: {}, verticesGpu: {}, indicesGpu: {}, pageTableGpu: {}, boneTexView: {}, dummyHiZView: {},
  });
  const bgAtInit = createBgCount;
  assert.equal(dpCullMode, 'none', '双抛物面阴影管线必须使用 cullMode: none 防半球漏光栅化');

  const f1 = addPass.encode(mockEnc, { tileLightCuller: culler, camPos3: [0, 3, 0], instanceCount: 32 });
  assert.equal(f1.activeSlices, 3);
  assert.equal(f1.renderedSlices, 3);
  assert.ok(writtenInst.every((arr) => arr[70] === 0.0), '附加光阴影剔除严禁传 extraParams.z=1 误杀 >=24m 地形');
  assert.equal(writtenCam[0][17], 1.0, '点光切片必须开启双抛物面模式 camCpu[17]=1');
  assert.equal(writtenCam[2][17], 0.0, '聚光切片必须保持透视模式 camCpu[17]=0');

  // 1px 级 0.001m 微移点光：仅重绘该点光 2 层，聚光灯继续命中缓存 0 重绘，且 0 BindGroup 分配
  lights[0] = { ...lights[0], x: 4.001 };
  culler.setLights(lights);
  const f2 = addPass.encode(mockEnc, { tileLightCuller: culler, camPos3: [0, 3, 0], instanceCount: 32 });
  assert.equal(f2.renderedSlices, 2, '0.001m 微移点光必须精准重绘其 2 层，不动其他静态切片');
  const f3 = addPass.encode(mockEnc, { tileLightCuller: culler, camPos3: [0, 3, 0], instanceCount: 32 });
  assert.equal(f3.renderedSlices, 0, '静止后立即回落 0 重绘');
  assert.equal(createBgCount, bgAtInit, '运行期稳态 0 createBindGroup');
  addPass.dispose(); culler.dispose();

  assert.ok(WGSL_VIRTUAL_MESH_SHADOW_VERT.includes('uCam.timeAndPad.y > 0.5'));
  assert.ok(WGSL_ADDITIONAL_LIGHT_SHADOW_HELPER.includes('if (param.w < 0.0)'));
});

test('D165-04: 行预算与 L0 卫生门禁（0 DOM/Three、0 空 catch、0 盘符、0 动态 innerHTML）', () => {
  const budgets = [
    ['foundation/virtual-mesh/WebGpuTileLightCuller.js', 320],
    ['foundation/virtual-mesh/WebGpuAdditionalLightShadowPass.js', 360],
    ['foundation/virtual-mesh/WebGpuTileMaterialResolve.js', 450],
    ['foundation/virtual-mesh/VirtualMeshPbrResolveWgsl.js', 450],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js', 450],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRendererHelpers.js', 420],
    ['tests/Decision165MultiDirAndPointShadow.test.mjs', 260],
  ];
  for (const [rel, cap] of budgets) {
    const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= cap, `${rel} 行数 ${lines} 超出预算 ${cap}L`);
    assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
    const driveRe = new RegExp('(?:^|[\\s(\'"`])[A-Za-z]:[\\\\/]');
    assert.equal(driveRe.test(src), false, `${rel} 含硬编码盘符`);
    const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '');
    assert.equal(new RegExp('\\.inner' + 'HTML\\b').test(noComments), false, `${rel} 含动态 innerHTML`);
    if (rel.startsWith('foundation/')) {
      assert.equal(/\bfrom\s+['"]three['"]|\bdocument\./.test(noComments), false, `${rel} L0 违禁引用 DOM/Three`);
    }
  }
});
