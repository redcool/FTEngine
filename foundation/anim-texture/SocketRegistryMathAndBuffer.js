// SocketRegistryMathAndBuffer.js — 挂点局部变换数学、列主序 4x4 矩阵运算、骨骼索引解析与 16B 对齐跨后端缓冲（L0 零 DOM/零框架/零跨模块 · <=270L）。
// 单一职责：提供标准 5 大挂点契约、矩阵合成/乘法与 64B 世界矩阵 / 80B Compute 绑定规格缓冲，供 SocketRegistry 编排器复用。

const DEGREES_TO_RADIANS = Math.PI / 180;
const SCRATCH_MUL_MATRIX4 = new Float32Array(16);

// WebGPU StorageBuffer 与 WebGL2 UBO 共用的 16 字节对齐常量
export const SOCKET_WORLD_MATRIX_FLOATS = 16;
export const SOCKET_WORLD_MATRIX_STRIDE_BYTES = 64;
export const SOCKET_BINDING_SPEC_FLOATS = 20;
export const SOCKET_BINDING_SPEC_STRIDE_BYTES = 80;

/**
 * 标准人形角色显式挂点规范表（覆盖右手武器、左手装备、背部披风/背包、胸甲核心与头部目镜/天线）。
 */
export const STANDARD_SOCKET_SPECS = Object.freeze({
  Socket_Hand_R: Object.freeze({
    socketId: 'Socket_Hand_R',
    displayName: '右手武器挂点',
    boneKeywords: Object.freeze(['Hand_R', 'RightHand', 'Wrist_R']),
    offset: Object.freeze([0, 0, 0]),
    rotationDegrees: Object.freeze([0, 0, 0]),
    scale: Object.freeze([1, 1, 1]),
  }),
  Socket_Hand_L: Object.freeze({
    socketId: 'Socket_Hand_L',
    displayName: '左手装备挂点',
    boneKeywords: Object.freeze(['Hand_L', 'LeftHand', 'Wrist_L']),
    offset: Object.freeze([0, 0, 0]),
    rotationDegrees: Object.freeze([0, 0, 0]),
    scale: Object.freeze([1, 1, 1]),
  }),
  Socket_Back: Object.freeze({
    socketId: 'Socket_Back',
    displayName: '背部挂点',
    boneKeywords: Object.freeze(['Spine_03', 'UpperChest', 'Spine_02']),
    offset: Object.freeze([0, 0, 0]),
    rotationDegrees: Object.freeze([0, 0, 0]),
    scale: Object.freeze([1, 1, 1]),
  }),
  Socket_Chest: Object.freeze({
    socketId: 'Socket_Chest',
    displayName: '胸甲核心挂点',
    boneKeywords: Object.freeze(['Spine_02', 'Chest', 'Spine_01']),
    offset: Object.freeze([0, 0, 0]),
    rotationDegrees: Object.freeze([0, 0, 0]),
    scale: Object.freeze([1, 1, 1]),
  }),
  Socket_Head: Object.freeze({
    socketId: 'Socket_Head',
    displayName: '头部挂点',
    boneKeywords: Object.freeze(['Head']),
    offset: Object.freeze([0, 0, 0]),
    rotationDegrees: Object.freeze([0, 0, 0]),
    scale: Object.freeze([1, 1, 1]),
  }),
});

/**
 * 清洗并归一化挂点局部变换参数，防止非法 NaN 或接近零的缩放破坏法线矩阵求逆。
 */
export function normalizeSocketTransform(rawTransform = {}) {
  const safeOffset = Array.isArray(rawTransform.offset) ? rawTransform.offset : [0, 0, 0];
  const safeRotation = Array.isArray(rawTransform.rotationDegrees) ? rawTransform.rotationDegrees : [0, 0, 0];
  const safeScale = Array.isArray(rawTransform.scale) ? rawTransform.scale : [1, 1, 1];

  const sanitizeFinite = (value, fallback) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
  };
  const sanitizeNonZeroScale = (value) => {
    const numeric = sanitizeFinite(value, 1);
    return Math.abs(numeric) < 0.001 ? 1 : numeric;
  };

  return {
    offset: [sanitizeFinite(safeOffset[0], 0), sanitizeFinite(safeOffset[1], 0), sanitizeFinite(safeOffset[2], 0)],
    rotationDegrees: [
      sanitizeFinite(safeRotation[0], 0),
      sanitizeFinite(safeRotation[1], 0),
      sanitizeFinite(safeRotation[2], 0),
    ],
    scale: [sanitizeNonZeroScale(safeScale[0]), sanitizeNonZeroScale(safeScale[1]), sanitizeNonZeroScale(safeScale[2])],
  };
}

/**
 * 构造列主序 4x4 单位矩阵（对齐 WebGL2 / WebGPU 内存布局）。
 */
export function createIdentityColumnMajorMatrix4(outputElements = new Float32Array(16)) {
  outputElements.fill(0, 0, 16);
  outputElements[0] = 1;
  outputElements[5] = 1;
  outputElements[10] = 1;
  outputElements[15] = 1;
  return outputElements;
}

