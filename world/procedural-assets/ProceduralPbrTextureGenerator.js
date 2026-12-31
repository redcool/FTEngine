// ProceduralPbrTextureGenerator.js — 零外部依赖的程序化废土 PBR 磨损细节纹理生成器与显存缓存管理器。
// 职责：
//   1. 纯 JS 确定性伪随机 + 无缝可平铺 fBm / 裂纹 / 锈蚀噪声，生成 Albedo(RGBA)、RoughnessMetalnessAO(RGBA) 与 Sobel 法线贴图(RGBA)。
//   2. 严格对齐低饱和废土工业色板（禁用荧光霓虹），零 DOM/Canvas/外网依赖，可在 Node 下 100% 确定性单测。
//   3. 内置引用计数纹理缓存与 disposeAll() 全量回收，杜绝大世界流式切换显存泄漏。

import { resolveSystemsBackendAdapter } from '../../core/FtBackendAdapterBridge.js';

export const WASTELAND_MATERIAL_PRESETS = Object.freeze({
  cracked_asphalt: Object.freeze({
    id: 'cracked_asphalt',
    displayName: '废土龟裂沥青',
    baseColor: [64, 62, 60],
    secondaryColor: [92, 84, 74],
    wearColor: [36, 35, 34],
    baseRoughness: 0.86,
    baseMetalness: 0.04,
    bumpStrength: 2.2,
    pattern: 'asphalt',
  }),
  weathered_concrete: Object.freeze({
    id: 'weathered_concrete',
    displayName: '风化混凝土防爆墙',
    baseColor: [118, 114, 106],
    secondaryColor: [90, 86, 78],
    wearColor: [72, 66, 58],
    baseRoughness: 0.88,
    baseMetalness: 0.05,
    bumpStrength: 1.9,
    pattern: 'concrete',
  }),
  rusted_corrugated_steel: Object.freeze({
    id: 'rusted_corrugated_steel',
    displayName: '锈蚀波纹钢板',
    baseColor: [84, 92, 98],
    secondaryColor: [132, 74, 46],
    wearColor: [116, 124, 130],
    baseRoughness: 0.58,
    baseMetalness: 0.72,
    bumpStrength: 3.1,
    pattern: 'corrugated',
  }),
  rebar_rubble_pillar: Object.freeze({
    id: 'rebar_rubble_pillar',
    displayName: '破损钢筋混凝土断柱',
    baseColor: [108, 103, 96],
    secondaryColor: [78, 72, 66],
    wearColor: [138, 82, 48],
    baseRoughness: 0.91,
    baseMetalness: 0.12,
    bumpStrength: 2.6,
    pattern: 'rubble',
  }),
  wasteland_gravel_dirt: Object.freeze({
    id: 'wasteland_gravel_dirt',
    displayName: '荒原砾石黄土',
    baseColor: [114, 98, 78],
    secondaryColor: [88, 74, 58],
    wearColor: [132, 116, 94],
    baseRoughness: 0.94,
    baseMetalness: 0.02,
    bumpStrength: 1.6,
    pattern: 'gravel',
  }),
});

function sanitizeSeed(seed) {
  const numeric = Math.trunc(Number(seed));
  return Number.isFinite(numeric) ? numeric >>> 0 : 1337;
}

