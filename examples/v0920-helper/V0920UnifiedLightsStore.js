// V0920UnifiedLightsStore.js — Unity/UE 对齐的平等场景光源集合（directional / point / spot 完全平等，无特权主光 · 零 DOM · <=220L · 决策 #164）。
// 铁律：天空与 CSM 仅按规则自动取集合中「第一盏 enabled === true 的 directional 光源」；若全部禁用或删除，则诚实返回无太阳暗夜态（intensity = 0）。

export const FT_LIGHT_TYPES = Object.freeze({ DIRECTIONAL: 'directional', POINT: 'point', SPOT: 'spot' });
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function directionFromSunAngles(elevDeg = 21.1, azDeg = 35.4) {
  const el = (Number(elevDeg) || 0) * DEG2RAD;
  const az = (Number(azDeg) || 0) * DEG2RAD;
  const ce = Math.cos(el);
  return [ce * Math.cos(az), Math.sin(el), ce * Math.sin(az)];
}

export function sunAnglesFromDirection(dir3 = [0.76, 0.36, 0.54]) {
  const len = Math.hypot(dir3[0] || 0, dir3[1] || 0, dir3[2] || 0) || 1;
  const nx = (dir3[0] || 0) / len, ny = (dir3[1] || 0) / len, nz = (dir3[2] || 0) / len;
  return {
    direction: [nx, ny, nz],
    elevationDeg: Number((Math.asin(Math.max(-1, Math.min(1, ny))) * RAD2DEG).toFixed(2)),
    azimuthDeg: Number((Math.atan2(nz, nx) * RAD2DEG).toFixed(2)),
  };
}

function cloneLight(L) {
  if (!L) return null;
  return {
    ...L,
    position: Array.isArray(L.position) ? [...L.position] : [Number(L.x) || 0, Number(L.y) || 0, Number(L.z) || 0],
    color: Array.isArray(L.color) ? L.color.slice(0, 3) : [1, 1, 1],
    direction: Array.isArray(L.direction) ? L.direction.slice(0, 3) : undefined,
  };
}

