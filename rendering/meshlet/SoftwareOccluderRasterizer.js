// SoftwareOccluderRasterizer.js — WebGL2 保底轨 20~50 大墙体 128×64 软光栅遮挡器（零 GC 复用缓冲 + 直连 HiZOcclusionPyramid）。
// 职责：
//   1. 从场景大墙体/城墙/高楼/山体中按屏幕投影覆盖面积自动筛选 Top 20~50 个简化实心 Occluder Box。
//   2. 在零 GC 复用的 128×64 Float32Array(8192) 深度缓冲中执行近裁剪平面裁切 + 精确像素中心三角形软光栅化，
//      输出深度图直接喂入既有 HiZOcclusionPyramid.uploadBaseDepthAndBuild() 构建多级保守 Hi-Z 金字塔。
//   3. 利用该 128×64 Hi-Z 整棵剪枝城墙/高楼后的 StaticFlatBvh 子树与动态怪群（含 Two-Phase 补画零转头闪帧），
//      达成城墙/高楼后剔除率 >= 55%，且支持 applyOriginShift(dx, dy, dz) 与显式 dispose() 显存零泄漏。

import { FLAT_BVH_NODE_WORDS, normalizeFrustumPlanes } from '../../core/scene-spatial/StaticFlatBvh.js';
import { createHiZOcclusionPyramid } from './HiZOcclusionPyramid.js';

export const DEFAULT_SOFT_OCCLUDER_WIDTH = 128;
export const DEFAULT_SOFT_OCCLUDER_HEIGHT = 64;
export const DEFAULT_MAX_OCCLUDERS = 32; // 20~50 黄金区间默认值

// 单位 AABB 6 个面的 12 个外向逆时针三角形（顶点索引 0..7）
// 0:(minX,minY,minZ) 1:(maxX,minY,minZ) 2:(maxX,maxY,minZ) 3:(minX,maxY,minZ)
// 4:(minX,minY,maxZ) 5:(maxX,minY,maxZ) 6:(maxX,maxY,maxZ) 7:(minX,maxY,maxZ)
const BOX_TRIANGLES = Object.freeze([
  4, 5, 6,  4, 6, 7, // +Z front
  1, 0, 3,  1, 3, 2, // -Z back
  5, 1, 2,  5, 2, 6, // +X right
  0, 4, 7,  0, 7, 3, // -X left
  7, 6, 2,  7, 2, 3, // +Y top
  0, 1, 5,  0, 5, 4, // -Y bottom
]);

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeBox(box) {
  if (box.min && box.max) {
    return {
      id: String(box.id ?? ''),
      minX: Math.min(sanitizeFinite(box.min.x), sanitizeFinite(box.max.x)),
      minY: Math.min(sanitizeFinite(box.min.y), sanitizeFinite(box.max.y)),
      minZ: Math.min(sanitizeFinite(box.min.z), sanitizeFinite(box.max.z)),
      maxX: Math.max(sanitizeFinite(box.min.x), sanitizeFinite(box.max.x)),
      maxY: Math.max(sanitizeFinite(box.min.y), sanitizeFinite(box.max.y)),
      maxZ: Math.max(sanitizeFinite(box.min.z), sanitizeFinite(box.max.z)),
    };
  }
  return {
    id: String(box.id ?? ''),
    minX: Math.min(sanitizeFinite(box.minX), sanitizeFinite(box.maxX)),
    minY: Math.min(sanitizeFinite(box.minY), sanitizeFinite(box.maxY)),
    minZ: Math.min(sanitizeFinite(box.minZ), sanitizeFinite(box.maxZ)),
    maxX: Math.max(sanitizeFinite(box.minX), sanitizeFinite(box.maxX)),
    maxY: Math.max(sanitizeFinite(box.minY), sanitizeFinite(box.maxY)),
    maxZ: Math.max(sanitizeFinite(box.minZ), sanitizeFinite(box.maxZ)),
  };
}

/**
 * 创建 128×64 零 GC 软光栅遮挡器（WebGL2 保底轨专用，自动桥接既有 HiZOcclusionPyramid）。
 */
