// InteractiveFieldCpuKernels.js — 局部动态滚动场稀疏瓦片 CPU 仿真核（Wave/AdvectDecay/SpringDecay）、整像素搬移与 RGBA8 上传同步（L2 · <=320L）。
// 单一职责：在预分配 Ping-Pong Int16Array 与 RGBA8 纹理缓冲上执行零 GC 就地计算，支持 FTWater 2.2 涟漪、浓雾劈路与踩草回弹。

import {
  INTERACTIVE_FIELD_FIXED_SCALE,
  INTERACTIVE_FIELD_INV_FIXED_SCALE,
  INTERACTIVE_FIELD_KERNELS,
  INTERACTIVE_FIELD_TILE_SIZE,
  clampInteractiveScalar,
  encodeInteractiveFixed16,
} from './InteractiveFieldShadersAndContracts.js';

export function wakeInteractiveTileAndNeighbors(tileX, tileZ, tilesPerSide, flagsBuffer) {
  for (let dz = -1; dz <= 1; dz += 1) {
    const nextTileZ = tileZ + dz;
    if (nextTileZ < 0 || nextTileZ >= tilesPerSide) continue;
    for (let dx = -1; dx <= 1; dx += 1) {
      const nextTileX = tileX + dx;
      if (nextTileX < 0 || nextTileX >= tilesPerSide) continue;
      flagsBuffer[nextTileZ * tilesPerSide + nextTileX] = 1;
    }
  }
}

export function resetInteractiveRgbaUploadBuffer(kernel, texelCount, rgba8UploadBuffer) {
  const isAdvect = kernel === INTERACTIVE_FIELD_KERNELS.ADVECT_DECAY;
  const isWave = kernel === INTERACTIVE_FIELD_KERNELS.WAVE;
  const defR = isAdvect ? 0 : 128;
  const defG = isAdvect ? 0 : 128;
  const defB = isWave ? 128 : 0;
  const defA = isWave ? 0 : 255;
  for (let index = 0; index < texelCount; index += 1) {
    const offset = index * 4;
    rgba8UploadBuffer[offset] = defR;
    rgba8UploadBuffer[offset + 1] = defG;
    rgba8UploadBuffer[offset + 2] = defB;
    rgba8UploadBuffer[offset + 3] = defA;
  }
}

/**
 * 零分配就地整像素搬移：按方向选择正/逆序，绝不覆盖未读取源纹素，保持波纹/雾道/踩草相位完全连续。
 */
export function scrollInteractiveFieldInPlace(stateBuffer, resolution, deltaTexelX, deltaTexelZ, tilesPerSide, nextActiveTileFlags) {
  const zStart = deltaTexelZ >= 0 ? 0 : resolution - 1;
  const zEnd = deltaTexelZ >= 0 ? resolution : -1;
  const zStep = deltaTexelZ >= 0 ? 1 : -1;
  const xStart = deltaTexelX >= 0 ? 0 : resolution - 1;
  const xEnd = deltaTexelX >= 0 ? resolution : -1;
  const xStep = deltaTexelX >= 0 ? 1 : -1;

  nextActiveTileFlags.fill(0);
  for (let tz = zStart; tz !== zEnd; tz += zStep) {
    const sourceZ = tz + deltaTexelZ;
    const inRangeZ = sourceZ >= 0 && sourceZ < resolution;
    for (let tx = xStart; tx !== xEnd; tx += xStep) {
      const sourceX = tx + deltaTexelX;
      const dstOffset = (tz * resolution + tx) * 2;
      if (inRangeZ && sourceX >= 0 && sourceX < resolution) {
        const srcOffset = (sourceZ * resolution + sourceX) * 2;
        const ch0 = stateBuffer[srcOffset];
        const ch1 = stateBuffer[srcOffset + 1];
        stateBuffer[dstOffset] = ch0;
        stateBuffer[dstOffset + 1] = ch1;
        if (ch0 !== 0 || ch1 !== 0) {
          nextActiveTileFlags[(tz >> 4) * tilesPerSide + (tx >> 4)] = 1;
        }
      } else {
        stateBuffer[dstOffset] = 0;
        stateBuffer[dstOffset + 1] = 0;
      }
    }
  }
}

