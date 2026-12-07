// OpticsSpotterRig.js — 哨塔望远镜/光学瞄具多档变焦与标准化测距标定构件（原生支持 MIL-05 超视距巨炮与整格原点漂移）。
// 职责：
//   1. 提供 1× / 2.5× / 5× 三档光学变焦阻尼 FOV、灵敏度自动衰减与分屏视口裁剪边界（viewportBounds）。
//   2. 输出标准化测距标定数据 { targetId, azimuthDeg, distanceMeters, elevationMeters, threatTag, worldChunk, localPos, estimatedBallisticFlightSeconds }，
//      序章用于 B05 哨塔标定村东陷阱区/远方烟柱/张远一行，中后期零修改直供 MIL-05 超视距巨炮落弹估算与反炮兵协同。
//   3. 强制支持 applyOriginShift 整格原点漂移，确保跨 100m 区块后全部标定目标与活跃标定框零偏移。

export const DEFAULT_ZOOM_LEVELS = Object.freeze([1, 2.5, 5]);

export const SPOT_THREAT_TAGS = Object.freeze({
  LANDMARK: 'landmark',
  HOSTILE: 'hostile',
  TRAVELER: 'traveler',
  ARTILLERY_BATTERY: 'artillery_battery',
  AERIAL_RECON: 'aerial_recon',
  FOCUS_MARK: 'focus_mark',
});

const GRAVITY_METERS_PER_SEC_SQ = 9.81;
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

function sanitizeFinite(value, fallback) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function clampScalar(value, minValue, maxValue) {
  if (value < minValue) return minValue;
  if (value > maxValue) return maxValue;
  return value;
}

function cloneVec3(vec, fallback = { x: 0, y: 0, z: 0 }) {
  return {
    x: sanitizeFinite(vec?.x, fallback.x),
    y: sanitizeFinite(vec?.y, fallback.y),
    z: sanitizeFinite(vec?.z, fallback.z),
  };
}

function normalizeVec3(vec, fallback = { x: 0, y: 0, z: 1 }) {
  const x = sanitizeFinite(vec?.x, fallback.x);
  const y = sanitizeFinite(vec?.y, fallback.y);
  const z = sanitizeFinite(vec?.z, fallback.z);
  const len = Math.hypot(x, y, z);
  if (len < 1e-6) return { ...fallback };
  return { x: x / len, y: y / len, z: z / len };
}

/**
 * 根据世界 XZ 差值计算罗盘方位角（0° = 北 -Z，90° = 东 +X，180° = 南 +Z，270° = 西 -X）。
 * @param {number} dx - 目标相对观测者的 X 差值。
 * @param {number} dz - 目标相对观测者的 Z 差值。
 * @returns {number} 归一化到 [0, 360) 度的方位角。
 */
export function computeAzimuthDegrees(dx, dz) {
  const degrees = Math.atan2(sanitizeFinite(dx, 0), -sanitizeFinite(dz, 0)) * RAD_TO_DEG;
  return ((degrees % 360) + 360) % 360;
}

/**
 * 按光学倍镜物理关系计算目标垂直视场角：2 * atan(tan(baseFov / 2) / zoomFactor)。
 */
export function computeZoomedFovDegrees(baseFovDegrees, zoomFactor) {
  const baseFov = clampScalar(sanitizeFinite(baseFovDegrees, 58), 10, 110);
  const zoom = Math.max(1, sanitizeFinite(zoomFactor, 1));
  const halfTan = Math.tan((baseFov * 0.5) * DEG_TO_RAD) / zoom;
  return 2 * Math.atan(halfTan) * RAD_TO_DEG;
}

/**
 * MIL-05 超视距火炮/迫击炮落弹飞行时间估算器（高抛弹道近似，用于落弹预警红圈倒计时）。
 * @param {number} horizontalDistanceMeters - 水平距离（米）。
 * @param {number} elevationMeters - 目标相对观测点高度差（米）。
 * @param {{ muzzleVelocityMetersPerSec?: number, launchElevationDeg?: number }} [options] - 弹道参数。
 * @returns {{ flightSeconds: number, impactWarningSeconds: number, inBallisticEnvelope: boolean }} 估算结果。
 */
