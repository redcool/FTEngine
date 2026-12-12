// DrsViewportAndUvMath.js — L2 渲染域公共 DRS 奇数视口与 UV Clamp 纯数学工具（FTEngine v0.1.10.0 · Phase J-3A KISS 瘦身）。
// 职责：
//   1. 统一收敛 GtaoLitePass / SimpleBloomPass / SimpleDofPass / ToneMapping / SsprPlanarReflectionPass 5 处重复手写的
//      奇数视口 DRS 缩放（如 390×844 × 0.75 = 292×633）、逐级 Mip 视口 >= 1px 保底与半纹素安全钳位；
//   2. 纯数学、零 DOM、零外部依赖、零 GC，单点修复全员生效。

function clampValue(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 计算任意基准分辨率在 DRS 系数下的有效整像素视口（严格保证宽高 >= 1px，且 390×844×0.75 精确命中 292×633）。
 */
export function computeDrsActiveViewport({
  maxWidth = 1920,
  maxHeight = 1080,
  baseWidth = maxWidth,
  baseHeight = maxHeight,
  drsScale = 1.0,
} = {}) {
  const maxW = Math.max(1, Math.trunc(Number(maxWidth) || 1920));
  const maxH = Math.max(1, Math.trunc(Number(maxHeight) || 1080));
  const curW = Math.max(1, Math.min(maxW, Math.trunc(Number(baseWidth) || maxW)));
  const curH = Math.max(1, Math.min(maxH, Math.trunc(Number(baseHeight) || maxH)));
  const scale = clampValue(Number(drsScale) || 1.0, 0.5, 1.0);
  const width = Math.max(1, Math.min(maxW, Math.floor(curW * scale)));
  const height = Math.max(1, Math.min(maxH, Math.floor(curH * scale)));
  return { x: 0, y: 0, width, height, maxWidth: maxW, maxHeight: maxH, drsScale: scale };
}

/**
 * 计算单级（全分辨率 / 半分辨率 / 任意 divisor 分辨率）预分配上限 RT 的有效 gl.viewport 与半纹素 UV Clamp 边界。
 */
export function computeDrsSubrectLayout({
  maxWidth = 1920,
  maxHeight = 1080,
  baseWidth = maxWidth,
  baseHeight = maxHeight,
  drsScale = 1.0,
  divisor = 1,
} = {}) {
  const div = Math.max(1, Math.trunc(Number(divisor) || 1));
  const full = computeDrsActiveViewport({ maxWidth, maxHeight, baseWidth, baseHeight, drsScale });
  const allocW = Math.max(1, Math.ceil(full.maxWidth / div));
  const allocH = Math.max(1, Math.ceil(full.maxHeight / div));
  const activeW = Math.max(1, Math.min(allocW, Math.floor(full.width / div)));
  const activeH = Math.max(1, Math.min(allocH, Math.floor(full.height / div)));
  const halfTexelU = 0.5 / allocW;
  const halfTexelV = 0.5 / allocH;
  const drsUvMaxU = activeW / allocW;
  const drsUvMaxV = activeH / allocH;

  return {
    allocWidth: allocW,
    allocHeight: allocH,
    viewport: { x: 0, y: 0, width: activeW, height: activeH },
    halfTexel: { u: Number(halfTexelU.toFixed(6)), v: Number(halfTexelV.toFixed(6)) },
    drsUvMax: { u: Number(drsUvMaxU.toFixed(6)), v: Number(drsUvMaxV.toFixed(6)) },
    clampMax: {
      u: Number(Math.max(halfTexelU, drsUvMaxU - halfTexelU).toFixed(6)),
      v: Number(Math.max(halfTexelV, drsUvMaxV - halfTexelV).toFixed(6)),
    },
  };
}

/**
 * 统一执行 clamp(uv, halfTexel, max(halfTexel, drsUvMax - halfTexel))，彻底杜绝奇数视口 DRS 右/底边缘黑边与渗漏。
 * 支持传入 out 对象实现热路径零 GC 原地写入。
 */
export function clampDrsUv(u, v, halfTexel, drsUvMax, out = null) {
  const minU = Math.max(0, Number(halfTexel?.u) || 0);
  const minV = Math.max(0, Number(halfTexel?.v) || 0);
  const maxU = Math.max(minU, (Number(drsUvMax?.u) || 1) - minU);
  const maxV = Math.max(minV, (Number(drsUvMax?.v) || 1) - minV);
  const cu = Number(clampValue(Number(u) || 0, minU, maxU).toFixed(6));
  const cv = Number(clampValue(Number(v) || 0, minV, maxV).toFixed(6));
  if (out) {
    out.u = cu;
    out.v = cv;
    return out;
  }
  return { u: cu, v: cv };
}

/**
 * 计算多级 Mip 金字塔（如 4 级 Dual-Kawase SimpleBloom）在奇数视口 DRS 下的逐级预分配尺寸、gl.viewport(>=1px) 与 UV Clamp 边界。
 */
export function computeDrsPyramidLayouts({
  maxWidth = 1920,
  maxHeight = 1080,
  baseWidth = maxWidth,
  baseHeight = maxHeight,
  drsScale = 1.0,
  maxLevels = 4,
  activeLevels = maxLevels,
  bytesPerPixel = 8,
} = {}) {
  const baseLayout = computeDrsSubrectLayout({ maxWidth, maxHeight, baseWidth, baseHeight, drsScale, divisor: 1 });
  const totalLevels = Math.max(1, Math.trunc(Number(maxLevels) || 4));
  const activeCount = clampValue(Math.trunc(Number(activeLevels) || 0), 0, totalLevels);
  const bpp = Math.max(1, Math.trunc(Number(bytesPerPixel) || 8));

  const levels = [];
  let prevAllocW = baseLayout.allocWidth;
  let prevAllocH = baseLayout.allocHeight;
  let prevActiveW = baseLayout.viewport.width;
  let prevActiveH = baseLayout.viewport.height;

  for (let i = 0; i < totalLevels; i += 1) {
    const allocW = Math.max(1, Math.ceil(prevAllocW / 2));
    const allocH = Math.max(1, Math.ceil(prevAllocH / 2));
    const activeW = Math.max(1, Math.min(allocW, Math.floor(prevActiveW / 2)));
    const activeH = Math.max(1, Math.min(allocH, Math.floor(prevActiveH / 2)));
    const halfTexelU = 0.5 / allocW;
    const halfTexelV = 0.5 / allocH;
    const drsUvMaxU = activeW / allocW;
    const drsUvMaxV = activeH / allocH;

    levels.push({
      level: i,
      active: i < activeCount,
      allocWidth: allocW,
      allocHeight: allocH,
      viewport: { x: 0, y: 0, width: activeW, height: activeH },
      halfTexel: { u: Number(halfTexelU.toFixed(6)), v: Number(halfTexelV.toFixed(6)) },
      drsUvMax: { u: Number(drsUvMaxU.toFixed(6)), v: Number(drsUvMaxV.toFixed(6)) },
      clampMax: {
        u: Number(Math.max(halfTexelU, drsUvMaxU - halfTexelU).toFixed(6)),
        v: Number(Math.max(halfTexelV, drsUvMaxV - halfTexelV).toFixed(6)),
      },
      byteLength: allocW * allocH * bpp,
    });

    prevAllocW = allocW;
    prevAllocH = allocH;
    prevActiveW = activeW;
    prevActiveH = activeH;
  }

  return {
    baseAllocWidth: baseLayout.allocWidth,
    baseAllocHeight: baseLayout.allocHeight,
    baseViewport: baseLayout.viewport,
    baseHalfTexel: baseLayout.halfTexel,
    baseDrsUvMax: baseLayout.drsUvMax,
    activeLevels: activeCount,
    levels,
  };
}