/**
 * 计算两个列主序 4x4 矩阵乘积（leftMatrix * rightMatrix），允许输出与输入同引用且零临时堆分配。
 */
export function multiplyColumnMajorMatrix4(leftMatrix, rightMatrix, outputElements = new Float32Array(16)) {
  const workingBuffer =
    outputElements === leftMatrix || outputElements === rightMatrix ? SCRATCH_MUL_MATRIX4 : outputElements;

  for (let columnIndex = 0; columnIndex < 4; columnIndex += 1) {
    const baseOffset = columnIndex * 4;
    const right0 = rightMatrix[baseOffset];
    const right1 = rightMatrix[baseOffset + 1];
    const right2 = rightMatrix[baseOffset + 2];
    const right3 = rightMatrix[baseOffset + 3];

    workingBuffer[baseOffset] =
      leftMatrix[0] * right0 + leftMatrix[4] * right1 + leftMatrix[8] * right2 + leftMatrix[12] * right3;
    workingBuffer[baseOffset + 1] =
      leftMatrix[1] * right0 + leftMatrix[5] * right1 + leftMatrix[9] * right2 + leftMatrix[13] * right3;
    workingBuffer[baseOffset + 2] =
      leftMatrix[2] * right0 + leftMatrix[6] * right1 + leftMatrix[10] * right2 + leftMatrix[14] * right3;
    workingBuffer[baseOffset + 3] =
      leftMatrix[3] * right0 + leftMatrix[7] * right1 + leftMatrix[11] * right2 + leftMatrix[15] * right3;
  }

  if (workingBuffer !== outputElements) {
    outputElements.set(workingBuffer);
  }
  return outputElements;
}

/**
 * 纯数学合成挂点局部列主序 4x4 矩阵（T * Rx * Ry * Rz * S，与 Euler XYZ 一致）。
 */
export function composeSocketLocalMatrixColumnMajor(rawTransform = {}, outputElements = new Float32Array(16)) {
  const transform = normalizeSocketTransform(rawTransform);
  const cosX = Math.cos(transform.rotationDegrees[0] * DEGREES_TO_RADIANS);
  const sinX = Math.sin(transform.rotationDegrees[0] * DEGREES_TO_RADIANS);
  const cosY = Math.cos(transform.rotationDegrees[1] * DEGREES_TO_RADIANS);
  const sinY = Math.sin(transform.rotationDegrees[1] * DEGREES_TO_RADIANS);
  const cosZ = Math.cos(transform.rotationDegrees[2] * DEGREES_TO_RADIANS);
  const sinZ = Math.sin(transform.rotationDegrees[2] * DEGREES_TO_RADIANS);

  const cosXCosZ = cosX * cosZ, cosXSinZ = cosX * sinZ;
  const sinXCosZ = sinX * cosZ, sinXSinZ = sinX * sinZ;
  const scaleX = transform.scale[0], scaleY = transform.scale[1], scaleZ = transform.scale[2];

  outputElements[0] = cosY * cosZ * scaleX;
  outputElements[1] = (cosXSinZ + sinXCosZ * sinY) * scaleX;
  outputElements[2] = (sinXSinZ - cosXCosZ * sinY) * scaleX;
  outputElements[3] = 0;

  outputElements[4] = -cosY * sinZ * scaleY;
  outputElements[5] = (cosXCosZ - sinXSinZ * sinY) * scaleY;
  outputElements[6] = (sinXCosZ + cosXSinZ * sinY) * scaleY;
  outputElements[7] = 0;

  outputElements[8] = sinY * scaleZ;
  outputElements[9] = -sinX * cosY * scaleZ;
  outputElements[10] = cosX * cosY * scaleZ;
  outputElements[11] = 0;

  outputElements[12] = transform.offset[0];
  outputElements[13] = transform.offset[1];
  outputElements[14] = transform.offset[2];
  outputElements[15] = 1;
  return outputElements;
}

/**
 * 在 BoneTexture 图集骨骼列表中按关键词优先级查找匹配的骨骼索引（精确匹配优先，子串匹配兜底）。
 */
export function resolveSocketBoneIndex(atlas, boneKeywords = []) {
  const boneNames = Array.isArray(atlas?.boneNames) ? atlas.boneNames : [];
  for (const keyword of boneKeywords) {
    const normalizedKeyword = String(keyword).toLowerCase();
    const exactIndex = boneNames.findIndex((name) => name.toLowerCase() === normalizedKeyword);
    if (exactIndex >= 0) return exactIndex;
    const partialIndex = boneNames.findIndex((name) => name.toLowerCase().includes(normalizedKeyword));
    if (partialIndex >= 0) return partialIndex;
  }
  return -1;
}

/**
 * 创建 16 字节对齐的跨后端 SocketMatrixBuffer（64B/项世界矩阵缓冲 + 80B/项 WebGPU Compute 绑定规格缓冲）。
 */
