// FtCrestClipmapGrid.js — FTWater 2.0 Crest 动态同心环 Clipmap 无限海面网格与零裂缝 LOD Morph（决策 #136 Wave 2 · <=260L）。
// 核心契约：6~8 层同心环动态 LOD（步长 baseStep * 2^k）+ 内环 4 格平滑对齐垫层 + 外环 [H-10..H-1] 2x 奇偶吸附 LOD Morph（0.000000m 零裂缝）+ FP64 原点漂移不变性。

export const DEFAULT_CREST_CLIPMAP_CONFIG = Object.freeze({
  ringCount: 7,
  halfCells: 32,
  baseStepMeters: 0.35,
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function sanitizeRingConfig(raw = {}) {
  const ringCount = clamp(Math.trunc(Number(raw.ringCount) || 7), 2, 10);
  const rawHalf = clamp(Math.trunc(Number(raw.halfCells) || 32), 16, 64);
  const halfCells = Math.max(16, Math.round(rawHalf / 4) * 4);
  const baseStepMeters = Math.max(0.05, Number(raw.baseStepMeters) || 0.35);
  return { ringCount, halfCells, baseStepMeters };
}

/** 构建单份静态不可变 Crest 同心环网格拓扑（position=[gridU, ringIndex, gridV]，1 DrawCall 覆盖千米级海面）。 */
export function buildCrestClipmapGeometryData(rawConfig = {}) {
  const { ringCount, halfCells, baseStepMeters } = sanitizeRingConfig(rawConfig);
  const innerHalf = halfCells >> 1;
  const sideVerts = halfCells * 2 + 1;
  const posList = [];
  const uvList = [];
  const idxList = [];
  const ringRanges = [];

  for (let ring = 0; ring < ringCount; ring += 1) {
    const vertMap = new Int32Array(sideVerts * sideVerts).fill(-1);
    const ringVertStart = posList.length / 3;
    const ringIdxStart = idxList.length;

    for (let iz = -halfCells; iz <= halfCells; iz += 1) {
      for (let ix = -halfCells; ix <= halfCells; ix += 1) {
        if (ring > 0 && Math.abs(ix) < innerHalf && Math.abs(iz) < innerHalf) continue;
        const vIdx = posList.length / 3;
        vertMap[(iz + halfCells) * sideVerts + (ix + halfCells)] = vIdx;
        posList.push(ix, ring, iz);
        uvList.push((ix + halfCells) / (halfCells * 2), (iz + halfCells) / (halfCells * 2));
      }
    }

    for (let iz = -halfCells; iz < halfCells; iz += 1) {
      for (let ix = -halfCells; ix < halfCells; ix += 1) {
        if (ring > 0 && ix >= -innerHalf && ix < innerHalf && iz >= -innerHalf && iz < innerHalf) continue;
        const r0 = (iz + halfCells) * sideVerts + (ix + halfCells);
        const r1 = r0 + sideVerts;
        idxList.push(vertMap[r0], vertMap[r1], vertMap[r0 + 1], vertMap[r0 + 1], vertMap[r1], vertMap[r1 + 1]);
      }
    }

    const stepMeters = baseStepMeters * (2 ** ring);
    ringRanges.push({
      ring,
      stepMeters,
      extentMeters: halfCells * stepMeters,
      vertexStart: ringVertStart,
      vertexCount: posList.length / 3 - ringVertStart,
      indexStart: ringIdxStart,
      triangleCount: (idxList.length - ringIdxStart) / 3,
    });
  }

  return {
    positions: new Float32Array(posList),
    uvs: new Float32Array(uvList),
    indices: new Uint32Array(idxList),
    vertexCount: posList.length / 3,
    triangleCount: idxList.length / 3,
    ringCount,
    halfCells,
    innerHalf,
    baseStepMeters,
    maxExtentMeters: halfCells * baseStepMeters * (2 ** (ringCount - 1)),
    ringRanges,
  };
}

/** 计算每一层环的 2*step_k 世界网格吸附中心（FP64 全局相位不变，输出局部空间 vec4: [currX, currZ, prevX, prevZ]）。 */
export function computeCrestRingCentersInto(camLocalX, camLocalZ, originAccumX, originAccumZ, rawConfig, outVec4Array) {
  const { ringCount, baseStepMeters } = sanitizeRingConfig(rawConfig);
  const dst = outVec4Array || new Float32Array(ringCount * 4);
  const ox = Number(originAccumX) || 0;
  const oz = Number(originAccumZ) || 0;
  const globalCamX = (Number(camLocalX) || 0) - ox;
  const globalCamZ = (Number(camLocalZ) || 0) - oz;

  let prevX = 0;
  let prevZ = 0;
  for (let k = 0; k < ringCount; k += 1) {
    const snap = baseStepMeters * (2 ** k) * 2;
    const localX = Math.round(globalCamX / snap) * snap + ox;
    const localZ = Math.round(globalCamZ / snap) * snap + oz;
    const base = k * 4;
    dst[base] = localX;
    dst[base + 1] = localZ;
    dst[base + 2] = k === 0 ? localX : prevX;
    dst[base + 3] = k === 0 ? localZ : prevZ;
    prevX = localX;
    prevZ = localZ;
  }
  return dst;
}

/** CPU 同源 Crest Clipmap 顶点求值器（用于零裂缝边界证明与 FP64 原点漂移不变量单测）。 */
export function evaluateCrestClipmapVertexCpu(gridU, gridV, ringIndex, ringCentersVec4, camLocalX, camLocalZ, rawConfig = {}) {
  const { ringCount, halfCells, baseStepMeters } = sanitizeRingConfig(rawConfig);
  const k = clamp(Math.trunc(ringIndex), 0, ringCount - 1);
  const step = baseStepMeters * (2 ** k);
  const b = k * 4;
  const currX = ringCentersVec4[b];
  const currZ = ringCentersVec4[b + 1];
  const rCheb = Math.max(Math.abs(gridU), Math.abs(gridV));
  const innerBlend = k === 0 ? 1.0 : clamp((rCheb - halfCells * 0.5) / 4.0, 0.0, 1.0);
  const centerX = ringCentersVec4[b + 2] + (currX - ringCentersVec4[b + 2]) * innerBlend;
  const centerZ = ringCentersVec4[b + 3] + (currZ - ringCentersVec4[b + 3]) * innerBlend;
  const camOffU = clamp(((Number(camLocalX) || 0) - currX) / step, -1.0, 1.0);
  const camOffV = clamp(((Number(camLocalZ) || 0) - currZ) / step, -1.0, 1.0);
  const distCheb = Math.max(Math.abs(gridU - camOffU), Math.abs(gridV - camOffV));
  const morphAlpha = k === ringCount - 1 ? 0.0 : smoothstep(halfCells - 10.0, halfCells - 1.0, distCheb);
  const morphedU = gridU - morphAlpha * (gridU - 2.0 * Math.floor(gridU * 0.5));
  const morphedV = gridV - morphAlpha * (gridV - 2.0 * Math.floor(gridV * 0.5));
  return { localX: centerX + morphedU * step, localZ: centerZ + morphedV * step, morphAlpha, innerBlend, stepMeters: step };
}

export const GLSL300_CREST_CLIPMAP_SNIPPET = /* glsl */ `
vec3 ftEvaluateCrestClipmapXZ(vec3 gridPosRing, vec4 ringCenter, vec2 cameraLocalXZ, vec4 clipParams) {
  float gridU = gridPosRing.x;
  float k = clamp(floor(gridPosRing.y + 0.5), 0.0, clipParams.z - 1.0);
  float gridV = gridPosRing.z;
  float stepM = clipParams.x * exp2(k);
  float halfCells = clipParams.y;
  float rCheb = max(abs(gridU), abs(gridV));
  float innerBlend = k < 0.5 ? 1.0 : clamp((rCheb - halfCells * 0.5) * 0.25, 0.0, 1.0);
  vec2 centerXZ = mix(ringCenter.zw, ringCenter.xy, innerBlend);
  vec2 camOff = clamp((cameraLocalXZ - ringCenter.xy) / stepM, vec2(-1.0), vec2(1.0));
  float distCheb = max(abs(gridU - camOff.x), abs(gridV - camOff.y));
  float morphAlpha = (k >= clipParams.z - 1.5) ? 0.0 : smoothstep(halfCells - 10.0, halfCells - 1.0, distCheb);
  vec2 morphedUV = vec2(gridU, gridV) - morphAlpha * (vec2(gridU, gridV) - 2.0 * floor(vec2(gridU, gridV) * 0.5));
  return vec3(centerXZ.x + morphedUV.x * stepM, morphAlpha, centerXZ.y + morphedUV.y * stepM);
}
`;

export const WGSL_CREST_CLIPMAP_SNIPPET = /* wgsl */ `
fn ftEvaluateCrestClipmapXZ(gridPosRing: vec3<f32>, ringCenter: vec4<f32>, cameraLocalXZ: vec2<f32>, clipParams: vec4<f32>) -> vec3<f32> {
  let gridU = gridPosRing.x;
  let k = clamp(floor(gridPosRing.y + 0.5), 0.0, clipParams.z - 1.0);
  let gridV = gridPosRing.z;
  let stepM = clipParams.x * exp2(k);
  let halfCells = clipParams.y;
  let rCheb = max(abs(gridU), abs(gridV));
  let innerBlend = select(clamp((rCheb - halfCells * 0.5) * 0.25, 0.0, 1.0), 1.0, k < 0.5);
  let centerXZ = mix(ringCenter.zw, ringCenter.xy, innerBlend);
  let camOff = clamp((cameraLocalXZ - ringCenter.xy) / stepM, vec2<f32>(-1.0), vec2<f32>(1.0));
  let distCheb = max(abs(gridU - camOff.x), abs(gridV - camOff.y));
  let morphAlpha = select(smoothstep(halfCells - 10.0, halfCells - 1.0, distCheb), 0.0, k >= clipParams.z - 1.5);
  let morphedUV = vec2<f32>(gridU, gridV) - morphAlpha * (vec2<f32>(gridU, gridV) - 2.0 * floor(vec2<f32>(gridU, gridV) * 0.5));
  return vec3<f32>(centerXZ.x + morphedUV.x * stepM, morphAlpha, centerXZ.y + morphedUV.y * stepM);
}
`;

/** 创建带状态与 FP64 原点漂移追踪的 Crest 同心环 Clipmap 控制器。 */
export function createFtCrestClipmapGrid(rawConfig = {}) {
  const cfg = sanitizeRingConfig(rawConfig);
  const geometryData = buildCrestClipmapGeometryData(cfg);
  const ringCentersF64 = new Float64Array(10 * 4);
  const ringCenters = new Float32Array(10 * 4);
  let originAccumX = 0, originAccumY = 0, originAccumZ = 0;
  let camLocalX = 0, camLocalZ = 0, disposed = false;

  function syncCenters() {
    computeCrestRingCentersInto(camLocalX, camLocalZ, originAccumX, originAccumZ, cfg, ringCentersF64);
    for (let i = 0; i < ringCenters.length; i += 1) ringCenters[i] = ringCentersF64[i];
    return ringCenters;
  }
  syncCenters();

  function updateCamera(nextCamLocalX, nextCamLocalZ) {
    if (disposed) return ringCenters;
    camLocalX = Number(nextCamLocalX) || 0;
    camLocalZ = Number(nextCamLocalZ) || 0;
    return syncCenters();
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = Number(dx) || 0, sy = Number(dy) || 0, sz = Number(dz) || 0;
    originAccumX += sx; originAccumY += sy; originAccumZ += sz;
    camLocalX += sx; camLocalZ += sz;
    syncCenters();
  }

  function evaluateVertexIndexWorld(vertexIndex) {
    const b = vertexIndex * 3;
    const res = evaluateCrestClipmapVertexCpu(
      geometryData.positions[b], geometryData.positions[b + 2], geometryData.positions[b + 1],
      ringCentersF64, camLocalX, camLocalZ, cfg
    );
    return { ...res, globalX: res.localX - originAccumX, globalZ: res.localZ - originAccumZ, localY: originAccumY };
  }

  return {
    config: cfg,
    geometryData,
    ringCenters,
    updateCamera,
    applyOriginShift,
    evaluateVertexIndexWorld,
    getOriginAccum: () => [originAccumX, originAccumY, originAccumZ],
    getDiagnostics: () => ({
      ringCount: cfg.ringCount,
      halfCells: cfg.halfCells,
      baseStepMeters: cfg.baseStepMeters,
      maxExtentMeters: geometryData.maxExtentMeters,
      vertexCount: geometryData.vertexCount,
      triangleCount: geometryData.triangleCount,
      originAccum: [originAccumX, originAccumY, originAccumZ],
      disposed,
    }),
    dispose() { disposed = true; },
  };
}
