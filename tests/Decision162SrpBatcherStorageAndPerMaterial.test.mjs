// Decision162SrpBatcherStorageAndPerMaterial.test.mjs — 决策 #162 专项门禁：独立 Per-Material 持久化池 + WebGPU Storage/firstInstance 零逐物 BindGroup + v1130 三态对照（<=280L）。

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FT_SRP_PER_MATERIAL_DEFAULT_BYTES,
  FT_SRP_PER_MATERIAL_MAX_BYTES,
  FT_SRP_BINDING_MODES,
  WGSL_FT_SRP_SINGLE_OBJECT_SHADER,
  compileSrpMaterialSchema,
  createFtSrpPerMaterialBuffer,
  createFtSrpSingleObjectBatcher,
} from '../rendering/pipeline/FtSrpSingleObjectBatcher.js';
import { FT_PBR_VARIANT_CATALOG } from '../rendering/pbr/FtPbrVariantMatrix.js';
import {
  SRP_SUBMIT_MODES,
  SRP_STATUE_CUSTOM_MATERIAL_SCHEMA,
  registerStatuePerMaterials,
  createWebGpuSubmitProbe,
  applyStatueMaterialHotParam,
} from '../examples/srp-statues/SrpStatuesSubmitBenchmark.js';
import { SRP_VARIANT_BUCKET_META } from '../examples/srp-statues/SrpStatuesSceneBuilder.js';

const ENGINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockGpuAndGl() {
  globalThis.GPUBufferUsage ??= { UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x08 };
  let liveGpu = 0, liveGl = 0;
  const gpuWrites = [], glWrites = [];
  const device = {
    createBuffer: ({ size, usage }) => {
      liveGpu += 1;
      let dead = false;
      const buf = { id: liveGpu, size, usage, destroy: () => { if (!dead) { dead = true; liveGpu -= 1; } } };
      return buf;
    },
    queue: {
      writeBuffer: (buf, dstOffset, _src, _srcOff, byteLength) => gpuWrites.push({ buf, dstOffset, byteLength }),
    },
  };
  const gl = {
    UNIFORM_BUFFER: 0x8a11, DYNAMIC_DRAW: 0x88e8,
    createBuffer: () => { liveGl += 1; return { glId: liveGl }; },
    deleteBuffer: () => { liveGl -= 1; },
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: (_t, dstOffset, _src, _srcFloats, countFloats) => glWrites.push({ dstOffset, byteLength: countFloats * 4 }),
  };
  return { device, gl, gpuWrites, glWrites, getAlive: () => ({ liveGpu, liveGl }) };
}

const SCI_FI_22_FLOAT_SCHEMA = compileSrpMaterialSchema({
  name: 'SciFiEnergyShield22Floats',
  fields: [
    { name: 'baseTint', type: 'vec4', default: [0.3, 0.8, 1.0, 1.0] },
    { name: 'emissiveRgba', type: 'vec4', default: [0.2, 0.9, 1.0, 0.5] },
    { name: 'uvScroll', type: 'vec2', default: [0.1, -0.2] },
    { name: 'hexTiling', type: 'f32', default: 12.0 },
    { name: 'shieldPulse', type: 'f32', default: 1.0 },
    { name: 'fresnelBias', type: 'f32', default: 0.08 },
    { name: 'fresnelPower', type: 'f32', default: 4.0 },
    { name: 'refractIndex', type: 'f32', default: 1.33 },
    { name: 'causticGain', type: 'f32', default: 0.45 },
    { name: 'foamCutoff', type: 'f32', default: 0.62 },
    { name: 'windBend', type: 'f32', default: 0.25 },
    { name: 'subsurfaceTint', type: 'vec3', default: [0.1, 0.7, 0.5] },
    { name: 'layerMaskBits', type: 'u32', default: 7 },
    { name: 'wearRoughness', type: 'f32', default: 0.35 },
  ],
}, FT_SRP_PER_MATERIAL_DEFAULT_BYTES);

