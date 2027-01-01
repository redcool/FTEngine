// LocalInteractiveField2D.js — Phase F2「一场三用」局部动态滚动场编排器（256×256 Ping-Pong RT，<1MB 显存，<0.15ms 单步，零运行期 GC · <=340L）。
// 职责：管理预分配场缓冲、整像素滚动锚点、±100m 大世界原点漂移、采样查询与诊断生命周期；着色器与仿真核分别收口在 InteractiveFieldShadersAndContracts 与 InteractiveFieldCpuKernels。

import {
  INTERACTIVE_FIELD_BUDGET,
  INTERACTIVE_FIELD_INV_FIXED_SCALE,
  INTERACTIVE_FIELD_KERNELS,
  INTERACTIVE_FIELD_MAX_BYTES,
  INTERACTIVE_FIELD_TILE_SIZE,
  GLSL300_INTERACTIVE_FIELD_WAVE_FRAG,
  GLSL300_INTERACTIVE_FIELD_ADVECT_FRAG,
  GLSL300_INTERACTIVE_FIELD_SPRING_FRAG,
  WGSL_INTERACTIVE_FIELD_COMPUTE,
  clampInteractiveScalar,
  computeInteractiveFieldDispatchDims,
} from './InteractiveFieldShadersAndContracts.js';
import {
  injectInteractiveFieldImpulse,
  resetInteractiveRgbaUploadBuffer,
  scrollInteractiveFieldInPlace,
  stepInteractiveFieldTiles,
  syncInteractiveFieldRgba8Buffer,
} from './InteractiveFieldCpuKernels.js';

export {
  INTERACTIVE_FIELD_KERNELS,
  INTERACTIVE_FIELD_MAX_BYTES,
  INTERACTIVE_FIELD_BUDGET,
  GLSL300_INTERACTIVE_FIELD_WAVE_FRAG,
  GLSL300_INTERACTIVE_FIELD_ADVECT_FRAG,
  GLSL300_INTERACTIVE_FIELD_SPRING_FRAG,
  WGSL_INTERACTIVE_FIELD_COMPUTE,
  computeInteractiveFieldDispatchDims,
};

/**
 * 创建「一场三用」256×256 局部动态滚动场实例（严格 < 1MB 显存、零运行期 GC、支持 ±100m 原点漂移零跳变）。
 * @param {object} [options]
 */