export function estimateBallisticFlightSeconds(
  horizontalDistanceMeters,
  elevationMeters = 0,
  options = {}
) {
  const dist = Math.max(0, sanitizeFinite(horizontalDistanceMeters, 0));
  const deltaY = sanitizeFinite(elevationMeters, 0);
  const muzzleVelocity = Math.max(30, sanitizeFinite(options.muzzleVelocityMetersPerSec, 185));
  const launchAngleRad = clampScalar(sanitizeFinite(options.launchElevationDeg, 52), 20, 78) * DEG_TO_RAD;

  const horizontalSpeed = Math.max(10, muzzleVelocity * Math.cos(launchAngleRad));
  const maxNominalRange = (muzzleVelocity * muzzleVelocity) / GRAVITY_METERS_PER_SEC_SQ;
  const inBallisticEnvelope = dist <= maxNominalRange * 1.15;

  // 若距离处于当前炮口初速包线内，采用高抛弹道飞行时间；超远目标按有效水平均速外推避免 NaN
  const baseFlight = dist / horizontalSpeed;
  const heightAdjustment = clampScalar(-deltaY / (muzzleVelocity * 1.4), -0.4, 0.8);
  const flightSeconds = Math.max(0.6, Number((baseFlight + Math.max(0, heightAdjustment)).toFixed(2)));
  // 留给玩家的典型反炮兵/掩体跃进预警窗口（落弹前最后 3.5s 强预警，短程则按 65% 飞行时间）
  const impactWarningSeconds = Number(Math.min(3.5, Math.max(0.5, flightSeconds * 0.65)).toFixed(2));

  return {
    flightSeconds,
    impactWarningSeconds,
    inBallisticEnvelope,
  };
}

/**
 * 将本地渲染坐标与当前 worldOriginChunk 换算为抗 100m 整格原点漂移的全局区块+块内坐标。
 */
export function computeWorldChunkCoordinates(
  renderPos,
  worldOriginChunk = { x: 0, z: 0 },
  chunkSizeMeters = 100
) {
  const chunkSize = Math.max(10, sanitizeFinite(chunkSizeMeters, 100));
  const originX = Math.trunc(sanitizeFinite(worldOriginChunk?.x, 0));
  const originZ = Math.trunc(sanitizeFinite(worldOriginChunk?.z, 0));
  const pos = cloneVec3(renderPos);

  const globalX = originX * chunkSize + pos.x;
  const globalZ = originZ * chunkSize + pos.z;
  const chunkX = Math.floor(globalX / chunkSize);
  const chunkZ = Math.floor(globalZ / chunkSize);

  return {
    worldChunk: { x: chunkX, z: chunkZ },
    localPos: {
      x: Number((globalX - chunkX * chunkSize).toFixed(3)),
      y: Number(pos.y.toFixed(3)),
      z: Number((globalZ - chunkZ * chunkSize).toFixed(3)),
    },
    globalPos: {
      x: Number(globalX.toFixed(3)),
      y: Number(pos.y.toFixed(3)),
      z: Number(globalZ.toFixed(3)),
    },
  };
}

function normalizeViewportBounds(bounds) {
  const x = clampScalar(sanitizeFinite(bounds?.x, 0), 0, 1);
  const y = clampScalar(sanitizeFinite(bounds?.y, 0), 0, 1);
  const width = clampScalar(sanitizeFinite(bounds?.width, 1), 0.1, 1 - x);
  const height = clampScalar(sanitizeFinite(bounds?.height, 1), 0.1, 1 - y);
  return { x, y, width, height };
}

/**
 * 创建哨塔望远镜 / 单兵光学标定构件。
 * @param {object} [options] - 配置参数。
 * @returns {object} OpticsSpotterRig 实例。
 */
