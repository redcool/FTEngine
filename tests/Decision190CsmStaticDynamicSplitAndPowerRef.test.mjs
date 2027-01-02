// Decision190CsmStaticDynamicSplitAndPowerRef.test.mjs — 决策 #190 主太阳 CSM 真动静双层缓存 & Power 包引用说明专项单测（<=240L）。
// 覆盖：VM_INSTANCE_FLAG_DYNAMIC(8) / setInstanceStaticFlag、静态层 0 重绘 + 仅刷动态层 + 全静止 0 Shadow DC、静态体编辑标脏、4 轮 +0/+0 与 Power 包文档校验。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  VM_INSTANCE_FLAG_DYNAMIC, VM_INSTANCE_STRIDE_BYTES, VM_INSTANCE_STRIDE_F32, VM_SHADOW_MOBILITY_FILTER,
  WGSL_CSM_STATIC_DEPTH_COPY_SHADER, WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE,
  createVirtualMeshDynamicInstancePool, createWebGpuVirtualMeshCsm, packVmInstanceTrsInto,
} from '../foundation/virtual-mesh/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockWebGpuForCsm() {
  let liveTextures = 0, liveBuffers = 0, bindGroupCreations = 0;
  const writtenFilters = [], passLog = [];

  const device = {
    queue: {
      writeBuffer(buf, _off, data) {
        if (buf.size === 192 && data instanceof Float32Array && data.length >= 48) {
          writtenFilters.push((Math.trunc(data[47]) >> 4) & 3);
        }
      },
    },
    createTexture(desc) {
      liveTextures += 1;
      const isStatic = desc.size?.[2] === 3;
      return {
        isStatic,
        createView: (vd) => ({ isStatic, layer: vd?.baseArrayLayer ?? 0, dim: vd?.dimension ?? '2d' }),
        destroy() { liveTextures -= 1; },
      };
    },
    createSampler: () => ({}),
    createShaderModule: () => ({}),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipeline: (desc) => ({ isCopy: Boolean(desc?.fragment?.entryPoint === 'fs_main'), getBindGroupLayout: () => ({}) }),
    createBuffer(desc) { liveBuffers += 1; return { size: desc?.size || 0, destroy() { liveBuffers -= 1; } }; },
    createBindGroup: () => { bindGroupCreations += 1; return { id: bindGroupCreations }; },
  };

  function makeEncoder() {
    let drawsThisEnc = 0, computeThisEnc = 0;
    return {
      beginComputePass: () => ({
        setPipeline() {}, setBindGroup() {},
        dispatchWorkgroups() { computeThisEnc += 1; },
        dispatchWorkgroupsIndirect() { computeThisEnc += 1; },
        end() {},
      }),
      beginRenderPass: (desc) => {
        const view = desc?.depthStencilAttachment?.view, loadOp = desc?.depthStencilAttachment?.depthLoadOp;
        let isCopyPipe = false;
        return {
          setPipeline(p) { isCopyPipe = Boolean(p?.isCopy); }, setBindGroup() {},
          draw() { passLog.push({ kind: isCopyPipe ? 'copy' : 'draw', isStatic: Boolean(view?.isStatic), loadOp, layer: view?.layer ?? 0 }); },
          drawIndirect() { drawsThisEnc += 1; passLog.push({ kind: view?.isStatic ? 'static_draw' : 'composite_draw', loadOp, layer: view?.layer ?? 0 }); },
          end() {},
        };
      },
      getStats: () => ({ drawsThisEnc, computeThisEnc }),
    };
  }

  return { device, makeEncoder, writtenFilters, passLog, getCounts: () => ({ liveTextures, liveBuffers, bindGroupCreations }) };
}