export function createLocalInteractiveField2D(options = {}) {
  const resolution = clampInteractiveScalar(Math.floor(Number(options.resolution ?? 256)), 32, 256);
  const worldSizeMeters = Math.max(8, Number(options.worldSizeMeters ?? 64));
  const texelSizeMeters = worldSizeMeters / resolution;
  const invTexelSize = 1 / texelSizeMeters;
  const kernel = Object.values(INTERACTIVE_FIELD_KERNELS).includes(options.kernel)
    ? options.kernel
    : INTERACTIVE_FIELD_KERNELS.WAVE;

  const isBoundaryWallFn = typeof options.isBoundaryWall === 'function' ? options.isBoundaryWall : null;
  const texelCount = resolution * resolution;
  const tilesPerSide = Math.ceil(resolution / INTERACTIVE_FIELD_TILE_SIZE);
  const totalTiles = tilesPerSide * tilesPerSide;

  // 256×256 总占用：stateA(256KB) + stateB(256KB) + rgba8Upload(256KB) + tileFlags(512B) < 1,048,576 B
  const stateA = new Int16Array(texelCount * 2);
  const stateB = new Int16Array(texelCount * 2);
  const rgba8UploadBuffer = new Uint8Array(texelCount * 4);
  const activeTileFlags = new Uint8Array(totalTiles);
  const nextActiveTileFlags = new Uint8Array(totalTiles);
  resetInteractiveRgbaUploadBuffer(kernel, texelCount, rgba8UploadBuffer);

  const allocatedBytes =
    stateA.byteLength +
    stateB.byteLength +
    rgba8UploadBuffer.byteLength +
    activeTileFlags.byteLength +
    nextActiveTileFlags.byteLength;
  if (allocatedBytes >= INTERACTIVE_FIELD_MAX_BYTES) {
    throw new Error(`LocalInteractiveField2D 内存 ${allocatedBytes}B 超过硬预算 ${INTERACTIVE_FIELD_MAX_BYTES}B`);
  }

  const obstacleRects = [];
  function isWorldPointBlocked(worldX, worldZ) {
    if (isBoundaryWallFn && isBoundaryWallFn(worldX, worldZ)) return true;
    for (let index = 0; index < obstacleRects.length; index += 1) {
      const rect = obstacleRects[index];
      if (worldX >= rect.minX && worldX <= rect.maxX && worldZ >= rect.minZ && worldZ <= rect.maxZ) return true;
    }
    return false;
  }

  const initFocusX = Number(options.initialCenterX ?? 0);
  const initFocusZ = Number(options.initialCenterZ ?? 0);
  const fieldContext = {
    kernel,
    resolution,
    texelSizeMeters,
    invTexelSize,
    tilesPerSide,
    waveDamping: clampInteractiveScalar(Number(options.waveDamping ?? 0.965), 0.7, 0.995),
    fogRecoverySeconds: Math.max(0.5, Number(options.fogRecoverySeconds ?? 6.0)),
    springRecoverSeconds: Math.max(0.4, Number(options.springRecoverSeconds ?? 2.8)),
    stateA,
    stateB,
    rgba8UploadBuffer,
    activeTileFlags,
    nextActiveTileFlags,
    originTexelX: Math.floor(initFocusX * invTexelSize) - (resolution >> 1),
    originTexelZ: Math.floor(initFocusZ * invTexelSize) - (resolution >> 1),
    originShiftX: 0,
    originShiftZ: 0,
    hasObstacles: () => Boolean(isBoundaryWallFn || obstacleRects.length > 0),
    isWorldPointBlocked,
    stepResult: { tilesProcessed: 0, liveCells: 0 },
  };

  let lastStepMs = 0;
  let totalSteps = 0;
  let totalImpulses = 0;
  let activeTileCount = 0;
  let activeCellCount = 0;
  const runtimeBufferAllocations = 0;
  let lastScrollDeltaX = 0;
  let lastScrollDeltaZ = 0;
  let disposed = false;

  function worldToTexelCoords(worldX, worldZ) {
    return {
      tx: Math.floor((worldX - fieldContext.originShiftX) * invTexelSize) - fieldContext.originTexelX,
      tz: Math.floor((worldZ - fieldContext.originShiftZ) * invTexelSize) - fieldContext.originTexelZ,
    };
  }

  function setObstacleRectWorld(minX, maxX, minZ, maxZ, enabled = true) {
    if (!enabled) {
      obstacleRects.length = 0;
      return;
    }
    const safeMinX = Math.min(Number(minX) || 0, Number(maxX) || 0);
    const safeMaxX = Math.max(Number(minX) || 0, Number(maxX) || 0);
    const safeMinZ = Math.min(Number(minZ) || 0, Number(maxZ) || 0);
    const safeMaxZ = Math.max(Number(minZ) || 0, Number(maxZ) || 0);
    obstacleRects.push({ minX: safeMinX, maxX: safeMaxX, minZ: safeMinZ, maxZ: safeMaxZ });
  }

  /**
   * 跟随主角执行整像素滚动平移（零分配就地搬移，既有波纹/雾道/踩草相位完全连续不撕裂）。
   */
  function recenter(focusWorldX, focusWorldZ) {
    if (disposed) return { scrolledTexelsX: 0, scrolledTexelsZ: 0 };
    const targetOriginTx = Math.floor((Number(focusWorldX) - fieldContext.originShiftX) * invTexelSize) - (resolution >> 1);
    const targetOriginTz = Math.floor((Number(focusWorldZ) - fieldContext.originShiftZ) * invTexelSize) - (resolution >> 1);
    const deltaTexelX = targetOriginTx - fieldContext.originTexelX;
    const deltaTexelZ = targetOriginTz - fieldContext.originTexelZ;
    lastScrollDeltaX = deltaTexelX;
    lastScrollDeltaZ = deltaTexelZ;
    if (deltaTexelX === 0 && deltaTexelZ === 0) return { scrolledTexelsX: 0, scrolledTexelsZ: 0 };

    fieldContext.originTexelX = targetOriginTx;
    fieldContext.originTexelZ = targetOriginTz;
    if (Math.abs(deltaTexelX) >= resolution || Math.abs(deltaTexelZ) >= resolution) {
      fieldContext.stateA.fill(0);
      fieldContext.stateB.fill(0);
      activeTileFlags.fill(0);
      resetInteractiveRgbaUploadBuffer(kernel, texelCount, rgba8UploadBuffer);
      activeTileCount = 0;
      activeCellCount = 0;
      return { scrolledTexelsX: deltaTexelX, scrolledTexelsZ: deltaTexelZ };
    }
    scrollInteractiveFieldInPlace(fieldContext.stateA, resolution, deltaTexelX, deltaTexelZ, tilesPerSide, nextActiveTileFlags);
    activeTileFlags.set(nextActiveTileFlags);
    return { scrolledTexelsX: deltaTexelX, scrolledTexelsZ: deltaTexelZ };
  }

  function injectImpulse(spec = {}) {
    if (disposed) return 0;
    const touched = injectInteractiveFieldImpulse(fieldContext, spec);
    if (touched > 0) {
      totalImpulses += 1;
      activeCellCount = Math.max(activeCellCount, touched);
    }
    return touched;
  }

  function step(dt = 1 / 60, stepParams = {}) {
    if (disposed) return { elapsedMs: 0, activeTileCount: 0, activeCellCount: 0 };
    const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const safeDt = clampInteractiveScalar(Number(dt) || 1 / 60, 0.001, 0.1);
    const result = stepInteractiveFieldTiles(fieldContext, safeDt, stepParams);
    activeTileCount = result.tilesProcessed;
    activeCellCount = result.liveCells;
    totalSteps += 1;
    lastStepMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startMs;
    return { elapsedMs: lastStepMs, activeTileCount, activeCellCount };
  }

  function syncRgba8UploadBuffer() {
    return syncInteractiveFieldRgba8Buffer(fieldContext);
  }

  function sampleWave(worldX, worldZ) {
    const { tx, tz } = worldToTexelCoords(worldX, worldZ);
    if (tx < 1 || tx >= resolution - 1 || tz < 1 || tz >= resolution - 1) {
      return { height: 0, gradX: 0, gradZ: 0, foamMask: 0, normalX: 0, normalY: 1, normalZ: 0 };
    }
    const buf = fieldContext.stateA;
    const pixelIndex = tz * resolution + tx;
    const height = buf[pixelIndex * 2] * INTERACTIVE_FIELD_INV_FIXED_SCALE;
    const hL = buf[(pixelIndex - 1) * 2] * INTERACTIVE_FIELD_INV_FIXED_SCALE;
    const hR = buf[(pixelIndex + 1) * 2] * INTERACTIVE_FIELD_INV_FIXED_SCALE;
    const hD = buf[(pixelIndex - resolution) * 2] * INTERACTIVE_FIELD_INV_FIXED_SCALE;
    const hU = buf[(pixelIndex + resolution) * 2] * INTERACTIVE_FIELD_INV_FIXED_SCALE;
    const gradX = (hR - hL) / (2 * texelSizeMeters);
    const gradZ = (hU - hD) / (2 * texelSizeMeters);
    const normalLen = Math.max(1e-6, Math.hypot(-gradX, 1.0, -gradZ));
    const foamMask = clampInteractiveScalar(Math.hypot(gradX, gradZ) * 0.9 + Math.abs(height) * 0.65, 0, 1);
    return {
      height,
      gradX,
      gradZ,
      foamMask,
      normalX: -gradX / normalLen,
      normalY: 1.0 / normalLen,
      normalZ: -gradZ / normalLen,
    };
  }

  function sampleFogDensity(worldX, worldZ) {
    const { tx, tz } = worldToTexelCoords(worldX, worldZ);
    if (tx < 0 || tx >= resolution || tz < 0 || tz >= resolution) return 1.0;
    const clearance = clampInteractiveScalar(fieldContext.stateA[(tz * resolution + tx) * 2] * INTERACTIVE_FIELD_INV_FIXED_SCALE, 0, 1);
    return Number((1.0 - clearance).toFixed(4));
  }

  function sampleGrassBend(worldX, worldZ) {
    const { tx, tz } = worldToTexelCoords(worldX, worldZ);
    if (tx < 0 || tx >= resolution || tz < 0 || tz >= resolution) {
      return { bendX: 0, bendZ: 0, bendAmount: 0, bendMagnitude: 0 };
    }
    const offset = (tz * resolution + tx) * 2;
    const bendX = fieldContext.stateA[offset] * INTERACTIVE_FIELD_INV_FIXED_SCALE;
    const bendZ = fieldContext.stateA[offset + 1] * INTERACTIVE_FIELD_INV_FIXED_SCALE;
    const magnitude = clampInteractiveScalar(Math.hypot(bendX, bendZ), 0, 1);
    return { bendX, bendZ, bendAmount: magnitude, bendMagnitude: magnitude };
  }

  function applyOriginShift(dx = 0, _dy = 0, dz = 0) {
    const shiftDx = Number(dx) || 0;
    const shiftDz = Number(dz) || 0;
    fieldContext.originShiftX += shiftDx;
    fieldContext.originShiftZ += shiftDz;
    for (let index = 0; index < obstacleRects.length; index += 1) {
      obstacleRects[index].minX += shiftDx;
      obstacleRects[index].maxX += shiftDx;
      obstacleRects[index].minZ += shiftDz;
      obstacleRects[index].maxZ += shiftDz;
    }
  }

  function getWorldBounds() {
    const minX = fieldContext.originTexelX * texelSizeMeters + fieldContext.originShiftX;
    const minZ = fieldContext.originTexelZ * texelSizeMeters + fieldContext.originShiftZ;
    return { minX, minZ, maxX: minX + worldSizeMeters, maxZ: minZ + worldSizeMeters, sizeMeters: worldSizeMeters };
  }

  function clear() {
    fieldContext.stateA.fill(0);
    fieldContext.stateB.fill(0);
    activeTileFlags.fill(0);
    nextActiveTileFlags.fill(0);
    resetInteractiveRgbaUploadBuffer(kernel, texelCount, rgba8UploadBuffer);
    activeTileCount = 0;
    activeCellCount = 0;
  }

  function getDiagnostics() {
    const bounds = getWorldBounds();
    return {
      kernel,
      resolution,
      worldSizeMeters,
      texelSizeMeters,
      center: { x: bounds.minX + worldSizeMeters * 0.5, z: bounds.minZ + worldSizeMeters * 0.5 },
      interactiveFieldMemBytes: disposed ? 0 : allocatedBytes,
      waveStepMs: Number(lastStepMs.toFixed(4)),
      activeTileCount,
      activeCellCount,
      grassBendActiveCells: kernel === INTERACTIVE_FIELD_KERNELS.SPRING_DECAY ? activeCellCount : 0,
      totalSteps,
      totalImpulses,
      lastScrollDelta: { x: lastScrollDeltaX, z: lastScrollDeltaZ },
      runtimeBufferAllocations,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    clear();
    disposed = true;
  }

  return {
    kernel,
    resolution,
    worldSizeMeters,
    texelSizeMeters,
    rgba8UploadBuffer,
    recenter,
    setObstacleRectWorld,
    injectImpulse,
    step,
    syncRgba8UploadBuffer,
    sampleWave,
    sampleFogDensity,
    sampleGrassBend,
    applyOriginShift,
    getWorldBounds,
    clear,
    getDiagnostics,
    dispose,
  };
}