describe('Decision #162 · FT-SRPBatcher 独立 Per-Material 持久化池 + WebGPU Storage/firstInstance', () => {
  it('TC-D162-01: FtSrpPerMaterialBuffer 自定义 22 参 Schema(256B/512B)、64 材质合并脏上传、静止 0 B、freeSlots 复用与 4 轮 +0/+0', () => {
    assert.equal(FT_SRP_PER_MATERIAL_DEFAULT_BYTES, 256);
    assert.equal(FT_SRP_PER_MATERIAL_MAX_BYTES, 512);
    assert.ok(SCI_FI_22_FLOAT_SCHEMA.usedFloats >= 22 && SCI_FI_22_FLOAT_SCHEMA.slotBytes === 256);
    assert.throws(() => createFtSrpPerMaterialBuffer({ slotBytes: 24 }), /RangeError|multiple of 16/);
    assert.throws(() => createFtSrpPerMaterialBuffer({ slotBytes: 768 }), /RangeError|multiple of 16/);

    const big512 = createFtSrpPerMaterialBuffer({ slotBytes: 512, initialCapacity: 8 });
    assert.equal(big512.slotBytes, 512);
    assert.equal(big512.slotFloats, 128);
    big512.dispose();

    const env = createMockGpuAndGl();
    for (let round = 0; round < 4; round += 1) {
      env.gpuWrites.length = 0; env.glWrites.length = 0;
      const matPool = createFtSrpPerMaterialBuffer({ device: env.device, gl: env.gl, initialCapacity: 16, slotBytes: 256 });
      for (let m = 0; m < 64; m += 1) {
        const s = matPool.registerMaterial(`sci_mat_${m}`, {
          schema: SCI_FI_22_FLOAT_SCHEMA,
          values: { shieldPulse: 1.0 + m * 0.05, layerMaskBits: m + 1 },
        });
        assert.equal(s, m);
      }
      assert.equal(matPool.flushDirtyRanges(), 64 * 256);
      assert.equal(matPool.lastDirtyRangeCount, 1, '连续 64 材质槽应合并为 1 次上传');
      assert.equal(matPool.flushDirtyRanges(), 0, '静止帧 Per-Material 池必须 0 B 上传');

      env.gpuWrites.length = 0; env.glWrites.length = 0;
      assert.equal(matPool.setMaterialParam('sci_mat_17', 'shieldPulse', 2.75), true);
      assert.equal(matPool.setMaterialParam('sci_mat_17', 'shieldPulse', 2.75), false, '同值写入不得重复标脏');
      assert.equal(matPool.flushDirtyRanges(), 256, '修改单个材质标量必须仅上传 1 槽 256 B');
      assert.deepEqual(env.gpuWrites.map((w) => [w.dstOffset, w.byteLength]), [[17 * 256, 256]]);
      assert.ok(Math.abs(matPool.getMaterialParam('sci_mat_17', 'shieldPulse') - 2.75) < 1e-5);
      assert.equal(matPool.getMaterialParam('sci_mat_17', 'layerMaskBits'), 18);

      // 连续 3 槽 (30,31,32 跨 32-bit 词) + 远端孤槽 60 -> 精确 2 段脏区间
      matPool.setMaterialParam('sci_mat_30', 'causticGain', 0.9);
      matPool.setMaterialParam('sci_mat_31', 'causticGain', 0.9);
      matPool.setMaterialParam('sci_mat_32', 'causticGain', 0.9);
      matPool.setMaterialParam('sci_mat_60', 'windBend', 0.8);
      assert.equal(matPool.flushDirtyRanges(), 4 * 256);
      assert.equal(matPool.lastDirtyRangeCount, 2);

      // freeSlots 100% 复用，不膨胀 highWaterSlot
      const hwBefore = matPool.highWaterSlot;
      for (let k = 0; k < 10; k += 1) assert.equal(matPool.removeMaterial(`sci_mat_${k}`), true);
      assert.equal(matPool.freeSlotCount, 10);
      for (let k = 0; k < 10; k += 1) matPool.registerMaterial(`reused_mat_${k}`, { schema: SCI_FI_22_FLOAT_SCHEMA });
      assert.equal(matPool.highWaterSlot, hwBefore, '回收材质槽必须 100% 复用');

      matPool.dispose();
      assert.deepEqual(env.getAlive(), { liveGpu: 0, liveGl: 0 }, `第 ${round + 1} 轮显存必须严格 +0/+0`);
    }
  });

  it('TC-D162-02: 2,000 异构物体 × 64 材质在 WebGPU storage_first_instance 下 pipelineSwitches<=6、perObjectBindGroupCalls===0、firstInstance===slot', () => {
    assert.ok(WGSL_FT_SRP_SINGLE_OBJECT_SHADER.includes('@group(0) @binding(1) var<storage, read> uSrpObjects'));
    assert.ok(WGSL_FT_SRP_SINGLE_OBJECT_SHADER.includes('@group(0) @binding(2) var<storage, read> uSrpMaterials'));
    assert.ok(WGSL_FT_SRP_SINGLE_OBJECT_SHADER.includes('@builtin(instance_index) instIdx : u32'));
    assert.ok(WGSL_FT_SRP_SINGLE_OBJECT_SHADER.includes('uSrpMaterials[obj.materialSlot]'));

    const env = createMockGpuAndGl();
    const batcher = createFtSrpSingleObjectBatcher({ device: env.device, gl: env.gl, initialCapacity: 2048, cullDistance: 2000 });
    for (let m = 0; m < 64; m += 1) {
      batcher.registerMaterial(`sci_mat_${m}`, { schema: SCI_FI_22_FLOAT_SCHEMA, values: { hexTiling: 4 + m } });
    }
    const geos = Array.from({ length: 8 }, (_, i) => ({ id: `g_${i}`, indexCount: 72 + i * 12 }));
    const mats = Array.from({ length: 6 }, (_, i) => ({ id: `v_${i}`, pipeline: { vIdx: i }, userData: { ftShaderVariantKey: FT_PBR_VARIANT_CATALOG[i].variantKey } }));

    const list = Array.from({ length: 2000 }, (_, i) => ({
      itemId: `o_${i}`, x: (i % 50) * 2, y: 0, z: -Math.floor(i / 50) * 2,
      geometry: geos[i % 8], material: mats[(i * 5 + 1) % 6],
      materialId: `sci_mat_${i % 64}`, materialKey: `sci_mat_${i % 64}`,
    }));
    batcher.setInstances(list);

    // 验证 Per-Object 尾槽 u32 精确写入对应 materialSlot
    const u32View = batcher.perObjectBuffer.getUint32View();
    for (const idx of [0, 17, 63, 64, 1999]) {
      assert.equal(u32View[idx * 64 + 35], idx % 64, `slot #${idx} materialSlot 写入应精确等于 ${idx % 64}`);
    }

    batcher.update({ position: { x: 50, y: 10, z: -40 } }, { enableFrustum: false });
    const idleSt = batcher.update({ position: { x: 50, y: 10, z: -40 } }, { enableFrustum: false });
    assert.equal(idleSt.dirtyUploadBytes, 0, '静止帧 Per-Object 上传必须 0 B');
    assert.equal(idleSt.perMaterialDirtyUploadBytes, 0, '静止帧 Per-Material 上传必须 0 B');
    assert.equal(idleSt.materialSlotCount, 64);

    // 默认 WebGPU storage_first_instance 提交：每活跃桶仅 1 setPipeline + 1 setBindGroup(0)，逐物 BindGroup === 0，firstInstance === slot
    const seenFirstInst = new Set();
    let pipeCalls = 0, bucketBg0Calls = 0, perObjBg0Calls = 0, draws = 0;
    const storagePass = {
      setPipeline: () => { pipeCalls += 1; },
      setBindGroup: (idx, _bg, dyn) => {
        if (idx === 0) { if (dyn && dyn.length > 0) perObjBg0Calls += 1; else bucketBg0Calls += 1; }
      },
      setVertexBuffer: () => {}, setIndexBuffer: () => {},
      drawIndexed: (_ic, instCnt, _fi, _bv, firstInstance) => {
        assert.equal(instCnt, 1); seenFirstInst.add(firstInstance); draws += 1;
      },
      draw: (_vc, _ic, _fv, firstInstance) => { seenFirstInst.add(firstInstance); draws += 1; },
    };
    const encStorage = batcher.encodeWebGpuPass(storagePass, { storageBindGroup: { ssboBg: true } });
    assert.equal(encStorage.bindingMode, FT_SRP_BINDING_MODES.STORAGE_FIRST_INSTANCE);
    assert.equal(pipeCalls, 6);
    assert.equal(bucketBg0Calls, 6, '每活跃桶仅允许调用 1 次桶级 setBindGroup(0)');
    assert.equal(perObjBg0Calls, 0, 'storage_first_instance 模式下逐物 setBindGroup(0) 必须严格为 0');
    assert.equal(encStorage.perObjectBindGroupCalls, 0);
    assert.equal(draws, 2000);
    assert.equal(seenFirstInst.size, 2000, '2,000 次 drawIndexed 必须通过 firstInstance 精确覆盖全部 0..1999 槽');

    // 修改单材质标量：仅 Per-Material 局部上传 256 B，Per-Object 仍为 0 B
    batcher.setMaterialParam('sci_mat_17', 'shieldPulse', 3.5);
    const matDirtySt = batcher.update({ position: { x: 50, y: 10, z: -40 } }, { enableFrustum: false });
    assert.equal(matDirtySt.dirtyUploadBytes, 0);
    assert.equal(matDirtySt.perMaterialDirtyUploadBytes, 256);

    // 兼容回退 dynamic_offset 模式：每物体传入 256B 对齐动态偏移、firstInstance === 0
    let dynBgCalls = 0, dynNonZeroFirstInst = 0;
    const dynPass = {
      setPipeline: () => {}, setVertexBuffer: () => {}, setIndexBuffer: () => {},
      setBindGroup: (idx, _bg, dyn) => { if (idx === 0 && dyn?.length) { assert.equal(dyn[0] % 256, 0); dynBgCalls += 1; } },
      drawIndexed: (_ic, _cnt, _fi, _bv, firstInstance) => { if (firstInstance !== 0) dynNonZeroFirstInst += 1; },
      draw: (_vc, _cnt, _fv, firstInstance) => { if (firstInstance !== 0) dynNonZeroFirstInst += 1; },
    };
    const encDyn = batcher.encodeWebGpuPass(dynPass, {
      perFrameBindGroup: { dynBg: true }, bindingMode: FT_SRP_BINDING_MODES.DYNAMIC_OFFSET,
    });
    assert.equal(encDyn.perObjectBindGroupCalls, 2000);
    assert.equal(dynBgCalls, 2000);
    assert.equal(dynNonZeroFirstInst, 0);

    batcher.dispose();
    assert.deepEqual(env.getAlive(), { liveGpu: 0, liveGl: 0 });
  });

  it('TC-D162-03: v1130 三态对比探针 + 20 参 Per-Material 热调 + 全部新增/改动文件工程卫生红线', () => {
    assert.ok(SRP_STATUE_CUSTOM_MATERIAL_SCHEMA.usedFloats >= 20);
    const batcher = createFtSrpSingleObjectBatcher({ initialCapacity: 64, cullDistance: 1000 });
    registerStatuePerMaterials(batcher, SRP_VARIANT_BUCKET_META);
    batcher.setInstances(Array.from({ length: 30 }, (_, i) => ({
      itemId: `s_${i}`, variantIndex: i % 6, materialId: `mat_bucket_${i % 6}`, materialKey: `mat_bucket_${i % 6}`,
    })));
    batcher.update(null, { enableFrustum: false });

    const probe = createWebGpuSubmitProbe();
    const pStor = probe.sample(batcher, SRP_SUBMIT_MODES.STORAGE_FIRST_INSTANCE, 29, 30);
    assert.equal(pStor.setPipelineCalls, 6);
    assert.equal(pStor.bucketBindGroup0Calls, 6);
    assert.equal(pStor.perObjectBindGroupCalls, 0);
    assert.equal(pStor.firstInstanceActive, true);
    const pDyn = probe.sample(batcher, SRP_SUBMIT_MODES.DYNAMIC_OFFSET, 29, 30);
    assert.equal(pDyn.perObjectBindGroupCalls, 30);

    const mockMats = SRP_VARIANT_BUCKET_META.map(() => ({ uniforms: { uCustomRimBoost: { value: 0.22 }, uCustomEmissiveBoost: { value: 0 } } }));
    assert.equal(applyStatueMaterialHotParam(batcher, mockMats, 2, 'emissiveBoost', 0.85), true);
    assert.equal(mockMats[2].uniforms.uCustomEmissiveBoost.value, 0.85);
    assert.equal(batcher.flushMaterialDirtyRanges(), 256);
    batcher.dispose();

    const htmlSrc = fs.readFileSync(path.join(ENGINE_ROOT, 'examples/v1130-ft-srp-batcher-statues-demo.html'), 'utf8');
    for (const tok of ['storage_first_instance', 'dynamic_offset', 'legacy_scattered', 'sel-mat-bucket', 'rng-mat-rim', 'rng-mat-emissive']) {
      assert.ok(htmlSrc.includes(tok), `v1130 缺少三态/材质热调控件: ${tok}`);
    }

    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    const reInnerHtml = new RegExp('\\.' + 'innerHTML\\b');
    const budgets = [
      ['rendering/pipeline/FtSrpPerMaterialBuffer.js', 260, true, false],
      ['rendering/pipeline/FtSrpPerObjectBuffer.js', 320, true, false],
      ['rendering/pipeline/FtSrpSingleObjectBatcher.js', 380, true, false],
      ['examples/srp-statues/SrpStatuesSubmitBenchmark.js', 140, false, true],
      ['examples/srp-statues/SrpStatuesShaderMaterials.js', 270, false, true],
      ['examples/srp-statues/SrpStatuesDemoRuntime.js', 310, false, true],
      ['examples/v1130-ft-srp-batcher-statues-demo.html', 420, false, true],
      ['tests/Decision162SrpBatcherStorageAndPerMaterial.test.mjs', 280, false, false],
    ];
    for (const [rel, maxL, isL3, checkEmoji] of budgets) {
      const src = fs.readFileSync(path.join(ENGINE_ROOT, rel), 'utf8');
      const lines = src.split(/\r?\n/).length;
      assert.ok(lines <= maxL, `${rel} 超出行预算: ${lines}L > ${maxL}L`);
      assert.equal(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(src), false, `${rel} 含空 catch`);
      assert.equal(/(?:file:\/\/\/[A-Za-z]:|\b[A-Za-z]:\\)/.test(src), false, `${rel} 含盘符`);
      assert.equal(reInnerHtml.test(src), false, `${rel} 严禁动态 HTML 注入`);
      if (isL3) assert.doesNotMatch(src, /from\s+['"][^'"]*(?:editor|mcp)\//, `L3 ${rel} 严禁反向导入 editor/mcp`);
      if (checkEmoji) assert.equal(emojiRe.test(src), false, `${rel} 严禁 Emoji`);
    }
  });
});
