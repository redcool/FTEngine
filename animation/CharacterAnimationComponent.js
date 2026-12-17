// CharacterAnimationComponent.js — FTEngine v0.5.3.0 GPU AnimTexture 零妥协默认主力动画组件（<= 320L）。
// 工程铁律（DESIGN-ENG-ARCH-3.0 §五.2 & SPEC-ENG-ROBUSTNESS-001 R1~R8）：
//   1. 挂载于 @ft/common/scene-graph GameObject，零拷贝直引 @ft/common/anim-texture；
//   2. 默认模式 'gpu_anim_texture'（共享 SharedBoneTexturePool + MultiClipBlendTree + SocketRegistry GPU 挂点桥接 Transform.boneSocketBinding）；
//   3. 保底模式 'cpu_fallback' 严守 3 类白名单：ik_or_ragdoll（休眠烘焙自动回切 GPU）/ rigid_procedural（免黄警）/ unbaked_dev_asset（必黄警）；
//   4. 原生对接 FT Statistics（stat anim / anim.Mode / anim.Stats），全零每帧 GC。

import { Component } from '@ft/common/scene-graph/index.js';
import { alignSubMeshGeometryToBoneAtlas } from './MultiMeshBoneTextureValidator.js';
import {
  advanceMultiClipBlendState,
  advancePlaybackState,
  bakeBoneTextureFromThreeSkinnedMesh,
  createBoneDataTexture,
  createMultiClipBlendState,
  createPlaybackState,
  createSharedBoneTexturePool,
  createSocketRegistry,
  crossFadeToClip,
  multiplyColumnMajorMatrix4,
  playClip,
  probeHalfFloatTextureSupport,
  resolveBoneTexturePrecision,
  samplePlaybackBoneMatrix,
  upsertBlendLayer,
} from '@ft/common/anim-texture/index.js';

export const ANIMATION_MODES = Object.freeze({
  GPU_ANIM_TEXTURE: 'gpu_anim_texture',
  CPU_FALLBACK: 'cpu_fallback',
});

export const CPU_FALLBACK_REASONS = Object.freeze({
  IK_OR_RAGDOLL: 'ik_or_ragdoll',
  RIGID_PROCEDURAL: 'rigid_procedural',
  UNBAKED_DEV_ASSET: 'unbaked_dev_asset',
});

const VALID_CPU_REASONS = new Set(Object.values(CPU_FALLBACK_REASONS));

function mat4ToPositionAndQuaternion(m, outPos, outQuat) {
  outPos[0] = m[12]; outPos[1] = m[13]; outPos[2] = m[14];
  const sx = Math.hypot(m[0], m[1], m[2]) || 1;
  const sy = Math.hypot(m[4], m[5], m[6]) || 1;
  const sz = Math.hypot(m[8], m[9], m[10]) || 1;
  const r00 = m[0] / sx, r10 = m[1] / sx, r20 = m[2] / sx;
  const r01 = m[4] / sy, r11 = m[5] / sy, r21 = m[6] / sy;
  const r02 = m[8] / sz, r12 = m[9] / sz, r22 = m[10] / sz;
  const trace = r00 + r11 + r22;
  let qx = 0, qy = 0, qz = 0, qw = 1;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    qw = 0.25 / s; qx = (r21 - r12) * s; qy = (r02 - r20) * s; qz = (r10 - r01) * s;
  } else if (r00 > r11 && r00 > r22) {
    const s = 2.0 * Math.sqrt(1.0 + r00 - r11 - r22);
    qw = (r21 - r12) / s; qx = 0.25 * s; qy = (r01 + r10) / s; qz = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = 2.0 * Math.sqrt(1.0 + r11 - r00 - r22);
    qw = (r02 - r20) / s; qx = (r01 + r10) / s; qy = 0.25 * s; qz = (r12 + r21) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + r22 - r00 - r11);
    qw = (r10 - r01) / s; qx = (r02 + r20) / s; qy = (r12 + r21) / s; qz = 0.25 * s;
  }
  const invLen = 1 / (Math.hypot(qx, qy, qz, qw) || 1);
  outQuat[0] = qx * invLen; outQuat[1] = qy * invLen; outQuat[2] = qz * invLen; outQuat[3] = qw * invLen;
}