export function injectInteractiveFieldImpulse(context, spec = {}) {
  const { kernel, resolution, texelSizeMeters, invTexelSize, tilesPerSide, stateA, activeTileFlags } = context;
  const worldX = Number(spec.x ?? spec.worldX) || 0;
  const worldZ = Number(spec.z ?? spec.worldZ) || 0;
  const radiusMeters = Math.max(texelSizeMeters, Number(spec.radius ?? spec.radiusMeters ?? 1.2));
  const strength = Number(spec.strength ?? 0.8);
  const velX = Number(spec.vx ?? 0);
  const velZ = Number(spec.vz ?? 0);
  const speed = Math.hypot(velX, velZ);
  const dirX = speed > 1e-4 ? velX / speed : 0;
  const dirZ = speed > 1e-4 ? velZ / speed : 1;

  const centerTx = Math.floor((worldX - context.originShiftX) * invTexelSize) - context.originTexelX;
  const centerTz = Math.floor((worldZ - context.originShiftZ) * invTexelSize) - context.originTexelZ;
  const radTexels = Math.max(1, Math.ceil(radiusMeters * invTexelSize));
  const minTx = clampInteractiveScalar(centerTx - radTexels, 1, resolution - 2);
  const maxTx = clampInteractiveScalar(centerTx + radTexels, 1, resolution - 2);
  const minTz = clampInteractiveScalar(centerTz - radTexels, 1, resolution - 2);
  const maxTz = clampInteractiveScalar(centerTz + radTexels, 1, resolution - 2);
  if (minTx > maxTx || minTz > maxTz) return 0;

  let touched = 0;
  for (let tz = minTz; tz <= maxTz; tz += 1) {
    const deltaZ = (tz - centerTz) * texelSizeMeters;
    for (let tx = minTx; tx <= maxTx; tx += 1) {
      const deltaX = (tx - centerTx) * texelSizeMeters;
      const distance = Math.hypot(deltaX, deltaZ);
      if (distance > radiusMeters) continue;
      const unitRatio = 1 - distance / radiusMeters;
      const smoothWeight = unitRatio * unitRatio * (3 - 2 * unitRatio);
      const offset = (tz * resolution + tx) * 2;

      if (kernel === INTERACTIVE_FIELD_KERNELS.WAVE) {
        // 运动时前沿微微抬高、尾后下压，自然拖出 V 字船尾迹（Wake）
        const along = deltaX * dirX + deltaZ * dirZ;
        const wakeBias = speed > 1.5 ? (along >= 0 ? 1.15 : -0.85) : 1.0;
        const nextHeight = clampInteractiveScalar(stateA[offset] * INTERACTIVE_FIELD_INV_FIXED_SCALE + strength * smoothWeight * wakeBias, -1.8, 1.8);
        stateA[offset] = encodeInteractiveFixed16(nextHeight);
      } else if (kernel === INTERACTIVE_FIELD_KERNELS.ADVECT_DECAY) {
        // 劈开低密度通路（ch0=clearance -> 1.0）并在两侧边缘记录推挤堆积（ch1）
        const prevClear = stateA[offset] * INTERACTIVE_FIELD_INV_FIXED_SCALE;
        stateA[offset] = encodeInteractiveFixed16(clampInteractiveScalar(Math.max(prevClear, smoothWeight * Math.abs(strength)), 0, 1));
        const rimPush = smoothWeight * (1 - smoothWeight) * 4.0;
        stateA[offset + 1] = encodeInteractiveFixed16(clampInteractiveScalar(stateA[offset + 1] * INTERACTIVE_FIELD_INV_FIXED_SCALE + rimPush * 0.45, 0, 1));
      } else {
        // SpringDecay：沿移动方向 + 径向外推合成 2D 倒伏矢量
        const invDist = distance > 1e-4 ? 1 / distance : 0;
        const outX = distance > 1e-4 ? deltaX * invDist : dirX;
        const outZ = distance > 1e-4 ? deltaZ * invDist : dirZ;
        const bendX = clampInteractiveScalar(stateA[offset] * INTERACTIVE_FIELD_INV_FIXED_SCALE + (outX * 0.45 + dirX * 0.55) * smoothWeight * Math.abs(strength), -1, 1);
        const bendZ = clampInteractiveScalar(stateA[offset + 1] * INTERACTIVE_FIELD_INV_FIXED_SCALE + (outZ * 0.45 + dirZ * 0.55) * smoothWeight * Math.abs(strength), -1, 1);
        stateA[offset] = encodeInteractiveFixed16(bendX);
        stateA[offset + 1] = encodeInteractiveFixed16(bendZ);
      }

      wakeInteractiveTileAndNeighbors(tx >> 4, tz >> 4, tilesPerSide, activeTileFlags);
      touched += 1;
    }
  }
  return touched;
}

