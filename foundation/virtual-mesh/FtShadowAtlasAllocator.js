// FtShadowAtlasAllocator.js — L0 4096×4096 自适应四叉树 2D Shadow Atlas 分配器 + 4 平行光/64 局部光统一 Shadow Color（0 DOM / 0 Three · <=200L）。
// 架构优势：单张 depth32float 2D Atlas + 6×64 rgba32float 元数据（rect.w 精确无损打包 RGB888 shadowColor，0 显存增量），0 新增 Storage Buffer！

import { extractFrustumPlanes6Into } from './VirtualMeshDagSelector.js';
import { FT_LOCAL_SHADOW_MODES, resolveLightSpotCosines } from '../pbr-core/FtUnifiedLightMath.js';
import { normalizeShadowColor, deriveLegacyShadowStrength, packShadowColorRgb24Float } from '../shadows/FtShadowColorMath.js';
export { WGSL_SHADOW_ATLAS_TILE_CLEAR_VERT, WGSL_SHADOW_ATLAS_SAMPLER_HELPER } from './FtShadowAtlasWgsl.js';

export const DEFAULT_SHADOW_ATLAS_SIZE = 4096, FALLBACK_SHADOW_ATLAS_SIZE = 2048, MAX_SHADOW_ATLAS_TILES = 64, SHADOW_ATLAS_META_STRIDE_F32 = 24, SHADOW_ATLAS_DP_SCALE = 0.88;
export const SHADOW_TILE_MODES = Object.freeze({ DIR_ORTHO: 0, SPOT_PERSP: 1, POINT_DP: 2 });
const DEG_TO_RAD = Math.PI / 180;

const norm3 = (x, y, z, fb = [0, -1, 0]) => { const l = Math.hypot(x, y, z); return l > 1e-6 ? [x / l, y / l, z / l] : [...fb]; };
const cross3 = (ax, ay, az, bx, by, bz) => [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];

/** 智能/手动选择主太阳（默认最亮启用平行光或手动指定 ID）并派生最多 3 盏辅助平行光（合计最多 4 盏）。 */
export function selectPrimaryAndAdditionalDirLights(dirLights = [], { manualPrimaryId = null } = {}) {
  const active = (Array.isArray(dirLights) ? dirLights : []).filter((L) => L && L.enabled !== false && Number(L.intensity ?? 1) > 1e-5);
  if (!active.length) return { primary: null, additional: [] };
  let primaryIdx = manualPrimaryId != null ? active.findIndex((L) => String(L.id) === String(manualPrimaryId)) : -1;
  if (primaryIdx < 0) {
    primaryIdx = 0;
    for (let i = 1; i < active.length; i += 1) if ((Number(active[i].intensity) || 0) > (Number(active[primaryIdx].intensity) || 0)) primaryIdx = i;
  }
  return { primary: active[primaryIdx], additional: active.filter((_, idx) => idx !== primaryIdx).slice(0, 3) };
}

