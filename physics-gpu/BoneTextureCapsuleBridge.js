// BoneTextureCapsuleBridge.js — 角色共享 BoneTexture 到 GPU 粒子物理骨骼胶囊 0 CPU 回读桥接器（FTEngine v0.5.3.0 · Phase M4 · <= 190L）。
// 工程铁律（DESIGN-ENG-ARCH-3.0 §四 & SPEC-ENG-ROBUSTNESS-001 R1/R3/R4）：
//   1. 严格位于 L2 FTEngine/physics-gpu/，零静态导入 physics/ 或 animation/，零拷贝直引 @ft/common/compute-shader；
//   2. WebGPU 轨：仅向 @compute 传递共享 BoneTexture 句柄与 32B 对齐局部骨骼胶囊定义，严格 0 readPixels / 0 mapAsync；
//   3. WebGL2 轨：使用预分配 Float32Array 零 GC 从同源图集求值世界空间骨骼胶囊供 Worker 降级求解。

import {
  CAPSULE_STRIDE_FLOATS,
  WGSL_XPBD_PARTICLE_BONE_CAPSULE_KERNEL,
  evaluateBoneCapsulesFromAtlasInto,
} from '@ft/common/compute-shader/index.js';

export { CAPSULE_STRIDE_FLOATS, WGSL_XPBD_PARTICLE_BONE_CAPSULE_KERNEL };

/**
 * 标准人形 4 根主干防穿模骨骼胶囊模板（躯干/骨盆/左腿/右腿，防披风/碎块穿模）。
 */
export const DEFAULT_HUMANOID_CAPSULE_DEFS = Object.freeze([
  Object.freeze({ id: 'torso', boneIndex: 0, localA: [0, 0.85, 0], localB: [0, 1.48, 0], radius: 0.30 }),
  Object.freeze({ id: 'pelvis', boneIndex: 0, localA: [0, 0.55, 0], localB: [0, 0.90, 0], radius: 0.28 }),
  Object.freeze({ id: 'leg_l', boneIndex: 1, localA: [-0.14, 0.08, 0], localB: [-0.14, 0.72, 0], radius: 0.16 }),
  Object.freeze({ id: 'leg_r', boneIndex: 1, localA: [0.14, 0.08, 0], localB: [0.14, 0.72, 0], radius: 0.16 }),
]);

/**
 * 创建 BoneTexture 骨骼胶囊 0 回读桥接器。
 * 接收鸭子类型的动画源（{ atlas, boneDataTexture, getCurrentFrameRow, transform }），与 animation/ 零静态耦合。
 */