export function createSocketMatrixBuffer(socketCapacity) {
  const safeCapacity = Math.max(1, Math.floor(Number(socketCapacity || 1)));
  const worldMatrixArrayBuffer = new ArrayBuffer(safeCapacity * SOCKET_WORLD_MATRIX_STRIDE_BYTES);
  const worldMatrixFloat32View = new Float32Array(worldMatrixArrayBuffer);

  const bindingSpecArrayBuffer = new ArrayBuffer(safeCapacity * SOCKET_BINDING_SPEC_STRIDE_BYTES);
  const bindingSpecFloat32View = new Float32Array(bindingSpecArrayBuffer);
  const bindingSpecUint32View = new Uint32Array(bindingSpecArrayBuffer);
  const bindingSpecInt32View = new Int32Array(bindingSpecArrayBuffer);

  for (let slotIndex = 0; slotIndex < safeCapacity; slotIndex += 1) {
    createIdentityColumnMajorMatrix4(
      worldMatrixFloat32View.subarray(slotIndex * SOCKET_WORLD_MATRIX_FLOATS, (slotIndex + 1) * SOCKET_WORLD_MATRIX_FLOATS)
    );
    bindingSpecInt32View[slotIndex * SOCKET_BINDING_SPEC_FLOATS + 1] = -1;
    createIdentityColumnMajorMatrix4(
      bindingSpecFloat32View.subarray(slotIndex * SOCKET_BINDING_SPEC_FLOATS + 4, slotIndex * SOCKET_BINDING_SPEC_FLOATS + 20)
    );
  }

  function assertValidSlot(slotIndex) {
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= safeCapacity) {
      throw new Error(`挂点槽位越界: ${slotIndex}，合法范围 [0, ${safeCapacity - 1}]`);
    }
  }

  return {
    capacity: safeCapacity,
    worldMatrixStrideBytes: SOCKET_WORLD_MATRIX_STRIDE_BYTES,
    bindingSpecStrideBytes: SOCKET_BINDING_SPEC_STRIDE_BYTES,
    worldMatrixArrayBuffer,
    worldMatrixFloat32View,
    bindingSpecArrayBuffer,
    bindingSpecFloat32View,

    verifyAlignment() {
      const worldAligned = worldMatrixArrayBuffer.byteLength % 16 === 0 && SOCKET_WORLD_MATRIX_STRIDE_BYTES % 16 === 0;
      const specAligned = bindingSpecArrayBuffer.byteLength % 16 === 0 && SOCKET_BINDING_SPEC_STRIDE_BYTES % 16 === 0;
      return {
        valid: worldAligned && specAligned,
        worldMatrixByteLength: worldMatrixArrayBuffer.byteLength,
        bindingSpecByteLength: bindingSpecArrayBuffer.byteLength,
        worldMatrixStrideBytes: SOCKET_WORLD_MATRIX_STRIDE_BYTES,
        bindingSpecStrideBytes: SOCKET_BINDING_SPEC_STRIDE_BYTES,
      };
    },

    writeWorldMatrix(slotIndex, matrixElements) {
      assertValidSlot(slotIndex);
      const baseOffset = slotIndex * SOCKET_WORLD_MATRIX_FLOATS;
      for (let i = 0; i < 16; i += 1) worldMatrixFloat32View[baseOffset + i] = matrixElements[i];
    },

    readWorldMatrix(slotIndex, outputElements = new Float32Array(16)) {
      assertValidSlot(slotIndex);
      const baseOffset = slotIndex * SOCKET_WORLD_MATRIX_FLOATS;
      for (let i = 0; i < 16; i += 1) outputElements[i] = worldMatrixFloat32View[baseOffset + i];
      return outputElements;
    },

    writeBindingSpec(slotIndex, actorIndex, boneIndex, bakedMatrixElements) {
      assertValidSlot(slotIndex);
      const baseOffset = slotIndex * SOCKET_BINDING_SPEC_FLOATS;
      bindingSpecUint32View[baseOffset + 0] = Math.max(0, Math.floor(Number(actorIndex || 0)));
      bindingSpecInt32View[baseOffset + 1] = Math.floor(Number(boneIndex));
      bindingSpecUint32View[baseOffset + 2] = 0;
      bindingSpecUint32View[baseOffset + 3] = 0;
      for (let i = 0; i < 16; i += 1) bindingSpecFloat32View[baseOffset + 4 + i] = bakedMatrixElements[i];
    },

    getUploadDescriptors(activeSocketCount = safeCapacity) {
      const clampedCount = Math.max(0, Math.min(safeCapacity, Math.floor(Number(activeSocketCount))));
      return {
        activeSocketCount: clampedCount,
        worldMatrixByteLength: clampedCount * SOCKET_WORLD_MATRIX_STRIDE_BYTES,
        worldMatrixSlice: worldMatrixFloat32View.subarray(0, clampedCount * SOCKET_WORLD_MATRIX_FLOATS),
        bindingSpecByteLength: clampedCount * SOCKET_BINDING_SPEC_STRIDE_BYTES,
        bindingSpecSlice: bindingSpecFloat32View.subarray(0, clampedCount * SOCKET_BINDING_SPEC_FLOATS),
      };
    },
  };
}
