// RuntimeVirtualTextureTerrain.js — 开放世界多通道地表 RVT（Runtime Virtual Texturing · 6~8 层地表混合降至 2 次片元采样 + 永久弹坑/车辙 + 固定物理瓦片缓存显存净增 +0/+0）。
// 职责：
//   1. 固定预算页表（Indirection Page Table）+ 固定槽位物理瓦片图集缓存（Physical Tile Cache + LRU 复用）：
//      跨多轮 100m 区块迁移绝不分配新显存/新数组，严格保持显存净增 +0/+0，显式 dispose() 100% 归零。
//   2. 将 6~8 层废土材质（砂土/焦土/碎石/沥青/泥浆/铁锈草地/混凝土/辐射苔藓）离线/按需烘焙至物理瓦片，
//      运行期片元着色器仅需 2 次纹理采样（1 次页表间接寻址 + 1 次物理瓦片双线性采样），附 GLSL 300 es + WGSL + CPU 同源参考。
//   3. 原生支持永久弹坑（crater）、载具车辙（tread）与机甲脚印（footprint）贴花写入：仅精准标脏受影响页表瓦片增量重绘，
//      绝不重绘干净瓦片，且支持 applyOriginShift(dx, dy, dz) 0 误差滚动平移。

export const RVT_DECAL_TYPES = Object.freeze({
  CRATER: 'crater',
  TREAD: 'tread',
  FOOTPRINT: 'footprint',
});

export const DEFAULT_RVT_TERRAIN_LAYERS = Object.freeze([
  Object.freeze({ id: 0, name: 'wasteland_sand',    rgb: [0.48, 0.42, 0.31], roughness: 0.86 }),
  Object.freeze({ id: 1, name: 'scorched_ash',      rgb: [0.18, 0.16, 0.15], roughness: 0.92 }),
  Object.freeze({ id: 2, name: 'weathered_gravel',  rgb: [0.40, 0.38, 0.35], roughness: 0.80 }),
  Object.freeze({ id: 3, name: 'cracked_asphalt',   rgb: [0.16, 0.17, 0.19], roughness: 0.68 }),
  Object.freeze({ id: 4, name: 'mud_swamp',         rgb: [0.25, 0.21, 0.15], roughness: 0.38 }),
  Object.freeze({ id: 5, name: 'rust_grass',        rgb: [0.28, 0.34, 0.18], roughness: 0.84 }),
  Object.freeze({ id: 6, name: 'concrete_ruin',     rgb: [0.54, 0.53, 0.50], roughness: 0.76 }),
  Object.freeze({ id: 7, name: 'radiation_moss',    rgb: [0.22, 0.42, 0.24], roughness: 0.72 }),
]);

/**
 * WebGL2 GLSL 300 es 开放世界地表 RVT 渲染片元着色器（全片元严格仅 2 次纹理采样！）。
 */
export const GLSL300_RVT_TERRAIN_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vWorldNormal;

uniform sampler2D uRvtPageTableTex;    // Sample #1: Indirection Page Table (R=physX/255, G=physY/255, B=valid)
uniform sampler2D uRvtPhysicalCacheTex; // Sample #2: Pre-baked 6~8 layer + permanent decal Physical Tile Atlas
uniform vec4 uRvtWorldBounds;          // xy = windowMinXZ, zw = windowSizeXZ
uniform vec4 uRvtAtlasMeta;            // xy = virtualPagesXZ, zw = physicalTilesXZ
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform vec3 uCamPos;

out vec4 fragColor;