export class CharacterAnimationComponent extends Component {
  constructor(options = {}) {
    super({ componentType: 'CharacterAnimationComponent', enabled: options.enabled !== false });
    this.rigId = String(options.rigId || 'default_rig');
    this.instanceCount = Math.max(1, Math.trunc(Number(options.instanceCount) || 1));
    this.maxSpanMeters = Math.max(0, Number(options.maxSpanMeters) || 0);
    this.precisionRequest = options.precision || 'auto';
    this.sharedPool = options.sharedPool || null;
    this.renderer = options.renderer || null;
    this.three = options.THREE || null;

    this.mode = ANIMATION_MODES.GPU_ANIM_TEXTURE;
    this.cpuFallbackReason = null;
    this.atlas = options.atlas || null;
    this.boneDataTexture = null;
    this.poolKey = null;
    this.hardwareProbe = probeHalfFloatTextureSupport({
      renderer: options.renderer || null,
      gl: options.gl || null,
      gpuDevice: options.gpuDevice || null,
      capabilities: options.capabilities || null,
    });
    this.precisionDecision = resolveBoneTexturePrecision({
      precision: this.precisionRequest,
      boneCount: this.atlas?.boneCount || options.boneCount || 0,
      maxSpanMeters: this.maxSpanMeters,
      halfFloatProbe: this.hardwareProbe,
    });

    this.playbackState = null;
    this.blendState = null;
    this.socketRegistry = null;
    this.multiMeshAlignmentReport = [];
    this._boundSocketTargets = new Map();
    this._scratchRootMat = new Float32Array(16);
    this._scratchBoneMat = new Float32Array(16);
    this._scratchLocalMat = new Float32Array(16);
    this._scratchWorldMat = new Float32Array(16);
    this._scratchPos = new Float32Array(3);
    this._scratchQuat = new Float32Array(4);
    this._lastUpdateMs = 0;

    if (options.cpuFallbackReason) {
      this.requestCpuFallback(options.cpuFallbackReason);
    } else if (this.atlas) {
      this._bindAtlasAndPool(this.atlas, options);
    } else if (options.skinnedMesh && options.animationClips && this.three) {
      const baked = bakeBoneTextureFromThreeSkinnedMesh(this.three, options.skinnedMesh, options.animationClips, {
        precision: this.precisionRequest,
        maxSpanMeters: this.maxSpanMeters,
        renderer: this.renderer,
        sampleFrameRate: options.sampleFrameRate || 30,
        nonLoopingClipNames: options.nonLoopingClipNames,
      });
      this._bindAtlasAndPool(baked, options);
    }
  }

  _bindAtlasAndPool(atlas, options = {}) {
    this.atlas = atlas;
    this.precisionDecision = resolveBoneTexturePrecision({
      precision: this.precisionRequest,
      boneCount: atlas.boneCount,
      maxSpanMeters: this.maxSpanMeters,
      halfFloatProbe: this.hardwareProbe,
    });
    const defaultClip = options.defaultClipName || atlas.clips?.[0]?.name || 'Idle';
    this.playbackState = createPlaybackState(atlas, defaultClip);
    this.blendState = createMultiClipBlendState(atlas, [{ layerId: 'base', clipName: defaultClip, weight: 1.0 }]);
    this.socketRegistry = createSocketRegistry(atlas, options.socketSpecs || {});

    if (this.sharedPool && this.three) {
      const clipSig = (atlas.clips || []).map((c) => `${c.name}:${c.endFrame - c.startFrame + 1}`).join('|');
      this.poolKey = options.poolKey || `${this.rigId}:${atlas.boneCount}:${this.precisionDecision.precision}:${clipSig}`;
      const acquired = this.sharedPool.acquire(this.poolKey, () => ({
        texture: createBoneDataTexture(this.three, atlas, {
          renderer: this.renderer,
          precision: this.precisionDecision.precision,
          maxSpanMeters: this.maxSpanMeters,
        }),
        atlas,
        precision: this.precisionDecision.precision,
        hardwareProbe: this.hardwareProbe,
      }));
      this.boneDataTexture = acquired.texture;
    } else if (this.three) {
      this.boneDataTexture = createBoneDataTexture(this.three, atlas, {
        renderer: this.renderer,
        precision: this.precisionDecision.precision,
        maxSpanMeters: this.maxSpanMeters,
      });
    }
  }

