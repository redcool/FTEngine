// V0920UnifiedLightsStore.js — Unity/UE 平等光源集合（directional/point/spot、360° 自由旋转、手动/最亮自动主太阳 + 多平行光同步 · <=220L · 决策 #164/#165/#169）。
// 主太阳判定：① 手动指定 isPrimarySun===true 且 enabled!==false（严格互斥）；② 否则自动选 intensity 最高（最亮）启用平行光；③ 无启用则诚实暗夜 intensity=0。

export const FT_LIGHT_TYPES = Object.freeze({ DIRECTIONAL: 'directional', POINT: 'point', SPOT: 'spot' });
const DEG2RAD = Math.PI / 180, RAD2DEG = 180 / Math.PI;
const clampNonNeg = (v, fb = 0) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : fb);
const clampPos = (v, fb) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fb);
const clampRgb01 = (rgb, fb = [0, 0, 0]) => (Array.isArray(rgb) && rgb.length >= 3 ? [0, 1, 2].map((i) => Math.max(0, Math.min(1, Number.isFinite(Number(rgb[i])) ? Number(rgb[i]) : fb[i]))) : [...fb]);
const resolveShadowColor = (spec = {}) => (Array.isArray(spec.shadowColor) && spec.shadowColor.length >= 3
  ? clampRgb01(spec.shadowColor, [0, 0, 0])
  : (spec.shadowStrength !== undefined && Number.isFinite(Number(spec.shadowStrength)) ? (() => { const c = Math.max(0, Math.min(1, 1 - Number(spec.shadowStrength))); return [c, c, c]; })() : [0, 0, 0]));

export function directionFromSunAngles(elevDeg = 21.1, azDeg = 35.4) {
  const el = (Number(elevDeg) || 0) * DEG2RAD, az = (Number(azDeg) || 0) * DEG2RAD, ce = Math.cos(el);
  const dx = ce * Math.cos(az), dy = Math.sin(el), dz = ce * Math.sin(az), len = Math.hypot(dx, dy, dz) || 1;
  return [dx / len, dy / len, dz / len];
}

/** 无截断 360° 欧拉角 [pitchDeg, yawDeg, rollDeg] -> 单位太阳方向向量（支持任意角度自由旋转）。 */
export function eulerDegToSunDirection(rotDeg = [-21.1, 35.4, 0]) {
  return directionFromSunAngles(-(Number(rotDeg?.[0]) || 0), Number(rotDeg?.[1]) || 0);
}

export function sunAnglesFromDirection(dir3 = [0.76, 0.36, 0.54]) {
  const len = Math.hypot(dir3[0] || 0, dir3[1] || 0, dir3[2] || 0) || 1;
  const nx = (dir3[0] || 0) / len, ny = (dir3[1] || 0) / len, nz = (dir3[2] || 0) / len;
  const elevationDeg = Number((Math.asin(Math.max(-1, Math.min(1, ny))) * RAD2DEG).toFixed(2));
  const azimuthDeg = Number((Math.atan2(nz, nx) * RAD2DEG).toFixed(2));
  return { direction: [nx, ny, nz], elevationDeg, azimuthDeg, rotationDeg: [-elevationDeg, azimuthDeg, 0] };
}

function cloneLight(L) {
  if (!L) return null;
  return { ...L, position: Array.isArray(L.position) ? [...L.position] : [Number(L.x) || 0, Number(L.y) || 0, Number(L.z) || 0], color: Array.isArray(L.color) ? L.color.slice(0, 3) : [1, 1, 1], shadowColor: clampRgb01(L.shadowColor, [0, 0, 0]), direction: Array.isArray(L.direction) ? L.direction.slice(0, 3) : undefined, rotationDeg: Array.isArray(L.rotationDeg) ? L.rotationDeg.slice(0, 3) : undefined };
}

