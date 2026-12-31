// ThreeCsmShadowMounter.js — 真实 Three.js 2~3 级 CSM 级联阴影挂载器（FTEngine v0.6.9.0 · <=320L）。
// 职责：
//   1. 零拷贝复用 EventDrivenCsmShadowSystem.js 的 Practical Split Scheme 与 Texel Snapping 世界纹素对齐数学；
//   2. 在真实 Three.js 场景中挂载 PC 3 级 / Mobile 2 级能量守恒 DirectionalLight 级联（总光强严格等于目标光强）；
//   3. 每帧零 GC 预分配工作区，自动按相机视锥与朝向吸附更新各级联阴影相机，彻底消除相机移动阴影边缘抖动；
//   4. 支持 setLightDirection / setIntensity / setEnabled(false 零投影开销) / applyOriginShift 与 4 轮 +0/+0 释放。

import {
  computePracticalCascadeSplits,
  computeSnappedCascadeLightMatrix,
  normalizeDir3,
} from './EventDrivenCsmShadowSystem.js';
import {
  installThreePowerShadowFilterPatch,
  restoreThreeShadowFilterPatch,
} from './ThreePowerShadowFilterPatch.js';
import {
  resolveRenderingBackend,
  makeBackendDirectionalLight,
  makeBackendGroup,
  makeBackendVec3,
} from '../../backend-adapter/index.js';

export { installThreePowerShadowFilterPatch, restoreThreeShadowFilterPatch };

export const CSM_DEFAULT_INTENSITY_WEIGHTS = Object.freeze({
  1: Object.freeze([1.0]),
  2: Object.freeze([0.65, 0.35]),
  3: Object.freeze([0.55, 0.30, 0.15]),
});

const sanitizeNum = (val, fallback) => { const n = Number(val); return Number.isFinite(n) ? n : fallback; };

function resolveCascadeWeights(count, customWeights) {
  if (Array.isArray(customWeights) && customWeights.length === count) {
    let sum = 0;
    for (let i = 0; i < count; i += 1) sum += Math.max(0, sanitizeNum(customWeights[i], 0));
    if (sum > 1e-6) return customWeights.map((w) => Math.max(0, sanitizeNum(w, 0)) / sum);
  }
  return [...(CSM_DEFAULT_INTENSITY_WEIGHTS[count] || CSM_DEFAULT_INTENSITY_WEIGHTS[3])];
}

/**
 * 挂载真实 Three.js 2~3 级 CSM 级联平行光阴影系统。
 * @param {object} options
 */