/** 为辅助平行光构建 Texel-Snapped 防抖正交阴影矩阵（列主序 OpenGL NDC Z∈[-1,1]）。 */
export function buildTexelSnappedDirOrthoMatrix(camPos3, camFwd3, dirToLight3, halfExt = 72, tileSize = 1024) {
  const zAxis = norm3(dirToLight3[0], dirToLight3[1], dirToLight3[2], [0.4, 0.8, 0.4]);
  const upRef = Math.abs(zAxis[1]) > 0.97 ? [0, 0, 1] : [0, 1, 0];
  const xRaw = cross3(upRef[0], upRef[1], upRef[2], zAxis[0], zAxis[1], zAxis[2]);
  const xAxis = norm3(xRaw[0], xRaw[1], xRaw[2], [1, 0, 0]);
  const yAxis = cross3(zAxis[0], zAxis[1], zAxis[2], xAxis[0], xAxis[1], xAxis[2]);
  const fwd = norm3(camFwd3?.[0] ?? 0, camFwd3?.[1] ?? 0, camFwd3?.[2] ?? -1, [0, 0, -1]);
  const he = Math.max(16, Number(halfExt) || 72), halfDepth = Math.max(120, he * 3.0);
  const fx = (Number(camPos3?.[0]) || 0) + fwd[0] * (he * 0.42), fy = (Number(camPos3?.[1]) || 0) + fwd[1] * (he * 0.42), fz = (Number(camPos3?.[2]) || 0) + fwd[2] * (he * 0.42);
  const texelWorld = (he * 2) / Math.max(128, tileSize), snap = texelWorld * 4.0;
  const lx = Math.floor((fx * xAxis[0] + fy * xAxis[1] + fz * xAxis[2]) / snap) * snap;
  const ly = Math.floor((fx * yAxis[0] + fy * yAxis[1] + fz * yAxis[2]) / snap) * snap;
  const lz = Math.floor((fx * zAxis[0] + fy * zAxis[1] + fz * zAxis[2]) / Math.max(0.5, snap)) * Math.max(0.5, snap);
  const ex = xAxis[0] * lx + yAxis[0] * ly + zAxis[0] * (lz + halfDepth);
  const ey = xAxis[1] * lx + yAxis[1] * ly + zAxis[1] * (lz + halfDepth);
  const ez = xAxis[2] * lx + yAxis[2] * ly + zAxis[2] * (lz + halfDepth);
  const tx = -(xAxis[0] * ex + xAxis[1] * ey + xAxis[2] * ez), ty = -(yAxis[0] * ex + yAxis[1] * ey + yAxis[2] * ez), tz = -(zAxis[0] * ex + zAxis[1] * ey + zAxis[2] * ez);
  const invE = 1 / he, nearZ = 1.0, farZ = halfDepth * 2.1, zSpan = farZ - nearZ, sz = -2 / zSpan, oz = -(farZ + nearZ) / zSpan;
  const vp16 = new Float32Array([
    xAxis[0] * invE, yAxis[0] * invE, zAxis[0] * sz, 0, xAxis[1] * invE, yAxis[1] * invE, zAxis[1] * sz, 0,
    xAxis[2] * invE, yAxis[2] * invE, zAxis[2] * sz, 0, tx * invE, ty * invE, tz * sz + oz, 1,
  ]);
  return { vp16, planes24: extractFrustumPlanes6Into(vp16, new Float32Array(24)), halfExt: he, zSpan, texelWorld, snappedOrigin: [lx, ly, lz] };
}

/** 确定性 2D 四叉树瓦片分配器（100% 零重叠，支持 1024/512/256 自适应降级）。 */
function createQuadtreeAtlas(atlasSize) {
  const root = { x: 0, y: 0, size: atlasSize, state: 0, children: null };
  function allocAt(node, wantSize) {
    if (node.state === 2 || node.size < wantSize) return null;
    if (node.size === wantSize) { if (node.state !== 0) return null; node.state = 2; return { x: node.x, y: node.y, size: node.size }; }
    if (node.state === 0) {
      const h = node.size >> 1; node.state = 1;
      node.children = [
        { x: node.x, y: node.y, size: h, state: 0, children: null }, { x: node.x + h, y: node.y, size: h, state: 0, children: null },
        { x: node.x, y: node.y + h, size: h, state: 0, children: null }, { x: node.x + h, y: node.y + h, size: h, state: 0, children: null },
      ];
    }
    for (let i = 0; i < 4; i += 1) { const r = allocAt(node.children[i], wantSize); if (r) return r; }
    return null;
  }
  return {
    allocate(preferredSize, minSize = 256) {
      for (let sz = Math.min(atlasSize, Math.max(minSize, preferredSize)); sz >= minSize; sz >>= 1) { const hit = allocAt(root, sz); if (hit) return hit; }
      return null;
    },
  };
}

