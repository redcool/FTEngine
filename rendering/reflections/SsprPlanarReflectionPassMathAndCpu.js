// SsprPlanarReflectionPassMathAndCpu.js — SSPR 任意反射平面数学、DRS 半分辨布局、原子哈希编解码与 CPU 补洞参考求解（L2 · <=170L）。
// 单一职责：隔离纯数学平面反射、32-bit 距离优先哈希键与 CPU 对照实现，避免热路径补洞构造每像素临时数组。

import { clampScalar } from '../../core/NumericGuards.js';
import { computeDrsSubrectLayout } from '../common/DrsViewportAndUvMath.js';
import { computeDispatchDimensions } from '../common/ComputeShaderTools.js';

export const SSPR_MODES = Object.freeze({
  WEBGPU_ARBITRARY_PLANE: 'webgpu_arbitrary_plane',
  WEBGL2_IBL_FALLBACK: 'webgl2_ibl_fallback',
  DISABLED: 'disabled',
});

export const SSPR_DEFAULT_HORIZONTAL_WATER_PLANE = Object.freeze([0, 1, 0, 0]);
export const SSPR_DEFAULT_VERTICAL_MIRROR_PLANE = Object.freeze([0, 0, 1, 0]);

/**
 * 归一化任意平面方程 (nx, ny, nz, d)，满足 dot(n, p) + d = 0。
 */
export function normalizeReflectionPlane(plane = SSPR_DEFAULT_HORIZONTAL_WATER_PLANE) {
  const nx = Number(plane?.[0]) || 0;
  const ny = Number(plane?.[1]) || 0;
  const nz = Number(plane?.[2]) || 0;
  const d = Number(plane?.[3]) || 0;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return [0, 1, 0, 0];
  return [
    Number((nx / len).toFixed(6)),
    Number((ny / len).toFixed(6)),
    Number((nz / len).toFixed(6)),
    Number((d / len).toFixed(6)),
  ];
}

/**
 * 任意平面镜像反射世界坐标：p' = p - 2 * (dot(n, p) + d) * n（同时支持水平水面与垂直镜墙）。
 */
export function projectWorldPointAcrossPlane(worldPos, plane = SSPR_DEFAULT_HORIZONTAL_WATER_PLANE) {
  const n = normalizeReflectionPlane(plane);
  const px = Number(worldPos?.[0]) || 0;
  const py = Number(worldPos?.[1]) || 0;
  const pz = Number(worldPos?.[2]) || 0;
  const signedDist = n[0] * px + n[1] * py + n[2] * pz + n[3];
  return {
    signedDistance: Number(signedDist.toFixed(6)),
    abovePlane: signedDist >= 0,
    reflectedWorldPos: [
      Number((px - 2 * signedDist * n[0]).toFixed(6)),
      Number((py - 2 * signedDist * n[1]).toFixed(6)),
      Number((pz - 2 * signedDist * n[2]).toFixed(6)),
    ],
  };
}

/**
 * 计算半分辨率 SSPR 在任意视口与 DRS 0.75× 下的精确同步尺寸与 UV Clamp 边界（杜绝 DRS 缩放反射错位）。
 */
export function computeSsprDrsHalfResLayout({
  maxWidth = 1920,
  maxHeight = 1080,
  baseWidth = maxWidth,
  baseHeight = maxHeight,
  drsScale = 1.0,
} = {}) {
  const layout = computeDrsSubrectLayout({ maxWidth, maxHeight, baseWidth, baseHeight, drsScale, divisor: 2 });
  const dispatchDims = computeDispatchDimensions(layout.viewport.width, layout.viewport.height, 1, [8, 8, 1]);
  return {
    ...layout,
    workgroupsX: dispatchDims.x,
    workgroupsY: dispatchDims.y,
    dispatchSkipped: dispatchDims.skipped,
  };
}

/**
 * 打包 32-bit 距离优先原子哈希键（高 12 位量化距平面距离，低 20 位编码源像素坐标），供 WGSL atomicMin 确定性消歧防撕裂。
 */
