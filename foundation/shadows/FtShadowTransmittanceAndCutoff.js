// FtShadowTransmittanceAndCutoff.js — L0 双模镂空/透光阴影核心（Mode 1 默认开 1024² r8unorm 0-discard 乘法透光图 + Mode 2 默认关 shadowCasterCutoff · <=240L）。
// 严守 L0 零 ../ 导入、零 DOM、零 Web3D 框架；着色器真源独立至 FtShadowCutoutShaders.js，本文件专注管线策略、CPU 参考与零泄漏控制器。

import { combineOpaqueAndTransmittanceShadow } from './FtShadowColorMath.js';
export {
  WGSL_FT_SHADOW_TRANSMITTANCE_PASS,
  WGSL_FT_SHADOW_TRANSMITTANCE_SAMPLER_HELPER,
  GLSL300_FT_SHADOW_TRANSMITTANCE_VERT,
  GLSL300_FT_SHADOW_TRANSMITTANCE_FRAG,
  WGSL_FT_SHADOW_CASTER_CUTOFF_PASS,
  GLSL300_FT_SHADOW_CASTER_CUTOFF_VERT,
  GLSL300_FT_SHADOW_CASTER_CUTOFF_FRAG,
} from './FtShadowCutoutShaders.js';

export const FT_SHADOW_TRANSMITTANCE_RESOLUTION = 1024;
export const FT_SHADOW_TRANSMITTANCE_FORMAT = 'r8unorm';
export const FT_SHADOW_TRANSMITTANCE_VRAM_BYTES = FT_SHADOW_TRANSMITTANCE_RESOLUTION * FT_SHADOW_TRANSMITTANCE_RESOLUTION; // 1,048,576 B = 1.0 MB

export const FT_SHADOW_TRANSMITTANCE_DEFAULTS = Object.freeze({
  enabled: true,
  resolution: FT_SHADOW_TRANSMITTANCE_RESOLUTION,
  format: FT_SHADOW_TRANSMITTANCE_FORMAT,
  vramBytes: FT_SHADOW_TRANSMITTANCE_VRAM_BYTES,
  depthWriteEnabled: false,
  depthCompare: 'less-equal',
  reversedZDepthCompare: 'greater-equal',
  clearValue: 1.0,
});

export const FT_SHADOW_CUTOFF_QUEUE_RANGE = Object.freeze({ min: 2450, max: 2500 });

export const FT_SHADOW_CUTOFF_DEFAULTS = Object.freeze({
  defaultCutoff: 0.0,
  maxActiveCascade: 0,
  renderQueueMin: FT_SHADOW_CUTOFF_QUEUE_RANGE.min,
  renderQueueMax: FT_SHADOW_CUTOFF_QUEUE_RANGE.max,
  offloadFarCascades: true,
});

function clamp01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? (n < 0 ? 0 : (n > 1 ? 1 : n)) : 0;
}

/** 构造 Mode 1（1024² r8unorm 硬件乘法混合透光率图）WebGPU 管线与纹理描述器（严格 depthWrite=false，零像素丢弃保 Early-Z）。 */
export function buildShadowTransmittancePipelineConfig({ reversedZ = false, resolution = FT_SHADOW_TRANSMITTANCE_RESOLUTION } = {}) {
  const res = Math.max(256, Math.min(2048, Math.trunc(Number(resolution) || FT_SHADOW_TRANSMITTANCE_RESOLUTION)));
  const texUsage = (globalThis.GPUTextureUsage?.RENDER_ATTACHMENT ?? 0x10) | (globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 0x04);
  return {
    textureDesc: { label: 'ft_shadow_transmittance_r8', size: [res, res, 1], format: FT_SHADOW_TRANSMITTANCE_FORMAT, usage: texUsage, byteLength: res * res },
    colorTarget: {
      format: FT_SHADOW_TRANSMITTANCE_FORMAT,
      writeMask: globalThis.GPUColorWrite?.RED ?? 0x1,
      blend: {
        // 硬件乘法混合：dst = dst * transmittance，无需排序即可自然叠乘多层叶片透光
        color: { srcFactor: 'zero', dstFactor: 'src', operation: 'add' },
        alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
      },
    },
    depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: reversedZ ? 'greater-equal' : 'less-equal' },
    clearValue: { r: 1.0, g: 1.0, b: 1.0, a: 1.0 },
  };
}