  requestCpuFallback(reason) {
    if (!VALID_CPU_REASONS.has(reason)) {
      throw new Error(`[CharacterAnimationComponent] 严禁无白名单静默回退 CPU 蒙皮（收到非法原因: "${reason}"）`);
    }
    this.mode = ANIMATION_MODES.CPU_FALLBACK;
    this.cpuFallbackReason = reason;
    return this.getModeDiagnostics();
  }

  restoreGpuAnimTexture() {
    if (!this.atlas) {
      throw new Error('[CharacterAnimationComponent] 缺少已烘焙的 BoneTexture atlas，无法切回 gpu_anim_texture');
    }
    this.mode = ANIMATION_MODES.GPU_ANIM_TEXTURE;
    this.cpuFallbackReason = null;
    return this.getModeDiagnostics();
  }

  notifyRagdollBakedToSleep() {
    if (this.mode === ANIMATION_MODES.CPU_FALLBACK && this.cpuFallbackReason === CPU_FALLBACK_REASONS.IK_OR_RAGDOLL && this.atlas) {
      return this.restoreGpuAnimTexture();
    }
    return this.getModeDiagnostics();
  }

  get triggersYellowWarning() {
    return this.mode === ANIMATION_MODES.CPU_FALLBACK && this.cpuFallbackReason === CPU_FALLBACK_REASONS.UNBAKED_DEV_ASSET;
  }

  play(clipName, opts) {
    if (this.playbackState && this.atlas) {
      playClip(this.playbackState, this.atlas, clipName, opts);
      if (this.blendState) upsertBlendLayer(this.blendState, this.atlas, { layerId: 'base', clipName, weight: 1.0 });
    }
  }

  crossFade(clipName, durationSeconds = 0.2, opts) {
    if (this.playbackState && this.atlas) crossFadeToClip(this.playbackState, this.atlas, clipName, durationSeconds, opts);
  }

  registerBoneSocket(socketId, boneIndexOrName, offset = [0, 0, 0], rotationDegrees = [0, 0, 0]) {
    if (!this.socketRegistry || !this.atlas) return null;
    const boneIndex = typeof boneIndexOrName === 'number'
      ? boneIndexOrName
      : Math.max(0, (this.atlas.boneNames || []).indexOf(boneIndexOrName));
    const existing = this.socketRegistry.getSocket(socketId);
    if (existing) {
      return this.socketRegistry.updateSocketTransform(socketId, { offset, rotationDegrees });
    }
    return this.socketRegistry.registerSocket({ socketId, boneIndex, offset, rotationDegrees });
  }

  bindChildToSocket(socketId, childGameObject) {
    if (!childGameObject?.transform) return false;
    childGameObject.transform.setBoneSocketBinding({ skeletonId: this.rigId, socketName: socketId });
    this._boundSocketTargets.set(socketId, childGameObject);
    return true;
  }

  getCurrentFrameRow() {
    if (!this.playbackState || !this.atlas) return 0;
    const clip = this.atlas.clipMap?.get(this.playbackState.currentClipName) || this.atlas.clips?.[0];
    if (!clip) return 0;
    const span = Math.max(1, clip.endFrame - clip.startFrame + 1);
    const playTime = this.playbackState.currentPlayTimeSeconds ?? this.playbackState.currentTimeSeconds ?? 0;
    const localFrame = Math.floor(playTime * (clip.sampleFrameRate || 30)) % span;
    return clip.startFrame + Math.max(0, localFrame);
  }