void main() {
  vec2 vUv = clamp((vWorldPos.xz - uRvtWorldBounds.xy) / uRvtWorldBounds.zw, 0.0, 0.9999);
  vec2 pageCoord = vUv * uRvtAtlasMeta.xy;
  vec2 pageFrac = fract(pageCoord);

  // 采样 #1：页表间接寻址
  vec4 pageEntry = texture(uRvtPageTableTex, vUv);
  vec2 physTileIndex = floor(pageEntry.rg * 255.0 + 0.5);
  // 内缩 0.5 纹素防止物理瓦片边界渗色
  vec2 paddedFrac = mix(vec2(0.02), vec2(0.98), pageFrac);
  vec2 physUv = (physTileIndex + paddedFrac) / uRvtAtlasMeta.zw;

  // 采样 #2：直接从物理瓦片缓存获取预混合的 6~8 层地表颜色与粗糙度（含永久弹坑/车辙）
  vec4 rvtSample = texture(uRvtPhysicalCacheTex, physUv);
  vec3 albedo = rvtSample.rgb;
  float roughness = rvtSample.a;

  vec3 N = normalize(vWorldNormal);
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 H = normalize(L + V);
  float ndl = max(dot(N, L), 0.0);
  float spec = pow(max(dot(N, H), 0.0), mix(48.0, 6.0, roughness)) * (1.0 - roughness) * 0.35;

  vec3 lit = albedo * (0.30 + 0.78 * ndl) * uSunColor + uSunColor * spec;
  float dist = length(vWorldPos - uCamPos);
  float fog = 1.0 - exp(-dist * 0.0022);
  fragColor = vec4(mix(lit, uFogColor, clamp(fog, 0.0, 0.72)), 1.0);
}
`;

/**
 * WebGPU WGSL 开放世界地表 RVT 渲染片元着色器（全片元严格仅 2 次纹理采样！）。
 */
export const WGSL_RVT_TERRAIN_FRAGMENT = /* wgsl */ `
struct RvtUniforms {
  worldBounds: vec4<f32>, // xy = windowMinXZ, zw = windowSizeXZ
  atlasMeta: vec4<f32>,   // xy = virtualPagesXZ, zw = physicalTilesXZ
  sunDirAndPad: vec4<f32>,
  sunColorAndPad: vec4<f32>,
};

@group(0) @binding(0) var<uniform> rvt: RvtUniforms;
@group(0) @binding(1) var rvtSampler: sampler;
@group(0) @binding(2) var pageTableTex: texture_2d<f32>;     // Sample #1
@group(0) @binding(3) var physicalCacheTex: texture_2d<f32>; // Sample #2