export function packSsprAtomicHashKey(srcX, srcY, normalizedDistance) {
  const d12 = clampScalar(Math.round(clampScalar(Number(normalizedDistance) || 0, 0, 1) * 4095), 0, 4095) >>> 0;
  const qx = clampScalar(Math.trunc(Number(srcX) || 0), 0, 1023) >>> 0;
  const qy = clampScalar(Math.trunc(Number(srcY) || 0), 0, 1023) >>> 0;
  return (((d12 << 20) | (qy << 10) | qx) >>> 0);
}

export function unpackSsprAtomicHashKey(packedKey) {
  const v = Number(packedKey) >>> 0;
  return {
    srcX: v & 0x3ff,
    srcY: (v >>> 10) & 0x3ff,
    distQuantized: (v >>> 20) & 0xfff,
  };
}

/**
 * CPU 参考模拟任意平面原子哈希投影 + 2~3 步邻域补洞（零逐像素临时候选数组分配）。
 */
export function evaluateSsprArbitraryPlaneCpu({
  samples = [],
  plane = SSPR_DEFAULT_HORIZONTAL_WATER_PLANE,
  width = 64,
  height = 36,
  drsScale = 1.0,
  holeFillSteps = 3,
} = {}) {
  const layout = computeSsprDrsHalfResLayout({
    maxWidth: width * 2,
    maxHeight: height * 2,
    baseWidth: width * 2,
    baseHeight: height * 2,
    drsScale,
  });
  const activeW = layout.viewport.width;
  const activeH = layout.viewport.height;
  const SENTINEL = 0xffffffff;
  const hashBuf = new Uint32Array(activeW * activeH);
  hashBuf.fill(SENTINEL);
  let projectedHits = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    if (!s) continue;
    const proj = projectWorldPointAcrossPlane(s.worldPos, plane);
    if (!proj.abovePlane) continue;
    const dstU = clampScalar(Number(s.reflectedScreenUv?.[0] ?? s.screenUv?.[0] ?? 0.5), 0, 0.9999);
    const dstV = clampScalar(Number(s.reflectedScreenUv?.[1] ?? s.screenUv?.[1] ?? 0.5), 0, 0.9999);
    const dstX = Math.min(activeW - 1, Math.floor(dstU * activeW));
    const dstY = Math.min(activeH - 1, Math.floor(dstV * activeH));
    const srcX = Math.min(activeW - 1, Math.floor(clampScalar(Number(s.screenUv?.[0] ?? 0.5), 0, 0.9999) * activeW));
    const srcY = Math.min(activeH - 1, Math.floor(clampScalar(Number(s.screenUv?.[1] ?? 0.5), 0, 0.9999) * activeH));
    const key = packSsprAtomicHashKey(srcX, srcY, clampScalar(proj.signedDistance / 40.0, 0, 1));
    const idx = dstY * activeW + dstX;
    if (key < hashBuf[idx]) {
      if (hashBuf[idx] === SENTINEL) projectedHits += 1;
      hashBuf[idx] = key;
    }
  }

  // 2~3 步轻量邻域补洞（四向直接标量查表，零每像素临时数组）
  const steps = clampScalar(Math.trunc(Number(holeFillSteps) || 3), 1, 3);
  let holeFilledCount = 0;
  const resolved = new Uint32Array(hashBuf);
  for (let y = 0; y < activeH; y += 1) {
    const rowBase = y * activeW;
    for (let x = 0; x < activeW; x += 1) {
      const idx = rowBase + x;
      if (hashBuf[idx] !== SENTINEL) continue;
      let found = SENTINEL;
      for (let r = 1; r <= steps && found === SENTINEL; r += 1) {
        if (x + r < activeW) { const k = hashBuf[rowBase + x + r]; if (k < found) found = k; }
        if (x >= r) { const k = hashBuf[rowBase + x - r]; if (k < found) found = k; }
        if (y + r < activeH) { const k = hashBuf[(y + r) * activeW + x]; if (k < found) found = k; }
        if (y >= r) { const k = hashBuf[(y - r) * activeW + x]; if (k < found) found = k; }
      }
      if (found !== SENTINEL) {
        resolved[idx] = found;
        holeFilledCount += 1;
      }
    }
  }

  return { layout, projectedHits, holeFilledCount, holeFillSteps: steps, hashBuffer: resolved };
}