export function mountCsmShadowsToThree(options = {}) {
  const { THREE = null, backendAdapter = null, scene } = options;
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
  if (!backendCtx.hasBackend || !scene) {
    throw new Error('mountCsmShadowsToThree 需要提供有效的 { THREE|backendAdapter, scene }');
  }

  const isMobile = Boolean(options.isMobile);
  const requestedCascades = isMobile
    ? sanitizeNum(options.mobileCascadeCount, 2)
    : sanitizeNum(options.cascadeCount, 3);
  const cascadeCount = Math.max(2, Math.min(3, Math.floor(requestedCascades)));
  const nearMeters = Math.max(0.1, sanitizeNum(options.nearMeters, 0.5));
  const maxShadowDistance = Math.max(nearMeters + 10, sanitizeNum(options.maxShadowDistance, isMobile ? 75 : 120));
  const splitLambda = Math.max(0, Math.min(1, sanitizeNum(options.splitLambda, 0.65)));
  const shadowMapSize = Math.max(256, Math.floor(sanitizeNum(options.shadowMapSize, isMobile ? 512 : 1024)));
  const shadowBias = sanitizeNum(options.bias, -0.00045);
  const shadowNormalBias = sanitizeNum(options.normalBias, 0.028);
  const lightDistanceMultiplier = Math.max(1.2, sanitizeNum(options.lightDistanceMultiplier, 2.2));
  const shadowFilterMode = options.shadowFilterMode ?? 'power3';
  const shadowFilterPatch = shadowFilterMode !== 'none'
    ? installThreePowerShadowFilterPatch(backendCtx.driver || THREE, { mode: shadowFilterMode, softScale: options.shadowSoftScale ?? 1.0 })
    : { applied: false, mode: 'none' };

  let totalIntensity = Math.max(0, sanitizeNum(options.intensity, 2.6));
  let activeCascadeCount = cascadeCount;
  let lightDir = normalizeDir3(options.lightDirection || { x: 0.48, y: 0.80, z: 0.36 });
  let enabled = options.enabled !== false, disposed = false, updateCount = 0;
  let originShiftX = 0, originShiftY = 0, originShiftZ = 0;

  const cascadeSplits = computePracticalCascadeSplits(nearMeters, maxShadowDistance, cascadeCount, splitLambda);
  const weights = resolveCascadeWeights(cascadeCount, options.cascadeIntensityWeights);

  const rootGroup = makeBackendGroup(backendCtx, String(options.groupName || 'FT_CSM_ShadowRig'));
  rootGroup.userData.ftEngineRole = 'csm_shadow_rig';

  /** @type {Array<object>} */
  const cascades = [];

  for (let i = 0; i < cascadeCount; i += 1) {
    const splitNear = cascadeSplits[i];
    const splitFar = cascadeSplits[i + 1];
    // 级联覆盖半径以当前分段半宽 + 适度安全重叠，保证级联衔接处无漏影
    const radius = Math.max(4, (splitFar - splitNear) * 0.62 + splitNear * 0.14);
    const forwardOffset = (splitNear + splitFar) * 0.45;
    const perCascadeSize = Array.isArray(options.cascadeMapSizes) && options.cascadeMapSizes[i]
      ? Math.max(256, Math.floor(sanitizeNum(options.cascadeMapSizes[i], shadowMapSize)))
      : shadowMapSize;

    const light = makeBackendDirectionalLight(backendCtx, options.color ?? 0xfff6e8, totalIntensity * weights[i]);
    light.name = `FT_CSM_Cascade_${i}`;
    light.castShadow = enabled;
    light.shadow.mapSize.set(perCascadeSize, perCascadeSize);
    light.shadow.bias = shadowBias * (1 + i * 0.35);
    light.shadow.normalBias = shadowNormalBias * (1 + i * 0.45);

    const sc = light.shadow.camera;
    sc.left = -radius;
    sc.right = radius;
    sc.top = radius;
    sc.bottom = -radius;
    sc.near = 0.5;
    sc.far = radius * lightDistanceMultiplier * 2.4;
    sc.updateProjectionMatrix();

    light.target.name = `FT_CSM_Cascade_${i}_Target`;
    rootGroup.add(light);
    rootGroup.add(light.target);

    cascades.push({
      index: i,
      splitNear,
      splitFar,
      radius,
      forwardOffset,
      shadowResolution: perCascadeSize,
      weight: weights[i],
      light,
      lastSnappedCenter: { x: 0, y: 0, z: 0 },
      lastWorldUnitsPerTexel: (radius * 2) / perCascadeSize,
      lastPhaseRemainderX: 0,
      lastPhaseRemainderY: 0,
    });
  }

  rootGroup.visible = enabled;
  scene.add(rootGroup);

  // 零 GC 热路径复用缓冲
  const _camPos = { x: 0, y: 0, z: 0 };
  const _camForward = { x: 0, y: 0, z: -1 };
  const _focusWorld = { x: 0, y: 0, z: 0 };
  const _tmpForwardVec = makeBackendVec3(backendCtx, 0, 0, -1);

  function readCameraPose(camera) {
    if (!camera) return;
    if (camera.position) {
      _camPos.x = sanitizeNum(camera.position.x, 0);
      _camPos.y = sanitizeNum(camera.position.y, 0);
      _camPos.z = sanitizeNum(camera.position.z, 0);
    }
    if (typeof camera.getWorldDirection === 'function' && _tmpForwardVec) {
      camera.getWorldDirection(_tmpForwardVec);
      _camForward.x = sanitizeNum(_tmpForwardVec.x, 0);
      _camForward.y = sanitizeNum(_tmpForwardVec.y, 0);
      _camForward.z = sanitizeNum(_tmpForwardVec.z, -1);
    } else if (camera.forward) {
      _camForward.x = sanitizeNum(camera.forward.x, 0);
      _camForward.y = sanitizeNum(camera.forward.y, 0);
      _camForward.z = sanitizeNum(camera.forward.z, -1);
    }
  }

  function update(camera) {
    if (disposed || !enabled) return false;
    readCameraPose(camera);
    for (let i = 0; i < activeCascadeCount; i += 1) {
      const c = cascades[i];
      _focusWorld.x = _camPos.x + _camForward.x * c.forwardOffset;
      _focusWorld.y = _camPos.y + _camForward.y * c.forwardOffset * 0.25;
      _focusWorld.z = _camPos.z + _camForward.z * c.forwardOffset;
      const snapped = computeSnappedCascadeLightMatrix(_focusWorld, c.radius, lightDir, c.shadowResolution);
      const cx = snapped.snappedWorldCenter.x, cy = snapped.snappedWorldCenter.y, cz = snapped.snappedWorldCenter.z;
      const dist = c.radius * lightDistanceMultiplier;
      c.light.target.position.set(cx, cy, cz);
      c.light.position.set(cx + lightDir.x * dist, cy + lightDir.y * dist, cz + lightDir.z * dist);
      c.light.target.updateMatrixWorld(); c.light.updateMatrixWorld();
      c.lastSnappedCenter.x = cx; c.lastSnappedCenter.y = cy; c.lastSnappedCenter.z = cz;
      c.lastWorldUnitsPerTexel = snapped.worldUnitsPerTexel;
      c.lastPhaseRemainderX = snapped.texelPhaseRemainderX; c.lastPhaseRemainderY = snapped.texelPhaseRemainderY;
    }
    updateCount += 1;
    return true;
  }

  function applyActiveCascadeWeights() {
    const activeW = activeCascadeCount === cascadeCount ? weights : resolveCascadeWeights(activeCascadeCount);
    for (let i = 0; i < cascades.length; i += 1) {
      const active = i < activeCascadeCount;
      cascades[i].weight = active ? activeW[i] : 0;
      cascades[i].light.visible = enabled && active;
      cascades[i].light.castShadow = enabled && active;
      cascades[i].light.intensity = active ? totalIntensity * activeW[i] : 0;
    }
  }

  function setCsmCascadeCount(nextCount) {
    if (disposed) return activeCascadeCount;
    activeCascadeCount = Math.max(1, Math.min(cascadeCount, Math.floor(sanitizeNum(nextCount, cascadeCount))));
    applyActiveCascadeWeights();
    return activeCascadeCount;
  }

  function setLightDirection(nextDir) { if (disposed) return lightDir; lightDir = normalizeDir3(nextDir); return { ...lightDir }; }
  function setIntensity(nextIntensity) { if (disposed) return totalIntensity; totalIntensity = Math.max(0, sanitizeNum(nextIntensity, totalIntensity)); applyActiveCascadeWeights(); return totalIntensity; }
  function setColor(hexOrColor) { if (disposed) return; for (let i = 0; i < cascades.length; i += 1) cascades[i].light.color?.set?.(hexOrColor); }
  function setEnabled(flag) { if (disposed) return false; enabled = Boolean(flag); rootGroup.visible = enabled; applyActiveCascadeWeights(); return enabled; }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    if (disposed) return;
    const sx = sanitizeNum(dx, 0);
    const sy = sanitizeNum(dy, 0);
    const sz = sanitizeNum(dz, 0);
    originShiftX += sx;
    originShiftY += sy;
    originShiftZ += sz;
    for (let i = 0; i < cascades.length; i += 1) {
      const c = cascades[i];
      c.light.position.x += sx;
      c.light.position.y += sy;
      c.light.position.z += sz;
      c.light.target.position.x += sx;
      c.light.target.position.y += sy;
      c.light.target.position.z += sz;
      c.lastSnappedCenter.x += sx;
      c.lastSnappedCenter.y += sy;
      c.lastSnappedCenter.z += sz;
    }
  }

  function getCascadeInfo() {
    return cascades.map((c) => ({
      index: c.index,
      splitNear: c.splitNear,
      splitFar: c.splitFar,
      radius: c.radius,
      shadowResolution: c.shadowResolution,
      weight: c.weight,
      intensity: c.light.intensity,
      worldUnitsPerTexel: c.lastWorldUnitsPerTexel,
      texelPhaseRemainderX: c.lastPhaseRemainderX,
      texelPhaseRemainderY: c.lastPhaseRemainderY,
      snappedCenter: { ...c.lastSnappedCenter },
    }));
  }

  function getStats() {
    let activeIntensitySum = 0, totalShadowTexels = 0;
    for (let i = 0; i < activeCascadeCount; i += 1) {
      activeIntensitySum += cascades[i].light.intensity;
      totalShadowTexels += cascades[i].shadowResolution * cascades[i].shadowResolution;
    }
    return {
      cascadeCount, activeCascadeCount, isDegradedToSingleCascade: activeCascadeCount === 1,
      isMobile, enabled, shadowFilterMode: shadowFilterPatch.mode, shadowFilterPatchApplied: shadowFilterPatch.applied,
      maxShadowDistance, cascadeSplits: [...cascadeSplits], totalIntensity,
      activeIntensitySum: Number(activeIntensitySum.toFixed(6)), estimatedShadowVramBytes: totalShadowTexels * 4,
      updateCount, originShift: [originShiftX, originShiftY, originShiftZ], disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    enabled = false;
    for (let i = 0; i < cascades.length; i += 1) {
      const { light } = cascades[i];
      if (light.shadow?.map && typeof light.shadow.map.dispose === 'function') {
        light.shadow.map.dispose();
        light.shadow.map = null;
      }
      if (typeof light.dispose === 'function') {
        light.dispose();
      }
      rootGroup.remove(light.target);
      rootGroup.remove(light);
    }
    cascades.length = 0;
    scene.remove(rootGroup);
  }

  return {
    rootGroup,
    cascadeCount,
    cascadeSplits,
    lights: cascades.map((c) => c.light),
    update,
    setLightDirection, setIntensity, setColor, setEnabled, setCsmCascadeCount,
    applyOriginShift, getCascadeInfo, getStats, getCsmStats: getStats, dispose,
  };
}
