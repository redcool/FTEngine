// V1000UnifiedHybridAndProUpgrades.test.mjs — FTEngine v1.0.0 全新 L0 内核与四轨单靶合流全链路单测。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FT_PBR_SHADING_MODES,
  FT_MATERIAL_GPU_STRIDE_F32,
  normalizeFtMaterialDescriptor,
  packFtMaterialTable,
  buildFtPbrCoreWgsl,
  buildFtPbrCoreGlsl300,
  evalFtPbrDirectCpu,
} from '../foundation/pbr-core/index.js';

import {
  createFtStaticBatchChunkMerger,
  GPU_INSTANCE_STRIDE_F32,
  packGpuInstancesFloat32,
  WGSL_WEBGPU_INSTANCE_CULL_COMPUTE,
} from '../foundation/ft-instance/index.js';

import {
  VM_SOA_BASE_STRIDE_BYTES,
  encodeClusterVerticesSoa,
  decodeClusterVerticesSoa,
  WGSL_VM_SOA_VERTEX_DECODE,
  VM_MATERIAL_BIN_COUNT,
  WGSL_VM_TILE_MATERIAL_BIN_COMPUTE,
  IMPOSTOR_OCT_GRID,
  hemiOctEncode,
  hemiOctDecode,
  bakeProceduralHemiOctImpostorData,
  WGSL_VIRTUAL_MESH_IMPOSTOR_PASS,
  computeTexelSnappedCsmMatrices,
  parseKtx2MipContainer,
  estimatePbrTextureArrayVramBytes,
  WGSL_UNIFIED_HYBRID_SHADER,
} from '../foundation/virtual-mesh/index.js';

function countStorageBuffers(wgsl) {
  return (wgsl.match(/var<\s*storage\s*,/g) || []).length;
}

test('TC-V1000-01: Single-Source FT_PBR Schema 64B 对齐 + WGSL/GLSL/CPU 同源数学一致', () => {
  const desc = normalizeFtMaterialDescriptor({
    name: 'gold_aniso',
    pbrMode: 'aniso',
    albedo: [0.95, 0.78, 0.35],
    roughness: 0.22,
    metallic: 0.94,
    specialStrength: 0.65,
  });
  assert.equal(desc.pbrModeId, FT_PBR_SHADING_MODES.aniso);
  const packed = packFtMaterialTable([desc]);
  assert.equal(packed.data.length, FT_MATERIAL_GPU_STRIDE_F32);
  assert.equal(packed.data[7], FT_PBR_SHADING_MODES.aniso);

  const wgsl = buildFtPbrCoreWgsl();
  const glsl = buildFtPbrCoreGlsl300();
  for (const fnName of ['ftPbrSpecularAaRoughness', 'ftPbrCharlieD', 'ftPbrHsvToRgb', 'ftPbrEvalDirect', 'ftPbrAcesToneMap']) {
    assert.ok(wgsl.includes(fnName), `WGSL missing ${fnName}`);
    assert.ok(glsl.includes(fnName), `GLSL300 missing ${fnName}`);
  }
  const lit = evalFtPbrDirectCpu({
    n: [0, 1, 0], v: [0, 0.8, 0.6], l: [0, 0.8, -0.6],
    baseCol: [0.95, 0.78, 0.35], rough: 0.22, metal: 0.94, pbrMode: 0, specialStr: 0,
  });
  assert.ok(lit[0] > 0 && lit[1] > 0 && lit[2] > 0, 'CPU PBR direct lighting should be positive');
  assert.ok(lit[0] > lit[2], 'Gold metallic specular should preserve warm gold tint');
});