export function createBoneTextureCapsuleBridge({
  maxCapsules = 32,
  capsuleDefs = DEFAULT_HUMANOID_CAPSULE_DEFS,
} = {}) {
  const capacity = Math.max(1, Math.trunc(Number(maxCapsules) || 32));
  const localDefsBuffer = new Float32Array(capacity * CAPSULE_STRIDE_FLOATS);
  const worldCapsulesBuffer = new Float32Array(capacity * CAPSULE_STRIDE_FLOATS);
  const scratchRootMat = new Float32Array(16);
  const bindings = [];
  let activeCapsuleCount = 0;
  let lastFrameRow = 0;
  let disposed = false;

  function packLocalDefs() {
    let cursor = 0;
    for (let b = 0; b < bindings.length && cursor < capacity; b += 1) {
      const defs = bindings[b].capsuleDefs;
      for (let i = 0; i < defs.length && cursor < capacity; i += 1) {
        const d = defs[i];
        const o = cursor * CAPSULE_STRIDE_FLOATS;
        const la = d.localA || [0, 0, 0];
        const lb = d.localB || [0, 0.5, 0];
        localDefsBuffer[o] = Number(la[0]) || 0;
        localDefsBuffer[o + 1] = Number(la[1]) || 0;
        localDefsBuffer[o + 2] = Number(la[2]) || 0;
        localDefsBuffer[o + 3] = Math.max(0.02, Number(d.radius) || 0.25);
        localDefsBuffer[o + 4] = Number(lb[0]) || 0;
        localDefsBuffer[o + 5] = Number(lb[1]) || 0;
        localDefsBuffer[o + 6] = Number(lb[2]) || 0;
        localDefsBuffer[o + 7] = Math.max(0, Math.trunc(Number(d.boneIndex) || 0));
        cursor += 1;
      }
    }
    activeCapsuleCount = cursor;
    return activeCapsuleCount;
  }

  function bindAnimationSource(animSource, customDefs = capsuleDefs) {
    if (!animSource || typeof animSource !== 'object') {
      throw new Error('[BoneTextureCapsuleBridge] 需要有效的动画源对象');
    }
    const defs = Array.isArray(customDefs) && customDefs.length > 0 ? customDefs : DEFAULT_HUMANOID_CAPSULE_DEFS;
    bindings.push({ animSource, capsuleDefs: defs });
    packLocalDefs();
    return bindings.length;
  }

  function unbindAnimationSource(animSource) {
    const idx = bindings.findIndex((b) => b.animSource === animSource);
    if (idx >= 0) {
      bindings.splice(idx, 1);
      packLocalDefs();
      return true;
    }
    return false;
  }

  /**
   * WebGPU 0 回读绑定描述符：直接引用角色共享 BoneTexture 纹理对象，零 GPU→CPU 回读。
   */
  function getGpuZeroReadbackDescriptor() {
    const primary = bindings[0]?.animSource || null;
    lastFrameRow = typeof primary?.getCurrentFrameRow === 'function' ? primary.getCurrentFrameRow() : 0;
    return {
      zeroCpuReadback: true,
      cpuReadbackCount: 0,
      sharedBoneTexture: primary?.boneDataTexture || null,
      boneTextureWidth: primary?.atlas?.textureWidth || 0,
      boneTextureHeight: primary?.atlas?.textureHeight || 0,
      frameRow: lastFrameRow,
      capsuleCount: activeCapsuleCount,
      localDefsBuffer,
    };
  }

  /**
   * WebGL2 Worker 降级路径：零 GC 原地更新世界空间骨骼胶囊数组（直接读 CPU 内存中的同源图集，0 GPU 回读）。
   */
  function syncWorldCapsulesForFallback() {
    let cursor = 0;
    for (let b = 0; b < bindings.length && cursor < capacity; b += 1) {
      const { animSource, capsuleDefs: defs } = bindings[b];
      const atlas = animSource.atlas;
      const frameRow = typeof animSource.getCurrentFrameRow === 'function' ? animSource.getCurrentFrameRow() : 0;
      lastFrameRow = frameRow;

      let worldMat = null;
      if (typeof animSource.getWorldMatrix === 'function') {
        animSource.getWorldMatrix(scratchRootMat);
        worldMat = scratchRootMat;
      } else if (animSource.transform && typeof animSource.transform.getWorldMatrix === 'function') {
        animSource.transform.getWorldMatrix(scratchRootMat);
        worldMat = scratchRootMat;
      }

      if (atlas && atlas.floatData) {
        const subView = worldCapsulesBuffer.subarray(cursor * CAPSULE_STRIDE_FLOATS);
        const written = evaluateBoneCapsulesFromAtlasInto(
          atlas.floatData,
          atlas.boneCount,
          frameRow,
          defs,
          worldMat,
          subView,
        );
        cursor += written;
      } else {
        // 无骨骼图集时直接使用局部胶囊 + 根世界平移（兼容纯程序化角色体）
        const tx = worldMat ? worldMat[12] : 0;
        const ty = worldMat ? worldMat[13] : 0;
        const tz = worldMat ? worldMat[14] : 0;
        for (let i = 0; i < defs.length && cursor < capacity; i += 1) {
          const d = defs[i];
          const o = cursor * CAPSULE_STRIDE_FLOATS;
          const la = d.localA || [0, 0, 0];
          const lb = d.localB || [0, 0.5, 0];
          worldCapsulesBuffer[o] = (Number(la[0]) || 0) + tx;
          worldCapsulesBuffer[o + 1] = (Number(la[1]) || 0) + ty;
          worldCapsulesBuffer[o + 2] = (Number(la[2]) || 0) + tz;
          worldCapsulesBuffer[o + 3] = Math.max(0.02, Number(d.radius) || 0.25);
          worldCapsulesBuffer[o + 4] = (Number(lb[0]) || 0) + tx;
          worldCapsulesBuffer[o + 5] = (Number(lb[1]) || 0) + ty;
          worldCapsulesBuffer[o + 6] = (Number(lb[2]) || 0) + tz;
          worldCapsulesBuffer[o + 7] = Math.max(0, Math.trunc(Number(d.boneIndex) || 0));
          cursor += 1;
        }
      }
    }
    activeCapsuleCount = cursor;
    return { capsuleCount: activeCapsuleCount, worldCapsulesBuffer, frameRow: lastFrameRow, cpuReadbackCount: 0 };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    bindings.length = 0;
    activeCapsuleCount = 0;
    localDefsBuffer.fill(0);
    worldCapsulesBuffer.fill(0);
  }

  return {
    capacity,
    get activeCapsuleCount() { return activeCapsuleCount; },
    get localDefsBuffer() { return localDefsBuffer; },
    get worldCapsulesBuffer() { return worldCapsulesBuffer; },
    bindAnimationSource,
    unbindAnimationSource,
    getGpuZeroReadbackDescriptor,
    syncWorldCapsulesForFallback,
    dispose,
  };
}
