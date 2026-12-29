// ClipmapDdgiSystem.js — 决策 #134 3 级嵌套环形 Clipmap DDGI 动态全局光系统（6×6+1px 八面体 Gutter 零渗色 + 3 级平滑过渡消条带，L0 · <=280L）。
// 零 Three.js / 零 DOM 依赖、0 Storage Buffer、直连 lighting-gi.json 真热更新。

import { getDefaultFtConfigRegistry } from '../config-system/index.js';
import {
  WGSL_CLIPMAP_DDGI_SAMPLE_HELPER,
  WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE,
} from './ClipmapDdgiShaders.js';

export {
  WGSL_CLIPMAP_DDGI_SAMPLE_HELPER,
  WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE,
};

export const DDGI_BLEND_MODES = Object.freeze({
  ADDITIVE_BOUNCE: 0,
  REPLACE_WITH_SH_FALLBACK: 1,
});

export const DEFAULT_DDGI_CASCADES = Object.freeze([
  Object.freeze({ spacing: 2.0, dims: [8, 4, 8] }),
  Object.freeze({ spacing: 6.0, dims: [8, 4, 8] }),
  Object.freeze({ spacing: 18.0, dims: [8, 4, 8] }),
]);

/** 计算单级 Clipmap 在相机新位置下的整格吸附原点与环形滚动偏移（纯 CPU 数学，零 GC）。 */
export function updateClipmapCascadeScroll(camPos3, spacing, dims3, prevOrigin3 = null) {
  const s = Math.max(0.5, Number(spacing) || 2.0);
  const hx = Math.floor(((dims3[0] || 8) - 1) * 0.5);
  const hy = Math.floor(((dims3[1] || 4) - 1) * 0.5);
  const hz = Math.floor(((dims3[2] || 8) - 1) * 0.5);
  const gx = Math.floor((camPos3[0] || 0) / s) - hx;
  const gy = Math.floor((camPos3[1] || 0) / s) - hy;
  const gz = Math.floor((camPos3[2] || 0) / s) - hz;
  const origin = [gx * s, gy * s, gz * s];
  const prevGx = prevOrigin3 ? Math.round(prevOrigin3[0] / s) : gx;
  const prevGy = prevOrigin3 ? Math.round(prevOrigin3[1] / s) : gy;
  const prevGz = prevOrigin3 ? Math.round(prevOrigin3[2] / s) : gz;
  const movedCells = [gx - prevGx, gy - prevGy, gz - prevGz];
  const dirty = movedCells[0] !== 0 || movedCells[1] !== 0 || movedCells[2] !== 0;
  return { origin, gridOrigin: [gx, gy, gz], movedCells, dirty };
}

/** CPU 同源八面体编码/解码与 6×6 + 1px 标准折叠镜像 Gutter 解析（供无头单测数学验证零跨探针渗色）。 */
export function octEncodeDdgiCpu(dir3) {
  const len = Math.hypot(dir3[0] || 0, dir3[1] || 0, dir3[2] || 0) || 1;
  const dx = (dir3[0] || 0) / len, dy = (dir3[1] || 0) / len, dz = (dir3[2] || 0) / len;
  const invL1 = 1 / Math.max(1e-6, Math.abs(dx) + Math.abs(dy) + Math.abs(dz));
  let px = dx * invL1, py = dy * invL1;
  if (dz < 0) {
    const sx = px >= 0 ? 1 : -1, sy = py >= 0 ? 1 : -1;
    const nx = (1 - Math.abs(py)) * sx;
    const ny = (1 - Math.abs(px)) * sy;
    px = nx; py = ny;
  }
  return [Math.max(0, Math.min(1, px * 0.5 + 0.5)), Math.max(0, Math.min(1, py * 0.5 + 0.5))];
}

export function octDecodeDdgiCpu(u, v) {
  const px = u * 2 - 1, py = v * 2 - 1;
  let vx = px, vy = py, vz = 1 - Math.abs(px) - Math.abs(py);
  if (vz < 0) {
    const sx = vx >= 0 ? 1 : -1, sy = vy >= 0 ? 1 : -1;
    const nx = (1 - Math.abs(vy)) * sx;
    const ny = (1 - Math.abs(vx)) * sy;
    vx = nx; vy = ny;
  }
  const len = Math.hypot(vx, vy, vz) || 1;
  return [vx / len, vy / len, vz / len];
}

export function resolveDdgiGutterSourceCoordCpu(lx, ly) {
  if (lx >= 1 && lx <= 6 && ly >= 1 && ly <= 6) return [lx, ly];
  if (lx === 0 && ly === 0) return [6, 6];
  if (lx === 7 && ly === 0) return [1, 6];
  if (lx === 0 && ly === 7) return [6, 1];
  if (lx === 7 && ly === 7) return [1, 1];
  if (ly === 0) return [7 - lx, 1];
  if (ly === 7) return [7 - lx, 6];
  if (lx === 0) return [1, 7 - ly];
  return [6, 7 - ly];
}

