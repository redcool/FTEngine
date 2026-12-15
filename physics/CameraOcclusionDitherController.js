// CameraOcclusionDitherController.js — 相机近距主角与小遮挡物屏门 Dither 透明控制器（Phase H1 · v0.0.1.29）。
// 核心职责：
//   1. 严格仅扫描 COLLISION_LAYERS.CAMERA_DITHER 层（细柱、家具、植被、队友）——绝不触发弹簧臂拉近；
//   2. 统一管理两类 Dither 淡出：
//      - 极近距主角/机甲淡出（距离 < 1.1m → 0.35m 平滑降至 minOpacity=0.12）；
//      - 相机↔角色焦点连线间的小障碍物淡出（降至 occluderMinOpacity=0.22）；
//   3. 每实体独立 0.15s 平滑淡入/淡出，>=0.999 严格归 1.0 保护 GPU Early-Z；
//   4. 写入材质 uDitherOpacity 时严格保持 Opaque/AlphaTest 队列与 depthWrite=true，杜绝透明排序鬼影。

import { COLLISION_LAYERS } from '@ft/common/physics-core/PhysicsCoreContracts.js';
import { length3, scale3, sub3 } from '@ft/common/physics-core/CollisionShapes.js';

function sanitizeFinite(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function toVec3(v) {
  if (Array.isArray(v)) {
    return { x: sanitizeFinite(v[0], 0), y: sanitizeFinite(v[1], 0), z: sanitizeFinite(v[2], 0) };
  }
  return { x: sanitizeFinite(v?.x, 0), y: sanitizeFinite(v?.y, 0), z: sanitizeFinite(v?.z, 0) };
}

/**
 * 创建相机遮挡与极近距主角屏门 Dither 控制器（纯数学无 DOM 依赖）。
 */
export function createCameraOcclusionDitherController(options = {}) {
  const physicsWorld = options.physicsWorld || null;
  const ditherLayerMask = (options.ditherLayerMask ?? COLLISION_LAYERS.CAMERA_DITHER) >>> 0;
  const sweepRadiusMeters = Math.max(0.05, sanitizeFinite(options.sweepRadiusMeters, 0.22));
  const fadeDurationSeconds = Math.max(0.02, sanitizeFinite(options.fadeDurationSeconds, 0.15));
  const occluderTargetOpacity = clamp(sanitizeFinite(options.occluderTargetOpacity, 0.22), 0.05, 0.9);
  const playerFadeStartDistanceMeters = Math.max(0.4, sanitizeFinite(options.playerFadeStartDistanceMeters, 1.1));
  const playerFadeMinDistanceMeters = Math.max(0.15, sanitizeFinite(options.playerFadeMinDistanceMeters, 0.35));
  const playerMinOpacity = clamp(sanitizeFinite(options.playerMinOpacity, 0.12), 0.05, 0.9);

  // entityId -> { currentOpacity, targetOpacity, occluded }
  const entityStates = new Map();
  let playerCurrentOpacity = 1.0;
  let playerTargetOpacity = 1.0;

  function stepOpacity(current, target, dt) {
    if (dt <= 0) return target;
    const maxStep = dt / fadeDurationSeconds;
    const diff = target - current;
    let next = Math.abs(diff) <= maxStep ? target : current + Math.sign(diff) * maxStep;
    next = clamp(next, 0, 1);
    return next >= 0.999 ? 1.0 : next;
  }

  function update({
    cameraPosition,
    pivotPosition,
    deltaSeconds = 1 / 60,
    excludeIds = null,
  }) {
    const cam = toVec3(cameraPosition);
    const piv = toVec3(pivotPosition);
    const dt = Math.max(0, Math.min(0.1, sanitizeFinite(deltaSeconds, 1 / 60)));
    const delta = sub3(piv, cam);
    const dist = length3(delta);

    // 1. 极近距主角淡出计算（[playerFadeStartDistanceMeters → playerFadeMinDistanceMeters]）
    if (dist < playerFadeStartDistanceMeters) {
      const span = Math.max(0.05, playerFadeStartDistanceMeters - playerFadeMinDistanceMeters);
      const t = clamp((dist - playerFadeMinDistanceMeters) / span, 0, 1);
      playerTargetOpacity = playerMinOpacity + (1.0 - playerMinOpacity) * t;
    } else {
      playerTargetOpacity = 1.0;
    }
    playerCurrentOpacity = stepOpacity(playerCurrentOpacity, playerTargetOpacity, dt);

    // 2. 相机→主角焦点连线扫描 CAMERA_DITHER 层小障碍物
    const occludedIds = new Set();
    if (physicsWorld && dist > 0.15) {
      const dir = scale3(delta, 1 / dist);
      // 提前 0.15m 截止，避免误扫主角自身背后的碰撞体
      const hits = physicsWorld.sphereCastAll(cam, dir, sweepRadiusMeters, Math.max(0.05, dist - 0.15), {
        layerMask: ditherLayerMask,
        includeDynamic: true,
      });
      for (let i = 0; i < hits.length; i += 1) {
        const id = hits[i].colliderId;
        if (excludeIds && excludeIds.has(id)) continue;
        occludedIds.add(id);
      }
    }

    // 3. 平滑更新每个追踪实体的 Dither 不透明度，并在完全恢复 1.0 后自动回收条目（零内存增长）
    for (const id of occludedIds) {
      let st = entityStates.get(id);
      if (!st) {
        st = { currentOpacity: 1.0, targetOpacity: occluderTargetOpacity, occluded: true };
        entityStates.set(id, st);
      }
      st.targetOpacity = occluderTargetOpacity;
      st.occluded = true;
    }

    const activeDitherEntities = [];
    for (const [id, st] of entityStates.entries()) {
      if (!occludedIds.has(id)) {
        st.targetOpacity = 1.0;
        st.occluded = false;
      }
      st.currentOpacity = stepOpacity(st.currentOpacity, st.targetOpacity, dt);
      if (!st.occluded && st.currentOpacity >= 0.999) {
        entityStates.delete(id);
      } else {
        activeDitherEntities.push({
          id,
          opacity: st.currentOpacity,
          occluded: st.occluded,
          earlyZSafe: st.currentOpacity >= 0.999,
        });
      }
    }

    return {
      cameraToPivotDistance: dist,
      playerOpacity: playerCurrentOpacity,
      playerEarlyZSafe: playerCurrentOpacity >= 0.999,
      activeDitherEntities,
      occludedCount: occludedIds.size,
    };
  }

  /**
   * 安全写入材质 uDitherOpacity（严格保持 transparent=false / depthWrite=true，零鬼影、零材质重编译）。
   */
  function applyDitherOpacityToMaterial(material, opacity) {
    if (!material || typeof material !== 'object') return false;
    const clamped = opacity >= 0.999 ? 1.0 : clamp(sanitizeFinite(opacity, 1.0), 0, 1);
    if (!material.userData || typeof material.userData !== 'object') {
      material.userData = {};
    }
    material.userData.ditherOpacity = clamped;
    if (material.uniforms && material.uniforms.uDitherOpacity) {
      material.uniforms.uDitherOpacity.value = clamped;
    }
    // 铁律：屏门 AlphaTest 永不强制改为 transparent=true 或关闭 depthWrite
    if ('depthWrite' in material) {
      material.depthWrite = true;
    }
    return true;
  }

  function reset() {
    entityStates.clear();
    playerCurrentOpacity = 1.0;
    playerTargetOpacity = 1.0;
  }

  function getEntityOpacity(entityId) {
    const st = entityStates.get(entityId);
    return st ? st.currentOpacity : 1.0;
  }

  function getDiagnostics() {
    return {
      ditherLayerMask,
      fadeDurationSeconds,
      playerOpacity: playerCurrentOpacity,
      trackedOccluderCount: entityStates.size,
      depthWritePreserved: true,
    };
  }

  return {
    update,
    applyDitherOpacityToMaterial,
    getEntityOpacity,
    reset,
    getDiagnostics,
  };
}
