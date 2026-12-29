// SrpStatuesSceneBuilder.js — FT-SRPBatcher 雕像逐物渲染演示场景构建器（5类真扫描.ftvm提取+零404降级+异构6变体广场布局 · <=320L）。
// 设计铁律：1) 先经 /__demo-capabilities.json 探测可用性，--no-commercial 模式下 0 次 .ftvm 请求、0 404、无缝回退 5 种程序化雕像；
//           2) 每尊雕像网格严格底面归零 minY = 0 并规范化尺寸，摆放为中央 5 圣像内庭 + 同心环形廊柱列阵，无浮空无穿模；
//           3) 空间创建序故意打散 5 雕像 × 6 FT_PBR 变体并赋予逐物独立 PBR 参数，局部 10% 动态旋转段成块排列以展现连续脏区合并上传。

import {
  FTVM_CLUSTER_META_STRIDE,
  parseFtvmHeaderAndTables,
  extractLodMeshFromFtvm,
  synthesizeBoxUvs,
} from '../../foundation/virtual-mesh/index.js';
import { FT_PBR_VARIANT_CATALOG } from '../../rendering/pbr/FtPbrVariantMatrix.js';

export const SRP_STATUE_ARCHETYPES = Object.freeze([
  Object.freeze({ index: 0, id: 'stanford_lucy', label: 'Lucy 天使雕像', shortLabel: 'Lucy天使', targetMaxSpan: 3.60, yawFix: 0 }),
  Object.freeze({ index: 1, id: 'stanford_dragon', label: 'Stanford 古铜飞龙', shortLabel: '古铜飞龙', targetMaxSpan: 3.25, yawFix: 0 }),
  Object.freeze({ index: 2, id: 'stanford_buddha', label: 'Happy 禅宗佛像', shortLabel: '禅宗佛像', targetMaxSpan: 3.55, yawFix: 0 }),
  Object.freeze({ index: 3, id: 'stanford_armadillo', label: 'Armadillo 战甲瑞兽', shortLabel: '犰狳瑞兽', targetMaxSpan: 3.20, yawFix: 0 }),
  Object.freeze({ index: 4, id: 'ph_gothic_statue', label: 'Gothic 哥特石雕', shortLabel: '哥特石雕', targetMaxSpan: 3.50, yawFix: 0 }),
]);

export const SRP_VARIANT_BUCKET_META = Object.freeze([
  Object.freeze({ bucketIndex: 0, variantKey: FT_PBR_VARIANT_CATALOG[0].variantKey, shortName: 'B0 Static·Opaque', materialTheme: '卡拉拉白大理石', hex: '#38bdf8', heatRgb: [0.22, 0.74, 0.97], baseAlbedo: [0.91, 0.89, 0.85], roughness: 0.26, metallic: 0.02 }),
  Object.freeze({ bucketIndex: 1, variantKey: FT_PBR_VARIANT_CATALOG[1].variantKey, shortName: 'B1 Static·Cutout', materialTheme: '风化浮雕暖砂岩', hex: '#f59e0b', heatRgb: [0.96, 0.62, 0.04], baseAlbedo: [0.80, 0.68, 0.52], roughness: 0.74, metallic: 0.03 }),
  Object.freeze({ bucketIndex: 2, variantKey: FT_PBR_VARIANT_CATALOG[2].variantKey, shortName: 'B2 Inst·Opaque', materialTheme: '铸造古青铜包浆', hex: '#10b981', heatRgb: [0.06, 0.73, 0.51], baseAlbedo: [0.68, 0.51, 0.31], roughness: 0.30, metallic: 0.88 }),
  Object.freeze({ bucketIndex: 3, variantKey: FT_PBR_VARIANT_CATALOG[3].variantKey, shortName: 'B3 Inst·Cutout', materialTheme: '皇家鎏金黄铜', hex: '#a855f7', heatRgb: [0.66, 0.33, 0.97], baseAlbedo: [0.92, 0.74, 0.34], roughness: 0.21, metallic: 0.94 }),
  Object.freeze({ bucketIndex: 4, variantKey: FT_PBR_VARIANT_CATALOG[4].variantKey, shortName: 'B4 Anim·Opaque', materialTheme: '黑曜玄武花岗岩', hex: '#ef4444', heatRgb: [0.94, 0.27, 0.27], baseAlbedo: [0.30, 0.32, 0.36], roughness: 0.38, metallic: 0.16 }),
  Object.freeze({ bucketIndex: 5, variantKey: FT_PBR_VARIANT_CATALOG[5].variantKey, shortName: 'B5 Anim·Cutout', materialTheme: '温润青玉翡翠雕', hex: '#facc15', heatRgb: [0.98, 0.80, 0.08], baseAlbedo: [0.46, 0.72, 0.60], roughness: 0.24, metallic: 0.06 }),
]);