export function mapDdgiProbeAtlasUvCpu(pxIdx, pyIdx, octUv2, probesPerRow, probesRows) {
  const u = Math.max(0, Math.min(1, octUv2[0]));
  const v = Math.max(0, Math.min(1, octUv2[1]));
  return [
    (pxIdx + 1.0 / 8 + u * (6 / 8)) / Math.max(1, probesPerRow),
    (pyIdx + 1.0 / 8 + v * (6 / 8)) / Math.max(1, probesRows),
  ];
}

/** CPU 同源 3 级联平滑包裹与重叠区 smoothstep 混合评估器（用于定量验证斜坡 0 周期条带与级联边界 C1 平滑）。 */
export function evaluateDdgi3CascadesCpu({ worldPos, normal = [0, 1, 0], viewDir = [0, 0, 1], cascades = DEFAULT_DDGI_CASCADES, origins = null, evalProbeIrradiance = null }) {
  const smoothstep = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-6, e1 - e0))); return t * t * (3 - 2 * t); };
  const sampleSingle = (cIdx) => {
    const c = cascades[cIdx];
    const orig = origins?.[cIdx] || [-(c.dims[0] - 1) * 0.5 * c.spacing, -(c.dims[1] - 1) * 0.5 * c.spacing, -(c.dims[2] - 1) * 0.5 * c.spacing];
    const bias = [
      worldPos[0] + (normal[0] * 0.14 + viewDir[0] * 0.05) * c.spacing,
      worldPos[1] + (normal[1] * 0.14 + viewDir[1] * 0.05) * c.spacing,
      worldPos[2] + (normal[2] * 0.14 + viewDir[2] * 0.05) * c.spacing,
    ];
    const rel = [(bias[0] - orig[0]) / c.spacing, (bias[1] - orig[1]) / c.spacing, (bias[2] - orig[2]) / c.spacing];
    const maxC = [c.dims[0] - 1, c.dims[1] - 1, c.dims[2] - 1];
    if (rel[0] < 0 || rel[1] < 0 || rel[2] < 0 || rel[0] > maxC[0] || rel[1] > maxC[1] || rel[2] > maxC[2]) {
      return { rgb: [0, 0, 0], cov: 0 };
    }
    const base = [
      Math.max(0, Math.min(c.dims[0] - 2, Math.floor(rel[0]))),
      Math.max(0, Math.min(c.dims[1] - 2, Math.floor(rel[1]))),
      Math.max(0, Math.min(c.dims[2] - 2, Math.floor(rel[2]))),
    ];
    const a = [Math.max(0, Math.min(1, rel[0] - base[0])), Math.max(0, Math.min(1, rel[1] - base[1])), Math.max(0, Math.min(1, rel[2] - base[2]))];
    const sum = [0, 0, 0];
    let wSum = 0;
    for (let i = 0; i < 8; i += 1) {
      const ox = i & 1, oy = (i >> 1) & 1, oz = (i >> 2) & 1;
      const pc = [base[0] + ox, base[1] + oy, base[2] + oz];
      const pp = [orig[0] + pc[0] * c.spacing, orig[1] + pc[1] * c.spacing, orig[2] + pc[2] * c.spacing];
      const dx = pp[0] - bias[0], dy = pp[1] - bias[1], dz = pp[2] - bias[2];
      const dist = Math.max(1e-3, Math.hypot(dx, dy, dz));
      const dotN = (dx * normal[0] + dy * normal[1] + dz * normal[2]) / dist;
      const smoothBack = Math.pow(Math.max(0, Math.min(1, dotN * 0.5 + 0.5)), 2) + 0.2;
      const triW = (ox ? a[0] : 1 - a[0]) * (oy ? a[1] : 1 - a[1]) * (oz ? a[2] : 1 - a[2]);
      const w = Math.max(1e-5, triW * smoothBack);
      const irr = typeof evalProbeIrradiance === 'function' ? evalProbeIrradiance(pp, normal, cIdx) : [0.5, 0.45, 0.4];
      sum[0] += irr[0] * w; sum[1] += irr[1] * w; sum[2] += irr[2] * w; wSum += w;
    }
    const edgeDist = Math.min(rel[0], maxC[0] - rel[0], rel[1], maxC[1] - rel[1], rel[2], maxC[2] - rel[2]);
    return { rgb: [sum[0] / wSum, sum[1] / wSum, sum[2] / wSum], cov: smoothstep(0, 1.85, edgeDist) };
  };

  const d2 = sampleSingle(2), d1 = sampleSingle(1), d0 = sampleSingle(0);
  const a0 = smoothstep(0, 1, d0.cov);
  const a1 = (1 - a0) * smoothstep(0, 1, d1.cov);
  const a2 = (1 - a0 - a1) * smoothstep(0, 1, d2.cov);
  const cov = Math.max(0, Math.min(1, a0 + a1 + a2));
  if (cov <= 1e-5) return { rgb: [0, 0, 0], coverage: 0 };
  const col = [0, 1, 2].map((k) => (d0.rgb[k] * a0 + d1.rgb[k] * a1 + d2.rgb[k] * a2) / cov);
  return { rgb: col, coverage: cov };
}