function clampByte(value) {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

function clamp01(value) {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function hashGrid2D(ix, iy, period, seed) {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let h = (wx * 374761393 + wy * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/**
 * 无缝可平铺 2D 值噪声（周期 period 保证纹理四边接缝 100% 连续）。
 */
function tileableValueNoise(u, v, period, seed) {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const n00 = hashGrid2D(ix, iy, period, seed);
  const n10 = hashGrid2D(ix + 1, iy, period, seed);
  const n01 = hashGrid2D(ix, iy + 1, period, seed);
  const n11 = hashGrid2D(ix + 1, iy + 1, period, seed);

  return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy);
}

function tileableFbm(u, v, basePeriod, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let period = basePeriod;
  for (let i = 0; i < octaves; i += 1) {
    sum += tileableValueNoise(u, v, period, seed + i * 97) * amp;
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return norm > 0 ? sum / norm : 0.5;
}

/**
 * 裂纹岭噪声：越接近 0 越像混凝土/沥青缝隙。
 */
function crackRidgeNoise(u, v, period, seed) {
  const n = tileableFbm(u, v, period, 3, seed);
  return Math.abs(n * 2 - 1);
}

/**
 * 生成一套确定性无缝可平铺的程序化废土 PBR 纹理数据（Albedo + RoughnessMetalnessAO + Normal）。
 * @param {string} [presetId='weathered_concrete'] - 材质预设 ID。
 * @param {{ size?: number, seed?: number }} [options] - 分辨率（默认 128，范围 16..512）与种子。
 * @returns {{ presetId: string, size: number, seed: number, albedoData: Uint8Array, ormData: Uint8Array, normalData: Uint8Array, heightData: Float32Array }} 纹理像素包。
 */
export function generateProceduralPbrTextureSet(presetId = 'weathered_concrete', options = {}) {
  const preset =
    WASTELAND_MATERIAL_PRESETS[presetId] || WASTELAND_MATERIAL_PRESETS.weathered_concrete;
  const requestedSize = Math.trunc(Number(options.size || 128));
  const size = Math.min(512, Math.max(16, Number.isFinite(requestedSize) ? requestedSize : 128));
  const seed = sanitizeSeed(options.seed ?? 2026);

  const pixelCount = size * size;
  const albedoData = new Uint8Array(pixelCount * 4);
  const ormData = new Uint8Array(pixelCount * 4); // R=AO, G=Roughness, B=Metalness, A=255
  const normalData = new Uint8Array(pixelCount * 4);
  const heightData = new Float32Array(pixelCount);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const idx = y * size + x;
      const fbmLow = tileableFbm(u, v, 4, 4, seed);
      const fbmFine = tileableFbm(u, v, 16, 3, seed + 511);
      const crack = crackRidgeNoise(u, v, 6, seed + 919);

      let height = fbmLow * 0.65 + fbmFine * 0.35;
      let secondaryMix = fbmLow;
      let wearMix = 0;
      let roughness = preset.baseRoughness + (fbmFine - 0.5) * 0.14;
      let metalness = preset.baseMetalness;
      let ao = 0.78 + height * 0.22;

      if (preset.pattern === 'asphalt') {
        const isCrack = crack < 0.055 ? 1 - crack / 0.055 : 0;
        const laneFade = Math.abs(u - 0.5) < 0.045 && v % 0.5 < 0.32 ? 0.55 * (1 - fbmFine * 0.6) : 0;
        height = height * 0.8 - isCrack * 0.55;
        secondaryMix = clamp01(fbmLow * 0.75 + laneFade);
        wearMix = clamp01(isCrack * 0.92);
        ao = clamp01(ao - isCrack * 0.45);
        roughness = clamp01(roughness + isCrack * 0.12);
      } else if (preset.pattern === 'concrete') {
        // 模板水平/竖向接缝 + 底部污渍
        const seamH = Math.min(v % 0.5, 0.5 - (v % 0.5)) < 0.012 ? 1 : 0;
        const seamV = Math.min(u % 0.5, 0.5 - (u % 0.5)) < 0.01 ? 1 : 0;
        const seam = Math.max(seamH, seamV);
        const stain = clamp01((1 - v) * 0.45 + (fbmLow - 0.45) * 0.6);
        height = height * 0.85 - seam * 0.38;
        secondaryMix = clamp01(fbmLow * 0.6 + stain * 0.35);
        wearMix = clamp01(seam * 0.7 + (crack < 0.04 ? 0.55 : 0));
        ao = clamp01(ao - seam * 0.35);
      } else if (preset.pattern === 'corrugated') {
        const wave = Math.sin(u * Math.PI * 2 * 10) * 0.5 + 0.5;
        const rustMask = clamp01((fbmLow - 0.42) * 2.1 + (1 - v) * 0.25);
        height = wave * 0.75 + fbmFine * 0.25 - rustMask * 0.12;
        secondaryMix = rustMask; // 锈斑用 secondaryColor（铁锈橙褐）
        wearMix = clamp01((wave - 0.72) * 2.5 * (1 - rustMask)); // 凸棱处裸露金属划痕
        metalness = clamp01(lerp(preset.baseMetalness, 0.14, rustMask) + wearMix * 0.2);
        roughness = clamp01(lerp(preset.baseRoughness, 0.92, rustMask) - wearMix * 0.18);
        ao = clamp01(0.68 + wave * 0.32);
      } else if (preset.pattern === 'rubble') {
        const fracture = crack < 0.08 ? 1 - crack / 0.08 : 0;
        height = height * 0.9 - fracture * 0.48;
        secondaryMix = clamp01(fbmFine * 0.8);
        wearMix = clamp01(fracture * 0.85);
        ao = clamp01(ao - fracture * 0.42);
      } else {
        // wasteland_gravel_dirt
        const pebble = fbmFine > 0.68 ? (fbmFine - 0.68) * 2.4 : 0;
        height = fbmLow * 0.55 + pebble * 0.45;
        secondaryMix = clamp01(fbmLow);
        wearMix = clamp01(pebble * 0.6);
      }

      heightData[idx] = clamp01(height);

      let r = lerp(preset.baseColor[0], preset.secondaryColor[0], secondaryMix);
      let g = lerp(preset.baseColor[1], preset.secondaryColor[1], secondaryMix);
      let b = lerp(preset.baseColor[2], preset.secondaryColor[2], secondaryMix);
      r = lerp(r, preset.wearColor[0], wearMix);
      g = lerp(g, preset.wearColor[1], wearMix);
      b = lerp(b, preset.wearColor[2], wearMix);

      const byteOffset = idx * 4;
      albedoData[byteOffset] = clampByte(r);
      albedoData[byteOffset + 1] = clampByte(g);
      albedoData[byteOffset + 2] = clampByte(b);
      albedoData[byteOffset + 3] = 255;

      ormData[byteOffset] = clampByte(ao * 255);
      ormData[byteOffset + 1] = clampByte(clamp01(roughness) * 255);
      ormData[byteOffset + 2] = clampByte(clamp01(metalness) * 255);
      ormData[byteOffset + 3] = 255;
    }
  }

  // Sobel 3x3 无缝环绕法线贴图生成（严格保证单位长度）
  const strength = preset.bumpStrength;
  for (let y = 0; y < size; y += 1) {
    const ym1 = (y - 1 + size) % size;
    const yp1 = (y + 1) % size;
    for (let x = 0; x < size; x += 1) {
      const xm1 = (x - 1 + size) % size;
      const xp1 = (x + 1) % size;

      const tl = heightData[ym1 * size + xm1];
      const tc = heightData[ym1 * size + x];
      const tr = heightData[ym1 * size + xp1];
      const ml = heightData[y * size + xm1];
      const mr = heightData[y * size + xp1];
      const bl = heightData[yp1 * size + xm1];
      const bc = heightData[yp1 * size + x];
      const br = heightData[yp1 * size + xp1];

      const dX = (tr + 2 * mr + br) - (tl + 2 * ml + bl);
      const dY = (bl + 2 * bc + br) - (tl + 2 * tc + tr);

      let nx = -dX * strength;
      let ny = -dY * strength;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const byteOffset = (y * size + x) * 4;
      normalData[byteOffset] = clampByte((nx * 0.5 + 0.5) * 255);
      normalData[byteOffset + 1] = clampByte((ny * 0.5 + 0.5) * 255);
      normalData[byteOffset + 2] = clampByte((nz * 0.5 + 0.5) * 255);
      normalData[byteOffset + 3] = 255;
    }
  }

  return {
    presetId: preset.id,
    size,
    seed,
    albedoData,
    ormData,
    normalData,
    heightData,
  };
}

/**
 * 将纯数据纹理包转换为跨框架后端纹理三件套（兼容 backendAdapter 与传统 threeNamespace），并附带完整 dispose() 回收函数。
 */
export function createThreePbrTexturesFromSet(textureSet, backendAdapterOrThree, options = {}) {
  const adapter = resolveSystemsBackendAdapter(backendAdapterOrThree);
  if (!adapter || !adapter.capabilities?.().hasDataTexture) {
    throw new Error('createThreePbrTexturesFromSet 需要注入支持 createDataTexture 的后端驱动或 threeNamespace');
  }
  const repeatX = Number.isFinite(options.repeatX) ? options.repeatX : 1;
  const repeatY = Number.isFinite(options.repeatY) ? options.repeatY : 1;

  function wrapDataTexture(pixelData, isColor) {
    return adapter.createDataTexture({
      data: pixelData,
      width: textureSet.size,
      height: textureSet.size,
      colorSpace: isColor ? 'srgb' : 'linear',
      repeatX,
      repeatY,
      wrapRepeat: true,
    });
  }

  const map = wrapDataTexture(textureSet.albedoData, true);
  const ormMap = wrapDataTexture(textureSet.ormData, false);
  const normalMap = wrapDataTexture(textureSet.normalData, false);
  let disposed = false;

  return {
    presetId: textureSet.presetId,
    map,
    ormMap,
    normalMap,
    isDisposed: () => disposed,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (adapter.disposeResource) {
        adapter.disposeResource(map);
        adapter.disposeResource(ormMap);
        adapter.disposeResource(normalMap);
      } else {
        if (typeof map?.dispose === 'function') map.dispose();
        if (typeof ormMap?.dispose === 'function') ormMap.dispose();
        if (typeof normalMap?.dispose === 'function') normalMap.dispose();
      }
    },
  };
}

// 跨框架语义别名
export const createBackendPbrTexturesFromSet = createThreePbrTexturesFromSet;

/**
 * 引用计数程序化纹理缓存器：避免重复烘焙同参数纹理，并在区块卸载时精确释放显存。
 */
export function createManagedProceduralTextureCache(options = {}) {
  const defaultSize = Math.trunc(Number(options.defaultSize || 128));
  const defaultSeed = sanitizeSeed(options.defaultSeed ?? 2026);
  const entries = new Map();
  let totalGeneratedCount = 0;
  let totalDisposedCount = 0;

  function makeKey(presetId, size, seed) {
    return `${presetId}:${size}:${seed}`;
  }

  function acquire(presetId, { size = defaultSize, seed = defaultSeed, backendAdapter = null, threeNamespace = null } = {}) {
    const key = makeKey(presetId, size, sanitizeSeed(seed));
    let entry = entries.get(key);
    const resolvedBackend = backendAdapter || threeNamespace;
    if (!entry) {
      const textureSet = generateProceduralPbrTextureSet(presetId, { size, seed });
      const gpuTextures = resolvedBackend
        ? createThreePbrTexturesFromSet(textureSet, resolvedBackend)
        : null;
      entry = {
        key,
        refCount: 0,
        textureSet,
        gpuTextures,
      };
      entries.set(key, entry);
      totalGeneratedCount += 1;
    }
    entry.refCount += 1;
    return {
      key,
      textureSet: entry.textureSet,
      gpuTextures: entry.gpuTextures,
    };
  }

  function release(key) {
    const entry = entries.get(key);
    if (!entry) return false;
    entry.refCount -= 1;
    if (entry.refCount <= 0) {
      if (entry.gpuTextures && typeof entry.gpuTextures.dispose === 'function') {
        entry.gpuTextures.dispose();
      }
      entries.delete(key);
      totalDisposedCount += 1;
      return true;
    }
    return false;
  }

  function disposeAll() {
    let freed = 0;
    for (const entry of entries.values()) {
      if (entry.gpuTextures && typeof entry.gpuTextures.dispose === 'function') {
        entry.gpuTextures.dispose();
      }
      freed += 1;
      totalDisposedCount += 1;
    }
    entries.clear();
    return freed;
  }

  function getStats() {
    return {
      activeEntries: entries.size,
      totalGeneratedCount,
      totalDisposedCount,
    };
  }

  return {
    acquire,
    release,
    disposeAll,
    getStats,
  };
}