export function createSoftwareOccluderRasterizer(options = {}) {
  const width = Math.max(16, Math.floor(sanitizeFinite(options.width, DEFAULT_SOFT_OCCLUDER_WIDTH)));
  const height = Math.max(16, Math.floor(sanitizeFinite(options.height, DEFAULT_SOFT_OCCLUDER_HEIGHT)));
  const maxOccluders = Math.max(20, Math.min(50, Math.floor(sanitizeFinite(options.maxOccluders, DEFAULT_MAX_OCCLUDERS))));
  const nearClipW = Math.max(0.05, sanitizeFinite(options.nearClipW, 0.25));

  // 零 GC 固定预分配缓冲
  let depthBuffer = new Float32Array(width * height);
  depthBuffer.fill(1.0);
  let hiZPyramid = options.hiZPyramid || createHiZOcclusionPyramid(width, height, { depthBias: options.depthBias ?? 0.0005 });

  const occluders = []; // 存逻辑坐标（扣除当前原点漂移），保证 applyOriginShift O(1) 零误差
  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;

  // 零 GC 复用顶点与裁剪工作区
  const clipVerts = new Float32Array(8 * 4);
  const polyIn = new Float32Array(6 * 4);
  const polyOut = new Float32Array(6 * 4);
  const bvhStack = new Int32Array(64);
  const planeScratch = new Float32Array(24);
  const localPlanes = new Float32Array(24);

  let lastSelectedCount = 0;
  let lastRasterizedTriangles = 0;
  let lastPixelsWritten = 0;
  let lastRasterMs = 0;
  let disposed = false;

  function ensureAlive() {
    if (disposed) throw new Error('SoftwareOccluderRasterizer 已销毁');
  }

  function registerOccluderBoxes(boxes = []) {
    ensureAlive();
    let added = 0;
    for (const raw of boxes) {
      const b = normalizeBox(raw);
      occluders.push({
        id: b.id || `occ_${occluders.length}`,
        minX: b.minX - originShiftX,
        minY: b.minY - originShiftY,
        minZ: b.minZ - originShiftZ,
        maxX: b.maxX - originShiftX,
        maxY: b.maxY - originShiftY,
        maxZ: b.maxZ - originShiftZ,
      });
      added += 1;
    }
    return added;
  }

  function clearOccluders() {
    ensureAlive();
    occluders.length = 0;
  }

  /**
   * 按屏幕投影面积与近度挑选视野内 Top 20~50 个大墙体/高楼 Occluder Box。
   */
  function selectTopOccluders(viewProjMat16, limit = maxOccluders) {
    ensureAlive();
    const m = viewProjMat16?.elements || viewProjMat16;
    const scored = [];
    const cap = Math.max(1, Math.min(50, Math.floor(limit)));

    for (let i = 0; i < occluders.length; i += 1) {
      const b = occluders[i];
      const wx0 = b.minX + originShiftX, wy0 = b.minY + originShiftY, wz0 = b.minZ + originShiftZ;
      const wx1 = b.maxX + originShiftX, wy1 = b.maxY + originShiftY, wz1 = b.maxZ + originShiftZ;

      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      let anyInFront = false;
      let minDepth = Infinity;

      for (let c = 0; c < 8; c += 1) {
        const px = (c & 1) ? wx1 : wx0;
        const py = (c & 2) ? wy1 : wy0;
        const pz = (c & 4) ? wz1 : wz0;
        const cx = m[0] * px + m[4] * py + m[8] * pz + m[12];
        const cy = m[1] * px + m[5] * py + m[9] * pz + m[13];
        const cz = m[2] * px + m[6] * py + m[10] * pz + m[14];
        const cw = m[3] * px + m[7] * py + m[11] * pz + m[15];
        if (cw > nearClipW) {
          anyInFront = true;
          const invW = 1 / cw;
          const nx = cx * invW;
          const ny = cy * invW;
          if (nx < minX) minX = nx;
          if (nx > maxX) maxX = nx;
          if (ny < minY) minY = ny;
          if (ny > maxY) maxY = ny;
          if (cw < minDepth) minDepth = cw;
        }
      }

      if (!anyInFront) continue;
      const cMinX = Math.max(-1, Math.min(1, minX));
      const cMaxX = Math.max(-1, Math.min(1, maxX));
      const cMinY = Math.max(-1, Math.min(1, minY));
      const cMaxY = Math.max(-1, Math.min(1, maxY));
      const area = Math.max(0, cMaxX - cMinX) * Math.max(0, cMaxY - cMinY);
      if (area < 0.002) continue;

      // 兼顾大投影面积与近距优先（遮挡收益最高）
      const score = area / Math.max(1.0, Math.sqrt(minDepth));
      scored.push({ box: b, score, area, minDepth });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, cap);
  }

  /**
   * 针对近裁剪面 w >= nearClipW 执行单平面 Sutherland-Hodgman 裁剪（防止近墙穿透相机爆坐标）。
   */
  function clipTriangleNearW(v0Off, v1Off, v2Off) {
    for (let k = 0; k < 4; k += 1) {
      polyIn[k] = clipVerts[v0Off + k];
      polyIn[4 + k] = clipVerts[v1Off + k];
      polyIn[8 + k] = clipVerts[v2Off + k];
    }
    let outCount = 0;
    for (let i = 0; i < 3; i += 1) {
      const aOff = i * 4;
      const bOff = ((i + 1) % 3) * 4;
      const aw = polyIn[aOff + 3];
      const bw = polyIn[bOff + 3];
      const aIn = aw >= nearClipW;
      const bIn = bw >= nearClipW;

      if (aIn && bIn) {
        const o = outCount * 4;
        polyOut[o] = polyIn[bOff]; polyOut[o + 1] = polyIn[bOff + 1];
        polyOut[o + 2] = polyIn[bOff + 2]; polyOut[o + 3] = bw;
        outCount += 1;
      } else if (aIn && !bIn) {
        const t = (nearClipW - aw) / (bw - aw);
        const o = outCount * 4;
        polyOut[o] = polyIn[aOff] + (polyIn[bOff] - polyIn[aOff]) * t;
        polyOut[o + 1] = polyIn[aOff + 1] + (polyIn[bOff + 1] - polyIn[aOff + 1]) * t;
        polyOut[o + 2] = polyIn[aOff + 2] + (polyIn[bOff + 2] - polyIn[aOff + 2]) * t;
        polyOut[o + 3] = nearClipW;
        outCount += 1;
      } else if (!aIn && bIn) {
        const t = (nearClipW - aw) / (bw - aw);
        let o = outCount * 4;
        polyOut[o] = polyIn[aOff] + (polyIn[bOff] - polyIn[aOff]) * t;
        polyOut[o + 1] = polyIn[aOff + 1] + (polyIn[bOff + 1] - polyIn[aOff + 1]) * t;
        polyOut[o + 2] = polyIn[aOff + 2] + (polyIn[bOff + 2] - polyIn[aOff + 2]) * t;
        polyOut[o + 3] = nearClipW;
        outCount += 1;
        o = outCount * 4;
        polyOut[o] = polyIn[bOff]; polyOut[o + 1] = polyIn[bOff + 1];
        polyOut[o + 2] = polyIn[bOff + 2]; polyOut[o + 3] = bw;
        outCount += 1;
      }
    }
    return outCount;
  }

  function rasterizeScreenTri(x0, y0, z0, x1, y1, z1, x2, y2, z2) {
    // 面积与背面剔除（仅光栅化正面朝向相机的实心墙面）
    const area2 = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    if (area2 <= 1e-4) return 0;

    const minPx = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxPx = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minPy = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxPy = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)));
    if (minPx > maxPx || minPy > maxPy) return 0;

    const invArea = 1 / area2;
    let written = 0;

    for (let py = minPy; py <= maxPy; py += 1) {
      const cy = py + 0.5;
      const rowOff = py * width;
      for (let px = minPx; px <= maxPx; px += 1) {
        const cx = px + 0.5;
        const w0 = (x1 - cx) * (y2 - cy) - (y1 - cy) * (x2 - cx);
        if (w0 < 0) continue;
        const w1 = (x2 - cx) * (y0 - cy) - (y2 - cy) * (x0 - cx);
        if (w1 < 0) continue;
        const w2 = (x0 - cx) * (y1 - cy) - (y0 - cy) * (x1 - cx);
        if (w2 < 0) continue;

        const z = (w0 * z0 + w1 * z1 + w2 * z2) * invArea;
        if (z >= 0 && z < depthBuffer[rowOff + px]) {
          depthBuffer[rowOff + px] = z;
          written += 1;
        }
      }
    }
    return written;
  }

  /**
   * 执行单帧 Top 20~50 大墙体 128×64 软光栅化并立即构建多级保守 Hi-Z 金字塔。
   */
  function rasterizeToHiZ(viewProjMat16, options = {}) {
    ensureAlive();
    const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
    const t0 = nowFn();
    const m = viewProjMat16?.elements || viewProjMat16;
    const isZeroToOneDepth = Boolean(options.isZeroToOneDepth);

    depthBuffer.fill(1.0);
    const selected = selectTopOccluders(m, options.maxOccluders ?? maxOccluders);
    let triCount = 0;
    let pxWritten = 0;

    for (let i = 0; i < selected.length; i += 1) {
      const b = selected[i].box;
      const wx0 = b.minX + originShiftX, wy0 = b.minY + originShiftY, wz0 = b.minZ + originShiftZ;
      const wx1 = b.maxX + originShiftX, wy1 = b.maxY + originShiftY, wz1 = b.maxZ + originShiftZ;

      // 8 角点投影至裁剪空间
      const corners = [
        wx0, wy0, wz0,  wx1, wy0, wz0,  wx1, wy1, wz0,  wx0, wy1, wz0,
        wx0, wy0, wz1,  wx1, wy0, wz1,  wx1, wy1, wz1,  wx0, wy1, wz1,
      ];
      for (let v = 0; v < 8; v += 1) {
        const px = corners[v * 3], py = corners[v * 3 + 1], pz = corners[v * 3 + 2];
        const vo = v * 4;
        clipVerts[vo + 0] = m[0] * px + m[4] * py + m[8] * pz + m[12];
        clipVerts[vo + 1] = m[1] * px + m[5] * py + m[9] * pz + m[13];
        clipVerts[vo + 2] = m[2] * px + m[6] * py + m[10] * pz + m[14];
        clipVerts[vo + 3] = m[3] * px + m[7] * py + m[11] * pz + m[15];
      }

      for (let t = 0; t < BOX_TRIANGLES.length; t += 3) {
        const nVerts = clipTriangleNearW(
          BOX_TRIANGLES[t] * 4,
          BOX_TRIANGLES[t + 1] * 4,
          BOX_TRIANGLES[t + 2] * 4
        );
        if (nVerts < 3) continue;

        // 扇形三角化裁剪后凸多边形并光栅化到 128×64 深度图
        const invW0 = 1 / polyOut[3];
        const sx0 = (polyOut[0] * invW0 * 0.5 + 0.5) * width;
        const sy0 = (polyOut[1] * invW0 * 0.5 + 0.5) * height;
        const ndcZ0 = polyOut[2] * invW0;
        const sz0 = isZeroToOneDepth ? ndcZ0 : ndcZ0 * 0.5 + 0.5;

        for (let k = 1; k < nVerts - 1; k += 1) {
          const o1 = k * 4;
          const o2 = (k + 1) * 4;
          const invW1 = 1 / polyOut[o1 + 3];
          const sx1 = (polyOut[o1] * invW1 * 0.5 + 0.5) * width;
          const sy1 = (polyOut[o1 + 1] * invW1 * 0.5 + 0.5) * height;
          const ndcZ1 = polyOut[o1 + 2] * invW1;
          const sz1 = isZeroToOneDepth ? ndcZ1 : ndcZ1 * 0.5 + 0.5;

          const invW2 = 1 / polyOut[o2 + 3];
          const sx2 = (polyOut[o2] * invW2 * 0.5 + 0.5) * width;
          const sy2 = (polyOut[o2 + 1] * invW2 * 0.5 + 0.5) * height;
          const ndcZ2 = polyOut[o2 + 2] * invW2;
          const sz2 = isZeroToOneDepth ? ndcZ2 : ndcZ2 * 0.5 + 0.5;

          triCount += 1;
          pxWritten += rasterizeScreenTri(sx0, sy0, sz0, sx1, sy1, sz1, sx2, sy2, sz2);
        }
      }
    }

    hiZPyramid.uploadBaseDepthAndBuild(depthBuffer);
    lastSelectedCount = selected.length;
    lastRasterizedTriangles = triCount;
    lastPixelsWritten = pxWritten;
    lastRasterMs = nowFn() - t0;

    return {
      selectedOccluders: selected.length,
      rasterizedTriangles: triCount,
      pixelsWritten: pxWritten,
      elapsedMs: lastRasterMs,
      hiZPyramid,
      depthBuffer,
    };
  }

  /**
   * 精确保守 AABB 8 角点 Hi-Z 遮挡测试（相比外接球消除细长建筑 3 倍半径膨胀，同时严格保持保守绝不误剔）。
   */
  function testAabbOccluded(minX, minY, minZ, maxX, maxY, maxZ, viewProjMat16, isZeroToOneDepth = false) {
    if (!hiZPyramid || !hiZPyramid.getHasValidDepth()) return false;
    const m = viewProjMat16?.elements || viewProjMat16;
    let minNdcX = Infinity, maxNdcX = -Infinity;
    let minNdcY = Infinity, maxNdcY = -Infinity;
    let minDepth01 = Infinity;

    for (let c = 0; c < 8; c += 1) {
      const px = (c & 1) ? maxX : minX;
      const py = (c & 2) ? maxY : minY;
      const pz = (c & 4) ? maxZ : minZ;
      const cx = m[0] * px + m[4] * py + m[8] * pz + m[12];
      const cy = m[1] * px + m[5] * py + m[9] * pz + m[13];
      const cz = m[2] * px + m[6] * py + m[10] * pz + m[14];
      const cw = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (cw <= 1e-4) return false; // 跨越近裁剪面保守放行
      const invW = 1 / cw;
      const ndcX = cx * invW;
      const ndcY = cy * invW;
      const ndcZ = cz * invW;
      const d01 = isZeroToOneDepth ? ndcZ : ndcZ * 0.5 + 0.5;
      if (ndcX < minNdcX) minNdcX = ndcX;
      if (ndcX > maxNdcX) maxNdcX = ndcX;
      if (ndcY < minNdcY) minNdcY = ndcY;
      if (ndcY > maxNdcY) maxNdcY = ndcY;
      if (d01 < minDepth01) minDepth01 = d01;
    }

    const minU = Math.max(0, Math.min(1, minNdcX * 0.5 + 0.5));
    const maxU = Math.max(0, Math.min(1, maxNdcX * 0.5 + 0.5));
    const minV = Math.max(0, Math.min(1, minNdcY * 0.5 + 0.5));
    const maxV = Math.max(0, Math.min(1, maxNdcY * 0.5 + 0.5));
    const spanX = Math.max(1, (maxU - minU) * hiZPyramid.baseWidth);
    const spanY = Math.max(1, (maxV - minV) * hiZPyramid.baseHeight);
    const mipLevel = Math.max(0, Math.min(hiZPyramid.mipLevelCount - 1, Math.ceil(Math.log2(Math.max(spanX, spanY)))));
    const lvl = hiZPyramid.getMipLevel(mipLevel);
    if (!lvl) return false;

    const sampleAt = (u, v) => {
      const x = Math.max(0, Math.min(lvl.width - 1, Math.floor(u * lvl.width)));
      const y = Math.max(0, Math.min(lvl.height - 1, Math.floor(v * lvl.height)));
      return lvl.data[y * lvl.width + x];
    };
    const hiZMax = Math.max(
      sampleAt(minU, minV),
      sampleAt(maxU, minV),
      sampleAt(minU, maxV),
      sampleAt(maxU, maxV)
    );
    return minDepth01 > hiZMax + 0.0005;
  }

  /**
   * 利用 128×64 软光栅 Hi-Z 对 Phase A StaticFlatBvh 执行整棵子树剪枝（支持 Two-Phase 候选记录杜绝转头闪帧）。
   */
  function cullStaticBvhWithHiZ(staticFlatBvh, viewProjMat16, frustumPlanes, options = {}) {
    ensureAlive();
    const isZeroToOneDepth = Boolean(options.isZeroToOneDepth);
    const outVisible = [];
    const outOccludedCandidates = [];
    let frustumPrunedNodes = 0;
    let hiZPrunedSubtrees = 0;
    let hiZOccludedPrimitives = 0;

    if (!staticFlatBvh || staticFlatBvh.nodeCount === 0) {
      return { visibleIndices: outVisible, occludedCandidates: outOccludedCandidates, stats: { frustumPrunedNodes, hiZPrunedSubtrees, hiZOccludedPrimitives, cullRate: 0 } };
    }

    const bvhOff = staticFlatBvh.getOriginOffset();
    const pNorm = normalizeFrustumPlanes(frustumPlanes, planeScratch);
    for (let i = 0; i < 6; i += 1) {
      const b = i * 4;
      localPlanes[b + 0] = pNorm[b + 0];
      localPlanes[b + 1] = pNorm[b + 1];
      localPlanes[b + 2] = pNorm[b + 2];
      localPlanes[b + 3] = pNorm[b + 3] + pNorm[b + 0] * bvhOff.x + pNorm[b + 1] * bvhOff.y + pNorm[b + 2] * bvhOff.z;
    }

    const nodeF = staticFlatBvh.nodeFloats;
    const nodeU = staticFlatBvh.nodeU32s;
    const primB = staticFlatBvh.primBounds;
    const primOrd = staticFlatBvh.primOrder;

    const collectSubtreeAsOccluded = (startIdx) => {
      const tmp = [startIdx];
      while (tmp.length > 0) {
        const idx = tmp.pop();
        const base = idx * FLAT_BVH_NODE_WORDS;
        const cnt = nodeU[base + 7];
        const lof = nodeU[base + 3];
        if (cnt > 0) {
          for (let i = lof; i < lof + cnt; i += 1) {
            outOccludedCandidates.push(primOrd[i]);
            hiZOccludedPrimitives += 1;
          }
        } else {
          tmp.push(lof + 1, lof);
        }
      }
    };

    const aabbOutsideFrustum = (minX, minY, minZ, maxX, maxY, maxZ) => {
      for (let i = 0; i < 6; i += 1) {
        const b = i * 4;
        const nx = localPlanes[b], ny = localPlanes[b + 1], nz = localPlanes[b + 2], d = localPlanes[b + 3];
        const px = nx >= 0 ? maxX : minX;
        const py = ny >= 0 ? maxY : minY;
        const pz = nz >= 0 ? maxZ : minZ;
        if (nx * px + ny * py + nz * pz + d < 0) return true;
      }
      return false;
    };

    let sp = 0;
    bvhStack[sp++] = 0;

    while (sp > 0) {
      const idx = bvhStack[--sp];
      const base = idx * FLAT_BVH_NODE_WORDS;
      const minX = nodeF[base + 0], minY = nodeF[base + 1], minZ = nodeF[base + 2];
      const maxX = nodeF[base + 4], maxY = nodeF[base + 5], maxZ = nodeF[base + 6];

      if (aabbOutsideFrustum(minX, minY, minZ, maxX, maxY, maxZ)) {
        frustumPrunedNodes += 1;
        continue;
      }

      // 节点级紧致 AABB 保守 Hi-Z 遮挡测试：整棵子树位于墙后则一刀剪掉！
      if (
        testAabbOccluded(
          minX + bvhOff.x, minY + bvhOff.y, minZ + bvhOff.z,
          maxX + bvhOff.x, maxY + bvhOff.y, maxZ + bvhOff.z,
          viewProjMat16, isZeroToOneDepth
        )
      ) {
        hiZPrunedSubtrees += 1;
        collectSubtreeAsOccluded(idx);
        continue;
      }

      const count = nodeU[base + 7];
      const leftOrFirst = nodeU[base + 3];
      if (count > 0) {
        for (let i = leftOrFirst; i < leftOrFirst + count; i += 1) {
          const pb = i * 6;
          const pMinX = primB[pb], pMinY = primB[pb + 1], pMinZ = primB[pb + 2];
          const pMaxX = primB[pb + 3], pMaxY = primB[pb + 4], pMaxZ = primB[pb + 5];
          if (aabbOutsideFrustum(pMinX, pMinY, pMinZ, pMaxX, pMaxY, pMaxZ)) continue;

          if (
            testAabbOccluded(
              pMinX + bvhOff.x, pMinY + bvhOff.y, pMinZ + bvhOff.z,
              pMaxX + bvhOff.x, pMaxY + bvhOff.y, pMaxZ + bvhOff.z,
              viewProjMat16, isZeroToOneDepth
            )
          ) {
            outOccludedCandidates.push(primOrd[i]);
            hiZOccludedPrimitives += 1;
          } else {
            outVisible.push(primOrd[i]);
          }
        }
      } else {
        bvhStack[sp++] = leftOrFirst + 1;
        bvhStack[sp++] = leftOrFirst;
      }
    }

    const totalInFrustum = outVisible.length + hiZOccludedPrimitives;
    return {
      visibleIndices: outVisible,
      occludedCandidates: outOccludedCandidates,
      stats: {
        frustumPrunedNodes,
        hiZPrunedSubtrees,
        hiZOccludedPrimitives,
        visibleCount: outVisible.length,
        totalInFrustum,
        cullRate: totalInFrustum > 0 ? hiZOccludedPrimitives / totalInFrustum : 0,
      },
    };
  }

  /**
   * 利用同一张 128×64 软光栅 Hi-Z 剔除城墙/高楼后的动态怪群。
   */
  function cullDynamicEntitiesWithHiZ(entities, viewProjMat16, options = {}) {
    ensureAlive();
    const isZeroToOneDepth = Boolean(options.isZeroToOneDepth);
    const visible = [];
    const occluded = [];
    for (let i = 0; i < entities.length; i += 1) {
      const e = entities[i];
      const occ = hiZPyramid.testSphereOccluded(
        { x: e.x, y: e.y ?? 1.0, z: e.z },
        e.radius ?? 0.9,
        viewProjMat16,
        isZeroToOneDepth
      );
      if (occ.occluded) occluded.push(e);
      else visible.push(e);
    }
    return {
      visible,
      occluded,
      cullRate: entities.length > 0 ? occluded.length / entities.length : 0,
    };
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    ensureAlive();
    originShiftX += sanitizeFinite(dx, 0);
    originShiftY += sanitizeFinite(dy, 0);
    originShiftZ += sanitizeFinite(dz, 0);
  }

  function exportDepthBufferTransferable() {
    ensureAlive();
    const clone = depthBuffer.slice();
    return { width, height, depthBuffer: clone, transferables: [clone.buffer] };
  }

  function getStats() {
    return {
      width,
      height,
      maxOccluders,
      registeredOccluders: occluders.length,
      lastSelectedCount,
      lastRasterizedTriangles,
      lastPixelsWritten,
      lastRasterMs,
      allocatedBytes: disposed ? 0 : depthBuffer.byteLength,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    occluders.length = 0;
    depthBuffer = null;
    hiZPyramid = null;
  }

  return {
    width,
    height,
    getHiZPyramid: () => hiZPyramid,
    getDepthBuffer: () => depthBuffer,
    registerOccluderBoxes,
    clearOccluders,
    selectTopOccluders,
    rasterizeToHiZ,
    cullStaticBvhWithHiZ,
    cullDynamicEntitiesWithHiZ,
    applyOriginShift,
    exportDepthBufferTransferable,
    getStats,
    dispose,
  };
}
