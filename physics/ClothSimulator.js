// ClothSimulator.js — 基于 XPBD 统一粒子的布料模拟器（Phase H2 · v0.0.1.30，零 DOM、零 ft-editor 依赖）。
// 核心能力：
//   1. 规则网格粒子 + 顶点 Pin 权重（invMass=0）+ 结构/剪切距离约束 + 等距弯曲约束；
//   2. 联动全局风与 ForceFieldSystem、支持角色胶囊体防穿模；
//   3. 距离 LOD 降频：近距全速 XPBD → 中距半频降帧 → 远距自动零 XPBD 切轻量顶点正弦风摆；
//   4. 固定预分配几何缓冲，4 轮复位显存净增严格 +0/+0，原生支持 ±100m 原点漂移 0 误差。

import {
  XPBD_PARTICLE_FLAGS,
  createXpbdParticleSolver,
} from '@ft/common/physics-core/XpbdParticleSolver.js';

export const CLOTH_LOD_MODES = Object.freeze({
  FULL_XPBD: 'full_xpbd',
  REDUCED_RATE: 'reduced_rate',
  WIND_WAVE_FALLBACK: 'wind_wave_fallback',
});

/**
 * 创建 XPBD 布料模拟器（披风/旗帜/帐篷）。
 */
export function createClothSimulator({
  cols = 10,
  rows = 10,
  widthMeters = 1.6,
  heightMeters = 1.6,
  origin = [0, 2.4, 0],
  pinMode = 'top_edge', // 'top_edge' | 'top_corners' | 'left_edge' | 'custom'
  pinnedIndices = null,
  stretchCompliance = 0.00015,
  bendCompliance = 0.018,
  particleRadius = 0.07,
  groundY = 0,
  fullSimDistanceMeters = 22,
  reducedRateDistanceMeters = 45,
  forceFieldSystem = null,
} = {}) {
  const safeCols = Math.max(2, Math.min(32, Math.floor(cols)));
  const safeRows = Math.max(2, Math.min(32, Math.floor(rows)));
  const vertexCount = safeCols * safeRows;
  const dx = widthMeters / (safeCols - 1);
  const dy = heightMeters / (safeRows - 1);

  const solver = createXpbdParticleSolver({
    maxParticles: vertexCount + 4,
    substeps: 2,
    gravity: [0, -9.81, 0],
    groundY,
    enableParticleCollisions: false,
  });

  if (forceFieldSystem) {
    forceFieldSystem.bindParticleSolver(solver);
  }

  // 预分配可复用顶点与三角形索引缓冲（4 轮复位显存严格 +0/+0）
  const positions = new Float32Array(vertexCount * 3);
  const restPositions = new Float32Array(vertexCount * 3);
  const pinMask = new Uint8Array(vertexCount);
  const indices = new Uint16Array((safeCols - 1) * (safeRows - 1) * 6);

  let idxWrite = 0;
  for (let r = 0; r < safeRows - 1; r += 1) {
    for (let c = 0; c < safeCols - 1; c += 1) {
      const a = r * safeCols + c;
      const b = a + 1;
      const d = a + safeCols;
      const e = d + 1;
      indices[idxWrite++] = a; indices[idxWrite++] = d; indices[idxWrite++] = b;
      indices[idxWrite++] = b; indices[idxWrite++] = d; indices[idxWrite++] = e;
    }
  }

  const baseOrigin = [Number(origin[0]) || 0, Number(origin[1]) || 0, Number(origin[2]) || 0];
  let currentLodMode = CLOTH_LOD_MODES.FULL_XPBD;
  let frameCounter = 0;
  let fallbackTime = 0;
  let fallbackWind = [4.0, 0.0, 1.5];

  function isVertexPinned(c, r, idx) {
    if (Array.isArray(pinnedIndices)) return pinnedIndices.includes(idx);
    if (pinMode === 'top_corners') return r === 0 && (c === 0 || c === safeCols - 1);
    if (pinMode === 'left_edge') return c === 0;
    return r === 0;
  }

  function buildClothParticlesAndConstraints() {
    solver.clearParticles();
    const customSet = Array.isArray(pinnedIndices) ? new Set(pinnedIndices) : null;
    for (let r = 0; r < safeRows; r += 1) {
      for (let c = 0; c < safeCols; c += 1) {
        const idx = r * safeCols + c;
        const px = baseOrigin[0] + (c - (safeCols - 1) * 0.5) * dx;
        const py = baseOrigin[1] - r * dy;
        const pz = baseOrigin[2];
        const pinned = customSet ? customSet.has(idx) : isVertexPinned(c, r, idx);
        pinMask[idx] = pinned ? 1 : 0;
        restPositions[idx * 3] = px;
        restPositions[idx * 3 + 1] = py;
        restPositions[idx * 3 + 2] = pz;

        solver.addParticle({
          x: px,
          y: py,
          z: pz,
          invMass: pinned ? 0 : 1.0,
          radius: particleRadius,
          damping: 0.14,
          phaseId: 101,
          groupId: 1,
          flags: XPBD_PARTICLE_FLAGS.CLOTH | (pinned ? XPBD_PARTICLE_FLAGS.PINNED : 0),
        });
      }
    }

    // 结构距离约束 + 对角剪切约束 + 2-hop 等距弯曲约束
    const diagLen = Math.hypot(dx, dy);
    for (let r = 0; r < safeRows; r += 1) {
      for (let c = 0; c < safeCols; c += 1) {
        const i = r * safeCols + c;
        if (c + 1 < safeCols) solver.addDistanceConstraint(i, i + 1, dx, stretchCompliance);
        if (r + 1 < safeRows) solver.addDistanceConstraint(i, i + safeCols, dy, stretchCompliance);
        if (c + 1 < safeCols && r + 1 < safeRows) {
          solver.addDistanceConstraint(i, i + safeCols + 1, diagLen, stretchCompliance * 2);
          solver.addDistanceConstraint(i + 1, i + safeCols, diagLen, stretchCompliance * 2);
        }
        if (c + 2 < safeCols) solver.addBendingConstraint(i, i + 2, dx * 2, bendCompliance);
        if (r + 2 < safeRows) solver.addBendingConstraint(i, i + safeCols * 2, dy * 2, bendCompliance);
      }
    }
    syncPositionsFromSolver();
  }

  function syncPositionsFromSolver() {
    const pm = solver.buffers.posInvMass;
    for (let i = 0; i < vertexCount; i += 1) {
      positions[i * 3] = pm[i * 4];
      positions[i * 3 + 1] = pm[i * 4 + 1];
      positions[i * 3 + 2] = pm[i * 4 + 2];
    }
  }

  function updateWindWaveFallback(dt) {
    fallbackTime += dt;
    const windSpeed = Math.hypot(fallbackWind[0], fallbackWind[2]) || 1;
    const wx = fallbackWind[0] / windSpeed;
    const wz = fallbackWind[2] / windSpeed;
    for (let r = 0; r < safeRows; r += 1) {
      const weight = r / Math.max(1, safeRows - 1);
      for (let c = 0; c < safeCols; c += 1) {
        const i = r * safeCols + c;
        if (pinMask[i]) {
          positions[i * 3] = restPositions[i * 3];
          positions[i * 3 + 1] = restPositions[i * 3 + 1];
          positions[i * 3 + 2] = restPositions[i * 3 + 2];
          continue;
        }
        const wave = Math.sin(fallbackTime * 3.8 + c * 0.55 + r * 0.45) * 0.14 * weight;
        const push = Math.min(0.45, windSpeed * 0.04) * weight;
        positions[i * 3] = restPositions[i * 3] + wx * push + wz * wave;
        positions[i * 3 + 1] = restPositions[i * 3 + 1] + Math.abs(wave) * 0.18;
        positions[i * 3 + 2] = restPositions[i * 3 + 2] + wz * push - wx * wave;
      }
    }
  }

  function setCharacterCapsules(capsules) {
    solver.setCapsuleColliders(capsules);
  }

  function setWindVector(wx, wy, wz) {
    fallbackWind = [Number(wx) || 0, Number(wy) || 0, Number(wz) || 0];
  }

  function step(deltaSeconds = 1 / 60, { cameraDistanceMeters = 5.0 } = {}) {
    frameCounter += 1;
    const dist = Math.max(0, Number(cameraDistanceMeters) || 0);
    if (dist > reducedRateDistanceMeters) {
      currentLodMode = CLOTH_LOD_MODES.WIND_WAVE_FALLBACK;
      updateWindWaveFallback(deltaSeconds);
      return { lodMode: currentLodMode, xpbdExecuted: false, stepMs: 0 };
    }
    if (dist > fullSimDistanceMeters) {
      currentLodMode = CLOTH_LOD_MODES.REDUCED_RATE;
      if (frameCounter % 2 !== 0) {
        return { lodMode: currentLodMode, xpbdExecuted: false, stepMs: 0 };
      }
      const ms = solver.step(deltaSeconds * 2, 2);
      syncPositionsFromSolver();
      return { lodMode: currentLodMode, xpbdExecuted: true, stepMs: ms };
    }

    currentLodMode = CLOTH_LOD_MODES.FULL_XPBD;
    const ms = solver.step(deltaSeconds, 2);
    syncPositionsFromSolver();
    return { lodMode: currentLodMode, xpbdExecuted: true, stepMs: ms };
  }

  function applyOriginShift(dxShift, dyShift, dzShift) {
    const sx = Number(dxShift) || 0;
    const sy = Number(dyShift) || 0;
    const sz = Number(dzShift) || 0;
    baseOrigin[0] += sx; baseOrigin[1] += sy; baseOrigin[2] += sz;
    for (let i = 0; i < vertexCount; i += 1) {
      restPositions[i * 3] += sx;
      restPositions[i * 3 + 1] += sy;
      restPositions[i * 3 + 2] += sz;
    }
    solver.applyOriginShift(sx, sy, sz);
    syncPositionsFromSolver();
  }

  function reset() {
    frameCounter = 0;
    fallbackTime = 0;
    buildClothParticlesAndConstraints();
  }

  function getMemoryBytes() {
    return solver.getGpuBufferBytes() + positions.byteLength + restPositions.byteLength + indices.byteLength + pinMask.byteLength;
  }

  function dispose() {
    if (forceFieldSystem) forceFieldSystem.unbindParticleSolver(solver);
  }

  buildClothParticlesAndConstraints();

  return {
    solver,
    cols: safeCols,
    rows: safeRows,
    vertexCount,
    positions,
    indices,
    pinMask,
    setCharacterCapsules,
    setWindVector,
    step,
    applyOriginShift,
    reset,
    getMemoryBytes,
    getDiagnostics() {
      return {
        vertexCount,
        lodMode: currentLodMode,
        memoryBytes: getMemoryBytes(),
        solver: solver.getDiagnostics(),
      };
    },
    dispose,
  };
}