export function stepInteractiveFieldTiles(context, safeDt, stepParams = {}) {
  const { kernel, resolution, tilesPerSide, texelSizeMeters, activeTileFlags, nextActiveTileFlags } = context;
  const src = context.stateA;
  const dst = context.stateB;
  const hasWalls = context.hasObstacles();

  nextActiveTileFlags.fill(0);
  let tilesProcessed = 0;
  let liveCells = 0;

  const damping = clampInteractiveScalar(Number(stepParams.damping ?? context.waveDamping), 0.7, 0.995);
  const recoverySec = Math.max(0.5, Number(stepParams.recoverySeconds ?? context.fogRecoverySeconds));
  const recoveryFixed = Math.max(1, Math.round((safeDt / recoverySec) * INTERACTIVE_FIELD_FIXED_SCALE));
  const windShiftX = clampInteractiveScalar(Math.round(Number(stepParams.windDirX ?? 0.8) * Number(stepParams.windSpeed ?? 1.0) * 0.6), -1, 1);
  const windShiftZ = clampInteractiveScalar(Math.round(Number(stepParams.windDirZ ?? 0.4) * Number(stepParams.windSpeed ?? 1.0) * 0.6), -1, 1);
  const springDecay = Math.exp(-safeDt * (3.2 / Math.max(0.4, Number(stepParams.springRecoverSeconds ?? context.springRecoverSeconds))));

  for (let tileZ = 0; tileZ < tilesPerSide; tileZ += 1) {
    const z0 = Math.max(1, tileZ * INTERACTIVE_FIELD_TILE_SIZE);
    const z1 = Math.min(resolution - 2, (tileZ + 1) * INTERACTIVE_FIELD_TILE_SIZE - 1);
    for (let tileX = 0; tileX < tilesPerSide; tileX += 1) {
      const tileIndex = tileZ * tilesPerSide + tileX;
      if (activeTileFlags[tileIndex] === 0) continue;
      tilesProcessed += 1;

      const x0 = Math.max(1, tileX * INTERACTIVE_FIELD_TILE_SIZE);
      const x1 = Math.min(resolution - 2, (tileX + 1) * INTERACTIVE_FIELD_TILE_SIZE - 1);
      let tileHasEnergy = false;
      let edgeHasEnergy = false;

      if (kernel === INTERACTIVE_FIELD_KERNELS.WAVE) {
        const originTx = context.originTexelX;
        const originTz = context.originTexelZ;
        const shiftX = context.originShiftX;
        const shiftZ = context.originShiftZ;
        for (let tz = z0; tz <= z1; tz += 1) {
          const rowOff = tz * resolution;
          const worldZ = (originTz + tz + 0.5) * texelSizeMeters + shiftZ;
          for (let tx = x0; tx <= x1; tx += 1) {
            const idx = (rowOff + tx) * 2;
            if (hasWalls && context.isWorldPointBlocked((originTx + tx + 0.5) * texelSizeMeters + shiftX, worldZ)) {
              dst[idx] = 0;
              dst[idx + 1] = 0;
              continue;
            }
            const hCurr = src[idx];
            const hPrev = src[idx + 1];
            const neighborSum = src[idx - 2] + src[idx + 2] + src[idx - resolution * 2] + src[idx + resolution * 2];
            let hNext = ((neighborSum >> 1) - hPrev) * damping;
            if (hNext > 29490) hNext = 29490;
            else if (hNext < -29490) hNext = -29490;
            const quantized = Math.abs(hNext) < 6 ? 0 : hNext | 0;
            dst[idx] = quantized;
            dst[idx + 1] = hCurr;
            if (quantized !== 0 || hCurr !== 0) {
              tileHasEnergy = true;
              liveCells += 1;
              if (tx === x0 || tx === x1 || tz === z0 || tz === z1) edgeHasEnergy = true;
            }
          }
        }
      } else if (kernel === INTERACTIVE_FIELD_KERNELS.ADVECT_DECAY) {
        for (let tz = z0; tz <= z1; tz += 1) {
          const srcZ = clampInteractiveScalar(tz - windShiftZ, 1, resolution - 2);
          for (let tx = x0; tx <= x1; tx += 1) {
            const srcX = clampInteractiveScalar(tx - windShiftX, 1, resolution - 2);
            const si = (srcZ * resolution + srcX) * 2;
            const di = (tz * resolution + tx) * 2;
            const curVal = src[si];
            const avgVal = (src[si - 2] + src[si + 2] + src[si - resolution * 2] + src[si + resolution * 2]) >> 2;
            const diffused = curVal + (((avgVal - curVal) * 56) >> 8);
            const nextClear = diffused > recoveryFixed ? diffused - recoveryFixed : 0;
            const nextPush = (src[si + 1] * 224) >> 8;
            dst[di] = nextClear;
            dst[di + 1] = nextPush < 8 ? 0 : nextPush;
            if (nextClear > 0 || nextPush >= 8) {
              tileHasEnergy = true;
              liveCells += 1;
              if (tx === x0 || tx === x1 || tz === z0 || tz === z1) edgeHasEnergy = true;
            }
          }
        }
      } else {
        for (let tz = z0; tz <= z1; tz += 1) {
          const rowOff = tz * resolution;
          for (let tx = x0; tx <= x1; tx += 1) {
            const idx = (rowOff + tx) * 2;
            const nextX = src[idx] * springDecay;
            const nextZ = src[idx + 1] * springDecay;
            const qx = Math.abs(nextX) < 12 ? 0 : nextX | 0;
            const qz = Math.abs(nextZ) < 12 ? 0 : nextZ | 0;
            dst[idx] = qx;
            dst[idx + 1] = qz;
            if (qx !== 0 || qz !== 0) {
              tileHasEnergy = true;
              liveCells += 1;
            }
          }
        }
      }

      if (tileHasEnergy) {
        nextActiveTileFlags[tileIndex] = 1;
        if (edgeHasEnergy) wakeInteractiveTileAndNeighbors(tileX, tileZ, tilesPerSide, nextActiveTileFlags);
      }
    }
  }

  context.stateA = dst;
  context.stateB = src;
  activeTileFlags.set(nextActiveTileFlags);
  context.stepResult.tilesProcessed = tilesProcessed;
  context.stepResult.liveCells = liveCells;
  return context.stepResult;
}