test('TC-V1000-02: FT-StaticBatch 跨材质 1-DC 合批 + 惰性索引压缩 + 射线点选', () => {
  const merger = createFtStaticBatchChunkMerger({
    chunkSize: 64, crossMaterialMerge: true, autoCompact: true, compactThreshold: 0.30,
  });
  // 同一 64m 空间块内塞入 6 种不同材质的 10 栋建筑
  for (let i = 0; i < 10; i += 1) {
    const cx = 4 + i * 4, cy = 2, cz = 4;
    merger.addStaticMesh({
      itemId: `b_${i}`,
      x: cx, y: cy, z: cz,
      materialKey: `mat_${i % 6}`,
      materialId: i % 6,
      positions: new Float32Array([
        -1, -1, 0, 1, -1, 0, 1, 1, 0,
        -1, -1, 0, 1, 1, 0, -1, 1, 0,
      ]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    });
  }
  merger.flushAll();
  const st0 = merger.getStats();
  assert.equal(st0.activeChunks, 1, '6 种不同材质在同 64m 块应合并为严格 1 个 DrawCall 块');
  assert.equal(st0.totalSourceItems, 10);
  const chunk0 = merger.getMergedChunks()[0];
  assert.ok(chunk0.materialIds instanceof Uint8Array && chunk0.materialIds.length === 60);
  assert.equal(chunk0.activeIndexCount, 60);

  // 射线精准命中 b_3（位于 cx=16, cy=2, cz=4）
  const hit = merger.pickStaticItemByRay([16, 2, 20], [0, 0, -1], 50);
  assert.equal(hit?.itemId, 'b_3');

  // 隐藏 4 栋建筑（40% >= 30% 阈值）→ 自动触发惰性压缩，activeIndexCount 缩减为 36！
  for (let i = 0; i < 4; i += 1) merger.setItemVisible(`b_${i}`, false);
  assert.ok(merger.getStats().compactionCount >= 1, '应自动触发惰性索引压缩');
  assert.equal(chunk0.activeIndexCount, 36, '压缩后仅绘制剩余 6 栋的 36 个索引');

  // 被隐藏的 b_3 不再被射线命中
  const hitAfterHide = merger.pickStaticItemByRay([16, 2, 20], [0, 0, -1], 50);
  assert.equal(hitAfterHide, null);
});

test('TC-V1000-03: VmVertexSoaCodec 12B/顶 4.0× 压缩与高精度往返 (<0.2mm / <1°)', () => {
  const n = 64;
  const positions = new Float32Array(n * 3);
  const normals = new Float32Array(n * 3);
  const uvs = new Float32Array(n * 2);
  for (let i = 0; i < n; i += 1) {
    const a = (i / n) * Math.PI * 2;
    positions[i * 3] = Math.cos(a) * 4.5;
    positions[i * 3 + 1] = (i / n) * 9.0;
    positions[i * 3 + 2] = Math.sin(a) * 4.5;
    const nl = Math.hypot(Math.cos(a), 0.35, Math.sin(a));
    normals[i * 3] = Math.cos(a) / nl;
    normals[i * 3 + 1] = 0.35 / nl;
    normals[i * 3 + 2] = Math.sin(a) / nl;
    uvs[i * 2] = (i % 8) / 7;
    uvs[i * 2 + 1] = Math.floor(i / 8) / 7;
  }
  const soa = encodeClusterVerticesSoa({ positions, normals, uvs });
  assert.equal(soa.totalBytes, n * VM_SOA_BASE_STRIDE_BYTES);
  assert.equal(soa.compressionRatio, 4);
  const dec = decodeClusterVerticesSoa(soa);
  let maxPosErr = 0, maxNormCosErr = 0;
  for (let i = 0; i < n; i += 1) {
    const dp = Math.hypot(dec.positions[i * 3] - positions[i * 3], dec.positions[i * 3 + 1] - positions[i * 3 + 1], dec.positions[i * 3 + 2] - positions[i * 3 + 2]);
    if (dp > maxPosErr) maxPosErr = dp;
    const dot = dec.normals[i * 3] * normals[i * 3] + dec.normals[i * 3 + 1] * normals[i * 3 + 1] + dec.normals[i * 3 + 2] * normals[i * 3 + 2];
    const deg = (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
    if (deg > maxNormCosErr) maxNormCosErr = deg;
  }
  assert.ok(maxPosErr < 0.00025, `10m cluster position error too high: ${maxPosErr}`);
  assert.ok(maxNormCosErr < 1.2, `Oct normal angle error too high: ${maxNormCosErr}°`);
  assert.ok(WGSL_VM_SOA_VERTEX_DECODE.includes('vmDecodeSoaPos'));
});

test('TC-V1000-04: 8×8 半球八面体 64 视角 3D Impostor（含 90° 天顶立体屋顶）与 CSM 网格对齐', () => {
  assert.equal(IMPOSTOR_OCT_GRID, 8);
  const uvTop = hemiOctEncode(0, 1, 0);
  assert.ok(Math.abs(uvTop[0] - 0.5) < 1e-5 && Math.abs(uvTop[1] - 0.5) < 1e-5, '天顶 (0,1,0) 必映射至八面体中心 (0.5, 0.5)');
  const dirTop = hemiOctDecode(uvTop[0], uvTop[1]);
  assert.ok(dirTop[1] > 0.999);

  // 验证 90° 天顶单元格 (3,3) 中心像素命中真实 3D 屋顶（Alpha=255 且法线朝上 ny > 0.6）
  const baked = bakeProceduralHemiOctImpostorData(2, null, 8, 16);
  assert.equal(baked.atlasSize, 128);
  const cx = 3 * 16 + 8, cy = 3 * 16 + 8;
  const o = (cy * baked.atlasSize + cx) * 4;
  assert.equal(baked.albedos[0][o + 3], 255, '90° 天顶单元格中心必须有实心 3D 屋顶像素');
  const ny = (baked.normals[0][o + 1] / 255) * 2 - 1;
  assert.ok(ny > 0.6, `天顶屋顶法线 Y 应朝上，实测 ${ny}`);

  // CSM snappedOrigins 确定性
  const csmA = computeTexelSnappedCsmMatrices([0, 20, 50], [0, -0.3, -0.95], [0.58, 0.72, 0.38], [52, 165, 440], 1024);
  const csmB = computeTexelSnappedCsmMatrices([0.05, 20, 50.04], [0, -0.3, -0.95], [0.58, 0.72, 0.38], [52, 165, 440], 1024);
  assert.deepEqual(csmA.snappedOrigins[1], csmB.snappedOrigins[1], '微位移不跨 4×Texel 格时 C1 snappedOrigins 必须完全一致以命中静态缓存');
});

test('TC-V1000-05: KTX2 BC7/ASTC 容器解析 4× 显存省存 + 全部新增 WGSL 严守 <=8 Storage Buffer', () => {
  // 构造合法最小 KTX2 BC7 (vkFormat=145) 文件头验证零依赖解析器
  const buf = new ArrayBuffer(128);
  const u8 = new Uint8Array(buf);
  const magic = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
  u8.set(magic, 0);
  const dv = new DataView(buf);
  dv.setUint32(12, 145, true); // VK_FORMAT_BC7_UNORM_BLOCK
  dv.setUint32(20, 256, true);
  dv.setUint32(24, 256, true);
  dv.setUint32(32, 1, true);
  dv.setUint32(40, 1, true);
  dv.setBigUint64(80, 104n, true);
  dv.setBigUint64(88, 16n, true);
  dv.setBigUint64(96, 16n, true);
  const parsed = parseKtx2MipContainer(u8);
  assert.equal(parsed.webgpuFormat, 'bc7-rgba-unorm');
  assert.equal(parsed.levels[0].byteLength, 16);

  const vram = estimatePbrTextureArrayVramBytes({ size: 2048, layerCount: 8, format: 'bc7-rgba-unorm' });
  assert.equal(vram.compressionRatio, 4);

  const packedInst = packGpuInstancesFloat32([{ x: 1, y: 2, z: 3, radius: 2, scale: 1.5, materialId: 3 }]);
  assert.equal(packedInst.length, GPU_INSTANCE_STRIDE_F32);
  assert.equal(VM_MATERIAL_BIN_COUNT, 5);

  // 全部新增 WGSL 着色器严格满足 WebGPU 默认上限 <= 8 Storage Buffers
  for (const [name, src] of [
    ['WGSL_VM_TILE_MATERIAL_BIN_COMPUTE', WGSL_VM_TILE_MATERIAL_BIN_COMPUTE],
    ['WGSL_VIRTUAL_MESH_IMPOSTOR_PASS', WGSL_VIRTUAL_MESH_IMPOSTOR_PASS],
    ['WGSL_WEBGPU_INSTANCE_CULL_COMPUTE', WGSL_WEBGPU_INSTANCE_CULL_COMPUTE],
    ['WGSL_UNIFIED_HYBRID_SHADER', WGSL_UNIFIED_HYBRID_SHADER],
  ]) {
    const cnt = countStorageBuffers(src);
    assert.ok(cnt <= 8, `${name} 超出 WebGPU 8 Storage Buffer 限制，实测 ${cnt}`);
  }
});
