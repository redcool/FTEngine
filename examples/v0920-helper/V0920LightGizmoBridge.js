// V0920LightGizmoBridge.js — v0920 统一平等光源（directional / point / spot）视口 Gizmo 列表构造与点击路由桥（<=130L · 决策 #163/#164）。
// 所有光源平等注入 WebGpuGizmo2dOverlay，点击任意平行光/点光/聚光 Gizmo 均直达右侧 Inspector。

export function getSceneDefaultSunGizmoPosition(sceneKey = 'ue5_canyon_original') {
  if (sceneKey === 'lucy_forest') return [12, 15.5, -28];
  if (sceneKey === 'dragon_gallery') return [8, 9.5, -18];
  if (sceneKey === 'jackie_showcase') return [2.6, 3.2, -6.0];
  if (sceneKey === 'ue5_valley') return [12, 15.5, -32];
  return [9.5, 16.5, -78];
}

function buildDirectionalGizmoEntry(L, dirOrdinal, sceneKey, primarySunId = null) {
  const pos = Array.isArray(L.position) && L.position.length >= 3
    ? L.position
    : [Number(L.x ?? getSceneDefaultSunGizmoPosition(sceneKey)[0]), Number(L.y ?? getSceneDefaultSunGizmoPosition(sceneKey)[1]), Number(L.z ?? getSceneDefaultSunGizmoPosition(sceneKey)[2])];
  const sunToSky = Array.isArray(L.direction) && L.direction.length >= 3 ? L.direction : [0.76, 0.36, 0.54];
  const len = Math.hypot(sunToSky[0], sunToSky[1], sunToSky[2]) || 1;
  const isSun = primarySunId ? String(L.id) === String(primarySunId) : dirOrdinal === 0;
  return {
    type: 'directional', isMainSun: isSun, lightId: L.id || `directional_light_${dirOrdinal + 1}`, localLightIndex: -1,
    id: L.id || `directional_light_${dirOrdinal + 1}`,
    name: L.name || L.label || (isSun ? 'Directional Light' : `Directional Light (${dirOrdinal + 1})`),
    shortLabel: isSun ? 'Sun' : `D${dirOrdinal + 1}`, label: L.label || L.name || 'Directional Light',
    x: Number(pos[0]) || 0, y: Number(pos[1]) || 16, z: Number(pos[2]) || -70,
    direction: [-sunToSky[0] / len, -sunToSky[1] / len, -sunToSky[2] / len],
    color: Array.isArray(L.color) ? L.color.slice(0, 3) : [1.0, 0.88, 0.70],
    intensity: Number(L.intensity ?? 3.5), elevationDeg: Number(L.elevationDeg ?? 21.1), azimuthDeg: Number(L.azimuthDeg ?? 35.4), radius: 14,
  };
}

function buildLocalGizmoEntry(L, localIdx) {
  const isSpot = L.type === 'spot';
  const outerRad = Number.isFinite(Number(L.outerAngleDeg)) ? (Number(L.outerAngleDeg) * Math.PI) / 360 : (Number(L.coneAngle) || 0.55);
  const innerRad = Number.isFinite(Number(L.innerAngleDeg)) ? (Number(L.innerAngleDeg) * Math.PI) / 360 : (Number(L.innerConeAngle) || outerRad * 0.62);
  const pos = (Number.isFinite(Number(L.x)) && Number.isFinite(Number(L.y)) && Number.isFinite(Number(L.z)))
    ? [Number(L.x), Number(L.y), Number(L.z)]
    : (Array.isArray(L.position) && L.position.length >= 3 ? [Number(L.position[0]) || 0, Number(L.position[1]) || 0, Number(L.position[2]) || 0] : [0, 0, 0]);
  return {
    ...L,
    type: isSpot ? 'spot' : 'point',
    lightId: L.id || `local_${localIdx}`,
    x: Number(pos[0]) || 0,
    y: Number(pos[1]) || 0,
    z: Number(pos[2]) || 0,
    coneAngle: isSpot ? outerRad : undefined,
    innerConeAngle: isSpot ? innerRad : undefined,
    isMainSun: false,
    localLightIndex: localIdx,
    name: L.name || L.label || `${isSpot ? 'SpotLight' : 'PointLight'}_${String(localIdx + 1).padStart(2, '0')}`,
  };
}

/** 构造传入 WebGpuGizmo2dOverlay.getLights() 的平等光源 Gizmo 列表（支持统一 sceneLights 数组，兼容旧参数）。 */
export function buildV0920GizmoLightList({
  sceneLights = null,
  mainLightState = null,
  activeLights = [],
  lightsOn = true,
  showLightGizmos = true,
  sceneKey = 'ue5_canyon_original',
  primarySunId = null,
} = {}) {
  if (!showLightGizmos) return [];
  const out = [];

  if (Array.isArray(sceneLights)) {
    let dirOrd = 0;
    let localIdx = 0;
    for (let i = 0; i < sceneLights.length; i += 1) {
      const L = sceneLights[i];
      if (!L || L.enabled === false) continue;
      if (L.type === 'directional') {
        out.push(buildDirectionalGizmoEntry(L, dirOrd, sceneKey, primarySunId));
        dirOrd += 1;
      } else {
        if (lightsOn) out.push(buildLocalGizmoEntry(L, localIdx));
        localIdx += 1;
      }
    }
    return out;
  }

  if (mainLightState && mainLightState.exists !== false && mainLightState.enabled !== false) {
    out.push(buildDirectionalGizmoEntry({ ...mainLightState, name: mainLightState.name || 'MainSun' }, 0, sceneKey));
  }
  if (lightsOn && Array.isArray(activeLights)) {
    for (let i = 0; i < activeLights.length; i += 1) {
      const L = activeLights[i];
      if (!L || L.enabled === false) continue;
      out.push(buildLocalGizmoEntry(L, i));
    }
  }
  return out;
}

/** 将 WebGpuGizmo2dOverlay 光源点击平等路由至对应光源（支持统一 onSelectSceneLight 与旧双回调）。 */
export function dispatchV0920GizmoLightPick(gizmoLights, clickedIdx, {
  onSelectSceneLight = null,
  onSelectDirectionalLight = null,
  onSelectLocalLight = null,
  onOpenInspector = null,
} = {}) {
  const hit = Array.isArray(gizmoLights) ? gizmoLights[clickedIdx] : null;
  if (!hit) return { kind: 'none', handled: false };
  if (typeof onSelectSceneLight === 'function') {
    onSelectSceneLight(hit.lightId || hit.id, hit);
    onOpenInspector?.();
    return { kind: hit.type === 'directional' ? 'directional_light' : 'light', id: hit.lightId || hit.id, lightType: hit.type, handled: true };
  }
  if (hit.type === 'directional' || hit.isMainSun) {
    onSelectDirectionalLight?.(hit.lightId || hit.id);
    onOpenInspector?.();
    return { kind: 'directional_light', id: hit.lightId || hit.id || 'directional_light_1', handled: true };
  }
  if (Number.isInteger(hit.localLightIndex) && hit.localLightIndex >= 0) {
    onSelectLocalLight?.(hit.localLightIndex);
    onOpenInspector?.();
    return { kind: 'light', id: hit.localLightIndex, handled: true };
  }
  return { kind: 'none', handled: false };
}