test('D190-01: VM_INSTANCE_FLAG_DYNAMIC(8) 打包位掩码与 setInstanceStaticFlag 即时写回 GPU', () => {
  assert.equal(VM_INSTANCE_FLAG_DYNAMIC, 8);
  assert.deepEqual(VM_SHADOW_MOBILITY_FILTER, { ALL: 0, STATIC_ONLY: 1, DYNAMIC_ONLY: 2 });

  const instData = new ArrayBuffer(6 * VM_INSTANCE_STRIDE_BYTES);
  const f32 = new Float32Array(instData), u32 = new Uint32Array(instData);
  packVmInstanceTrsInto({ x: 0, y: 0, z: 0, scale: 1 }, 0, 0, f32, u32, 0);
  packVmInstanceTrsInto({ x: 2, y: 0, z: 1, scale: 1, isStatic: false }, 0, 0, f32, u32, 1);
  assert.equal(u32[0 * VM_INSTANCE_STRIDE_F32 + 14] & VM_INSTANCE_FLAG_DYNAMIC, 0);
  assert.equal(u32[1 * VM_INSTANCE_STRIDE_F32 + 14] & VM_INSTANCE_FLAG_DYNAMIC, VM_INSTANCE_FLAG_DYNAMIC);

  const pool = createVirtualMeshDynamicInstancePool({ instData, baseSlot: 2, capacity: 4, meshCount: 2 });
  const writes = [];
  const mockDev = { queue: { writeBuffer: (_b, off, d) => writes.push({ off, len: d.byteLength }) } };
  const mockGpu = {};

  const dynSlot = pool.spawnInstance({ x: 5, y: 1, z: -2 });
  assert.equal(dynSlot, 2);
  assert.equal(pool.getAnyInstanceTransform(dynSlot).isStatic, false);
  assert.equal(u32[dynSlot * VM_INSTANCE_STRIDE_F32 + 14] & VM_INSTANCE_FLAG_DYNAMIC, VM_INSTANCE_FLAG_DYNAMIC);

  assert.equal(pool.setInstanceStaticFlag(dynSlot, true, mockDev, mockGpu), true);
  assert.equal(pool.getAnyInstanceTransform(dynSlot).isStatic, true);
  assert.equal(u32[dynSlot * VM_INSTANCE_STRIDE_F32 + 14] & VM_INSTANCE_FLAG_DYNAMIC, 0);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].len, VM_INSTANCE_STRIDE_BYTES);

  assert.equal(pool.setInstanceStaticFlag(dynSlot, false, mockDev, mockGpu), true);
  assert.equal(pool.getAnyInstanceTransform(dynSlot).isStatic, false);
  assert.equal(writes.length, 2);
});

test('D190-02: 主太阳 CSM 真动静双层缓存（静态 0 重绘 / 动态仅刷动态层 / 全休眠 0 Shadow DC / 静态标脏 / 4 轮 +0/+0）', () => {
  const mock = createMockWebGpuForCsm();
  const dummy = { getBindGroupLayout: () => ({}) };
  const frameArgs = {
    camPos3: [0, 5, 10], camForward3: [0, -0.2, -1], sunDir3: [0.5, 0.8, 0.3],
    projScale: 800, nearPlane: 0.5, instanceCount: 64, hasDynamicMoving: false,
  };

  for (let round = 0; round < 4; round += 1) {
    mock.writtenFilters.length = 0; mock.passLog.length = 0;
    const csm = createWebGpuVirtualMeshCsm({
      device: mock.device, instanceCullPipeline: dummy, meshesGpu: dummy, instancesGpu: dummy,
      clustersGpu: dummy, verticesGpu: dummy, indicesGpu: dummy, pageTableGpu: dummy,
      boneTexView: dummy, dummyHiZView: dummy, shadowMapSize: 512, enableTimeSlicing: false,
    });
    const bgAfterInit = mock.getCounts().bindGroupCreations;

    // Frame 1: 冷启动重建 3 级联静态层 + 拷贝 + 动态叠加
    csm.renderCascades(mock.makeEncoder(), frameArgs);
    assert.equal(csm.staticRenders, 3); assert.equal(csm.dynamicOnlyRenders, 0); assert.equal(csm.lastRenderedCascades, 3);
    assert.ok(mock.writtenFilters.includes(VM_SHADOW_MOBILITY_FILTER.STATIC_ONLY));
    assert.ok(mock.writtenFilters.includes(VM_SHADOW_MOBILITY_FILTER.DYNAMIC_ONLY));

    // Frames 2..4: 全静止休眠 -> 拷贝与动态 Pass 全跳过，0 Shadow DrawCall！
    for (let f = 0; f < 3; f += 1) {
      const eSleep = mock.makeEncoder();
      csm.renderCascades(eSleep, frameArgs);
      assert.equal(csm.lastRenderedCascades, 0, '休眠帧必须严格 0 Shadow DrawCall');
      assert.equal(eSleep.getStats().drawsThisEnc, 0);
      assert.equal(eSleep.getStats().computeThisEnc, 0);
    }
    assert.equal(csm.staticRenders, 3); assert.equal(csm.fullSkips, 9);

    // Frames 5..8: 仅动态物体移动 -> 静态层 0 重绘，仅执行 copy + DYNAMIC_ONLY(loadOp:'load')
    mock.writtenFilters.length = 0; mock.passLog.length = 0;
    for (let f = 0; f < 4; f += 1) {
      csm.markDynamicDirty();
      csm.renderCascades(mock.makeEncoder(), frameArgs);
      assert.equal(csm.lastRenderedCascades, 3);
    }
    assert.equal(csm.staticRenders, 3, '动态物体移动期间静态缓存层必须严格 0 重绘');
    assert.equal(csm.dynamicOnlyRenders, 12);
    assert.equal(mock.passLog.filter((p) => p.kind === 'static_draw').length, 0);
    assert.equal(mock.passLog.filter((p) => p.kind === 'copy').length, 12);
    assert.equal(mock.passLog.filter((p) => p.kind === 'composite_draw' && p.loadOp === 'load').length, 12);
    assert.ok(mock.writtenFilters.every((m) => m === VM_SHADOW_MOBILITY_FILTER.DYNAMIC_ONLY));

    // Frame 9: 动态体停止后自动恢复休眠 0 Shadow DC
    const eSleep2 = mock.makeEncoder();
    csm.renderCascades(eSleep2, frameArgs);
    assert.equal(csm.lastRenderedCascades, 0); assert.equal(eSleep2.getStats().drawsThisEnc, 0);

    // Frame 10: 编辑器拖动静态体触发 invalidateStaticShadows -> 立即重绘静态层
    csm.invalidateStaticShadows();
    csm.renderCascades(mock.makeEncoder(), frameArgs);
    assert.equal(csm.staticRenders, 6);
    assert.equal(mock.getCounts().bindGroupCreations, bgAfterInit, '稳态必须严格 0 createBindGroup');
    csm.dispose();
  }
  assert.equal(mock.getCounts().liveTextures, 0, '4 轮释放后纹理必须严格 +0/+0');
  assert.equal(mock.getCounts().liveBuffers, 0, '4 轮释放后缓冲必须严格 +0/+0');
});