  syncBoundSockets() {
    if (this._boundSocketTargets.size === 0 || !this.atlas || !this.playbackState || !this.socketRegistry) return 0;
    if (this.transform) this.transform.getWorldMatrix(this._scratchRootMat);
    else {
      this._scratchRootMat.fill(0);
      this._scratchRootMat[0] = 1; this._scratchRootMat[5] = 1; this._scratchRootMat[10] = 1; this._scratchRootMat[15] = 1;
    }

    let synced = 0;
    for (const [socketId, childObj] of this._boundSocketTargets.entries()) {
      const entry = this.socketRegistry.getSocket(socketId);
      if (!entry || entry.boneIndex < 0) continue;
      samplePlaybackBoneMatrix(this.playbackState, this.atlas, entry.boneIndex, this._scratchBoneMat);
      multiplyColumnMajorMatrix4(this._scratchBoneMat, entry.bakedMatrixElements, this._scratchLocalMat);
      multiplyColumnMajorMatrix4(this._scratchRootMat, this._scratchLocalMat, this._scratchWorldMat);
      mat4ToPositionAndQuaternion(this._scratchWorldMat, this._scratchPos, this._scratchQuat);
      childObj.transform.setLocalPosition(this._scratchPos[0], this._scratchPos[1], this._scratchPos[2]);
      childObj.transform.setLocalRotation(this._scratchQuat[0], this._scratchQuat[1], this._scratchQuat[2], this._scratchQuat[3]);
      synced += 1;
    }
    return synced;
  }

  update(deltaSeconds) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    if (this.mode === ANIMATION_MODES.GPU_ANIM_TEXTURE && this.playbackState && this.atlas) {
      advancePlaybackState(this.playbackState, this.atlas, deltaSeconds);
      if (this.blendState) advanceMultiClipBlendState(this.blendState, this.atlas, deltaSeconds);
      this.syncBoundSockets();
    }
    this._lastUpdateMs = typeof performance !== 'undefined' ? Math.max(0, performance.now() - t0) : 0;
  }

  /**
   * 对齐角色全部 SkinnedMesh 子网格（按骨骼名称重映射 skinIndex + 烘焙 bindMatrix 局部偏移差），根治跑步/翻滚顶点错位。
   */
  alignSubMeshesToAtlas(subMeshes = [], { primarySkinnedMesh = null, cloneGeometry = true } = {}) {
    if (!this.atlas || !Array.isArray(subMeshes)) return [];
    const results = [];
    for (let i = 0; i < subMeshes.length; i += 1) {
      const aligned = alignSubMeshGeometryToBoneAtlas(subMeshes[i], this.atlas, {
        primarySkinnedMesh: primarySkinnedMesh || subMeshes[0] || null,
        cloneGeometry,
      });
      results.push(aligned);
    }
    this.multiMeshAlignmentReport = results.map((r) => ({
      subMeshName: r.report.subMeshName,
      valid: r.report.valid,
      remapRequired: r.report.remapRequired,
      bindDeltaRequired: r.report.bindDeltaRequired,
      requiresDedicatedAtlas: r.report.requiresDedicatedAtlas,
      remappedVertexRefs: r.remappedVertexRefs,
    }));
    return results;
  }

  getModeDiagnostics() {
    return {
      rigId: this.rigId,
      mode: this.mode,
      cpuFallbackReason: this.cpuFallbackReason,
      triggersYellowWarning: this.triggersYellowWarning,
      precision: this.precisionDecision.precision,
      precisionReason: this.precisionDecision.reason,
      boneCount: this.atlas?.boneCount || 0,
      instanceCount: this.instanceCount,
      poolKey: this.poolKey,
      hardwareProbe: this.hardwareProbe,
      multiMeshAlignmentCount: this.multiMeshAlignmentReport.length,
    };
  }

  onDestroy() {
    if (this.sharedPool && this.poolKey) {
      this.sharedPool.release(this.poolKey);
      this.poolKey = null;
      this.boneDataTexture = null;
    } else if (this.boneDataTexture && typeof this.boneDataTexture.dispose === 'function') {
      this.boneDataTexture.dispose();
      this.boneDataTexture = null;
    }
    this._boundSocketTargets.clear();
  }
}