export function syncInteractiveFieldRgba8Buffer(context) {
  const { kernel, resolution, tilesPerSide, activeTileFlags, stateA, rgba8UploadBuffer } = context;
  const isAdvect = kernel === INTERACTIVE_FIELD_KERNELS.ADVECT_DECAY;
  const isWave = kernel === INTERACTIVE_FIELD_KERNELS.WAVE;
  const defR = isAdvect ? 0 : 128;
  const defG = isAdvect ? 0 : 128;
  const defB = isWave ? 128 : 0;
  const defA = isWave ? 0 : 255;

  for (let tileZ = 0; tileZ < tilesPerSide; tileZ += 1) {
    const z0 = tileZ * INTERACTIVE_FIELD_TILE_SIZE;
    const z1 = Math.min(resolution - 1, z0 + INTERACTIVE_FIELD_TILE_SIZE - 1);
    for (let tileX = 0; tileX < tilesPerSide; tileX += 1) {
      const x0 = tileX * INTERACTIVE_FIELD_TILE_SIZE;
      const x1 = Math.min(resolution - 1, x0 + INTERACTIVE_FIELD_TILE_SIZE - 1);
      const isActive = activeTileFlags[tileZ * tilesPerSide + tileX] !== 0;
      for (let tz = z0; tz <= z1; tz += 1) {
        for (let tx = x0; tx <= x1; tx += 1) {
          const pixelIndex = tz * resolution + tx;
          const outOff = pixelIndex * 4;
          if (!isActive) {
            rgba8UploadBuffer[outOff] = defR;
            rgba8UploadBuffer[outOff + 1] = defG;
            rgba8UploadBuffer[outOff + 2] = defB;
            rgba8UploadBuffer[outOff + 3] = defA;
            continue;
          }
          const srcOff = pixelIndex * 2;
          const v0 = stateA[srcOff] * INTERACTIVE_FIELD_INV_FIXED_SCALE;
          const v1 = stateA[srcOff + 1] * INTERACTIVE_FIELD_INV_FIXED_SCALE;
          if (isWave) {
            const hL = tx > 0 ? stateA[(pixelIndex - 1) * 2] * INTERACTIVE_FIELD_INV_FIXED_SCALE : v0;
            const hR = tx + 1 < resolution ? stateA[(pixelIndex + 1) * 2] * INTERACTIVE_FIELD_INV_FIXED_SCALE : v0;
            const hD = tz > 0 ? stateA[(pixelIndex - resolution) * 2] * INTERACTIVE_FIELD_INV_FIXED_SCALE : v0;
            const hU = tz + 1 < resolution ? stateA[(pixelIndex + resolution) * 2] * INTERACTIVE_FIELD_INV_FIXED_SCALE : v0;
            const gradX = clampInteractiveScalar((hR - hL) * 2.2, -1, 1);
            const gradZ = clampInteractiveScalar((hU - hD) * 2.2, -1, 1);
            const foam = clampInteractiveScalar(Math.hypot(gradX, gradZ) * 1.45 + Math.abs(v0) * 0.7, 0, 1);
            rgba8UploadBuffer[outOff] = Math.round((clampInteractiveScalar(v0, -1, 1) * 0.5 + 0.5) * 255);
            rgba8UploadBuffer[outOff + 1] = Math.round((gradX * 0.5 + 0.5) * 255);
            rgba8UploadBuffer[outOff + 2] = Math.round((gradZ * 0.5 + 0.5) * 255);
            rgba8UploadBuffer[outOff + 3] = Math.round(foam * 255);
          } else if (isAdvect) {
            rgba8UploadBuffer[outOff] = Math.round(clampInteractiveScalar(v0, 0, 1) * 255);
            rgba8UploadBuffer[outOff + 1] = Math.round(clampInteractiveScalar(v1, 0, 1) * 255);
            rgba8UploadBuffer[outOff + 2] = 0;
            rgba8UploadBuffer[outOff + 3] = 255;
          } else {
            rgba8UploadBuffer[outOff] = Math.round((clampInteractiveScalar(v0, -1, 1) * 0.5 + 0.5) * 255);
            rgba8UploadBuffer[outOff + 1] = Math.round((clampInteractiveScalar(v1, -1, 1) * 0.5 + 0.5) * 255);
            rgba8UploadBuffer[outOff + 2] = Math.round(clampInteractiveScalar(Math.hypot(v0, v1), 0, 1) * 255);
            rgba8UploadBuffer[outOff + 3] = 255;
          }
        }
      }
    }
  }
  return rgba8UploadBuffer;
}