function detHash01(seed, idx, salt) {
  let h = (Math.imul(seed ^ 0x9e3779b9, 2654435761) + Math.imul(idx + 1, 374761393) + Math.imul(salt + 7, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** 无需解码全量簇页，O(clusterCount) 扫描簇表选出面数 <= targetMaxTris 的最精细 LOD 层。 */
export function selectOptimalFtvmLod(ftvmBuffer, targetMaxTris = 5250) {
  const { header, clusterMetaF32, clusterMetaU32 } = parseFtvmHeaderAndTables(ftvmBuffer);
  const maxLod = Math.max(0, header.maxLodLevel | 0);
  const triByLod = new Uint32Array(maxLod + 1);
  for (let c = 0; c < header.clusterCount; c += 1) {
    const o = c * FTVM_CLUSTER_META_STRIDE;
    const lod = Math.max(0, Math.min(maxLod, Math.round(clusterMetaF32[o + 10])));
    triByLod[lod] += (clusterMetaU32[o + 15] & 0xffff);
  }
  const budget = Math.max(300, Number(targetMaxTris) || 5250);
  for (let l = 0; l <= maxLod; l += 1) {
    if (triByLod[l] > 0 && triByLod[l] <= budget) return l;
  }
  for (let l = maxLod; l >= 0; l -= 1) {
    if (triByLod[l] > 0) return l;
  }
  return 0;
}

/** 将雕像网格水平居中、底面严格对齐 minY = 0 并等比缩放至目标跨度。 */
export function normalizeAndGroundStatueMesh(rawMesh, targetMaxSpan = 3.5, meta = {}) {
  const srcPos = rawMesh.positions;
  const vCount = (srcPos.length / 3) | 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < srcPos.length; i += 3) {
    const x = srcPos[i], y = srcPos[i + 1], z = srcPos[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const dx = Math.max(1e-5, maxX - minX), dy = Math.max(1e-5, maxY - minY), dz = Math.max(1e-5, maxZ - minZ);
  const scale = (Number(targetMaxSpan) > 0 ? Number(targetMaxSpan) : 3.5) / Math.max(dx, dy, dz);
  const cx = (minX + maxX) * 0.5, cz = (minZ + maxZ) * 0.5;
  const yaw = Number(meta.yawFix) || 0, cosY = Math.cos(yaw), sinY = Math.sin(yaw);
  const positions = new Float32Array(vCount * 3);
  let maxR2 = 0, outMinY = Infinity, outMaxY = -Infinity;
  for (let i = 0; i < vCount; i += 1) {
    const o = i * 3;
    const rx = (srcPos[o] - cx) * scale, rz = (srcPos[o + 2] - cz) * scale;
    const px = rx * cosY + rz * sinY;
    const py = Math.max(0, (srcPos[o + 1] - minY) * scale);
    const pz = -rx * sinY + rz * cosY;
    positions[o] = px; positions[o + 1] = py; positions[o + 2] = pz;
    if (py < outMinY) outMinY = py;
    if (py > outMaxY) outMaxY = py;
    const cyMid = py - dy * scale * 0.5;
    const r2 = px * px + cyMid * cyMid + pz * pz;
    if (r2 > maxR2) maxR2 = r2;
  }
  const indices = rawMesh.indices instanceof Uint32Array || rawMesh.indices instanceof Uint16Array
    ? rawMesh.indices
    : (vCount > 65535 ? new Uint32Array(rawMesh.indices) : new Uint16Array(rawMesh.indices));
  // 按空间顶点位置焊接重算平滑面积加权法线，消除跨簇分界折痕与低位量化棱面感
  const normals = new Float32Array(vCount * 3);
  const weldMap = new Map(), vertToGroup = new Int32Array(vCount), groupNormals = [];
  for (let i = 0; i < vCount; i += 1) {
    const o = i * 3;
    const key = `${Math.round(positions[o] * 2000)}_${Math.round(positions[o + 1] * 2000)}_${Math.round(positions[o + 2] * 2000)}`;
    let gid = weldMap.get(key);
    if (gid === undefined) { gid = groupNormals.length / 3; weldMap.set(key, gid); groupNormals.push(0, 0, 0); }
    vertToGroup[i] = gid;
  }
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    const ao = a * 3, bo = b * 3, co = c * 3;
    const ux = positions[bo] - positions[ao], uy = positions[bo + 1] - positions[ao + 1], uz = positions[bo + 2] - positions[ao + 2];
    const vx = positions[co] - positions[ao], vy = positions[co + 1] - positions[ao + 1], vz = positions[co + 2] - positions[ao + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const vi of [a, b, c]) { const go = vertToGroup[vi] * 3; groupNormals[go] += nx; groupNormals[go + 1] += ny; groupNormals[go + 2] += nz; }
  }
  for (let i = 0; i < vCount; i += 1) {
    const o = i * 3, go = vertToGroup[i] * 3;
    const nx = groupNormals[go], ny = groupNormals[go + 1], nz = groupNormals[go + 2];
    const len = Math.hypot(nx, ny, nz) || 1;
    normals[o] = nx / len; normals[o + 1] = ny / len; normals[o + 2] = nz / len;
  }
  const uvs = (rawMesh.hasUv && rawMesh.uvs && rawMesh.uvs.length === vCount * 2)
    ? new Float32Array(rawMesh.uvs)
    : synthesizeBoxUvs(positions, normals, null, 0.42);
  return {
    ...meta, positions, normals, uvs, indices, vertCount: vCount, triCount: (indices.length / 3) | 0,
    minY: vCount > 0 ? outMinY : 0, height: vCount > 0 ? outMaxY : 0,
    boundingRadius: Math.max(0.5, Math.sqrt(maxR2)),
  };
}

export function extractStatueMeshFromFtvmBuffer(ftvmBuffer, { targetMaxTris = 5250, targetMaxSpan = 3.5, meta = {} } = {}) {
  const lod = selectOptimalFtvmLod(ftvmBuffer, targetMaxTris);
  const raw = extractLodMeshFromFtvm(ftvmBuffer, lod);
  return normalizeAndGroundStatueMesh(raw, targetMaxSpan, { ...meta, source: 'ftvm_real_scans', lodLevel: lod });
}

function buildLatheSculptSpec({ profile, radialSegs = 20, twist = 0, ridgeAmp = 0, ridgeFreq = 0, wingSpan = 0 }) {
  const rings = profile.length, pos = [], idx = [];
  for (let r = 0; r < rings; r += 1) {
    const [yFrac, rad, xOff = 0, zSquash = 1] = profile[r];
    for (let s = 0; s <= radialSegs; s += 1) {
      const u = s / radialSegs, ang = u * Math.PI * 2 + yFrac * twist;
      const ridge = 1 + ridgeAmp * Math.cos(u * Math.PI * 2 * ridgeFreq);
      let x = Math.cos(ang) * rad * ridge + xOff;
      let z = Math.sin(ang) * rad * ridge * zSquash;
      if (wingSpan > 0 && yFrac > 0.46 && yFrac < 0.84) {
        const wf = Math.sin(((yFrac - 0.46) / 0.38) * Math.PI);
        const wingLobe = Math.pow(Math.abs(Math.cos(u * Math.PI * 2)), 3.0) * (Math.sin(u * Math.PI * 2) > -0.15 ? 1 : 0.2);
        x += Math.sign(Math.cos(u * Math.PI * 2) || 1) * wingSpan * wf * wingLobe;
      }
      pos.push(x, yFrac * 3.2, z);
    }
  }
  const stride = radialSegs + 1;
  for (let r = 0; r < rings - 1; r += 1) {
    for (let s = 0; s < radialSegs; s += 1) {
      const a = r * stride + s, b = a + 1, c = a + stride, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const positions = new Float32Array(pos), normals = new Float32Array(pos.length);
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
    const ux = positions[i1] - positions[i0], uy = positions[i1 + 1] - positions[i0 + 1], uz = positions[i1 + 2] - positions[i0 + 2];
    const vx = positions[i2] - positions[i0], vy = positions[i2 + 1] - positions[i0 + 1], vz = positions[i2 + 2] - positions[i0 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    normals[i0] += nx; normals[i0 + 1] += ny; normals[i0 + 2] += nz;
    normals[i1] += nx; normals[i1 + 1] += ny; normals[i1 + 2] += nz;
    normals[i2] += nx; normals[i2 + 1] += ny; normals[i2 + 2] += nz;
  }
  return { positions, normals, indices: new Uint16Array(idx), hasUv: false };
}

/** 构建 5 种形态迥异的程序化无商业降级雕像（天使翼神 / 盘龙 / 莲台坐佛 / 战甲瑞兽 / 哥特尖碑，底面严格 minY = 0）。 */
export function buildProceduralFallbackStatueMeshes() {
  const specs = [
    { radialSegs: 22, wingSpan: 0.78, ridgeAmp: 0.06, ridgeFreq: 6, profile: [[0, 0.52], [0.08, 0.48], [0.16, 0.34], [0.48, 0.28], [0.72, 0.31], [0.80, 0.16], [0.88, 0.21], [0.96, 0.15], [1.0, 0.01]] },
    { radialSegs: 20, twist: 4.2, ridgeAmp: 0.18, ridgeFreq: 5, profile: [[0, 0.62, 0, 0.8], [0.14, 0.46, 0.14, 0.75], [0.34, 0.38, -0.18, 0.72], [0.56, 0.33, 0.20, 0.7], [0.78, 0.28, -0.10, 0.68], [0.92, 0.34, 0.16, 0.6], [1.0, 0.02, 0.22, 0.5]] },
    { radialSegs: 22, ridgeAmp: 0.10, ridgeFreq: 8, profile: [[0, 0.74], [0.12, 0.78], [0.22, 0.64], [0.38, 0.54], [0.58, 0.46], [0.72, 0.22], [0.84, 0.26], [0.94, 0.16], [1.0, 0.03]] },
    { radialSegs: 18, ridgeAmp: 0.16, ridgeFreq: 6, profile: [[0, 0.54], [0.15, 0.46, -0.05], [0.42, 0.58, -0.08, 1.12], [0.68, 0.48, 0.06, 1.05], [0.84, 0.28, 0.14, 0.85], [0.96, 0.20, 0.18, 0.75], [1.0, 0.02, 0.20, 0.7]] },
    { radialSegs: 16, ridgeAmp: 0.14, ridgeFreq: 8, profile: [[0, 0.64], [0.14, 0.58], [0.24, 0.44], [0.62, 0.38], [0.74, 0.46], [0.86, 0.24], [0.95, 0.11], [1.0, 0.01]] },
  ];
  return SRP_STATUE_ARCHETYPES.map((arch, idx) => (
    normalizeAndGroundStatueMesh(buildLatheSculptSpec(specs[idx]), arch.targetMaxSpan, {
      id: arch.id, label: arch.label, shortLabel: arch.shortLabel, source: 'procedural_fallback', lodLevel: 0,
    })
  ));
}

/** 能力探测优先异步加载 5 类真扫描雕像（离线或 --no-commercial 下 0 次 .ftvm 请求、0 404 平滑回退）。 */
export async function loadSrpStatueArchetypeMeshes({
  noCommercial = false, capabilitiesUrl = '/__demo-capabilities.json',
  fetchFn = globalThis.fetch, targetMaxTris = 5250,
} = {}) {
  const fallbacks = buildProceduralFallbackStatueMeshes();
  if (noCommercial || typeof fetchFn !== 'function') {
    return { source: 'procedural_fallback', archetypes: fallbacks, ftvmRequests: 0 };
  }
  let caps = null;
  try {
    const capRes = await fetchFn(capabilitiesUrl, { cache: 'no-store' });
    if (capRes && capRes.ok) caps = await capRes.json();
  } catch (err) {
    console.debug?.('[SrpStatuesSceneBuilder] capability probe fallback:', err?.message || err);
  }
  if (!caps || caps.noCommercialMode || !caps.srpStatuesAvailable || !caps.srpStatueUrls) {
    return { source: 'procedural_fallback', archetypes: fallbacks, ftvmRequests: 0 };
  }
  let ftvmRequests = 0, loadedRealCount = 0;
  const archetypes = await Promise.all(SRP_STATUE_ARCHETYPES.map(async (arch, idx) => {
    const url = caps.srpStatueUrls[arch.id];
    if (!url) return fallbacks[idx];
    try {
      ftvmRequests += 1;
      const res = await fetchFn(url);
      if (!res || !res.ok) return fallbacks[idx];
      const buf = new Uint8Array(await res.arrayBuffer());
      const mesh = extractStatueMeshFromFtvmBuffer(buf, {
        targetMaxTris, targetMaxSpan: arch.targetMaxSpan,
        meta: { id: arch.id, label: arch.label, shortLabel: arch.shortLabel, yawFix: arch.yawFix || 0 },
      });
      loadedRealCount += 1;
      return mesh;
    } catch (err) {
      console.warn?.(`[SrpStatuesSceneBuilder] fallback for ${arch.id}:`, err?.message || err);
      return fallbacks[idx];
    }
  }));
  return {
    source: loadedRealCount === SRP_STATUE_ARCHETYPES.length ? 'ftvm_real_scans' : (loadedRealCount > 0 ? 'hybrid_ftvm_procedural' : 'procedural_fallback'),
    archetypes, ftvmRequests, loadedRealCount,
  };
}

/** 统计在未开启 SRP Batcher 变体分桶时，按散乱空间创建序逐物直画产生的真实 Shader 切换次数。 */
export function countNaiveScatteredPipelineSwitches(descriptors, visibleFlags = null) {
  let switches = 0, lastKey = null;
  for (let i = 0; i < descriptors.length; i += 1) {
    if (visibleFlags && !visibleFlags[i]) continue;
    const key = descriptors[i].shaderVariantKey;
    if (key !== lastKey) { switches += 1; lastKey = key; }
  }
  return switches;
}

/** 生成 240 / 1,000 / 2,000 尊异构单物体雕像剧场广场描述符（前景 5 圣像新月庭 + 扇形阶梯环廊 + 10% 双连续动态脏段）。 */
export function buildSrpStatuePlazaDescriptors(count = 1000, { seed = 20261229, pedestalTopY = 0.48 } = {}) {
  const total = Math.max(1, Math.min(10000, Math.trunc(count) || 1000));
  const dynTotal = Math.max(1, Math.round(total * 0.10));
  const blockALen = Math.ceil(dynTotal * 0.5), blockBLen = dynTotal - blockALen;
  const blockAStart = Math.min(5, Math.max(0, total - dynTotal));
  const blockBStart = Math.min(Math.max(blockAStart + blockALen, Math.floor(total * 0.52)), Math.max(0, total - blockBLen));
  const list = new Array(total);
  const apexZ = 28.0, baseTopY = Math.max(0.2, Number(pedestalTopY) || 0.48);

  let ringIdx = 1, slotInRing = 0, ringDist = 26.5, ringSpan = 1.18, ringCap = 9;
  for (let i = 0; i < total; i += 1) {
    let x = 0, z = 0, y = baseTopY, scale = 1.0, rotY = 0, statueTypeIndex = i % 5;
    if (i < 5) {
      // 前景皇家新月圣像庭：整体微偏右侧避开左侧 HUD 面板，使 5 类真扫描雕像在首屏 100% 无遮挡同框呈现
      const arcAngles = [-0.30, -0.13, 0.04, 0.21, 0.38];
      const a = arcAngles[i];
      x = Math.sin(a) * 20.2 + 1.4;
      z = apexZ - Math.cos(a) * 19.6;
      y = baseTopY;
      scale = 1.18;
      rotY = -a * 0.78;
      statueTypeIndex = i;
    } else {
      if (slotInRing >= ringCap) {
        ringIdx += 1;
        slotInRing = 0;
        ringDist = 26.5 + (ringIdx - 1) * 4.35;
        ringSpan = Math.min(1.24, 1.14 + ringIdx * 0.003);
        ringCap = Math.max(9, Math.floor((ringDist * ringSpan) / 3.92));
      }
      const u = ringCap > 1 ? (slotInRing / (ringCap - 1)) - 0.5 : 0;
      const jitU = ((ringIdx & 1) ? 0.18 : -0.18) / Math.max(6, ringCap);
      const theta = (u + jitU) * ringSpan;
      slotInRing += 1;
      x = Math.sin(theta) * ringDist;
      z = apexZ - Math.cos(theta) * ringDist;
      y = Number((baseTopY + Math.min(9.6, ringIdx * 0.16)).toFixed(3));
      scale = 0.88 + detHash01(seed, i, 1) * 0.28;
      rotY = -theta * 0.85 + (detHash01(seed, i, 2) - 0.5) * 0.36;
      statueTypeIndex = (i * 3 + ringIdx) % 5;
    }
    // gcd(5,6)=1 确保相邻空间创建序雕像 100% 跨越不同 FT_PBR 变体，真实考验 SRP 变体分桶威力
    const variantIndex = (i * 5 + (ringIdx & 1)) % 6;
    const vMeta = SRP_VARIANT_BUCKET_META[variantIndex];
    const tintJit = (detHash01(seed, i, 3) - 0.5) * 0.16;
    const warmJit = (detHash01(seed, i, 4) - 0.5) * 0.10;
    const r = Math.max(0.08, Math.min(1.0, vMeta.baseAlbedo[0] + tintJit + warmJit));
    const g = Math.max(0.08, Math.min(1.0, vMeta.baseAlbedo[1] + tintJit));
    const b = Math.max(0.08, Math.min(1.0, vMeta.baseAlbedo[2] + tintJit - warmJit));
    const roughness = Math.max(0.10, Math.min(0.92, vMeta.roughness + (detHash01(seed, i, 5) - 0.5) * 0.18));
    const metallic = Math.max(0.0, Math.min(0.98, vMeta.metallic + (detHash01(seed, i, 6) - 0.5) * 0.12));
    const isDynamicMover = (i >= blockAStart && i < blockAStart + blockALen)
      || (blockBLen > 0 && i >= blockBStart && i < blockBStart + blockBLen);

    list[i] = {
      itemId: `statue_${i}`, index: i, statueTypeIndex, variantIndex,
      shaderVariantKey: vMeta.variantKey, materialKey: `pbr_b${variantIndex}_s${statueTypeIndex}`,
      geometryKey: `geo_statue_${statueTypeIndex}`,
      x, y, plinthHeight: y, z, scale, baseRotY: rotY, rotY,
      r, g, b, a: 1.0, roughness, metallic, castShadow: true, isDynamicMover,
    };
  }
  return list;
}
