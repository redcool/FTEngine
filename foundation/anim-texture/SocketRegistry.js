// SocketRegistry.js — 面向 WebGL2 / WebGPU 双轨的显式角色挂点注册表编排器（L0 零 DOM/零框架/零跨模块 · <=230L）。
// 职责：管理标准与自定义挂点、逆绑定去缩放补偿矩阵与 CPU/GPU 同源批量求值；数学/缓冲与双轨着色器分别收口于 SocketRegistryMathAndBuffer 与 SocketRegistryGpuShaders。

import { sampleMultiClipBoneMatrix } from './MultiClipBlendTree.js';
import {
  SOCKET_BINDING_SPEC_FLOATS,
  SOCKET_BINDING_SPEC_STRIDE_BYTES,
  SOCKET_WORLD_MATRIX_FLOATS,
  SOCKET_WORLD_MATRIX_STRIDE_BYTES,
  STANDARD_SOCKET_SPECS,
  composeSocketLocalMatrixColumnMajor,
  createIdentityColumnMajorMatrix4,
  createSocketMatrixBuffer,
  multiplyColumnMajorMatrix4,
  normalizeSocketTransform,
  resolveSocketBoneIndex,
} from './SocketRegistryMathAndBuffer.js';
import {
  buildGpuSocketComputeWgslSnippet,
  buildGpuSocketVertexGlslSnippet,
  computeUnscaledBoneSocketCompensationMatrices,
  patchMaterialWithGpuSocketAttachment,
} from './SocketRegistryGpuShaders.js';

export {
  SOCKET_WORLD_MATRIX_FLOATS,
  SOCKET_WORLD_MATRIX_STRIDE_BYTES,
  SOCKET_BINDING_SPEC_FLOATS,
  SOCKET_BINDING_SPEC_STRIDE_BYTES,
  STANDARD_SOCKET_SPECS,
  normalizeSocketTransform,
  createIdentityColumnMajorMatrix4,
  multiplyColumnMajorMatrix4,
  composeSocketLocalMatrixColumnMajor,
  resolveSocketBoneIndex,
  createSocketMatrixBuffer,
  computeUnscaledBoneSocketCompensationMatrices,
  buildGpuSocketVertexGlslSnippet,
  buildGpuSocketComputeWgslSnippet,
  patchMaterialWithGpuSocketAttachment,
};

/**
 * 创建统一角色挂点注册表（SocketRegistry），管理标准挂点、补偿矩阵、16 字节对齐缓冲与 CPU/GPU 同源求值。
 */