export function createOpticsSpotterRig(options = {}) {
  const zoomLevels =
    Array.isArray(options.zoomLevels) && options.zoomLevels.length > 0
      ? Object.freeze(
          options.zoomLevels
            .map((z) => Math.max(1, sanitizeFinite(z, 1)))
            .sort((a, b) => a - b)
        )
      : DEFAULT_ZOOM_LEVELS;

  const baseFovDegrees = clampScalar(sanitizeFinite(options.baseFovDegrees, 58), 20, 100);
  const fovDampingLambda = Math.max(1, sanitizeFinite(options.fovDampingLambda, 14));
  const baseLockConeDegrees = clampScalar(sanitizeFinite(options.baseLockConeDegrees, 7.5), 1, 25);
  const defaultSpotDurationSeconds = Math.max(
    1,
    sanitizeFinite(options.defaultSpotDurationSeconds, 15)
  );
  const chunkSizeMeters = Math.max(10, sanitizeFinite(options.chunkSizeMeters, 100));
  const onTargetSpotted =
    typeof options.onTargetSpotted === 'function' ? options.onTargetSpotted : null;

  let isActive = false;
  let zoomIndex = 0;
  let currentFovDegrees = baseFovDegrees;
  let elapsedSeconds = 0;
  let viewportBounds = normalizeViewportBounds(options.viewportBounds);
  const worldOriginChunk = {
    x: Math.trunc(sanitizeFinite(options.initialWorldOriginChunk?.x, 0)),
    z: Math.trunc(sanitizeFinite(options.initialWorldOriginChunk?.z, 0)),
  };

  const spottableTargets = new Map();
  const activeSpotsByTargetId = new Map();
  let lastReticleCandidate = null;

  function getActiveZoomFactor() {
    return isActive ? zoomLevels[zoomIndex] : 1;
  }

  function setActive(active) {
    isActive = Boolean(active);
    if (!isActive) {
      lastReticleCandidate = null;
    }
    return isActive;
  }

  function toggleActive() {
    return setActive(!isActive);
  }

  function setZoomIndex(index) {
    const safeIdx = clampScalar(Math.trunc(sanitizeFinite(index, 0)), 0, zoomLevels.length - 1);
    zoomIndex = safeIdx;
    return zoomLevels[zoomIndex];
  }

  function cycleZoom() {
    zoomIndex = (zoomIndex + 1) % zoomLevels.length;
    return zoomLevels[zoomIndex];
  }

  function setViewportBounds(bounds) {
    viewportBounds = normalizeViewportBounds(bounds);
    return { ...viewportBounds };
  }

  function setWorldOriginChunk(chunkX, chunkZ) {
    worldOriginChunk.x = Math.trunc(sanitizeFinite(chunkX, worldOriginChunk.x));
    worldOriginChunk.z = Math.trunc(sanitizeFinite(chunkZ, worldOriginChunk.z));
  }

  function registerSpottableTarget(targetSpec) {
    if (!targetSpec || typeof targetSpec.targetId !== 'string' || !targetSpec.targetId.trim()) {
      throw new Error('registerSpottableTarget 需要非空字符串 targetId');
    }
    const target = {
      targetId: targetSpec.targetId.trim(),
      label: String(targetSpec.label || targetSpec.targetId).trim(),
      position: cloneVec3(targetSpec.position),
      threatTag: String(targetSpec.threatTag || SPOT_THREAT_TAGS.LANDMARK),
      radiusMeters: Math.max(0.4, sanitizeFinite(targetSpec.radiusMeters, 1.5)),
      muzzleVelocityMetersPerSec: sanitizeFinite(targetSpec.muzzleVelocityMetersPerSec, 185),
    };
    spottableTargets.set(target.targetId, target);
    return { ...target, position: { ...target.position } };
  }

  function unregisterSpottableTarget(targetId) {
    activeSpotsByTargetId.delete(targetId);
    return spottableTargets.delete(targetId);
  }

  function updateTargetPosition(targetId, position) {
    const target = spottableTargets.get(targetId);
    if (!target) return false;
    target.position = cloneVec3(position, target.position);
    return true;
  }

  /**
   * 构建标准化的目标标定数据包（兼容 B05 哨塔标定张远、MIL-05 超视距巨炮与 net-sync 广播）。
   */
  function buildSpotRecord(target, observerPos) {
    const obs = cloneVec3(observerPos);
    const dx = target.position.x - obs.x;
    const dy = target.position.y - obs.y;
    const dz = target.position.z - obs.z;
    const horizontalDistance = Math.hypot(dx, dz);
    const distanceMeters = Number(Math.hypot(dx, dy, dz).toFixed(2));
    const azimuthDeg = Number(computeAzimuthDegrees(dx, dz).toFixed(1));
    const elevationMeters = Number(dy.toFixed(2));
    const coords = computeWorldChunkCoordinates(
      target.position,
      worldOriginChunk,
      chunkSizeMeters
    );
    const ballistic = estimateBallisticFlightSeconds(horizontalDistance, dy, {
      muzzleVelocityMetersPerSec: target.muzzleVelocityMetersPerSec,
    });

    return {
      targetId: target.targetId,
      label: target.label,
      azimuthDeg,
      distanceMeters,
      elevationMeters,
      threatTag: target.threatTag,
      worldChunk: coords.worldChunk,
      localPos: coords.localPos,
      globalPos: coords.globalPos,
      renderPos: { ...target.position },
      estimatedBallisticFlightSeconds: ballistic.flightSeconds,
      impactWarningSeconds: ballistic.impactWarningSeconds,
      spottedAtSeconds: Number(elapsedSeconds.toFixed(3)),
      expiresAtSeconds: Number((elapsedSeconds + defaultSpotDurationSeconds).toFixed(3)),
    };
  }

  /**
   * 评估准星视野锥内最匹配的可标定目标（高倍率下锁角自动收窄以提高远距标定精度）。
   */
  function evaluateReticle({ observerPos, observerForwardDir }) {
    const obs = cloneVec3(observerPos);
    const forward = normalizeVec3(observerForwardDir, { x: 0, y: 0, z: -1 });
    const zoom = getActiveZoomFactor();
    const effectiveConeRad = (baseLockConeDegrees / Math.sqrt(zoom)) * DEG_TO_RAD;

    let bestCandidate = null;
    for (const target of spottableTargets.values()) {
      const dx = target.position.x - obs.x;
      const dy = target.position.y - obs.y;
      const dz = target.position.z - obs.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 0.5) continue;

      const dot = clampScalar((dx * forward.x + dy * forward.y + dz * forward.z) / dist, -1, 1);
      const angleRad = Math.acos(dot);
      // 目标体积带来额外角半径补偿，避免近距大目标难锁定
      const angularRadiusAllowance = Math.atan2(target.radiusMeters, dist);
      if (angleRad <= effectiveConeRad + angularRadiusAllowance) {
        if (!bestCandidate || angleRad < bestCandidate.angularErrorRadians) {
          bestCandidate = {
            target,
            angularErrorRadians: angleRad,
            angularErrorDegrees: Number((angleRad * RAD_TO_DEG).toFixed(2)),
            previewRecord: buildSpotRecord(target, obs),
          };
        }
      }
    }

    lastReticleCandidate = bestCandidate
      ? {
          targetId: bestCandidate.target.targetId,
          label: bestCandidate.target.label,
          angularErrorDegrees: bestCandidate.angularErrorDegrees,
          preview: bestCandidate.previewRecord,
        }
      : null;

    return lastReticleCandidate;
  }

  function spotTargetById(targetId, observerPos) {
    const target = spottableTargets.get(targetId);
    if (!target) return null;
    const record = buildSpotRecord(target, observerPos);
    activeSpotsByTargetId.set(target.targetId, record);
    if (onTargetSpotted) {
      onTargetSpotted(record);
    }
    return record;
  }

  /**
   * 同步 world-streaming 100m 整格原点漂移：平移全部目标与活跃标定渲染坐标，并同步更新 worldOriginChunk，
   * 保证 (worldChunk, localPos) 全局真源坐标 100% 不变。
   */
  function applyOriginShift(deltaX, deltaZ, shiftOptions = {}) {
    const dx = sanitizeFinite(deltaX, 0);
    const dz = sanitizeFinite(deltaZ, 0);
    if (dx === 0 && dz === 0) return;

    for (const target of spottableTargets.values()) {
      target.position.x += dx;
      target.position.z += dz;
    }
    for (const spot of activeSpotsByTargetId.values()) {
      spot.renderPos.x += dx;
      spot.renderPos.z += dz;
    }
    if (lastReticleCandidate?.preview?.renderPos) {
      lastReticleCandidate.preview.renderPos.x += dx;
      lastReticleCandidate.preview.renderPos.z += dz;
    }

    if (shiftOptions.updateOriginChunk !== false) {
      // 渲染坐标平移 +deltaX 等价于原点区块沿相反方向移动 -deltaX / chunkSize
      worldOriginChunk.x -= Math.round(dx / chunkSizeMeters);
      worldOriginChunk.z -= Math.round(dz / chunkSizeMeters);
    }
  }

  /**
   * 每帧推进光学变焦阻尼、过期标定清理与准星测距评估。
   */
  function update(deltaSeconds, context = {}) {
    const dt = clampScalar(sanitizeFinite(deltaSeconds, 0), 0, 0.05);
    elapsedSeconds += dt;

    const targetFov = computeZoomedFovDegrees(baseFovDegrees, getActiveZoomFactor());
    if (dt > 0) {
      const factor = 1 - Math.exp(-fovDampingLambda * dt);
      currentFovDegrees += (targetFov - currentFovDegrees) * factor;
    }

    // 清理过期标定
    for (const [targetId, spot] of activeSpotsByTargetId.entries()) {
      if (elapsedSeconds > spot.expiresAtSeconds) {
        activeSpotsByTargetId.delete(targetId);
      }
    }

    let candidate = null;
    let newlySpotted = null;
    if (isActive && context.observerPos && context.observerForwardDir) {
      candidate = evaluateReticle({
        observerPos: context.observerPos,
        observerForwardDir: context.observerForwardDir,
      });
      if (context.spotTriggered && candidate) {
        newlySpotted = spotTargetById(candidate.targetId, context.observerPos);
      }
    } else if (!isActive) {
      lastReticleCandidate = null;
    }

    return getSnapshot({
      observerForwardDir: context.observerForwardDir,
      newlySpotted,
    });
  }

  function getActiveSpots() {
    return Array.from(activeSpotsByTargetId.values()).map((spot) => ({
      ...spot,
      worldChunk: { ...spot.worldChunk },
      localPos: { ...spot.localPos },
      globalPos: { ...spot.globalPos },
      renderPos: { ...spot.renderPos },
    }));
  }

  function getMilDotReticleMetrics(observerForwardDir = { x: 0, y: 0, z: -1 }) {
    const zoom = getActiveZoomFactor();
    const headingDeg = Number(
      computeAzimuthDegrees(observerForwardDir.x, observerForwardDir.z).toFixed(1)
    );
    return {
      active: isActive,
      zoomFactor: zoom,
      zoomLabel: `${zoom.toFixed(1)}x`,
      headingDeg,
      milSpacingDegrees: Number((1.0 / zoom).toFixed(3)),
      viewportBounds: { ...viewportBounds },
    };
  }

  function getSnapshot(extras = {}) {
    const zoom = getActiveZoomFactor();
    return {
      isActive,
      zoomIndex,
      zoomFactor: zoom,
      zoomLevels,
      currentFovDegrees: Number(currentFovDegrees.toFixed(3)),
      targetFovDegrees: Number(computeZoomedFovDegrees(baseFovDegrees, zoom).toFixed(3)),
      lookSensitivityScale: Number((1 / zoom).toFixed(4)),
      viewportBounds: { ...viewportBounds },
      worldOriginChunk: { ...worldOriginChunk },
      reticleCandidate: lastReticleCandidate,
      newlySpotted: extras.newlySpotted || null,
      activeSpotCount: activeSpotsByTargetId.size,
      activeSpots: getActiveSpots(),
      reticleMetrics: getMilDotReticleMetrics(extras.observerForwardDir),
    };
  }

  return {
    zoomLevels,
    baseFovDegrees,
    setActive,
    toggleActive,
    setZoomIndex,
    cycleZoom,
    setViewportBounds,
    setWorldOriginChunk,
    registerSpottableTarget,
    unregisterSpottableTarget,
    updateTargetPosition,
    evaluateReticle,
    spotTargetById,
    applyOriginShift,
    update,
    getActiveSpots,
    getMilDotReticleMetrics,
    getSnapshot,
  };
}