/**
 * 统一动画管理器：持有全局 SharedBoneTexturePool，汇总全场景 GPU VAT / CPU 白名单指标，直连 FT Statistics & UE 控制台。
 */
export function createCharacterAnimationSystem() {
  const sharedPool = createSharedBoneTexturePool();
  const components = new Set();
  let preferredConsoleMode = 'gpu';

  function register(component) { components.add(component); return component; }
  function unregister(component) { components.delete(component); }

  function getStats() {
    let gpuVatInstances = 0, cpuSkinnedCount = 0, rigidProceduralCount = 0, unbakedDevAssetCount = 0, animMs = 0;
    let cpuFallbackWarning = false;
    for (const c of components) {
      animMs += c._lastUpdateMs || 0;
      if (c.mode === ANIMATION_MODES.GPU_ANIM_TEXTURE) gpuVatInstances += c.instanceCount;
      else if (c.cpuFallbackReason === CPU_FALLBACK_REASONS.RIGID_PROCEDURAL) rigidProceduralCount += c.instanceCount;
      else if (c.cpuFallbackReason === CPU_FALLBACK_REASONS.UNBAKED_DEV_ASSET) {
        unbakedDevAssetCount += c.instanceCount; cpuSkinnedCount += c.instanceCount; cpuFallbackWarning = true;
      } else cpuSkinnedCount += c.instanceCount;
    }
    return {
      mode: preferredConsoleMode,
      gpuVatInstances, cpuSkinnedCount, rigidProceduralCount, unbakedDevAssetCount,
      animMs: Number(animMs.toFixed(3)),
      cpuFallbackWarning,
      sharedPoolStats: sharedPool.getStats(),
    };
  }

  function setMode(mode) {
    preferredConsoleMode = String(mode || 'gpu').toLowerCase() === 'cpu' ? 'cpu' : 'gpu';
    for (const c of components) {
      if (preferredConsoleMode === 'gpu' && c.atlas && c.cpuFallbackReason !== CPU_FALLBACK_REASONS.RIGID_PROCEDURAL) {
        c.restoreGpuAnimTexture();
      } else if (preferredConsoleMode === 'cpu' && c.mode === ANIMATION_MODES.GPU_ANIM_TEXTURE) {
        c.requestCpuFallback(CPU_FALLBACK_REASONS.IK_OR_RAGDOLL);
      }
    }
    return getStats();
  }

  const updateSummary = { updatedCount: 0, totalInstances: 0, totalMs: 0 };

  function updateAll(deltaSeconds) {
    const dt = Number.isFinite(Number(deltaSeconds)) ? Math.max(0, Number(deltaSeconds)) : 0;
    let updatedCount = 0;
    let totalInstances = 0;
    let totalMs = 0;
    for (const c of components) {
      if (!c || c.enabled === false) continue;
      if (typeof c.update === 'function') {
        c.update(dt);
        updatedCount += 1;
        totalInstances += c.instanceCount || 1;
        totalMs += c._lastUpdateMs || 0;
      }
    }
    updateSummary.updatedCount = updatedCount;
    updateSummary.totalInstances = totalInstances;
    updateSummary.totalMs = totalMs;
    return updateSummary;
  }

  function dispose() {
    for (const c of Array.from(components)) c.onDestroy();
    components.clear();
    sharedPool.disposeAll();
  }

  return { sharedPool, register, unregister, updateAll, getStats, setMode, dispose };
}