export function createSocketRegistry(atlas, socketSpecMap = STANDARD_SOCKET_SPECS, options = {}) {
  const entries = [];
  const entryById = new Map();
  const compensationByBoneIndex = new Map();

  if (Array.isArray(options.boneCompensationMatrices)) {
    for (let boneIndex = 0; boneIndex < options.boneCompensationMatrices.length; boneIndex += 1) {
      const candidate = options.boneCompensationMatrices[boneIndex];
      const elements = candidate?.elements || candidate;
      if (elements && elements.length >= 16) {
        compensationByBoneIndex.set(boneIndex, new Float32Array(elements.slice(0, 16)));
      }
    }
  }

  function recomputeBakedMatrixForEntry(entry) {
    const compensationMatrix = compensationByBoneIndex.get(entry.boneIndex);
    if (compensationMatrix) {
      multiplyColumnMajorMatrix4(compensationMatrix, entry.localMatrixElements, entry.bakedMatrixElements);
    } else {
      entry.bakedMatrixElements.set(entry.localMatrixElements);
    }
  }

  function buildSocketEntry(spec, slotIndex) {
    const socketId = String(spec.socketId || '').trim();
    if (!socketId) throw new Error('挂点规格缺少非空 socketId');
    const explicitBoneIndex = typeof spec.boneIndex === 'number' && Number.isInteger(spec.boneIndex) ? spec.boneIndex : -1;
    const resolvedBoneIndex = explicitBoneIndex >= 0 ? explicitBoneIndex : resolveSocketBoneIndex(atlas, spec.boneKeywords || []);
    const transform = normalizeSocketTransform(spec);
    const entry = {
      slotIndex,
      socketId,
      displayName: spec.displayName || socketId,
      boneIndex: resolvedBoneIndex,
      boneName: resolvedBoneIndex >= 0 && Array.isArray(atlas?.boneNames) ? atlas.boneNames[resolvedBoneIndex] || '' : '',
      boneKeywords: [...(spec.boneKeywords || [])],
      transform,
      localMatrixElements: composeSocketLocalMatrixColumnMajor(transform),
      bakedMatrixElements: new Float32Array(16),
    };
    recomputeBakedMatrixForEntry(entry);
    return entry;
  }

  for (const spec of Object.values(socketSpecMap)) {
    const entry = buildSocketEntry(spec, entries.length);
    entries.push(entry);
    entryById.set(entry.socketId, entry);
  }

  let socketMatrixBuffer = createSocketMatrixBuffer(Math.max(1, entries.length));
  const scratchBoneSkinMatrix = new Float32Array(16);
  const scratchLocalSocketWorld = new Float32Array(16);
  const scratchFinalSocketWorld = new Float32Array(16);
  const identityWorldMatrix = createIdentityColumnMajorMatrix4();

  function syncBindingSpecsForActor(actorIndex = 0) {
    if (entries.length > socketMatrixBuffer.capacity) {
      socketMatrixBuffer = createSocketMatrixBuffer(entries.length);
    }
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      entry.slotIndex = index;
      socketMatrixBuffer.writeBindingSpec(index, actorIndex, entry.boneIndex, entry.bakedMatrixElements);
    }
    return socketMatrixBuffer;
  }

  syncBindingSpecsForActor(0);

  return {
    entries,
    getSocketMatrixBuffer: () => socketMatrixBuffer,
    getSocket: (socketId) => entryById.get(String(socketId)) || null,

    listSockets() {
      return entries.map((entry) => ({
        slotIndex: entry.slotIndex,
        socketId: entry.socketId,
        displayName: entry.displayName,
        boneIndex: entry.boneIndex,
        boneName: entry.boneName,
        transform: {
          offset: [...entry.transform.offset],
          rotationDegrees: [...entry.transform.rotationDegrees],
          scale: [...entry.transform.scale],
        },
      }));
    },

    registerSocket(spec) {
      const socketId = String(spec?.socketId || '').trim();
      if (!socketId) throw new Error('registerSocket 需要合法的 socketId');
      if (entryById.has(socketId)) throw new Error(`挂点已存在，请使用 updateSocketTransform 更新: ${socketId}`);
      const entry = buildSocketEntry(spec, entries.length);
      entries.push(entry);
      entryById.set(socketId, entry);
      syncBindingSpecsForActor(0);
      return entry;
    },

    setBoneCompensationMatrix(boneIndex, matrixElements) {
      if (!Number.isInteger(boneIndex) || boneIndex < 0) throw new Error(`boneIndex 必须为非负整数，收到: ${boneIndex}`);
      const rawElements = matrixElements?.elements || matrixElements;
      if (!rawElements || rawElements.length < 16) throw new Error('setBoneCompensationMatrix 需要长度至少为 16 的列主序矩阵');
      compensationByBoneIndex.set(boneIndex, new Float32Array(rawElements.slice(0, 16)));
      for (const entry of entries) {
        if (entry.boneIndex === boneIndex) recomputeBakedMatrixForEntry(entry);
      }
      syncBindingSpecsForActor(0);
    },

    updateSocketTransform(socketId, nextTransform) {
      const entry = entryById.get(String(socketId));
      if (!entry) return null;
      entry.transform = normalizeSocketTransform({ ...entry.transform, ...nextTransform });
      composeSocketLocalMatrixColumnMajor(entry.transform, entry.localMatrixElements);
      recomputeBakedMatrixForEntry(entry);
      socketMatrixBuffer.writeBindingSpec(entry.slotIndex, 0, entry.boneIndex, entry.bakedMatrixElements);
      return entry;
    },

    packBindingSpecsBuffer(actorIndex = 0) {
      syncBindingSpecsForActor(actorIndex);
      return socketMatrixBuffer.getUploadDescriptors(entries.length);
    },

    evaluateSocketsToBuffer(blendState, targetAtlas = atlas, actorWorldMatrixElements = identityWorldMatrix) {
      for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index];
        if (entry.boneIndex >= 0) sampleMultiClipBoneMatrix(blendState, targetAtlas, entry.boneIndex, scratchBoneSkinMatrix);
        else createIdentityColumnMajorMatrix4(scratchBoneSkinMatrix);
        multiplyColumnMajorMatrix4(scratchBoneSkinMatrix, entry.bakedMatrixElements, scratchLocalSocketWorld);
        multiplyColumnMajorMatrix4(actorWorldMatrixElements, scratchLocalSocketWorld, scratchFinalSocketWorld);
        socketMatrixBuffer.writeWorldMatrix(index, scratchFinalSocketWorld);
      }
      return socketMatrixBuffer.getUploadDescriptors(entries.length);
    },

    exportSpecsJson() {
      const payload = {};
      for (const entry of entries) {
        payload[entry.socketId] = {
          socketId: entry.socketId,
          displayName: entry.displayName,
          boneIndex: entry.boneIndex,
          boneName: entry.boneName,
          offset: [...entry.transform.offset],
          rotationDegrees: [...entry.transform.rotationDegrees],
          scale: [...entry.transform.scale],
        };
      }
      return JSON.stringify(payload, null, 2);
    },
  };
}