/** CPU 参考评估多层植被/半透明物体的硬件乘法透光叠乘结果（例如两层 0.5 透光叠乘 = 0.25）。 */
export function evaluateTransmittanceStackCpu(layers = []) {
  let transmittance = 1.0;
  for (let i = 0; i < layers.length; i += 1) {
    const item = layers[i];
    if (!item) continue;
    transmittance *= clamp01(1.0 - clamp01(item.alpha ?? 1.0) * clamp01(item.shadowOpacity ?? 1.0));
  }
  return transmittance;
}

/** 评估 Mode 2（显式 shadowCasterCutoff 精确镂空阴影投射器）激活门禁：默认关、仅 2450..2500 且 Cascade 1/2 降载关闭。 */
export function shouldRunShadowCasterCutoff({
  shadowCasterCutoff = 0.0, cascadeIndex = 0, renderQueue = 2450,
  maxActiveCascade = FT_SHADOW_CUTOFF_DEFAULTS.maxActiveCascade,
  offloadFarCascades = FT_SHADOW_CUTOFF_DEFAULTS.offloadFarCascades,
} = {}) {
  const cutoff = clamp01(shadowCasterCutoff);
  if (cutoff <= 0.001) return { active: false, reason: 'cutoff_disabled', cutoff: 0.0, cascadeIndex, renderQueue };
  const q = Math.trunc(Number(renderQueue) || 0);
  if (q < FT_SHADOW_CUTOFF_QUEUE_RANGE.min || q > FT_SHADOW_CUTOFF_QUEUE_RANGE.max) {
    return { active: false, reason: 'outside_alpha_test_queue_range', cutoff, cascadeIndex, renderQueue: q };
  }
  const cIdx = Math.max(0, Math.trunc(Number(cascadeIndex) || 0));
  if (offloadFarCascades && cIdx > Math.max(0, Math.trunc(Number(maxActiveCascade) || 0))) {
    return { active: false, reason: 'far_cascade_offloaded', cutoff, cascadeIndex: cIdx, renderQueue: q };
  }
  return { active: true, reason: 'active_cutout_shadow_caster', cutoff, cascadeIndex: cIdx, renderQueue: q };
}

