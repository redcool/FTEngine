// MaterialTableBuffer.js — 零 GC 64 字节对齐材质数据表（适配 WebGPU StorageBuffer 与 WebGL2 UBO / RGBA32F DataTexture）。
// 布局（每材质严格 64 字节 = 16 × float32 = 4 × vec4，16 字节对齐）：
//   vec4[0]: baseColorR, baseColorG, baseColorB, roughness
//   vec4[1]: metallic, aoStrength, surfaceMode (0=Std/1=Aniso/2=Charlie), brdfTier (0=Minimalist/1=GGX)
//   vec4[2]: anisoRough, thinFilmStrength, thinFilmScale, thinFilmOffset
//   vec4[3]: albedoLayerIndex, normalLayerIndex, ormLayerIndex, alphaCutoff

import {
  FT_PBR_BRDF_TIERS,
  FT_PBR_SURFACE_MODES,
  FT_PBR_UBER_FAMILIES,
  resolveUberFamily,
} from './FtPbrShaderCore.js';

export const MATERIAL_RECORD_FLOATS = 16;
export const MATERIAL_RECORD_BYTES = 64;

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 创建固定 64B 步长、支持增量脏区上传与显式 dispose() 的全局材质表缓冲。
 * @param {{ maxMaterials?: number }} [options]
 */