/** 创建 v0920 统一平等光源集合（支持 directional / point / spot 增删改查、按首盏启用 directional 派生太阳与 CSM）。 */
export function createV0920UnifiedLightsStore({
  getDefaultSunDir = () => [0.76, 0.36, 0.54],
  getDefaultSunPosition = () => [9.5, 16.5, -78],
  getDefaultSunStyle = () => ({ intensity: 3.5, color: [1.0, 0.86, 0.68], temperatureK: 5400, shadowSoftness: 1.2 }),
} = {}) {
  let lights = [];
  let seq = 1;
  let currentSceneKey = 'ue5_canyon_original';

  function normalizeLightSpec(spec = {}) {
    const rawType = String(spec.type || FT_LIGHT_TYPES.POINT).toLowerCase();
    const type = rawType === FT_LIGHT_TYPES.DIRECTIONAL || rawType === 'directional_light'
      ? FT_LIGHT_TYPES.DIRECTIONAL
      : (rawType === FT_LIGHT_TYPES.SPOT ? FT_LIGHT_TYPES.SPOT : FT_LIGHT_TYPES.POINT);
    const ordinal = lights.filter((l) => l.type === type).length + 1;
    let id = String(spec.id || `${type}_light_${seq++}`);
    while (findIndexById(id) >= 0) id = `${type}_light_${seq++}`;
    const defaultPos = type === FT_LIGHT_TYPES.DIRECTIONAL ? getDefaultSunPosition(currentSceneKey) : [0, 6, -60];
    const pos = Array.isArray(spec.position) && spec.position.length >= 3
      ? [Number(spec.position[0]) || 0, Number(spec.position[1]) || 0, Number(spec.position[2]) || 0]
      : [Number(spec.x ?? defaultPos[0]) || 0, Number(spec.y ?? defaultPos[1]) || 0, Number(spec.z ?? defaultPos[2]) || 0];

    if (type === FT_LIGHT_TYPES.DIRECTIONAL) {
      const style = getDefaultSunStyle(currentSceneKey);
      const baseDir = Array.isArray(spec.direction) && spec.direction.length >= 3
        ? spec.direction
        : (spec.elevationDeg !== undefined || spec.azimuthDeg !== undefined
          ? directionFromSunAngles(spec.elevationDeg ?? 21.1, spec.azimuthDeg ?? 35.4)
          : getDefaultSunDir(currentSceneKey));
      const ang = sunAnglesFromDirection(baseDir);
      const defaultLabel = ordinal === 1 ? 'Directional Light' : `Directional Light (${ordinal})`;
      return {
        id, type,
        name: String(spec.name || spec.label || defaultLabel),
        label: String(spec.label || spec.name || defaultLabel),
        enabled: spec.enabled !== false,
        position: pos, x: pos[0], y: pos[1], z: pos[2],
        direction: ang.direction, elevationDeg: ang.elevationDeg, azimuthDeg: ang.azimuthDeg,
        color: Array.isArray(spec.color) && spec.color.length >= 3 ? spec.color.slice(0, 3).map((v) => Math.max(0, Number(v) || 0)) : [...style.color],
        temperatureK: Number.isFinite(Number(spec.temperatureK)) ? Number(spec.temperatureK) : (style.temperatureK ?? 5400),
        intensity: Number.isFinite(Number(spec.intensity)) ? Math.max(0, Number(spec.intensity)) : (style.intensity ?? 3.5),
        castShadow: spec.castShadow !== false,
        shadowSoftness: Number.isFinite(Number(spec.shadowSoftness)) ? Number(spec.shadowSoftness) : (style.shadowSoftness ?? 1.2),
      };
    }

    const prefix = type === FT_LIGHT_TYPES.SPOT ? 'SpotLight' : 'PointLight';
    const defaultLabel = `${prefix}_${String(ordinal).padStart(2, '0')}`;
    const radius = Math.max(1.5, Number(spec.radius ?? spec.baseRadius ?? (type === FT_LIGHT_TYPES.SPOT ? 36 : 28)));
    return {
      id, type,
      name: String(spec.name || spec.label || defaultLabel),
      label: String(spec.label || spec.name || defaultLabel),
      enabled: spec.enabled !== false,
      position: pos, x: pos[0], y: pos[1], z: pos[2], radius,
      color: Array.isArray(spec.color) && spec.color.length >= 3 ? spec.color.slice(0, 3).map((v) => Math.max(0, Number(v) || 0)) : [1.0, 0.82, 0.52],
      intensity: Number.isFinite(Number(spec.intensity)) ? Math.max(0, Number(spec.intensity)) : (type === FT_LIGHT_TYPES.SPOT ? 14.0 : 11.5),
      falloff: Number.isFinite(Number(spec.falloff)) ? Math.max(0, Math.min(24, Number(spec.falloff))) : 6.0,
      direction: type === FT_LIGHT_TYPES.SPOT ? (Array.isArray(spec.direction) && spec.direction.length >= 3 ? spec.direction.slice(0, 3) : [0, -1, 0]) : undefined,
      outerAngleDeg: type === FT_LIGHT_TYPES.SPOT ? Number(spec.outerAngleDeg ?? 58) : undefined,
      innerAngleDeg: type === FT_LIGHT_TYPES.SPOT ? Number(spec.innerAngleDeg ?? 34) : undefined,
      coneAngle: spec.coneAngle, dualSpotFovDeg: spec.dualSpotFovDeg,
      castShadow: Boolean(spec.castShadow),
      shadowStrength: Number.isFinite(Number(spec.shadowStrength)) ? Number(spec.shadowStrength) : 1.0,
      isStatic: Boolean(spec.isStatic),
    };
  }

  const findIndexById = (id) => lights.findIndex((l) => String(l.id) === String(id));

  function addLight(spec = {}) {
    const item = normalizeLightSpec(spec);
    lights.push(item);
    return cloneLight(item);
  }

  function resetForScene(sceneKey = 'ue5_canyon_original', { includeDefaultDirectional = true } = {}) {
    currentSceneKey = String(sceneKey || 'ue5_canyon_original');
    lights = [];
    seq = 1;
    if (includeDefaultDirectional) {
      addLight({ type: FT_LIGHT_TYPES.DIRECTIONAL, label: 'Directional Light' });
    }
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
    if (patch.intensity !== undefined && Number.isFinite(Number(patch.intensity))) L.intensity = Math.max(0, Number(patch.intensity));
    if (Array.isArray(patch.color) && patch.color.length >= 3) L.color = patch.color.slice(0, 3).map((v) => Math.max(0, Number(v) || 0));
    if (Array.isArray(patch.position) && patch.position.length >= 3) {
      L.position = [Number(patch.position[0]) || 0, Number(patch.position[1]) || 0, Number(patch.position[2]) || 0];
      L.x = L.position[0]; L.y = L.position[1]; L.z = L.position[2];
    } else if (patch.x !== undefined || patch.y !== undefined || patch.z !== undefined) {
      L.x = Number(patch.x ?? L.x) || 0; L.y = Number(patch.y ?? L.y) || 0; L.z = Number(patch.z ?? L.z) || 0;
      L.position = [L.x, L.y, L.z];
    }
    if (L.type === FT_LIGHT_TYPES.DIRECTIONAL) {
      if (patch.temperatureK !== undefined && Number.isFinite(Number(patch.temperatureK))) L.temperatureK = Number(patch.temperatureK);
      if (patch.shadowSoftness !== undefined && Number.isFinite(Number(patch.shadowSoftness))) L.shadowSoftness = Number(patch.shadowSoftness);
      if (Array.isArray(patch.direction) && patch.direction.length >= 3) {
        Object.assign(L, sunAnglesFromDirection(patch.direction));
      } else if (patch.elevationDeg !== undefined || patch.azimuthDeg !== undefined) {
        const el = patch.elevationDeg !== undefined ? Number(patch.elevationDeg) : L.elevationDeg;
        const az = patch.azimuthDeg !== undefined ? Number(patch.azimuthDeg) : L.azimuthDeg;
        Object.assign(L, sunAnglesFromDirection(directionFromSunAngles(el, az)));
      }
    } else {
      if (patch.radius !== undefined || patch.baseRadius !== undefined) L.radius = Math.max(1.5, Number(patch.radius ?? patch.baseRadius) || L.radius);
      if (patch.falloff !== undefined && Number.isFinite(Number(patch.falloff))) L.falloff = Math.max(0, Math.min(24, Number(patch.falloff)));
      if (L.type === FT_LIGHT_TYPES.SPOT) {
        if (Array.isArray(patch.direction) && patch.direction.length >= 3) L.direction = patch.direction.slice(0, 3);
        if (patch.outerAngleDeg !== undefined && Number.isFinite(Number(patch.outerAngleDeg))) L.outerAngleDeg = Math.max(10, Math.min(160, Number(patch.outerAngleDeg)));
        if (patch.innerAngleDeg !== undefined && Number.isFinite(Number(patch.innerAngleDeg))) L.innerAngleDeg = Math.max(2, Math.min(L.outerAngleDeg ?? 160, Number(patch.innerAngleDeg)));
      }
    }
    return cloneLight(L);
  }

  function removeLight(id) { const idx = findIndexById(id); if (idx < 0) return false; lights.splice(idx, 1); return true; }
  function clearAllLights() { const count = lights.length; lights = []; return count; }
  function replaceLocalLights(localSpecs = []) {
    lights = lights.filter((l) => l.type === FT_LIGHT_TYPES.DIRECTIONAL);
    const added = [];
    for (const spec of (Array.isArray(localSpecs) ? localSpecs : [])) {
      if (spec && spec.type !== FT_LIGHT_TYPES.DIRECTIONAL) added.push(addLight(spec));
    }
    return added;
  }

  const listAllLights = () => lights.map(cloneLight);
  const listByType = (type) => lights.filter((l) => l.type === type).map(cloneLight);
  const getLocalLights = () => lights.filter((l) => l.type !== FT_LIGHT_TYPES.DIRECTIONAL);
  const getById = (id) => { const idx = findIndexById(id); return idx >= 0 ? cloneLight(lights[idx]) : null; };
  const getRawById = (id) => { const idx = findIndexById(id); return idx >= 0 ? lights[idx] : null; };
  const getPrimaryDirectionalLight = () => {
    const d = lights.find((l) => l.type === FT_LIGHT_TYPES.DIRECTIONAL && l.enabled !== false)
      || lights.find((l) => l.type === FT_LIGHT_TYPES.DIRECTIONAL) || null;
    return d ? cloneLight(d) : null;
  };

  /** 派生当前驱动天空盒与 CSM 的太阳光源：严格取首盏启用的 directional 光源，若无则诚实返回无太阳暗夜态。 */
  function resolveActiveSunLight() {
    const activeDir = lights.find((l) => l.type === FT_LIGHT_TYPES.DIRECTIONAL && l.enabled !== false);
    if (!activeDir) {
      return {
        exists: false, enabled: false, id: null, label: 'None',
        position: getDefaultSunPosition(currentSceneKey),
        direction: [0, -1, 0], elevationDeg: -10, azimuthDeg: 0,
        color: [0, 0, 0], temperatureK: 5400, intensity: 0, castShadow: false, shadowSoftness: 1.2,
      };
    }
    return { ...cloneLight(activeDir), exists: true, enabled: true };
  }

  function getCounts() {
    let directional = 0; let enabledDirectional = 0; let point = 0; let spot = 0; let shadowCasters = 0;
    for (const l of lights) {
      if (l.type === FT_LIGHT_TYPES.DIRECTIONAL) { directional += 1; if (l.enabled !== false) enabledDirectional += 1; }
      else if (l.type === FT_LIGHT_TYPES.SPOT) spot += 1;
      else point += 1;
      if (l.enabled !== false && l.castShadow) shadowCasters += 1;
    }
    return { total: lights.length, directional, enabledDirectional, point, spot, local: point + spot, shadowCasters };
  }

  return {
    resetForScene, addLight, updateLight, removeLight, clearAllLights, replaceLocalLights,
    listAllLights, listByType, getLocalLights, getById, getRawById,
    getPrimaryDirectionalLight, resolveActiveSunLight, getCounts,
  };
}