/** 创建双模镂空/透光阴影管理器（Mode 1 默认开 + 空队列 0ms 跳过 + Mode 2 按槽位显式开关 + 4 轮 +0/+0 零泄漏）。 */
export function createFtShadowTransmittanceAndCutoffPass({
  device = null, resolution = FT_SHADOW_TRANSMITTANCE_RESOLUTION, reversedZ = false,
  transmittanceEnabled = true, maxActiveCutoffCascade = FT_SHADOW_CUTOFF_DEFAULTS.maxActiveCascade,
} = {}) {
  const cfg = buildShadowTransmittancePipelineConfig({ reversedZ, resolution });
  const copyDst = globalThis.GPUTextureUsage?.COPY_DST ?? 0x02;
  const texBinding = globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 0x04;
  const bufUniform = (globalThis.GPUBufferUsage?.UNIFORM ?? 0x40) | (globalThis.GPUBufferUsage?.COPY_DST ?? 0x08);
  let enabled = Boolean(transmittanceEnabled), disposed = false;
  let emptyQueueSkips = 0, executedPasses = 0, lastCasterCount = 0, allocatedGpuResources = 0;
  let whiteTex = null, whiteView = null, transTex = null, transView = null, linSampler = null, uniBuf = null;
  const slotCutoffs = new Map(), uniF32 = new Float32Array(20);
  let queuedCasters = [];

  if (device && typeof device.createTexture === 'function') {
    whiteTex = device.createTexture({ label: 'ft_shadow_trans_white_1x1', size: [1, 1, 1], format: FT_SHADOW_TRANSMITTANCE_FORMAT, usage: texBinding | copyDst });
    allocatedGpuResources += 1;
    device.queue?.writeTexture?.({ texture: whiteTex }, new Uint8Array([255]), { bytesPerRow: 1 }, [1, 1, 1]);
    whiteView = whiteTex.createView();
    if (typeof device.createSampler === 'function') {
      linSampler = device.createSampler({ label: 'ft_shadow_trans_lin', magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
      allocatedGpuResources += 1;
    }
    if (typeof device.createBuffer === 'function') {
      uniBuf = device.createBuffer({ label: 'ft_shadow_trans_uni_80b', size: 80, usage: bufUniform });
      allocatedGpuResources += 1;
    }
  }

  function ensureTransmittanceTarget() {
    if (disposed || !device || typeof device.createTexture !== 'function') return false;
    if (!transTex) {
      transTex = device.createTexture(cfg.textureDesc);
      transView = transTex.createView();
      allocatedGpuResources += 1;
    }
    return Boolean(transView);
  }

  function encodeTransmittancePass(encoder, { lightVP = null, depthView = null, casters = queuedCasters, onDrawCaster = null } = {}) {
    const activeCasters = (disposed || !enabled || !Array.isArray(casters)) ? [] : casters.filter((c) => c && c.enabled !== false && (Number(c.shadowOpacity ?? 1) > 0.001));
    lastCasterCount = activeCasters.length;
    if (activeCasters.length === 0) {
      emptyQueueSkips += 1;
      return { executed: false, skippedEmptyQueue: true, casterCount: 0, view: whiteView, gpuMs: 0 };
    }
    if (!encoder || !ensureTransmittanceTarget()) {
      return { executed: false, skippedEmptyQueue: false, casterCount: activeCasters.length, view: whiteView, gpuMs: 0 };
    }
    if (lightVP && uniBuf && device?.queue?.writeBuffer) {
      uniF32.set(lightVP.subarray ? lightVP.subarray(0, 16) : lightVP.slice(0, 16), 0);
      uniF32[16] = clamp01(activeCasters[0].shadowOpacity ?? 1.0);
      device.queue.writeBuffer(uniBuf, 0, uniF32);
    }
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: transView, clearValue: cfg.clearValue, loadOp: 'clear', storeOp: 'store' }],
      ...(depthView ? { depthStencilAttachment: { view: depthView, depthReadOnly: true } } : {}),
    });
    if (typeof onDrawCaster === 'function') {
      for (let i = 0; i < activeCasters.length; i += 1) onDrawCaster(pass, activeCasters[i], i);
    }
    pass.end();
    executedPasses += 1;
    return { executed: true, skippedEmptyQueue: false, casterCount: activeCasters.length, view: transView };
  }

  function setInstanceShadowCasterCutoff(slot, cutoff = 0.0, { renderQueue = 2450 } = {}) {
    const idx = Math.trunc(Number(slot));
    if (!Number.isFinite(idx) || idx < 0) return false;
    const c = clamp01(cutoff);
    if (c <= 0.001) { slotCutoffs.delete(idx); return true; }
    slotCutoffs.set(idx, { slot: idx, cutoff: c, renderQueue: Math.trunc(Number(renderQueue) || 2450) });
    return true;
  }

  function getActiveCutoutCasters(cascadeIndex = 0) {
    const out = [];
    for (const rec of slotCutoffs.values()) {
      if (shouldRunShadowCasterCutoff({ shadowCasterCutoff: rec.cutoff, cascadeIndex, renderQueue: rec.renderQueue, maxActiveCascade: maxActiveCutoffCascade }).active) {
        out.push({ ...rec, cascadeIndex });
      }
    }
    return out;
  }

  function dispose() {
    if (disposed) return;
    disposed = true; slotCutoffs.clear(); queuedCasters = [];
    if (transTex) { transTex.destroy?.(); transTex = null; transView = null; allocatedGpuResources = Math.max(0, allocatedGpuResources - 1); }
    if (whiteTex) { whiteTex.destroy?.(); whiteTex = null; whiteView = null; allocatedGpuResources = Math.max(0, allocatedGpuResources - 1); }
    if (uniBuf) { uniBuf.destroy?.(); uniBuf = null; allocatedGpuResources = Math.max(0, allocatedGpuResources - 1); }
    if (linSampler) { linSampler = null; allocatedGpuResources = Math.max(0, allocatedGpuResources - 1); }
  }

  return {
    encodeTransmittancePass,
    setTransmittanceEnabled: (flag) => { enabled = Boolean(flag); return enabled; },
    isTransmittanceEnabled: () => enabled,
    setTransmittanceCasters: (list = []) => { queuedCasters = Array.isArray(list) ? list : []; return queuedCasters.length; },
    setInstanceShadowCasterCutoff,
    getInstanceShadowCasterCutoff: (slot) => slotCutoffs.get(Math.trunc(Number(slot)))?.cutoff ?? 0.0,
    getActiveCutoutCasters, combineOpaqueAndTransmittanceShadow,
    getTransmittanceView: () => (enabled && lastCasterCount > 0 && transView ? transView : whiteView),
    getWhiteView: () => whiteView, getSampler: () => linSampler, getPipelineConfig: () => cfg,
    getStats: () => ({
      transmittanceEnabled: enabled, resolution: cfg.textureDesc.size[0], format: cfg.textureDesc.format,
      vramBytes: cfg.textureDesc.byteLength, activeTransmittanceAllocated: Boolean(transTex),
      lastCasterCount, emptyQueueSkips, executedPasses, cutoutInstanceCount: slotCutoffs.size,
      maxActiveCutoffCascade, storageBufferCount: 0, allocatedGpuResources, disposed,
    }),
    dispose,
  };
}
