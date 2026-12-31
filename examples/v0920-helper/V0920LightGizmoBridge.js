// V0920LightGizmoBridge.js — v0920 主太阳平行光 + 点光/聚光 Gizmo 列表构造与点击路由桥（<=130L · 决策 #163 C6）。
// 确保开启「光源 Gizmo」时视口始终注入 MainSun 平行光（type:'directional'）与全部局部点光/聚光，点击直达右侧 Inspector。

export function getSceneDefaultSunGizmoPosition(sceneKey = 'ue5_canyon_original') {
  if (sceneKey === 'lucy_forest') return [12, 15.5, -28];
  if (sceneKey === 'dragon_gallery') return [8, 9.5, -18];
  if (sceneKey === 'jackie_showcase') return [2.6, 3.2, -6.0];
  if (sceneKey === 'ue5_valley') return [12, 15.5, -32];
  return [9.5, 16.5, -78];
}

/** 构造传入 WebGpuGizmo2dOverlay.getLights() 的完整光源 Gizmo 列表（主平行光 MainSun + 活跃局部点光/聚光）。 */
export function buildV0920GizmoLightList({
  mainLightState = null,
  activeLights = [],
  lightsOn = false,
  showLightGizmos = true,
  sceneKey = 'ue5_canyon_original',
} = {}) {
  if (!showLightGizmos) return [];
  const out = [];

  if (mainLightState && mainLightState.exists !== false && mainLightState.enabled !== false) {
    const pos = Array.isArray(mainLightState.position) && mainLightState.position.length >= 3
      ? mainLightState.position
      : getSceneDefaultSunGizmoPosition(sceneKey);
    const sunToSky = Array.isArray(mainLightState.direction) && mainLightState.direction.length >= 3
      ? mainLightState.direction
      : [0.76, 0.36, 0.54];
    const len = Math.hypot(sunToSky[0], sunToSky[1], sunToSky[2]) || 1;
    // 光照照射方向 = 从太阳射向场景的单位向量（-sunToSky）
    const irradDir = [-sunToSky[0] / len, -sunToSky[1] / len, -sunToSky[2] / len];
    out.push({
      type: 'directional',
      isMainSun: true,
      localLightIndex: -1,
      id: mainLightState.id || 'main_directional_light',
      name: 'MainSun',
      shortLabel: 'Sun',
      label: mainLightState.label || 'MainSun',
      x: Number(pos[0]) || 0,
      y: Number(pos[1]) || 16,
      z: Number(pos[2]) || -70,
      direction: irradDir,
      color: Array.isArray(mainLightState.color) ? mainLightState.color.slice(0, 3) : [1.0, 0.88, 0.70],
      intensity: Number(mainLightState.intensity ?? 3.5),
      elevationDeg: Number(mainLightState.elevationDeg ?? 21.1),
      azimuthDeg: Number(mainLightState.azimuthDeg ?? 35.4),
      radius: 14,
    });
  }

  if (lightsOn && Array.isArray(activeLights)) {
    for (let i = 0; i < activeLights.length; i += 1) {
      const L = activeLights[i];
      if (!L || L.enabled === false) continue;
      const isSpot = L.type === 'spot';
      const outerRad = Number.isFinite(Number(L.outerAngleDeg)) ? (Number(L.outerAngleDeg) * Math.PI) / 360 : (Number(L.coneAngle) || 0.55);
      const innerRad = Number.isFinite(Number(L.innerAngleDeg)) ? (Number(L.innerAngleDeg) * Math.PI) / 360 : (Number(L.innerConeAngle) || outerRad * 0.62);
      out.push({
        ...L,
        type: isSpot ? 'spot' : 'point',
        coneAngle: isSpot ? outerRad : undefined,
        innerConeAngle: isSpot ? innerRad : undefined,
        isMainSun: false,
        localLightIndex: i,
        name: `${isSpot ? 'SpotLight' : 'PointLight'}_${String(i + 1).padStart(2, '0')}`,
      });
    }
  }
  return out;
}

/** 将 WebGpuGizmo2dOverlay 的光源索引点击路由到主平行光或对应局部点光/聚光，并按需打开右侧 Inspector。 */
export function dispatchV0920GizmoLightPick(gizmoLights, clickedIdx, {
  onSelectDirectionalLight = null,
  onSelectLocalLight = null,
  onOpenInspector = null,
} = {}) {
  const hit = Array.isArray(gizmoLights) ? gizmoLights[clickedIdx] : null;
  if (!hit) return { kind: 'none', handled: false };
  if (hit.type === 'directional' || hit.isMainSun) {
    onSelectDirectionalLight?.();
    onOpenInspector?.();
    return { kind: 'directional_light', id: hit.id || 'main_directional_light', handled: true };
  }
  if (Number.isInteger(hit.localLightIndex) && hit.localLightIndex >= 0) {
    onSelectLocalLight?.(hit.localLightIndex);
    onOpenInspector?.();
    return { kind: 'light', id: hit.localLightIndex, handled: true };
  }
  return { kind: 'none', handled: false };
}