/** 创建独立 WebGPU 3 级 Clipmap DDGI 动态全局光系统（6×6+1px 镜像 Gutter 双缓冲图集 + lighting-gi.json 热更新）。 */
export function createWebGpuClipmapDdgiSystem({
  device = null,
  configRegistry = getDefaultFtConfigRegistry(),
  cascades = DEFAULT_DDGI_CASCADES,
  enabled = true,
  blendMode = undefined,
  giIntensity = undefined,
  hysteresis = undefined,
} = {}) {
  const cfg0 = configRegistry.getDomain('lighting-gi').clipmapDdgi;
  const cascadeList = cascades.slice(0, 3).map((c, idx) => ({
    spacing: idx === 0 ? (cfg0.cascade0Spacing ?? c.spacing) : (idx === 1 ? (cfg0.cascade1Spacing ?? c.spacing) : (cfg0.cascade2Spacing ?? c.spacing)),
    dims: [...c.dims],
  }));
  const count = cascadeList.length;
  const maxProbesX = Math.max(...cascadeList.map((c) => c.dims[0] * c.dims[2]));
  const maxProbesY = Math.max(...cascadeList.map((c) => c.dims[1]));
  const atlasW = maxProbesX * 8, atlasH = maxProbesY * 8;

  let pipe = null, irrTexA = null, irrTexB = null, depthTex = null, atlasSampler = null;
  let viewIrrA = null, viewIrrB = null, viewDepth = null, uniformSlots = [], bgABList = [], bgBAList = [];

  const origins = cascadeList.map(() => [0, 0, 0]);
  const uBuf = new ArrayBuffer(96), uF32 = new Float32Array(uBuf), uU32 = new Uint32Array(uBuf);
  let ping = 0, frameIdx = 0, isOn = Boolean(enabled);
  let curMode = (blendMode ?? cfg0.blendMode) === DDGI_BLEND_MODES.REPLACE_WITH_SH_FALLBACK ? 1 : 0;
  let curIntensity = Math.max(0, Math.min(2.5, Number(giIntensity ?? cfg0.giIntensity) || 0.48));
  let curHyst = Math.max(0.5, Math.min(0.98, Number(hysteresis ?? cfg0.hysteresis) || 0.88));
  let disposed = false;

  const unsubConfig = configRegistry.onChange(({ domain, values }) => {
    const d = domain === 'lighting-gi' ? values?.clipmapDdgi : null;
    if (!d || disposed) return;
    if (d.blendMode !== undefined) curMode = d.blendMode === 1 ? 1 : 0;
    if (d.giIntensity !== undefined) curIntensity = Math.max(0, Math.min(2.5, Number(d.giIntensity) || 0));
    if (d.hysteresis !== undefined) curHyst = Math.max(0.5, Math.min(0.98, Number(d.hysteresis) || 0.88));
    if (d.cascade0Spacing !== undefined && cascadeList[0]) cascadeList[0].spacing = d.cascade0Spacing;
    if (d.cascade1Spacing !== undefined && cascadeList[1]) cascadeList[1].spacing = d.cascade1Spacing;
    if (d.cascade2Spacing !== undefined && cascadeList[2]) cascadeList[2].spacing = d.cascade2Spacing;
  });

  function ensureGpu() {
    if (pipe || !device) return;
    pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: WGSL_CLIPMAP_DDGI_UPDATE_COMPUTE }), entryPoint: 'main' } });
    const texUsage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST;
    irrTexA = device.createTexture({ size: [atlasW, atlasH, count], format: 'rgba16float', usage: texUsage });
    irrTexB = device.createTexture({ size: [atlasW, atlasH, count], format: 'rgba16float', usage: texUsage });
    depthTex = device.createTexture({ size: [atlasW, atlasH, count], format: 'rgba16float', usage: texUsage });
    atlasSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    uniformSlots = Array.from({ length: count }, () => device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    viewIrrA = irrTexA.createView({ dimension: '2d-array' });
    viewIrrB = irrTexB.createView({ dimension: '2d-array' });
    viewDepth = depthTex.createView({ dimension: '2d-array' });
    bgABList = uniformSlots.map((u) => device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: viewIrrA }, { binding: 2, resource: viewIrrB }, { binding: 3, resource: viewDepth }] }));
    bgBAList = uniformSlots.map((u) => device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: viewIrrB }, { binding: 2, resource: viewIrrA }, { binding: 3, resource: viewDepth }] }));
  }
  if (device) ensureGpu();

  function encodeUpdate(encoder, { camPos3, sunDir3 = [0.58, 0.72, 0.38], sunColor3 = [1, 0.93, 0.8], sunIntensity = 3.1, groundBounceTint = [0.58, 0.46, 0.34], skyZenithColor = [0.28, 0.36, 0.48], groundHeightY = 0 } = {}) {
    if (disposed || !isOn || !device) return false;
    ensureGpu();
    const isInitFrame = frameIdx === 0;
    frameIdx += 1;
    const wgX = Math.ceil(atlasW / 8), wgY = Math.ceil(atlasH / 8);
    const bgs = ping === 0 ? bgABList : bgBAList;
    for (let c = 0; c < count; c += 1) {
      const sc = updateClipmapCascadeScroll(camPos3, cascadeList[c].spacing, cascadeList[c].dims, origins[c]);
      origins[c] = sc.origin;
      uF32[0] = sc.origin[0]; uF32[1] = sc.origin[1]; uF32[2] = sc.origin[2]; uF32[3] = cascadeList[c].spacing;
      uU32[4] = cascadeList[c].dims[0]; uU32[5] = cascadeList[c].dims[1]; uU32[6] = cascadeList[c].dims[2]; uU32[7] = c;
      uF32[8] = sunDir3[0]; uF32[9] = sunDir3[1]; uF32[10] = sunDir3[2]; uF32[11] = sunIntensity;
      uF32[12] = sunColor3[0]; uF32[13] = sunColor3[1]; uF32[14] = sunColor3[2]; uF32[15] = (isInitFrame || sc.dirty) ? 0.0 : curHyst;
      uF32[16] = groundBounceTint[0]; uF32[17] = groundBounceTint[1]; uF32[18] = groundBounceTint[2]; uF32[19] = groundHeightY;
      uF32[20] = skyZenithColor[0]; uF32[21] = skyZenithColor[1]; uF32[22] = skyZenithColor[2]; uF32[23] = curIntensity;
      device.queue.writeBuffer(uniformSlots[c], 0, uBuf);
    }
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipe);
    for (let c = 0; c < count; c += 1) { pass.setBindGroup(0, bgs[c]); pass.dispatchWorkgroups(wgX, wgY, 1); }
    pass.end();
    ping ^= 1;
    return true;
  }

  return {
    encodeUpdate,
    get atlasSampler() { ensureGpu(); return atlasSampler; },
    getIrradianceView: () => { ensureGpu(); return ping === 0 ? viewIrrA : viewIrrB; },
    getDepthView: () => { ensureGpu(); return viewDepth; },
    getCascades: () => cascadeList.map((c) => ({ spacing: c.spacing, dims: [...c.dims] })),
    setEnabled: (v) => { isOn = Boolean(v); },
    setBlendMode: (m) => { curMode = m === DDGI_BLEND_MODES.REPLACE_WITH_SH_FALLBACK ? 1 : 0; },
    setIntensity: (v) => { curIntensity = Math.max(0, Math.min(2.5, Number(v) || 0)); },
    get isEnabled() { return isOn; },
    get blendMode() { return curMode; },
    getStats: () => ({ enabled: isOn, blendMode: curMode, giIntensity: curIntensity, hysteresis: curHyst, cascadeCount: count, atlasSize: [atlasW, atlasH], probeInnerTexels: 6, gutterPx: 1, origins: origins.map((o) => [...o]), spacings: cascadeList.map((c) => c.spacing), disposed }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsubConfig();
      irrTexA?.destroy(); irrTexB?.destroy(); depthTex?.destroy();
      uniformSlots.forEach((u) => u.destroy());
    },
  };
}

export function createClipmapDdgiRenderGraphPass(ddgiSystem, { name = 'l5_clipmap_ddgi_update', stage = 47.5 } = {}) {
  return {
    name,
    stage,
    isActive: () => Boolean(ddgiSystem?.isEnabled),
    encode(encoder, frameCtx) {
      ddgiSystem.encodeUpdate(encoder, {
        camPos3: frameCtx.camPos3,
        sunDir3: frameCtx.curSunDir || frameCtx.sunDir3,
        sunColor3: frameCtx.sunColor3,
        sunIntensity: frameCtx.curSunInt ?? frameCtx.sunIntensity ?? 3.1,
      });
    },
    dispose: () => ddgiSystem?.dispose?.(),
  };
}