/** 创建 v0920 统一平等光源集合（支持手动互斥 isPrimarySun / 最亮自动主太阳 + 其余 3 盏启用平行光全量投影）。 */
export function createV0920UnifiedLightsStore({
  getDefaultSunDir = () => [0.76, 0.36, 0.54],
  getDefaultSunPosition = () => [9.5, 16.5, -78],
  getDefaultSunStyle = () => ({ intensity: 3.5, color: [1.0, 0.86, 0.68], temperatureK: 5400, shadowSoftness: 1.2 }),
} = {}) {
  let lights = [], seq = 1, currentSceneKey = 'ue5_canyon_original';
  const findIndexById = (id) => lights.findIndex((l) => String(l.id) === String(id));
  const clearOtherPrimarySun = (keepId = null) => {
    for (const l of lights) if (l.type === FT_LIGHT_TYPES.DIRECTIONAL && String(l.id) !== String(keepId)) l.isPrimarySun = false;
  };

  function resolveDirAngles(spec, fallbackDir) {
    if (Array.isArray(spec.rotationDeg) && spec.rotationDeg.length >= 2) {
      const pitch = Number(spec.rotationDeg[0]) || 0, yaw = Number(spec.rotationDeg[1]) || 0, roll = Number(spec.rotationDeg[2]) || 0;
      const elevationDeg = Number((-pitch).toFixed(2)), azimuthDeg = Number(yaw.toFixed(2));
      return { direction: directionFromSunAngles(elevationDeg, azimuthDeg), elevationDeg, azimuthDeg, rotationDeg: [pitch, yaw, roll] };
    }
    if (spec.elevationDeg !== undefined || spec.azimuthDeg !== undefined) {
      const base = sunAnglesFromDirection(fallbackDir);
      const elevationDeg = Number.isFinite(Number(spec.elevationDeg)) ? Number(spec.elevationDeg) : base.elevationDeg;
      const azimuthDeg = Number.isFinite(Number(spec.azimuthDeg)) ? Number(spec.azimuthDeg) : base.azimuthDeg;
      return { direction: directionFromSunAngles(elevationDeg, azimuthDeg), elevationDeg, azimuthDeg, rotationDeg: [-elevationDeg, azimuthDeg, 0] };
    }
    return sunAnglesFromDirection(Array.isArray(spec.direction) && spec.direction.length >= 3 ? spec.direction : fallbackDir);
  }

  function normalizeLightSpec(spec = {}) {
    const rawType = String(spec.type || FT_LIGHT_TYPES.POINT).toLowerCase();
    const type = rawType === FT_LIGHT_TYPES.DIRECTIONAL || rawType === 'directional_light'
      ? FT_LIGHT_TYPES.DIRECTIONAL : (rawType === FT_LIGHT_TYPES.SPOT ? FT_LIGHT_TYPES.SPOT : FT_LIGHT_TYPES.POINT);
    const ordinal = lights.filter((l) => l.type === type).length + 1;
    let id = String(spec.id || `${type}_light_${seq++}`);
    while (findIndexById(id) >= 0) id = `${type}_light_${seq++}`;
    const dp = type === FT_LIGHT_TYPES.DIRECTIONAL ? getDefaultSunPosition(currentSceneKey) : [0, 6, -60];
    const pos = Array.isArray(spec.position) && spec.position.length >= 3
      ? [Number(spec.position[0]) || 0, Number(spec.position[1]) || 0, Number(spec.position[2]) || 0]
      : [Number(spec.x ?? dp[0]) || 0, Number(spec.y ?? dp[1]) || 0, Number(spec.z ?? dp[2]) || 0];

    if (type === FT_LIGHT_TYPES.DIRECTIONAL) {
      const style = getDefaultSunStyle(currentSceneKey);
      const ang = resolveDirAngles(spec, getDefaultSunDir(currentSceneKey));
      const label = String(spec.label || spec.name || (ordinal === 1 ? 'Directional Light' : `Directional Light (${ordinal})`));
      return {
        id, type, name: String(spec.name || label), label, enabled: spec.enabled !== false, isPrimarySun: Boolean(spec.isPrimarySun),
        position: pos, x: pos[0], y: pos[1], z: pos[2],
        direction: ang.direction, elevationDeg: ang.elevationDeg, azimuthDeg: ang.azimuthDeg, rotationDeg: ang.rotationDeg,
        color: Array.isArray(spec.color) && spec.color.length >= 3 ? spec.color.slice(0, 3).map((v) => clampNonNeg(v, 0)) : [...style.color],
        temperatureK: Number.isFinite(Number(spec.temperatureK)) ? Number(spec.temperatureK) : (style.temperatureK ?? 5400),
        intensity: clampNonNeg(spec.intensity, style.intensity ?? 3.5),
        castShadow: spec.castShadow !== false, shadowSoftness: clampNonNeg(spec.shadowSoftness, style.shadowSoftness ?? 1.2),
        shadowColor: resolveShadowColor(spec),
      };
    }

    const isSpot = type === FT_LIGHT_TYPES.SPOT;
    const label = String(spec.label || spec.name || `${isSpot ? 'SpotLight' : 'PointLight'}_${String(ordinal).padStart(2, '0')}`);
    return {
      id, type, name: String(spec.name || label), label, enabled: spec.enabled !== false,
      position: pos, x: pos[0], y: pos[1], z: pos[2], radius: clampPos(spec.radius ?? spec.baseRadius, isSpot ? 36 : 28),
      color: Array.isArray(spec.color) && spec.color.length >= 3 ? spec.color.slice(0, 3).map((v) => clampNonNeg(v, 0)) : [1.0, 0.82, 0.52],
      intensity: clampNonNeg(spec.intensity, isSpot ? 14.0 : 11.5), falloff: clampNonNeg(spec.falloff, 6.0),
      direction: isSpot ? (Array.isArray(spec.direction) && spec.direction.length >= 3 ? spec.direction.slice(0, 3) : [0, -1, 0]) : undefined,
      outerAngleDeg: isSpot ? clampPos(spec.outerAngleDeg, 58) : undefined, innerAngleDeg: isSpot ? clampNonNeg(spec.innerAngleDeg, 34) : undefined,
      coneAngle: spec.coneAngle, dualSpotFovDeg: spec.dualSpotFovDeg,
      castShadow: Boolean(spec.castShadow), shadowStrength: clampNonNeg(spec.shadowStrength, 1.0), shadowColor: resolveShadowColor(spec), isStatic: Boolean(spec.isStatic),
    };
  }

  function addLight(spec = {}) { const item = normalizeLightSpec(spec); if (item.type === FT_LIGHT_TYPES.DIRECTIONAL && item.isPrimarySun) clearOtherPrimarySun(item.id); lights.push(item); return cloneLight(item); }
  function resetForScene(sceneKey = 'ue5_canyon_original', { includeDefaultDirectional = true } = {}) {
    currentSceneKey = String(sceneKey || 'ue5_canyon_original'); lights = []; seq = 1;
    if (includeDefaultDirectional) addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, label: 'Directional Light' });
    return listAllLights();
  }

  function updateLight(id, patch = {}) {
    const idx = findIndexById(id);
    if (idx < 0 || !patch || typeof patch !== 'object') return null;
    const L = lights[idx];
    if (patch.label !== undefined) { L.label = String(patch.label); L.name = L.label; }
    if (patch.name !== undefined) { L.name = String(patch.name); if (patch.label === undefined) L.label = L.name; }
    if (patch.enabled !== undefined) L.enabled = Boolean(patch.enabled);
    if (patch.castShadow !== undefined) L.castShadow = Boolean(patch.castShadow);
    if (Array.isArray(patch.shadowColor) && patch.shadowColor.length >= 3) L.shadowColor = clampRgb01(patch.shadowColor, [0, 0, 0]);
    else if (patch.shadowStrength !== undefined && Number.isFinite(Number(patch.shadowStrength))) { const s = Math.max(0, Math.min(1, Number(patch.shadowStrength))); L.shadowStrength = s; L.shadowColor = [1 - s, 1 - s, 1 - s]; }
    if (patch.intensity !== undefined && Number.isFinite(Number(patch.intensity))) L.intensity = Math.max(0, Number(patch.intensity));
    if (Array.isArray(patch.color) && patch.color.length >= 3) L.color = patch.color.slice(0, 3).map((v) => clampNonNeg(v, 0));
    if (Array.isArray(patch.position) && patch.position.length >= 3) {
      L.position = [Number(patch.position[0]) || 0, Number(patch.position[1]) || 0, Number(patch.position[2]) || 0];
      L.x = L.position[0]; L.y = L.position[1]; L.z = L.position[2];
    } else if (patch.x !== undefined || patch.y !== undefined || patch.z !== undefined) {
      L.x = Number(patch.x ?? L.x) || 0; L.y = Number(patch.y ?? L.y) || 0; L.z = Number(patch.z ?? L.z) || 0; L.position = [L.x, L.y, L.z];
    }
    if (L.type === FT_LIGHT_TYPES.DIRECTIONAL) {
      if (patch.isPrimarySun !== undefined) { L.isPrimarySun = Boolean(patch.isPrimarySun); if (L.isPrimarySun) clearOtherPrimarySun(L.id); }
      if (patch.temperatureK !== undefined && Number.isFinite(Number(patch.temperatureK))) L.temperatureK = Number(patch.temperatureK);
      if (patch.shadowSoftness !== undefined && Number.isFinite(Number(patch.shadowSoftness))) L.shadowSoftness = Math.max(0, Number(patch.shadowSoftness));
      if (Array.isArray(patch.rotationDeg) && patch.rotationDeg.length >= 2) {
        const pitch = Number(patch.rotationDeg[0]) || 0, yaw = Number(patch.rotationDeg[1]) || 0, roll = Number(patch.rotationDeg[2]) || 0;
        L.rotationDeg = [pitch, yaw, roll]; L.elevationDeg = Number((-pitch).toFixed(2)); L.azimuthDeg = Number(yaw.toFixed(2));
        L.direction = directionFromSunAngles(L.elevationDeg, L.azimuthDeg);
      } else if (patch.elevationDeg !== undefined || patch.azimuthDeg !== undefined) {
        const el = Number.isFinite(Number(patch.elevationDeg)) ? Number(patch.elevationDeg) : L.elevationDeg;
        const az = Number.isFinite(Number(patch.azimuthDeg)) ? Number(patch.azimuthDeg) : L.azimuthDeg;
        L.elevationDeg = el; L.azimuthDeg = az; L.rotationDeg = [-el, az, Array.isArray(L.rotationDeg) ? (Number(L.rotationDeg[2]) || 0) : 0];
        L.direction = directionFromSunAngles(el, az);
      } else if (Array.isArray(patch.direction) && patch.direction.length >= 3) { Object.assign(L, sunAnglesFromDirection(patch.direction)); }
    } else {
      if (patch.radius !== undefined || patch.baseRadius !== undefined) { const r = Number(patch.radius ?? patch.baseRadius); if (Number.isFinite(r) && r > 0) L.radius = r; }
      if (patch.falloff !== undefined && Number.isFinite(Number(patch.falloff))) L.falloff = Math.max(0, Number(patch.falloff));
      if (L.type === FT_LIGHT_TYPES.SPOT) {
        if (Array.isArray(patch.direction) && patch.direction.length >= 3) L.direction = patch.direction.slice(0, 3);
        if (patch.outerAngleDeg !== undefined && Number.isFinite(Number(patch.outerAngleDeg)) && Number(patch.outerAngleDeg) > 0) L.outerAngleDeg = Number(patch.outerAngleDeg);
        if (patch.innerAngleDeg !== undefined && Number.isFinite(Number(patch.innerAngleDeg))) L.innerAngleDeg = Math.max(0, Number(patch.innerAngleDeg));
      }
    }
    return cloneLight(L);
  }

  function removeLight(id) { const idx = findIndexById(id); if (idx < 0) return false; lights.splice(idx, 1); return true; }
  function clearAllLights() { const count = lights.length; lights = []; return count; }
  function replaceLocalLights(localSpecs = []) {
    lights = lights.filter((l) => l.type === FT_LIGHT_TYPES.DIRECTIONAL);
    const added = [];
    for (const spec of (Array.isArray(localSpecs) ? localSpecs : [])) if (spec && spec.type !== FT_LIGHT_TYPES.DIRECTIONAL) added.push(addLight(spec));
    return added;
  }

  function pickActiveSunRaw() {
    const enabledDirs = lights.filter((l) => l.type === FT_LIGHT_TYPES.DIRECTIONAL && l.enabled !== false);
    if (enabledDirs.length === 0) return { light: null, mode: 'none' };
    const manual = enabledDirs.find((l) => l.isPrimarySun === true);
    if (manual) return { light: manual, mode: 'manual' };
    let best = enabledDirs[0];
    for (let i = 1; i < enabledDirs.length; i += 1) {
      if ((Number(enabledDirs[i].intensity) || 0) > (Number(best.intensity) || 0)) best = enabledDirs[i];
    }
    return { light: best, mode: 'auto_brightest' };
  }

  const listAllLights = () => lights.map(cloneLight);
  const listByType = (type) => lights.filter((l) => l.type === type).map(cloneLight);
  const getLocalLights = () => lights.filter((l) => l.type !== FT_LIGHT_TYPES.DIRECTIONAL);
  const getById = (id) => { const idx = findIndexById(id); return idx >= 0 ? cloneLight(lights[idx]) : null; };
  const getRawById = (id) => { const idx = findIndexById(id); return idx >= 0 ? lights[idx] : null; };
  const setPrimarySunLight = (id) => (id == null ? (clearOtherPrimarySun(null), resolveActiveSunLight()) : updateLight(id, { isPrimarySun: true }));
  const getPrimaryDirectionalLight = () => cloneLight(pickActiveSunRaw().light || lights.find((l) => l.type === FT_LIGHT_TYPES.DIRECTIONAL) || null);
  function resolveActiveSunLight() {
    const { light: activeDir, mode } = pickActiveSunRaw();
    if (!activeDir) return { exists: false, enabled: false, id: null, label: 'None', isPrimarySun: false, sunSelectionMode: 'none', position: getDefaultSunPosition(currentSceneKey), direction: [0, -1, 0], elevationDeg: -10, azimuthDeg: 0, rotationDeg: [10, 0, 0], color: [0, 0, 0], shadowColor: [0, 0, 0], temperatureK: 5400, intensity: 0, castShadow: false, shadowSoftness: 1.2 };
    return { ...cloneLight(activeDir), exists: true, enabled: true, sunSelectionMode: mode };
  }
  function getAdditionalDirectionalLights(maxExtra = 3) {
    const primary = pickActiveSunRaw().light, cap = Math.max(0, Number(maxExtra) || 0);
    return lights.filter((l) => l.type === FT_LIGHT_TYPES.DIRECTIONAL && l.enabled !== false && (!primary || l.id !== primary.id)).slice(0, cap).map(cloneLight);
  }
  function getCounts() {
    let directional = 0, enabledDirectional = 0, point = 0, spot = 0, enabledLocal = 0, shadowCasters = 0;
    for (const l of lights) {
      if (l.type === FT_LIGHT_TYPES.DIRECTIONAL) { directional += 1; if (l.enabled !== false) enabledDirectional += 1; }
      else { if (l.type === FT_LIGHT_TYPES.SPOT) spot += 1; else point += 1; if (l.enabled !== false) enabledLocal += 1; }
      if (l.enabled !== false && l.castShadow) shadowCasters += 1;
    }
    return { total: lights.length, directional, enabledDirectional, point, spot, local: point + spot, enabledLocal, shadowCasters };
  }

  return {
    resetForScene, addLight, updateLight, removeLight, clearAllLights, replaceLocalLights,
    listAllLights, listByType, getLocalLights, getById, getRawById, setPrimarySunLight,
    getPrimaryDirectionalLight, resolveActiveSunLight, getAdditionalDirectionalLights,
    resolveAdditionalDirectionalLights: getAdditionalDirectionalLights, listAuxiliaryDirectionalLights: getAdditionalDirectionalLights, getCounts,
  };
}