/** 校验已分配 Atlas 瓦片集是否存在任何像素重叠或越界（返回重叠对数，合规必须为 0）。 */
export function verifyShadowAtlasNoOverlap(tiles = [], atlasSize = DEFAULT_SHADOW_ATLAS_SIZE) {
  let overlaps = 0;
  for (let i = 0; i < tiles.length; i += 1) {
    const a = tiles[i];
    if (a.x < 0 || a.y < 0 || a.x + a.size > atlasSize || a.y + a.size > atlasSize) overlaps += 1;
    for (let j = i + 1; j < tiles.length; j += 1) {
      const b = tiles[j];
      if (a.x < b.x + b.size && a.x + a.size > b.x && a.y < b.y + b.size && a.y + a.size > b.y) overlaps += 1;
    }
  }
  return overlaps;
}

/** 4096² 自适应分辨率 2D Shadow Atlas 联合分配器（3 盏辅助平行光 + 最多 61 块局部聚光/双抛物面点光瓦片）。 */
export function allocateAdaptiveShadowAtlasTiles({
  additionalDirLights = [], localLights = [], camPos3 = [0, 0, 0], camForward3 = [0, 0, -1],
  atlasSize = DEFAULT_SHADOW_ATLAS_SIZE, maxTiles = MAX_SHADOW_ATLAS_TILES, baseLayer = 3,
  dirOrthoHalfExtent = 72, buildSpotVp, buildDpMat, computeDualAxes,
} = {}) {
  const safeAtlas = atlasSize >= 4096 ? 4096 : 2048, invAtlas = 1 / safeAtlas, minTile = safeAtlas >= 4096 ? 256 : 128;
  const tileCap = Math.max(1, Math.min(MAX_SHADOW_ATLAS_TILES, Math.trunc(maxTiles)));
  const quad = createQuadtreeAtlas(safeAtlas);
  const tiles = [], dirTileIndices = new Int32Array([-1, -1, -1]);
  const metaFloat32 = new Float32Array(MAX_SHADOW_ATLAS_TILES * SHADOW_ATLAS_META_STRIDE_F32);
  const localAssignments = localLights.map(() => ({ layerIndex: -1.0, mode: FT_LOCAL_SHADOW_MODES.NONE, packedModeStrength: 0.0 }));
  const q = (v) => Math.round((Number(v) || 0) * 2000);
  const pushMeta = (tIdx, vp16, rect, params4, shColor3 = [0, 0, 0]) => {
    const o = tIdx * SHADOW_ATLAS_META_STRIDE_F32;
    metaFloat32.set(vp16, o);
    metaFloat32[o + 16] = rect.x * invAtlas; metaFloat32[o + 17] = rect.y * invAtlas;
    metaFloat32[o + 18] = rect.size * invAtlas; metaFloat32[o + 19] = packShadowColorRgb24Float(shColor3);
    metaFloat32[o + 20] = params4[0]; metaFloat32[o + 21] = params4[1]; metaFloat32[o + 22] = params4[2]; metaFloat32[o + 23] = params4[3];
  };

  let dirShadowCount = 0;
  const activeDirs = (Array.isArray(additionalDirLights) ? additionalDirLights : []).filter((L) => L && L.enabled !== false && Number(L.intensity ?? 1) > 1e-5).slice(0, 3);
  const prefDirSize = safeAtlas >= 4096 ? 1024 : 512;
  for (let i = 0; i < activeDirs.length && tiles.length < tileCap; i += 1) {
    const L = activeDirs[i];
    if (L.castShadow === false) continue;
    const rect = quad.allocate(prefDirSize, minTile);
    if (!rect) break;
    const dir3 = norm3(L.direction?.[0] ?? 0.4, L.direction?.[1] ?? 0.8, L.direction?.[2] ?? 0.4, [0.4, 0.8, 0.4]);
    const ortho = buildTexelSnappedDirOrthoMatrix(camPos3, camForward3, dir3, L.shadowHalfExtent || dirOrthoHalfExtent, rect.size);
    const tIdx = tiles.length;
    const shColor = normalizeShadowColor(L.shadowColor, L.shadowStrength);
    const params4 = [invAtlas, Math.max(0.06, ortho.texelWorld * 1.45), Math.max(0.0004, (ortho.texelWorld / ortho.zSpan) * 2.2), 0.0];
    pushMeta(tIdx, ortho.vp16, rect, params4, shColor);
    tiles.push({
      tileIndex: tIdx, sliceIndex: tIdx, layerIndex: baseLayer + tIdx, lightIndex: i, kind: 'directional',
      mode: SHADOW_TILE_MODES.DIR_ORTHO, isDualParaboloid: false, isDirectional: true,
      x: rect.x, y: rect.y, size: rect.size, pos3: [camPos3[0] || 0, camPos3[1] || 0, camPos3[2] || 0],
      dir3, near: 1.0, far: ortho.zSpan, radius: ortho.halfExt, halfExt: ortho.halfExt, isStatic: L.isStatic !== false,
      vp16: ortho.vp16, planes24: ortho.planes24, params4, shadowColor: shColor,
      poseKey: `dir:${L.id ?? i}:${rect.x},${rect.y},${rect.size}|${q(dir3[0])},${q(dir3[1])},${q(dir3[2])}|${q(ortho.snappedOrigin[0])},${q(ortho.snappedOrigin[1])},${q(ortho.snappedOrigin[2])}`,
    });
    dirTileIndices[i] = tIdx; dirShadowCount += 1;
  }

  const cands = [];
  for (let i = 0; i < localLights.length; i += 1) {
    const L = localLights[i];
    if (!L || L.enabled === false || !L.castShadow) continue;
    const shColor = normalizeShadowColor(L.shadowColor, L.shadowStrength);
    const str = deriveLegacyShadowStrength(L.shadowColor, L.shadowStrength);
    const rawR = Number(L.radius ?? L.range ?? 16), inten = Math.max(0, Number(L.intensity ?? 1));
    if (str <= 0.001 || inten <= 0.001 || !Number.isFinite(rawR) || rawR <= 0.001) continue;
    const px = Number(L.x ?? L.position?.[0] ?? 0), py = Number(L.y ?? L.position?.[1] ?? 2), pz = Number(L.z ?? L.position?.[2] ?? 0);
    const dx = px - (Number(camPos3?.[0]) || 0), dy = py - (Number(camPos3?.[1]) || 0), dz = pz - (Number(camPos3?.[2]) || 0);
    const isSpot = L.type === 'spot' || L.lightType === 'spot' || Number(L.outerCos) > -1;
    cands.push({ lightIndex: i, lightKey: L.id != null ? String(L.id) : String(i), light: L, isSpot, pos3: [px, py, pz], radius: Math.max(0.5, rawR), str, shadowColor: shColor, priority: Number(L.shadowPriority) || 0, distSq: dx * dx + dy * dy + dz * dz });
  }
  cands.sort((a, b) => (b.priority - a.priority) || (a.distSq - b.distSq) || (a.lightIndex - b.lightIndex));
  const dense = cands.length > 14;
  let localShadowCount = 0;

  for (const c of cands) {
    if (tiles.length + (c.isSpot ? 1 : 2) > tileCap) break;
    const dist = Math.sqrt(c.distSq);
    let want = dist < (dense ? 18 : 28) || c.priority >= 2 ? (dense ? 512 : 1024) : (dist < (dense ? 48 : 75) ? 512 : 256);
    if (safeAtlas < 4096) want = Math.max(minTile, want >> 1);
    const near = Math.max(0.15, Math.min(1.0, c.radius * 0.02)), far = Math.max(near + 0.5, c.radius), isStatic = c.light.isStatic !== false;
    const nBiasScale = Number.isFinite(Number(c.light.shadowNormalBias)) ? Math.max(0.1, Number(c.light.shadowNormalBias)) : 1.35;
    const zBiasBase = Number.isFinite(Number(c.light.shadowBias)) ? Math.max(0.00005, Number(c.light.shadowBias)) : 0.00045;
    if (c.isSpot) {
      const rect = quad.allocate(want, minTile); if (!rect) continue;
      const { outerCos } = resolveLightSpotCosines({ ...c.light, type: 'spot' });
      const fovRad = Math.max(0.16, Math.min(2.76, Math.acos(Math.max(-0.98, Math.min(0.9995, outerCos))) * 2.1));
      const dir3 = norm3(c.light.direction?.[0] ?? 0, c.light.direction?.[1] ?? -1, c.light.direction?.[2] ?? 0);
      const vp16 = buildSpotVp(c.pos3, dir3, fovRad, near, far), tIdx = tiles.length;
      const planes24 = extractFrustumPlanes6Into(vp16, new Float32Array(24));
      const params4 = [invAtlas, ((2 * Math.tan(fovRad * 0.5)) / rect.size) * nBiasScale, zBiasBase, near];
      pushMeta(tIdx, vp16, rect, params4, c.shadowColor);
      tiles.push({ tileIndex: tIdx, sliceIndex: tIdx, layerIndex: baseLayer + tIdx, lightIndex: c.lightIndex, kind: 'spot', mode: FT_LOCAL_SHADOW_MODES.SPOT_1LAYER, isDualParaboloid: false, isDirectional: false, x: rect.x, y: rect.y, size: rect.size, pos3: c.pos3, dir3, fovRad, near, far, radius: c.radius, isStatic, vp16, planes24, params4, shadowColor: c.shadowColor, poseKey: `sp:${c.lightKey}:${rect.x},${rect.y},${rect.size}|${q(c.pos3[0])},${q(c.pos3[1])},${q(c.pos3[2])}|${q(dir3[0])},${q(dir3[1])},${q(dir3[2])}|${q(fovRad)}|${q(far)}` });
      localAssignments[c.lightIndex] = { layerIndex: baseLayer + tIdx, mode: FT_LOCAL_SHADOW_MODES.SPOT_1LAYER, packedModeStrength: Math.max(0.001, Math.min(1.0, c.str)), shadowColor: c.shadowColor };
      localShadowCount += 1;
    } else {
      const r0 = quad.allocate(want, minTile), r1 = r0 ? quad.allocate(want, minTile) : null; if (!r0 || !r1) continue;
      const { dir0, dir1 } = computeDualAxes(c.light.dualSpotAxis || c.light.direction || null);
      const baseT = tiles.length, cones = [dir0, dir1], rects = [r0, r1];
      for (let k = 0; k < 2; k += 1) {
        const tIdx = baseT + k, rect = rects[k], vp16 = buildDpMat(c.pos3, cones[k]), params4 = [invAtlas, (nBiasScale * 2.2) / rect.size, zBiasBase * 1.4, -far];
        pushMeta(tIdx, vp16, rect, params4, c.shadowColor);
        tiles.push({ tileIndex: tIdx, sliceIndex: tIdx, layerIndex: baseLayer + tIdx, lightIndex: c.lightIndex, kind: 'point_dp', mode: FT_LOCAL_SHADOW_MODES.POINT_DUAL_SPOT_2LAYER, isDualParaboloid: true, isDirectional: false, x: rect.x, y: rect.y, size: rect.size, pos3: c.pos3, dir3: cones[k], fovRad: 148 * DEG_TO_RAD, near, far, radius: c.radius, isStatic, vp16, params4, shadowColor: c.shadowColor, poseKey: `pt:${c.lightKey}:${k}:${rect.x},${rect.y},${rect.size}|${q(c.pos3[0])},${q(c.pos3[1])},${q(c.pos3[2])}|${q(cones[k][0])},${q(cones[k][1])},${q(cones[k][2])}|${q(far)}` });
      }
      localAssignments[c.lightIndex] = { layerIndex: baseLayer + baseT, mode: FT_LOCAL_SHADOW_MODES.POINT_DUAL_SPOT_2LAYER, packedModeStrength: 2.0 + Math.max(0.001, Math.min(1.0, c.str)), shadowColor: c.shadowColor };
      localShadowCount += 1;
    }
  }
  return { atlasSize: safeAtlas, tiles, dirTileIndices, localAssignments, usedTiles: tiles.length, totalCapacity: tileCap, dirShadowCount, localShadowCount, metaFloat32 };
}