test('D190-03: WGSL 位掩码过滤 / WebGpuVirtualMeshRenderer <=440L 与漏调修复校验', () => {
  assert.match(WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE, /shadowMobilityFilter/);
  assert.match(WGSL_VIRTUAL_MESH_SHADOW_CULL_COMPUTE, /inst\.idsAndFlags\.z\s*&\s*8u/);
  assert.match(WGSL_CSM_STATIC_DEPTH_COPY_SHADER, /@builtin\(frag_depth\)/);

  const renSrc = readFileSync(path.join(ROOT, 'foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js'), 'utf8');
  assert.ok(renSrc.trimEnd().split(/\r?\n/).length <= 440, 'WebGpuVirtualMeshRenderer.js 超 440L 预算');
  assert.match(renSrc, /csm\.invalidateStaticShadows\(\)/);
  assert.match(renSrc, /csm\.markDynamicDirty\(\)/);
  assert.match(renSrc, /csm\.setStaticDynamicSplit/);
  assert.match(renSrc, /setInstanceStaticFlag/);
});

test('D190-04: docs/Power包的引用说明.md 完整性 + 全改动文件预算/L0纯净/0裸THREE/0空catch/0盘符/0商标词', () => {
  const docPath = path.join(ROOT, 'docs/Power包的引用说明.md');
  assert.equal(existsSync(docPath), true, '缺少 docs/Power包的引用说明.md');
  const docText = readFileSync(docPath, 'utf8');
  const driveRe = /\b[A-Za-z]:\\/;
  const legacyVfxRe = new RegExp(`\\b${['nia', 'gara'].join('')}\\b`, 'i');
  assert.ok(!driveRe.test(docText), 'Power包的引用说明.md 严禁硬编码本地盘符');
  assert.ok(!legacyVfxRe.test(docText), 'Power包的引用说明.md 严禁外部粒子商标词');
  for (const kw of ['refs/PowerXXX/', 'pbrTemplatePrj/Box', 'Box_PostEffects', 'BoxLighting', 'PowerPost', 'PowerLit', 'PowerWater', '已完整吸纳', '尚未吸纳', '合规']) {
    assert.ok(docText.includes(kw), `Power包的引用说明.md 缺少关键章节/条目: ${kw}`);
  }

  const emptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
  const bareThreeRe = /\bTHREE\.[A-Za-z0-9_]+/;
  const files = [
    ['foundation/virtual-mesh/VmWgslCommon.js', 280, true],
    ['foundation/virtual-mesh/VirtualMeshDynamicInstancePool.js', 260, true],
    ['foundation/virtual-mesh/VirtualMeshPbrResolveWgsl.js', 450, true],
    ['foundation/virtual-mesh/WebGpuVirtualMeshCsmStaticLayer.js', 220, true],
    ['foundation/virtual-mesh/WebGpuVirtualMeshCsm.js', 340, true],
    ['foundation/virtual-mesh/WebGpuVirtualMeshRenderer.js', 440, true],
    ['tests/Decision190CsmStaticDynamicSplitAndPowerRef.test.mjs', 240, false],
  ];
  for (const [rel, maxL, isL0] of files) {
    const src = readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.trimEnd().split(/\r?\n/).length;
    assert.ok(lines <= maxL, `${rel} 超 ${maxL}L 预算: ${lines}L`);
    assert.ok(!emptyCatchRe.test(src), `${rel} 含空 catch`);
    assert.ok(!bareThreeRe.test(src), `${rel} 含裸 THREE.*`);
    assert.ok(!driveRe.test(src), `${rel} 含盘符`);
    assert.ok(!legacyVfxRe.test(src), `${rel} 含外部粒子商标词`);
    if (isL0) assert.ok(!/\b(?:document|window)\./.test(src), `L0 ${rel} 禁 DOM`);
  }
});