export function createMaterialTableBuffer(options = {}) {
  const maxMaterials = Math.max(8, Math.floor(sanitizeFinite(options.maxMaterials, 256)));
  let backingBuffer = new ArrayBuffer(maxMaterials * MATERIAL_RECORD_BYTES);
  let floatView = new Float32Array(backingBuffer);
  let uintView = new Uint32Array(backingBuffer);

  const idToSlot = new Map();
  const slotMeta = new Array(maxMaterials);
  const freeSlots = [];
  let highWaterSlot = 0;

  let dirtyMinSlot = Infinity;
  let dirtyMaxSlot = -1;
  let version = 0;
  let disposed = false;

  function ensureAlive() {
    if (disposed) throw new Error('MaterialTableBuffer 已销毁，不可继续写入或读取');
  }

  function markSlotDirty(slot) {
    if (slot < dirtyMinSlot) dirtyMinSlot = slot;
    if (slot > dirtyMaxSlot) dirtyMaxSlot = slot;
    version += 1;
  }

  function writeSlotData(slot, spec = {}) {
    const base = slot * MATERIAL_RECORD_FLOATS;
    const baseColor = Array.isArray(spec.baseColor) ? spec.baseColor : [0.75, 0.72, 0.68];

    floatView[base + 0] = clamp01(sanitizeFinite(baseColor[0], 0.75));
    floatView[base + 1] = clamp01(sanitizeFinite(baseColor[1], 0.72));
    floatView[base + 2] = clamp01(sanitizeFinite(baseColor[2], 0.68));
    floatView[base + 3] = Math.max(0.045, clamp01(sanitizeFinite(spec.roughness, 0.5)));

    floatView[base + 4] = clamp01(sanitizeFinite(spec.metallic, 0.15));
    floatView[base + 5] = clamp01(sanitizeFinite(spec.aoStrength, 1.0));
    floatView[base + 6] = sanitizeFinite(spec.surfaceMode, FT_PBR_SURFACE_MODES.STANDARD);
    floatView[base + 7] = sanitizeFinite(spec.brdfTier, FT_PBR_BRDF_TIERS.MINIMALIST_COOK_TORRANCE);

    floatView[base + 8] = Math.max(-0.5, Math.min(0.5, sanitizeFinite(spec.anisoRough, 0)));
    floatView[base + 9] = clamp01(sanitizeFinite(spec.thinFilmStrength, 0));
    floatView[base + 10] = sanitizeFinite(spec.thinFilmScale, 1.2);
    floatView[base + 11] = sanitizeFinite(spec.thinFilmOffset, 0.0);

    floatView[base + 12] = sanitizeFinite(spec.albedoLayerIndex, -1);
    floatView[base + 13] = sanitizeFinite(spec.normalLayerIndex, -1);
    floatView[base + 14] = sanitizeFinite(spec.ormLayerIndex, -1);
    floatView[base + 15] = clamp01(sanitizeFinite(spec.alphaCutoff, 0.5));

    markSlotDirty(slot);
  }

  /**
   * 注册或更新材质记录，返回稳定整数 materialId（用于顶点/实例索引）。
   */
  function registerMaterial(materialName, spec = {}) {
    ensureAlive();
    const key = String(materialName || '').trim();
    if (!key) throw new Error('registerMaterial 需要非空字符串 materialName');

    const family = resolveUberFamily(spec.family || FT_PBR_UBER_FAMILIES.STATIC_PBR);
    let slot = idToSlot.get(key);
    if (slot === undefined) {
      if (freeSlots.length > 0) {
        slot = freeSlots.pop();
      } else {
        if (highWaterSlot >= maxMaterials) {
          throw new Error(`MaterialTableBuffer 已达容量上限 (${maxMaterials})`);
        }
        slot = highWaterSlot;
        highWaterSlot += 1;
      }
      idToSlot.set(key, slot);
    }

    slotMeta[slot] = {
      materialId: slot,
      name: key,
      family,
      dedicatedTextureKey: spec.dedicatedTextureKey ? String(spec.dedicatedTextureKey) : null,
    };
    writeSlotData(slot, spec);
    return slot;
  }

  function updateMaterial(idOrName, partialSpec = {}) {
    ensureAlive();
    const slot = typeof idOrName === 'number' ? idOrName : idToSlot.get(String(idOrName));
    if (slot === undefined || slot < 0 || slot >= highWaterSlot || !slotMeta[slot]) {
      return false;
    }
    const existing = getMaterialRecord(slot);
    writeSlotData(slot, {
      baseColor: partialSpec.baseColor ?? existing.baseColor,
      roughness: partialSpec.roughness ?? existing.roughness,
      metallic: partialSpec.metallic ?? existing.metallic,
      aoStrength: partialSpec.aoStrength ?? existing.aoStrength,
      surfaceMode: partialSpec.surfaceMode ?? existing.surfaceMode,
      brdfTier: partialSpec.brdfTier ?? existing.brdfTier,
      anisoRough: partialSpec.anisoRough ?? existing.anisoRough,
      thinFilmStrength: partialSpec.thinFilmStrength ?? existing.thinFilmStrength,
      thinFilmScale: partialSpec.thinFilmScale ?? existing.thinFilmScale,
      thinFilmOffset: partialSpec.thinFilmOffset ?? existing.thinFilmOffset,
      albedoLayerIndex: partialSpec.albedoLayerIndex ?? existing.albedoLayerIndex,
      normalLayerIndex: partialSpec.normalLayerIndex ?? existing.normalLayerIndex,
      ormLayerIndex: partialSpec.ormLayerIndex ?? existing.ormLayerIndex,
      alphaCutoff: partialSpec.alphaCutoff ?? existing.alphaCutoff,
    });
    return true;
  }

  function removeMaterial(idOrName) {
    ensureAlive();
    const slot = typeof idOrName === 'number' ? idOrName : idToSlot.get(String(idOrName));
    if (slot === undefined || slot < 0 || slot >= highWaterSlot || !slotMeta[slot]) {
      return false;
    }
    const meta = slotMeta[slot];
    idToSlot.delete(meta.name);
    slotMeta[slot] = null;
    floatView.fill(0, slot * MATERIAL_RECORD_FLOATS, (slot + 1) * MATERIAL_RECORD_FLOATS);
    freeSlots.push(slot);
    markSlotDirty(slot);
    return true;
  }

  function getMaterialRecord(idOrName) {
    ensureAlive();
    const slot = typeof idOrName === 'number' ? idOrName : idToSlot.get(String(idOrName));
    if (slot === undefined || slot < 0 || slot >= highWaterSlot || !slotMeta[slot]) {
      return null;
    }
    const base = slot * MATERIAL_RECORD_FLOATS;
    return {
      materialId: slot,
      name: slotMeta[slot].name,
      family: slotMeta[slot].family,
      dedicatedTextureKey: slotMeta[slot].dedicatedTextureKey,
      baseColor: [floatView[base + 0], floatView[base + 1], floatView[base + 2]],
      roughness: floatView[base + 3],
      metallic: floatView[base + 4],
      aoStrength: floatView[base + 5],
      surfaceMode: Math.round(floatView[base + 6]),
      brdfTier: Math.round(floatView[base + 7]),
      anisoRough: floatView[base + 8],
      thinFilmStrength: floatView[base + 9],
      thinFilmScale: floatView[base + 10],
      thinFilmOffset: floatView[base + 11],
      albedoLayerIndex: Math.round(floatView[base + 12]),
      normalLayerIndex: Math.round(floatView[base + 13]),
      ormLayerIndex: Math.round(floatView[base + 14]),
      alphaCutoff: floatView[base + 15],
    };
  }

  /**
   * 消费本帧增量脏区（供 WebGPU queue.writeBuffer / WebGL2 texSubImage2D 精确局部上传）。
   */
  function consumeDirtyRange() {
    ensureAlive();
    if (dirtyMaxSlot < dirtyMinSlot) {
      return { dirty: false, startSlot: 0, slotCount: 0, byteOffset: 0, byteLength: 0, slice: null };
    }
    const startSlot = dirtyMinSlot;
    const slotCount = dirtyMaxSlot - dirtyMinSlot + 1;
    const byteOffset = startSlot * MATERIAL_RECORD_BYTES;
    const byteLength = slotCount * MATERIAL_RECORD_BYTES;
    const slice = new Float32Array(backingBuffer, byteOffset, slotCount * MATERIAL_RECORD_FLOATS);
    dirtyMinSlot = Infinity;
    dirtyMaxSlot = -1;
    return { dirty: true, startSlot, slotCount, byteOffset, byteLength, slice };
  }

  /**
   * 获取可直接上传至 WebGL2 RGBA32F DataTexture（width=4, height=maxMaterials）或 WebGPU StorageBuffer 的完整视图。
   */
  function getGpuViews() {
    ensureAlive();
    return {
      arrayBuffer: backingBuffer,
      float32Array: floatView,
      uint32Array: uintView,
      recordBytes: MATERIAL_RECORD_BYTES,
      recordFloats: MATERIAL_RECORD_FLOATS,
      dataTextureWidth: 4,
      dataTextureHeight: maxMaterials,
      activeCount: idToSlot.size,
      highWaterSlot,
      version,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    idToSlot.clear();
    slotMeta.length = 0;
    freeSlots.length = 0;
    backingBuffer = null;
    floatView = null;
    uintView = null;
  }

  return {
    maxMaterials,
    recordBytes: MATERIAL_RECORD_BYTES,
    registerMaterial,
    updateMaterial,
    removeMaterial,
    getMaterialRecord,
    getMaterialId: (name) => idToSlot.get(String(name)),
    consumeDirtyRange,
    getGpuViews,
    isDisposed: () => disposed,
    dispose,
  };
}
