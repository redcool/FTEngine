// FtLayerRegistry.js — 32-bit 渲染与射线拾取分层注册中心（对标 Unity 32 Layers + CullingMask，L0 foundation/render-pipeline · <=145L）。
// 零 Three.js / 零 DOM 依赖：所有渲染轨（FT-VM / FT-Instance / FT-StaticBatch / FT-SingleObject）与多相机共享同一 32-bit 位掩码契约。

export const ALL_LAYERS_MASK = 0xffffffff >>> 0;
export const NO_LAYERS_MASK = 0;

export const BUILTIN_LAYER_INDICES = Object.freeze({
  DEFAULT: 0,
  TRANSPARENT_FX: 1,
  IGNORE_RAYCAST: 2,
  WATER: 4,
  UI: 5,
  ENVIRONMENT: 8,
  CHARACTER: 9,
  DYNAMIC_PROPS: 10,
  FIRST_PERSON: 11,
  MINIMAP: 12,
  EDITOR_ONLY: 13,
});

export const DEFAULT_LAYER_NAMES = Object.freeze({
  0: 'Default',
  1: 'TransparentFX',
  2: 'IgnoreRaycast',
  4: 'Water',
  5: 'UI',
  8: 'Environment',
  9: 'Character',
  10: 'DynamicProps',
  11: 'FirstPerson',
  12: 'Minimap',
  13: 'EditorOnly',
});

/** 将层级索引 (0..31) 转为 32-bit 无符号位掩码。 */
export function layerIndexToMask(layerIndex) {
  const idx = Math.max(0, Math.min(31, Math.trunc(Number(layerIndex) || 0)));
  return (1 << idx) >>> 0;
}

/** 判断物体所在层是否对目标相机 cullingMask 可见。 */
export function isLayerVisibleInMask(layerIndex, cullingMask = ALL_LAYERS_MASK) {
  return ((layerIndexToMask(layerIndex) & (cullingMask >>> 0)) >>> 0) !== 0;
}

/** 将 5-bit 层级索引编码进 64B VmInstanceTrs.idsAndFlags.z 的 bits[8..12]（零额外显存占用）。 */
export function encodeLayerIntoInstanceFlags(baseFlags = 0, layerIndex = 0) {
  const idx = Math.max(0, Math.min(31, Math.trunc(Number(layerIndex) || 0)));
  return (((Number(baseFlags) || 0) & ~(31 << 8)) | (idx << 8)) >>> 0;
}

/** 从 VmInstanceTrs.idsAndFlags.z 的 bits[8..12] 解码层级索引 (0..31)。 */
export function decodeLayerFromInstanceFlags(flags = 0) {
  return ((Number(flags) >>> 8) & 31);
}

/** 创建 32-bit 引擎层级注册表（支持 16..31 项目自定义层、名称↔掩码互转与剔除掩码构造）。 */
export function createFtLayerRegistry({ customLayers = null } = {}) {
  const nameByIndex = new Map(Object.entries(DEFAULT_LAYER_NAMES).map(([k, v]) => [Number(k), String(v)]));
  const indexByName = new Map();

  function rebuildReverseIndex() {
    indexByName.clear();
    for (const [idx, name] of nameByIndex.entries()) {
      indexByName.set(name.toLowerCase(), idx);
    }
  }
  rebuildReverseIndex();

  function defineLayer(index, name) {
    const idx = Math.trunc(Number(index));
    if (!Number.isFinite(idx) || idx < 0 || idx > 31) {
      throw new RangeError(`FtLayerRegistry.defineLayer: index must be in [0, 31], got ${index}`);
    }
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('FtLayerRegistry.defineLayer: non-empty layer name required');
    nameByIndex.set(idx, cleanName);
    rebuildReverseIndex();
    return idx;
  }

  if (customLayers && typeof customLayers === 'object') {
    for (const [idx, name] of Object.entries(customLayers)) defineLayer(Number(idx), name);
  }

  function getLayerIndex(nameOrIndex) {
    if (typeof nameOrIndex === 'number' && Number.isFinite(nameOrIndex)) {
      return Math.max(0, Math.min(31, Math.trunc(nameOrIndex)));
    }
    const found = indexByName.get(String(nameOrIndex || '').trim().toLowerCase());
    return found !== undefined ? found : 0;
  }

  function getLayerName(index) {
    const idx = Math.max(0, Math.min(31, Math.trunc(Number(index) || 0)));
    return nameByIndex.get(idx) || `Layer${idx}`;
  }

  function maskFromLayers(layers = []) {
    let mask = 0;
    for (const item of layers) mask = (mask | layerIndexToMask(getLayerIndex(item))) >>> 0;
    return mask;
  }

  function maskExcludingLayers(excludedLayers = []) {
    return (ALL_LAYERS_MASK & ~maskFromLayers(excludedLayers)) >>> 0;
  }

  function listLayers() {
    return [...nameByIndex.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, name]) => ({ index, name, mask: layerIndexToMask(index) }));
  }

  return {
    defineLayer,
    getLayerIndex,
    getLayerName,
    layerIndexToMask,
    maskFromLayers,
    maskExcludingLayers,
    isLayerVisibleInMask,
    listLayers,
  };
}