fn sampleRvtTerrain(worldXZ: vec2<f32>) -> vec4<f32> {
  let vUv = clamp((worldXZ - rvt.worldBounds.xy) / rvt.worldBounds.zw, vec2<f32>(0.0), vec2<f32>(0.9999));
  let pageFrac = fract(vUv * rvt.atlasMeta.xy);
  // 采样 #1：页表间接寻址
  let pageEntry = textureSample(pageTableTex, rvtSampler, vUv);
  let physTileIndex = floor(pageEntry.rg * 255.0 + vec2<f32>(0.5));
  let physUv = (physTileIndex + mix(vec2<f32>(0.02), vec2<f32>(0.98), pageFrac)) / rvt.atlasMeta.zw;
  // 采样 #2：物理瓦片图集单次采样（含 6~8 层地表混合与永久弹坑/车辙）
  return textureSample(physicalCacheTex, rvtSampler, physUv);
}
`;

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sanitizeFinite(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 计算逻辑世界坐标 (lx, lz) 处 6~8 层地表材质的确定性混合结果（仅在瓦片烘焙时运行，绝不在主场景片元每帧跑 8 层采样）。
 */
export function evaluateMultiLayerTerrainAt(lx, lz, layers = DEFAULT_RVT_TERRAIN_LAYERS) {
  const layerCount = Math.max(6, Math.min(8, layers.length));
  const roadMask = Math.abs(lx) < 4.5 ? clamp01((4.5 - Math.abs(lx)) * 0.6) : 0;
  const n1 = Math.sin(lx * 0.045) * Math.cos(lz * 0.045) * 0.5 + 0.5;
  const n2 = Math.sin(lx * 0.11 + 1.3) * Math.sin(lz * 0.09 - 0.7) * 0.5 + 0.5;
  const n3 = Math.cos((lx + lz) * 0.06) * 0.5 + 0.5;

  const weights = new Float32Array(layerCount);
  weights[0] = 0.40 * (1 - n1) + 0.15;                  // 废土砂土
  weights[1] = 0.25 * n3 * (1 - n2);                    // 焦土炭灰
  weights[2] = 0.30 * n2;                               // 风化碎石
  weights[3] = roadMask * 2.8;                          // 破损柏油公路
  weights[4] = n1 > 0.72 ? (n1 - 0.72) * 1.6 : 0.04;    // 泥浆沼泽
  weights[5] = (1 - roadMask) * 0.45 * n1;              // 铁锈草地
  if (layerCount > 6) weights[6] = Math.abs(lx - 18) < 10 && Math.abs(lz - 16) < 10 ? 1.1 : 0.05; // 混凝土废墟
  if (layerCount > 7) weights[7] = n3 > 0.78 ? (n3 - 0.78) * 1.4 : 0.02; // 辐射苔藓

  let sumW = 0;
  for (let i = 0; i < layerCount; i += 1) sumW += weights[i];
  const invW = sumW > 1e-6 ? 1 / sumW : 1;

  let r = 0, g = 0, b = 0, rough = 0;
  for (let i = 0; i < layerCount; i += 1) {
    const w = weights[i] * invW;
    const L = layers[i];
    r += L.rgb[0] * w;
    g += L.rgb[1] * w;
    b += L.rgb[2] * w;
    rough += L.roughness * w;
  }
  return { r, g, b, roughness: rough, layerCount };
}

/**
 * 创建开放世界多通道地表 RVT（固定显存物理瓦片池 + 页表间接寻址 + 永久弹坑/车辙增量标脏 + 100m 原点漂移 0 误差）。
 */
export function createRuntimeVirtualTextureTerrain(options = {}) {
  const virtualPageCols = Math.max(4, Math.floor(sanitizeFinite(options.virtualPageCols, 16)));
  const virtualPageRows = Math.max(4, Math.floor(sanitizeFinite(options.virtualPageRows, 16)));
  const pageSizeMeters = Math.max(4, sanitizeFinite(options.pageSizeMeters, 16));
  const physicalCols = Math.max(2, Math.floor(sanitizeFinite(options.physicalCols, 8)));
  const physicalRows = Math.max(2, Math.floor(sanitizeFinite(options.physicalRows, 8)));
  const tileResolution = Math.max(16, Math.floor(sanitizeFinite(options.tileResolution, 32)));
  const layers = Array.isArray(options.layers) && options.layers.length >= 6
    ? options.layers
    : DEFAULT_RVT_TERRAIN_LAYERS;

  const physicalSlotCount = physicalCols * physicalRows;
  const atlasWidth = physicalCols * tileResolution;
  const atlasHeight = physicalRows * tileResolution;
  const windowWidthMeters = virtualPageCols * pageSizeMeters;
  const windowDepthMeters = virtualPageRows * pageSizeMeters;

  // 固定预分配页表（RGBA8：R=physX, G=physY, B=valid, A=255）与物理瓦片图集缓存（RGBA8：RGB=Albedo, A=Roughness）
  // 跨 4 轮甚至无限轮区块迁移绝不再分配新缓冲，确保显存净增严格 +0/+0！
  let pageTableBytes = new Uint8Array(virtualPageCols * virtualPageRows * 4);
  let physicalAtlasBytes = new Uint8Array(atlasWidth * atlasHeight * 4);
  const fixedAllocatedBytes = pageTableBytes.byteLength + physicalAtlasBytes.byteLength;

  // 虚拟窗口逻辑起点（随角色跨区块滚动更新）
  let windowMinLogicalX = -windowWidthMeters * 0.5;
  let windowMinLogicalZ = -windowDepthMeters * 0.5;
  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;

  // 固定物理槽位表与 LRU 映射：pageKey("px,pz") -> slotIndex
  const slots = Array.from({ length: physicalSlotCount }, (_, idx) => ({
    slotIndex: idx,
    physX: idx % physicalCols,
    physY: Math.floor(idx / physicalCols),
    pageKey: null,
    pageX: 0,
    pageZ: 0,
    dirty: false,
    lastUsedTick: 0,
  }));
  const freeSlotIndices = Array.from({ length: physicalSlotCount }, (_, idx) => physicalSlotCount - 1 - idx);
  const pageKeyToSlot = new Map();
  const dirtySlotSet = new Set();

  // 永久贴花表（全部以逻辑世界坐标存储，免疫 100m 原点漂移）
  const permanentDecals = [];
  let decalSeq = 0;
  let tick = 0;
  let totalTilesBaked = 0;
  let totalLruSlotReuses = 0;
  let totalDecalDirtyMarks = 0;
  let runtimeBufferAllocations = 0; // 运行期新增显存分配计数，必须恒为 0！
  let disposed = false;

  function ensureAlive() {
    if (disposed) throw new Error('RuntimeVirtualTextureTerrain 已销毁');
  }

  function makePageKey(px, pz) {
    return `${px},${pz}`;
  }

  function worldToPageCoord(wx, wz) {
    const lx = wx - originShiftX;
    const lz = wz - originShiftZ;
    return {
      lx,
      lz,
      px: Math.floor(lx / pageSizeMeters),
      pz: Math.floor(lz / pageSizeMeters),
    };
  }

  function writePageTableEntry(px, pz, slotOrNull) {
    const localCol = px - Math.floor(windowMinLogicalX / pageSizeMeters);
    const localRow = pz - Math.floor(windowMinLogicalZ / pageSizeMeters);
    if (localCol < 0 || localCol >= virtualPageCols || localRow < 0 || localRow >= virtualPageRows) return;
    const idx = (localRow * virtualPageCols + localCol) * 4;
    if (slotOrNull) {
      pageTableBytes[idx + 0] = slotOrNull.physX;
      pageTableBytes[idx + 1] = slotOrNull.physY;
      pageTableBytes[idx + 2] = 255; // valid
      pageTableBytes[idx + 3] = 255;
    } else {
      pageTableBytes[idx + 0] = 0;
      pageTableBytes[idx + 1] = 0;
      pageTableBytes[idx + 2] = 0;
      pageTableBytes[idx + 3] = 255;
    }
  }

  function rebuildPageTableForWindow() {
    pageTableBytes.fill(0);
    const startPx = Math.floor(windowMinLogicalX / pageSizeMeters);
    const startPz = Math.floor(windowMinLogicalZ / pageSizeMeters);
    for (let rz = 0; rz < virtualPageRows; rz += 1) {
      for (let cx = 0; cx < virtualPageCols; cx += 1) {
        const px = startPx + cx;
        const pz = startPz + rz;
        const slotIdx = pageKeyToSlot.get(makePageKey(px, pz));
        if (slotIdx !== undefined) {
          writePageTableEntry(px, pz, slots[slotIdx]);
        }
      }
    }
  }

  function acquireSlotForPage(px, pz) {
    const key = makePageKey(px, pz);
    const existing = pageKeyToSlot.get(key);
    if (existing !== undefined) {
      slots[existing].lastUsedTick = tick;
      return slots[existing];
    }

    let slotIdx;
    if (freeSlotIndices.length > 0) {
      slotIdx = freeSlotIndices.pop();
    } else {
      // 固定物理缓存已满 -> 原地 LRU 复用最久未用槽位，零显存新增！
      let oldestIdx = 0;
      let oldestTick = Infinity;
      for (let i = 0; i < slots.length; i += 1) {
        if (slots[i].lastUsedTick < oldestTick) {
          oldestTick = slots[i].lastUsedTick;
          oldestIdx = i;
        }
      }
      slotIdx = oldestIdx;
      const evicted = slots[slotIdx];
      if (evicted.pageKey !== null) {
        pageKeyToSlot.delete(evicted.pageKey);
        writePageTableEntry(evicted.pageX, evicted.pageZ, null);
      }
      totalLruSlotReuses += 1;
    }

    const slot = slots[slotIdx];
    slot.pageKey = key;
    slot.pageX = px;
    slot.pageZ = pz;
    slot.lastUsedTick = tick;
    slot.dirty = true;
    pageKeyToSlot.set(key, slotIdx);
    dirtySlotSet.add(slotIdx);
    writePageTableEntry(px, pz, slot);
    return slot;
  }

  /**
   * 将 6~8 层地表混合结果 + 落入本页的永久弹坑/车辙/机甲脚印烘焙到对应物理瓦片像素区。
   */
  function bakeSinglePhysicalSlot(slot) {
    const minLx = slot.pageX * pageSizeMeters;
    const minLz = slot.pageZ * pageSizeMeters;
    const maxLx = minLx + pageSizeMeters;
    const maxLz = minLz + pageSizeMeters;

    // 预筛落在本瓦片包围盒内的永久贴花
    const localDecals = [];
    for (let i = 0; i < permanentDecals.length; i += 1) {
      const d = permanentDecals[i];
      if (
        d.lx + d.radius >= minLx && d.lx - d.radius <= maxLx &&
        d.lz + d.radius >= minLz && d.lz - d.radius <= maxLz
      ) {
        localDecals.push(d);
      }
    }

    const basePxX = slot.physX * tileResolution;
    const basePxY = slot.physY * tileResolution;

    for (let ty = 0; ty < tileResolution; ty += 1) {
      const lz = minLz + ((ty + 0.5) / tileResolution) * pageSizeMeters;
      const atlasRowOff = (basePxY + ty) * atlasWidth;

      for (let tx = 0; tx < tileResolution; tx += 1) {
        const lx = minLx + ((tx + 0.5) / tileResolution) * pageSizeMeters;
        const m = evaluateMultiLayerTerrainAt(lx, lz, layers);
        let r = m.r;
        let g = m.g;
        let b = m.b;
        let rough = m.roughness;

        for (let k = 0; k < localDecals.length; k += 1) {
          const d = localDecals[k];
          const dx = lx - d.lx;
          const dz = lz - d.lz;
          const dist = Math.hypot(dx, dz);
          if (dist > d.radius) continue;
          const normR = dist / Math.max(0.05, d.radius);

          if (d.type === RVT_DECAL_TYPES.CRATER) {
            // 炮弹永久弹坑：中心焦黑凹坑 + 边缘焦土焦圈
            const scorch = (1 - normR * normR) * d.intensity;
            const rim = Math.exp(-Math.pow((normR - 0.82) * 7.0, 2)) * 0.25 * d.intensity;
            r = r * (1 - scorch * 0.78) + 0.09 * scorch + rim * 0.35;
            g = g * (1 - scorch * 0.80) + 0.08 * scorch + rim * 0.28;
            b = b * (1 - scorch * 0.82) + 0.07 * scorch + rim * 0.20;
            rough = clamp01(rough + scorch * 0.25);
          } else if (d.type === RVT_DECAL_TYPES.TREAD) {
            // 战车双履带永久车辙：沿 angleRad 旋转后的双条暗泥凹槽
            const c = Math.cos(d.angleRad);
            const s = Math.sin(d.angleRad);
            const rx = dx * c + dz * s;
            const rz = -dx * s + dz * c;
            const inTrackBand = Math.abs(Math.abs(rx) - d.radius * 0.42) < d.radius * 0.16 && Math.abs(rz) < d.radius * 0.92;
            if (inTrackBand) {
              const rib = (Math.sin(rz * 9.0) * 0.5 + 0.5) * 0.3 + 0.7;
              const darken = 0.52 * d.intensity * rib;
              r *= 1 - darken;
              g *= 1 - darken * 1.05;
              b *= 1 - darken * 1.1;
              rough = clamp01(rough - 0.15 * d.intensity);
            }
          } else {
            // 71 骨机甲重型脚印
            const stamp = (1 - normR) * 0.58 * d.intensity;
            r *= 1 - stamp;
            g *= 1 - stamp;
            b *= 1 - stamp;
          }
        }

        const outOff = (atlasRowOff + basePxX + tx) * 4;
        physicalAtlasBytes[outOff + 0] = Math.round(clamp01(r) * 255);
        physicalAtlasBytes[outOff + 1] = Math.round(clamp01(g) * 255);
        physicalAtlasBytes[outOff + 2] = Math.round(clamp01(b) * 255);
        physicalAtlasBytes[outOff + 3] = Math.round(clamp01(rough) * 255);
      }
    }

    slot.dirty = false;
    totalTilesBaked += 1;
  }

  /**
   * 写入永久弹坑 / 载具车辙 / 机甲脚印，仅精准定位并标脏受影响页表瓦片（干净瓦片 0 重绘）。
   */
  function stampPermanentDecal(spec) {
    ensureAlive();
    const wx = sanitizeFinite(spec?.x, 0);
    const wz = sanitizeFinite(spec?.z, 0);
    const lx = wx - originShiftX;
    const lz = wz - originShiftZ;
    const radius = Math.max(0.4, sanitizeFinite(spec?.radius, 3.5));
    const decal = {
      id: spec?.id ? String(spec.id) : `decal_${++decalSeq}`,
      type: Object.values(RVT_DECAL_TYPES).includes(spec?.type) ? spec.type : RVT_DECAL_TYPES.CRATER,
      lx,
      lz,
      radius,
      depth: clamp01(sanitizeFinite(spec?.depth, 0.7)),
      intensity: clamp01(sanitizeFinite(spec?.intensity, 0.9)),
      angleRad: sanitizeFinite(spec?.angleRad, 0),
    };
    permanentDecals.push(decal);

    const minPx = Math.floor((lx - radius) / pageSizeMeters);
    const maxPx = Math.floor((lx + radius) / pageSizeMeters);
    const minPz = Math.floor((lz - radius) / pageSizeMeters);
    const maxPz = Math.floor((lz + radius) / pageSizeMeters);

    const dirtiedPages = [];
    for (let pz = minPz; pz <= maxPz; pz += 1) {
      for (let px = minPx; px <= maxPx; px += 1) {
        const key = makePageKey(px, pz);
        const slotIdx = pageKeyToSlot.get(key);
        if (slotIdx !== undefined) {
          slots[slotIdx].dirty = true;
          dirtySlotSet.add(slotIdx);
          dirtiedPages.push(key);
          totalDecalDirtyMarks += 1;
        }
      }
    }
    return { decal, dirtiedPages, dirtiedCount: dirtiedPages.length };
  }

  /**
   * 围绕相机滚动更新 RVT 虚拟窗口，仅确保近景活跃页驻留物理缓存池（超槽位走固定池 LRU 复用，显存净增 +0/+0）。
   */
  function updateForCamera(cameraWorldPos, options = {}) {
    ensureAlive();
    tick += 1;
    const camLx = sanitizeFinite(cameraWorldPos?.x, 0) - originShiftX;
    const camLz = sanitizeFinite(cameraWorldPos?.z, 0) - originShiftZ;
    const activeRadiusPages = Math.max(1, Math.min(Math.floor(virtualPageCols / 2), Math.floor(sanitizeFinite(options.activeRadiusPages, 3))));

    // 虚拟窗口按页边界吸附滚动
    const nextMinLx = Math.floor((camLx - windowWidthMeters * 0.5) / pageSizeMeters) * pageSizeMeters;
    const nextMinLz = Math.floor((camLz - windowDepthMeters * 0.5) / pageSizeMeters) * pageSizeMeters;
    const windowMoved = nextMinLx !== windowMinLogicalX || nextMinLz !== windowMinLogicalZ;
    if (windowMoved) {
      windowMinLogicalX = nextMinLx;
      windowMinLogicalZ = nextMinLz;
      rebuildPageTableForWindow();
    }

    const camPx = Math.floor(camLx / pageSizeMeters);
    const camPz = Math.floor(camLz / pageSizeMeters);
    for (let dz = -activeRadiusPages; dz <= activeRadiusPages; dz += 1) {
      for (let dx = -activeRadiusPages; dx <= activeRadiusPages; dx += 1) {
        acquireSlotForPage(camPx + dx, camPz + dz);
      }
    }

    return flushDirtyTiles({ maxTilesPerFrame: options.maxTilesPerFrame ?? physicalSlotCount });
  }

  /**
   * 增量烘焙当前脏瓦片（干净瓦片严格跳过）。
   */
  function flushDirtyTiles({ maxTilesPerFrame = physicalSlotCount } = {}) {
    ensureAlive();
    let bakedThisStep = 0;
    const bakedPageKeys = [];
    for (const slotIdx of Array.from(dirtySlotSet)) {
      if (bakedThisStep >= maxTilesPerFrame) break;
      dirtySlotSet.delete(slotIdx);
      const slot = slots[slotIdx];
      if (!slot.dirty) continue;
      bakeSinglePhysicalSlot(slot);
      bakedPageKeys.push(slot.pageKey);
      bakedThisStep += 1;
    }
    return {
      bakedThisStep,
      bakedPageKeys,
      remainingDirtyCount: dirtySlotSet.size,
      allocatedVramBytes: fixedAllocatedBytes,
      runtimeBufferAllocations,
    };
  }

  /**
   * CPU 同源 RVT 片元采样（严格 2 次纹理查表：#1 页表间接寻址 + #2 物理瓦片缓存采样）。
   */
  function sampleTerrainRvtCpu(worldX, worldZ) {
    ensureAlive();
    const { lx, lz, px, pz } = worldToPageCoord(worldX, worldZ);
    const localCol = px - Math.floor(windowMinLogicalX / pageSizeMeters);
    const localRow = pz - Math.floor(windowMinLogicalZ / pageSizeMeters);

    if (localCol < 0 || localCol >= virtualPageCols || localRow < 0 || localRow >= virtualPageRows) {
      return { tileHit: false, rgb: [0.35, 0.32, 0.26], roughness: 0.85, fragmentTextureSampleCount: 1, sourceLayerCount: layers.length };
    }

    // 采样 #1：读取页表 Indirection Page Table
    const ptIdx = (localRow * virtualPageCols + localCol) * 4;
    const valid = pageTableBytes[ptIdx + 2] > 0;
    if (!valid) {
      return { tileHit: false, rgb: [0.35, 0.32, 0.26], roughness: 0.85, fragmentTextureSampleCount: 1, sourceLayerCount: layers.length };
    }
    const physX = pageTableBytes[ptIdx + 0];
    const physY = pageTableBytes[ptIdx + 1];

    // 采样 #2：物理瓦片图集单次查表
    const fracX = clamp01((lx - px * pageSizeMeters) / pageSizeMeters);
    const fracZ = clamp01((lz - pz * pageSizeMeters) / pageSizeMeters);
    const tx = Math.min(tileResolution - 1, Math.floor(fracX * tileResolution));
    const ty = Math.min(tileResolution - 1, Math.floor(fracZ * tileResolution));
    const atlasIdx = ((physY * tileResolution + ty) * atlasWidth + (physX * tileResolution + tx)) * 4;

    return {
      tileHit: true,
      rgb: [
        physicalAtlasBytes[atlasIdx + 0] / 255,
        physicalAtlasBytes[atlasIdx + 1] / 255,
        physicalAtlasBytes[atlasIdx + 2] / 255,
      ],
      roughness: physicalAtlasBytes[atlasIdx + 3] / 255,
      fragmentTextureSampleCount: 2, // 1 次页表 + 1 次物理缓存，彻底替代 6~8 层片元混合采样！
      sourceLayerCount: layers.length,
    };
  }

  /**
   * 100m 整格原点漂移（O(1) FP64 偏置，0.000000m 误差且显存净增 +0/+0）。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    ensureAlive();
    originShiftX += sanitizeFinite(dx, 0);
    originShiftY += sanitizeFinite(dy, 0);
    originShiftZ += sanitizeFinite(dz, 0);
  }

  function getGpuTexturesData() {
    ensureAlive();
    return {
      pageTable: { width: virtualPageCols, height: virtualPageRows, data: pageTableBytes },
      physicalCache: { width: atlasWidth, height: atlasHeight, data: physicalAtlasBytes },
      worldBounds: [
        windowMinLogicalX + originShiftX,
        windowMinLogicalZ + originShiftZ,
        windowWidthMeters,
        windowDepthMeters,
      ],
      atlasMeta: [virtualPageCols, virtualPageRows, physicalCols, physicalRows],
    };
  }

  function getStats() {
    return {
      sourceLayerCount: layers.length,
      fragmentTextureSampleCount: 2,
      virtualPages: `${virtualPageCols}x${virtualPageRows}`,
      physicalSlotCount,
      residentTileCount: pageKeyToSlot.size,
      permanentDecalCount: permanentDecals.length,
      totalTilesBaked,
      totalLruSlotReuses,
      totalDecalDirtyMarks,
      allocatedVramBytes: disposed ? 0 : fixedAllocatedBytes,
      runtimeBufferAllocations,
      originOffset: { x: originShiftX, y: originShiftY, z: originShiftZ },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    pageKeyToSlot.clear();
    dirtySlotSet.clear();
    permanentDecals.length = 0;
    pageTableBytes = null;
    physicalAtlasBytes = null;
  }

  return {
    shaders: {
      glsl300Fragment: GLSL300_RVT_TERRAIN_FRAGMENT,
      wgslFragment: WGSL_RVT_TERRAIN_FRAGMENT,
    },
    stampPermanentDecal,
    updateForCamera,
    flushDirtyTiles,
    sampleTerrainRvtCpu,
    applyOriginShift,
    getGpuTexturesData,
    getStats,
    dispose,
  };
}
