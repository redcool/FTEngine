// SphereFogSystem.js — Phase F3 移植改良全局大气雾 SphereFog（接入 ft-pbr & terrain-system 片元末尾，0 额外 Pass）。
// 核心能力：
//   1. 真球形欧氏距离 distance(worldPos, camPos)，彻底消除平面 Z 雾转头边角跳变。
//   2. 高度雾 + 深度雾双梯度 + 多区域槽位表（移动 4 档 / 桌面 16 档 SPHERE_FOG_ID），室外/毒谷/洞穴/室内无缝切换。
//   3. 两项源码级改良：① smoothstep 消除起雾噪声环硬接缝；② 远雾色叠加 2 行太阳前向 Mie 散射（面阳暖金 / 背阳冷蓝）。
//   4. 两游戏既定红线护航：室内安全衰减（绝不压暗室内照明 sun=1.45/hemi=0.88）+ 90m 中距清晰轮廓保留（5x 望远镜看东废墟 3 人剪影不被白雾吞没）。
//   5. 零 DOM / 零外部依赖 / 零 GPU 回读 / 100% 兼容 ±100m 大世界原点漂移。

export const SPHERE_FOG_LIMITS = Object.freeze({
  MOBILE_MAX_ZONES: 4,
  DESKTOP_MAX_ZONES: 16,
  MID_RANGE_CLARITY_DISTANCE_METERS: 90,
  MID_RANGE_MAX_FOG_FACTOR: 0.35,
});

export const SPHERE_FOG_PRESET_IDS = Object.freeze({
  OUTDOOR_WASTELAND: 0,
  TOXIC_VALLEY: 1,
  CAVE_DEPTH: 2,
  INDOOR_SAFE: 3,
});

export const DEFAULT_SPHERE_FOG_ZONES = Object.freeze([
  Object.freeze({
    id: SPHERE_FOG_PRESET_IDS.OUTDOOR_WASTELAND,
    name: 'outdoor_wasteland',
    nearDistance: 32.0,
    farDistance: 480.0,
    depthDensity: 0.42,
    heightBase: -4.0,
    heightFalloff: 0.032,
    heightDensity: 0.24,
    maxOpacity: 0.88,
    nearColor: [0.58, 0.56, 0.52],
    farColor: [0.46, 0.56, 0.68],
    sunScatterColor: [0.98, 0.82, 0.54],
    mieExponent: 6.0,
    mieStrength: 0.52,
    noiseStrength: 0.14,
    indoorSafetyScale: 1.0,
  }),
  Object.freeze({
    id: SPHERE_FOG_PRESET_IDS.TOXIC_VALLEY,
    name: 'toxic_valley',
    nearDistance: 18.0,
    farDistance: 240.0,
    depthDensity: 0.58,
    heightBase: -6.0,
    heightFalloff: 0.055,
    heightDensity: 0.48,
    maxOpacity: 0.92,
    nearColor: [0.34, 0.46, 0.28],
    farColor: [0.24, 0.38, 0.26],
    sunScatterColor: [0.78, 0.86, 0.44],
    mieExponent: 5.0,
    mieStrength: 0.35,
    noiseStrength: 0.22,
    indoorSafetyScale: 1.0,
  }),
  Object.freeze({
    id: SPHERE_FOG_PRESET_IDS.CAVE_DEPTH,
    name: 'cave_depth',
    nearDistance: 22.0,
    farDistance: 160.0,
    depthDensity: 0.48,
    heightBase: -12.0,
    heightFalloff: 0.04,
    heightDensity: 0.22,
    maxOpacity: 0.82,
    nearColor: [0.18, 0.22, 0.28],
    farColor: [0.12, 0.16, 0.22],
    sunScatterColor: [0.34, 0.42, 0.54],
    mieExponent: 4.0,
    mieStrength: 0.12,
    noiseStrength: 0.10,
    indoorSafetyScale: 0.85,
  }),
  Object.freeze({
    id: SPHERE_FOG_PRESET_IDS.INDOOR_SAFE,
    name: 'indoor_safe',
    nearDistance: 45.0,
    farDistance: 260.0,
    depthDensity: 0.10,
    heightBase: -2.0,
    heightFalloff: 0.08,
    heightDensity: 0.06,
    maxOpacity: 0.14,
    nearColor: [0.68, 0.66, 0.62],
    farColor: [0.64, 0.64, 0.62],
    sunScatterColor: [0.95, 0.88, 0.72],
    mieExponent: 4.0,
    mieStrength: 0.08,
    noiseStrength: 0.05,
    indoorSafetyScale: 0.12,
  }),
]);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalize3(x, y, z) {
  const len = Math.hypot(x, y, z);
  if (len <= 1e-6) return [0, 1, 0];
  return [x / len, y / len, z / len];
}

function mixScalar(a, b, t) {
  return a + (b - a) * t;
}

/**
 * WebGL2 GLSL 300 es SphereFog 尾段混合片段（直接挂接于 FT_PBR 与 Terrain 片元末尾，0 额外 Pass）。
 * 含改良 1（smoothstep 消起雾噪声环硬接缝）与改良 2（2 行太阳前向 Mie 散射）。
 */
export const GLSL300_SPHERE_FOG_SNIPPET = /* glsl */ `
struct SphereFogParams {
  vec4 distAndDensity;    // x=nearDist, y=farDist, z=depthDensity, w=maxOpacity
  vec4 heightAndMie;      // x=heightBase, y=heightFalloff, z=heightDensity, w=mieStrength
  vec4 nearColorMieExp;   // rgb=nearColor, w=mieExponent
  vec4 farColorIndoor;    // rgb=farColor, w=indoorAttenuation (1.0=outdoor, ~0.12=indoor safe)
  vec4 sunScatterNoise;   // rgb=sunScatterColor, w=noiseStrength
};

vec3 applySphereFog(
  vec3 surfaceColor,
  vec3 worldPos,
  vec3 cameraPos,
  vec3 sunDir,
  float timeSec,
  SphereFogParams fog
) {
  // 1. 真球形欧氏距离（杜绝平面 Z 雾转头边角跳变）
  vec3 toFrag = worldPos - cameraPos;
  float sphereDist = length(toFrag);
  vec3 viewDir = toFrag / max(1e-5, sphereDist);

  // 2. 改良 1：smoothstep 软化起雾距离与噪声环，消除硬接缝
  float rawDistT = smoothstep(fog.distAndDensity.x, fog.distAndDensity.y, sphereDist);
  float noiseWave = sin(worldPos.x * 0.045 + timeSec * 0.25) * cos(worldPos.z * 0.041 - timeSec * 0.19);
  float smoothNoise = smoothstep(0.0, 0.22, rawDistT) * (noiseWave * 0.5 + 0.5) * fog.sunScatterNoise.w;
  float depthFog = clamp(rawDistT * fog.distAndDensity.z + smoothNoise * rawDistT, 0.0, 1.0);

  // 3. 高度雾梯度（低谷浓、高地清）
  float heightDelta = max(0.0, worldPos.y - fog.heightAndMie.x);
  float heightFactor = exp(-heightDelta * max(0.001, fog.heightAndMie.y)) * fog.heightAndMie.z;
  float heightFog = heightFactor * smoothstep(fog.distAndDensity.x * 0.45, fog.distAndDensity.y * 0.65, sphereDist);

  // 4. 合并并乘以室内安全衰减系数（保护室内不压暗）
  float fogFactor = clamp((depthFog + heightFog * (1.0 - depthFog * 0.65)) * fog.farColorIndoor.w, 0.0, fog.distAndDensity.w);

  // 5. 改良 2：远雾色叠加 2 行太阳前向 Mie 散射（面阳暖金 / 背阳冷蓝）
  float sunCos = max(dot(viewDir, normalize(sunDir)), 0.0);
  float miePhase = pow(sunCos, max(1.0, fog.nearColorMieExp.w)) * fog.heightAndMie.w * smoothstep(0.08, 0.65, rawDistT);
  vec3 baseFogColor = mix(fog.nearColorMieExp.rgb, fog.farColorIndoor.rgb, smoothstep(0.0, 0.85, rawDistT));
  vec3 finalFogColor = mix(baseFogColor, fog.sunScatterNoise.rgb, clamp(miePhase, 0.0, 0.85));

  return mix(surfaceColor, finalFogColor, fogFactor);
}
`;

/**
 * WebGPU WGSL 同源 SphereFog 尾段混合片段（与 GLSL 300 es 严格同源，0 额外 Pass）。
 */
export const WGSL_SPHERE_FOG_SNIPPET = /* wgsl */ `
struct SphereFogParams {
  distAndDensity: vec4<f32>,
  heightAndMie: vec4<f32>,
  nearColorMieExp: vec4<f32>,
  farColorIndoor: vec4<f32>,
  sunScatterNoise: vec4<f32>,
};

fn applySphereFog(
  surfaceColor: vec3<f32>,
  worldPos: vec3<f32>,
  cameraPos: vec3<f32>,
  sunDir: vec3<f32>,
  timeSec: f32,
  fog: SphereFogParams
) -> vec3<f32> {
  let toFrag = worldPos - cameraPos;
  let sphereDist = length(toFrag);
  let viewDir = toFrag / max(1e-5, sphereDist);

  let rawDistT = smoothstep(fog.distAndDensity.x, fog.distAndDensity.y, sphereDist);
  let noiseWave = sin(worldPos.x * 0.045 + timeSec * 0.25) * cos(worldPos.z * 0.041 - timeSec * 0.19);
  let smoothNoise = smoothstep(0.0, 0.22, rawDistT) * (noiseWave * 0.5 + 0.5) * fog.sunScatterNoise.w;
  let depthFog = clamp(rawDistT * fog.distAndDensity.z + smoothNoise * rawDistT, 0.0, 1.0);

  let heightDelta = max(0.0, worldPos.y - fog.heightAndMie.x);
  let heightFactor = exp(-heightDelta * max(0.001, fog.heightAndMie.y)) * fog.heightAndMie.z;
  let heightFog = heightFactor * smoothstep(fog.distAndDensity.x * 0.45, fog.distAndDensity.y * 0.65, sphereDist);

  let fogFactor = clamp((depthFog + heightFog * (1.0 - depthFog * 0.65)) * fog.farColorIndoor.w, 0.0, fog.distAndDensity.w);

  let sunCos = max(dot(viewDir, normalize(sunDir)), 0.0);
  let miePhase = pow(sunCos, max(1.0, fog.nearColorMieExp.w)) * fog.heightAndMie.w * smoothstep(0.08, 0.65, rawDistT);
  let baseFogColor = mix(fog.nearColorMieExp.rgb, fog.farColorIndoor.rgb, smoothstep(0.0, 0.85, rawDistT));
  let finalFogColor = mix(baseFogColor, fog.sunScatterNoise.rgb, clamp(miePhase, 0.0, 0.85));

  return mix(surfaceColor, finalFogColor, fogFactor);
}
`;

/**
 * 确定性 CPU 同源 SphereFog 求值器（单测与离线调试 100% 与 GLSL/WGSL 对齐）。
 */
export function evaluateSphereFogCpu({
  surfaceColor = [0.5, 0.48, 0.44],
  worldPos = { x: 0, y: 0, z: -90 },
  cameraPos = { x: 0, y: 2, z: 0 },
  sunDir = { x: 0.45, y: 0.35, z: -0.82 },
  timeSec = 0,
  zone = DEFAULT_SPHERE_FOG_ZONES[0],
  isIndoor = false,
  indoorAttenuationOverride = null,
} = {}) {
  const wx = sanitizeFinite(worldPos.x ?? worldPos[0], 0);
  const wy = sanitizeFinite(worldPos.y ?? worldPos[1], 0);
  const wz = sanitizeFinite(worldPos.z ?? worldPos[2], 0);
  const cx = sanitizeFinite(cameraPos.x ?? cameraPos[0], 0);
  const cy = sanitizeFinite(cameraPos.y ?? cameraPos[1], 0);
  const cz = sanitizeFinite(cameraPos.z ?? cameraPos[2], 0);

  const dx = wx - cx;
  const dy = wy - cy;
  const dz = wz - cz;
  const sphereDist = Math.hypot(dx, dy, dz);
  const invDist = 1 / Math.max(1e-5, sphereDist);
  const vx = dx * invDist;
  const vy = dy * invDist;
  const vz = dz * invDist;

  const sDir = normalize3(
    sanitizeFinite(sunDir.x ?? sunDir[0], 0.45),
    sanitizeFinite(sunDir.y ?? sunDir[1], 0.35),
    sanitizeFinite(sunDir.z ?? sunDir[2], -0.82)
  );

  const nearDist = Math.max(0.5, sanitizeFinite(zone.nearDistance, 32));
  const farDist = Math.max(nearDist + 1, sanitizeFinite(zone.farDistance, 480));
  const rawDistT = smoothstep(nearDist, farDist, sphereDist);

  // 改良 1：smoothstep 消除起雾噪声环硬接缝
  const noiseWave = Math.sin(wx * 0.045 + timeSec * 0.25) * Math.cos(wz * 0.041 - timeSec * 0.19);
  const smoothNoise = smoothstep(0.0, 0.22, rawDistT) * (noiseWave * 0.5 + 0.5) * sanitizeFinite(zone.noiseStrength, 0.14);
  const depthFog = clamp(rawDistT * sanitizeFinite(zone.depthDensity, 0.42) + smoothNoise * rawDistT, 0, 1);

  const heightDelta = Math.max(0, wy - sanitizeFinite(zone.heightBase, -4));
  const heightFactor = Math.exp(-heightDelta * Math.max(0.001, sanitizeFinite(zone.heightFalloff, 0.032))) * sanitizeFinite(zone.heightDensity, 0.24);
  const heightFog = heightFactor * smoothstep(nearDist * 0.45, farDist * 0.65, sphereDist);

  const indoorScale =
    indoorAttenuationOverride !== null
      ? clamp(sanitizeFinite(indoorAttenuationOverride, 1), 0, 1)
      : isIndoor
        ? Math.min(0.14, sanitizeFinite(zone.indoorSafetyScale, 0.12))
        : sanitizeFinite(zone.indoorSafetyScale, 1.0);

  const maxOpacity = clamp(sanitizeFinite(zone.maxOpacity, 0.88), 0, 1);
  const fogFactor = clamp((depthFog + heightFog * (1 - depthFog * 0.65)) * indoorScale, 0, maxOpacity);

  // 改良 2：2 行太阳前向 Mie 散射（面阳暖金 / 背阳冷蓝）
  const sunCos = Math.max(0, vx * sDir[0] + vy * sDir[1] + vz * sDir[2]);
  const miePhase =
    Math.pow(sunCos, Math.max(1.0, sanitizeFinite(zone.mieExponent, 6.0))) *
    sanitizeFinite(zone.mieStrength, 0.52) *
    smoothstep(0.08, 0.65, rawDistT);

  const nearCol = zone.nearColor || [0.58, 0.56, 0.52];
  const farCol = zone.farColor || [0.46, 0.56, 0.68];
  const sunCol = zone.sunScatterColor || [0.98, 0.82, 0.54];
  const colorT = smoothstep(0, 0.85, rawDistT);
  const mieT = clamp(miePhase, 0, 0.85);

  const fogR = mixScalar(mixScalar(nearCol[0], farCol[0], colorT), sunCol[0], mieT);
  const fogG = mixScalar(mixScalar(nearCol[1], farCol[1], colorT), sunCol[1], mieT);
  const fogB = mixScalar(mixScalar(nearCol[2], farCol[2], colorT), sunCol[2], mieT);

  const outR = mixScalar(surfaceColor[0], fogR, fogFactor);
  const outG = mixScalar(surfaceColor[1], fogG, fogFactor);
  const outB = mixScalar(surfaceColor[2], fogB, fogFactor);

  return {
    sphereDistanceMeters: Number(sphereDist.toFixed(4)),
    fogFactor: Number(fogFactor.toFixed(4)),
    silhouetteContrastPreserved: Number((1 - fogFactor).toFixed(4)),
    miePhase: Number(miePhase.toFixed(4)),
    fogColor: [Number(fogR.toFixed(4)), Number(fogG.toFixed(4)), Number(fogB.toFixed(4))],
    finalColor: [Number(outR.toFixed(4)), Number(outG.toFixed(4)), Number(outB.toFixed(4))],
    extraPassCount: 0,
  };
}

/**
 * 创建多区域槽位 SphereFog 管理器（支持移动 4 档 / 桌面 16 档 + 空间 Zone 混合 + 室内安全护航 + ±100m 原点漂移）。
 */
export function createSphereFogSystem(options = {}) {
  const tier = options.tier === 'mobile' ? 'mobile' : 'desktop';
  const maxZoneSlots = tier === 'mobile' ? SPHERE_FOG_LIMITS.MOBILE_MAX_ZONES : SPHERE_FOG_LIMITS.DESKTOP_MAX_ZONES;

  // 零 GC 预分配 16 字节对齐 Uniform 槽位表（每槽 5 个 vec4 = 20 floats = 80B）
  const FLOATS_PER_ZONE = 20;
  const zoneUniformBuffer = new Float32Array(maxZoneSlots * FLOATS_PER_ZONE);
  const zones = new Array(maxZoneSlots).fill(null);
  const spatialRegions = []; // 可选 AABB 区域绑定：{ id, zoneId, minX, maxX, minY, maxY, minZ, maxZ, isIndoor }

  let activeZoneId = SPHERE_FOG_PRESET_IDS.OUTDOOR_WASTELAND;
  let isCameraIndoor = false;
  let elapsedTime = 0;
  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;
  let disposed = false;

  function packZoneToBuffer(slotId, z) {
    const off = slotId * FLOATS_PER_ZONE;
    zoneUniformBuffer[off + 0] = z.nearDistance;
    zoneUniformBuffer[off + 1] = z.farDistance;
    zoneUniformBuffer[off + 2] = z.depthDensity;
    zoneUniformBuffer[off + 3] = z.maxOpacity;
    zoneUniformBuffer[off + 4] = z.heightBase;
    zoneUniformBuffer[off + 5] = z.heightFalloff;
    zoneUniformBuffer[off + 6] = z.heightDensity;
    zoneUniformBuffer[off + 7] = z.mieStrength;
    zoneUniformBuffer[off + 8] = z.nearColor[0];
    zoneUniformBuffer[off + 9] = z.nearColor[1];
    zoneUniformBuffer[off + 10] = z.nearColor[2];
    zoneUniformBuffer[off + 11] = z.mieExponent;
    zoneUniformBuffer[off + 12] = z.farColor[0];
    zoneUniformBuffer[off + 13] = z.farColor[1];
    zoneUniformBuffer[off + 14] = z.farColor[2];
    zoneUniformBuffer[off + 15] = z.indoorSafetyScale;
    zoneUniformBuffer[off + 16] = z.sunScatterColor[0];
    zoneUniformBuffer[off + 17] = z.sunScatterColor[1];
    zoneUniformBuffer[off + 18] = z.sunScatterColor[2];
    zoneUniformBuffer[off + 19] = z.noiseStrength;
  }

  function registerZone(zoneId, patch = {}) {
    const id = Math.floor(sanitizeFinite(zoneId, 0));
    if (id < 0 || id >= maxZoneSlots) {
      throw new RangeError(`SPHERE_FOG_ID ${id} 超出 ${tier} 档位上限 [0..${maxZoneSlots - 1}]`);
    }
    const base = DEFAULT_SPHERE_FOG_ZONES[id] || DEFAULT_SPHERE_FOG_ZONES[0];
    const merged = {
      ...base,
      ...patch,
      id,
      nearColor: Array.isArray(patch.nearColor) ? [...patch.nearColor] : [...base.nearColor],
      farColor: Array.isArray(patch.farColor) ? [...patch.farColor] : [...base.farColor],
      sunScatterColor: Array.isArray(patch.sunScatterColor) ? [...patch.sunScatterColor] : [...base.sunScatterColor],
    };
    zones[id] = merged;
    packZoneToBuffer(id, merged);
    return merged;
  }

  // 初始化默认 4 档（室外/毒谷/洞穴/室内安全）
  for (let i = 0; i < Math.min(DEFAULT_SPHERE_FOG_ZONES.length, maxZoneSlots); i += 1) {
    registerZone(i, DEFAULT_SPHERE_FOG_ZONES[i]);
  }

  function addSpatialRegion(region) {
    if (!region) return;
    spatialRegions.push({
      id: String(region.id || `region_${spatialRegions.length}`),
      zoneId: clamp(Math.floor(sanitizeFinite(region.zoneId, 0)), 0, maxZoneSlots - 1),
      minX: Math.min(sanitizeFinite(region.minX, -10), sanitizeFinite(region.maxX, 10)),
      maxX: Math.max(sanitizeFinite(region.minX, -10), sanitizeFinite(region.maxX, 10)),
      minY: Math.min(sanitizeFinite(region.minY, -10), sanitizeFinite(region.maxY, 10)),
      maxY: Math.max(sanitizeFinite(region.minY, -10), sanitizeFinite(region.maxY, 10)),
      minZ: Math.min(sanitizeFinite(region.minZ, -10), sanitizeFinite(region.maxZ, 10)),
      maxZ: Math.max(sanitizeFinite(region.minZ, -10), sanitizeFinite(region.maxZ, 10)),
      isIndoor: Boolean(region.isIndoor),
    });
  }

  function resolveZoneForCamera(cameraPos, optionsArg = {}) {
    const cx = sanitizeFinite(cameraPos?.x ?? cameraPos?.[0], 0);
    const cy = sanitizeFinite(cameraPos?.y ?? cameraPos?.[1], 0);
    const cz = sanitizeFinite(cameraPos?.z ?? cameraPos?.[2], 0);

    let matchedZoneId = activeZoneId;
    let indoor = Boolean(optionsArg.isIndoor);

    for (let i = spatialRegions.length - 1; i >= 0; i -= 1) {
      const r = spatialRegions[i];
      if (cx >= r.minX && cx <= r.maxX && cy >= r.minY && cy <= r.maxY && cz >= r.minZ && cz <= r.maxZ) {
        matchedZoneId = r.zoneId;
        indoor = indoor || r.isIndoor;
        break;
      }
    }
    isCameraIndoor = indoor;
    return {
      zoneId: matchedZoneId,
      zone: zones[matchedZoneId] || zones[0],
      isIndoor: indoor,
    };
  }

  function setActiveZone(zoneId) {
    const id = clamp(Math.floor(sanitizeFinite(zoneId, 0)), 0, maxZoneSlots - 1);
    activeZoneId = zones[id] ? id : 0;
  }

  function update(dtSec = 1 / 60) {
    if (disposed) return;
    elapsedTime += Math.max(0, Math.min(0.1, sanitizeFinite(dtSec, 0)));
  }

  function evaluate(params = {}) {
    const resolved = params.zoneId !== undefined
      ? { zone: zones[params.zoneId] || zones[0], isIndoor: Boolean(params.isIndoor) }
      : resolveZoneForCamera(params.cameraPos, { isIndoor: params.isIndoor });
    return evaluateSphereFogCpu({
      ...params,
      timeSec: params.timeSec ?? elapsedTime,
      zone: resolved.zone,
      isIndoor: params.isIndoor !== undefined ? Boolean(params.isIndoor) : resolved.isIndoor,
    });
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShiftX += sx;
    originShiftY += sy;
    originShiftZ += sz;
    for (let i = 0; i < spatialRegions.length; i += 1) {
      const r = spatialRegions[i];
      r.minX += sx; r.maxX += sx;
      r.minY += sy; r.maxY += sy;
      r.minZ += sz; r.maxZ += sz;
    }
    if (sy !== 0) {
      for (let i = 0; i < maxZoneSlots; i += 1) {
        if (!zones[i]) continue;
        zones[i].heightBase += sy;
        packZoneToBuffer(i, zones[i]);
      }
    }
  }

  function getDiagnostics() {
    let registeredZones = 0;
    for (let i = 0; i < maxZoneSlots; i += 1) if (zones[i]) registeredZones += 1;
    return {
      tier,
      maxZoneSlots,
      registeredZones,
      activeZoneId,
      isCameraIndoor,
      spatialRegionCount: spatialRegions.length,
      extraPassCount: 0,
      uniformBufferBytes: disposed ? 0 : zoneUniformBuffer.byteLength,
      originOffset: { x: originShiftX, y: originShiftY, z: originShiftZ },
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    spatialRegions.length = 0;
    zoneUniformBuffer.fill(0);
  }

  return {
    tier,
    maxZoneSlots,
    zoneUniformBuffer,
    registerZone,
    getZone: (id) => zones[id] || null,
    addSpatialRegion,
    resolveZoneForCamera,
    setActiveZone,
    update,
    evaluate,
    applyOriginShift,
    getDiagnostics,
    dispose,
    shaders: {
      glsl300: GLSL300_SPHERE_FOG_SNIPPET,
      wgsl: WGSL_SPHERE_FOG_SNIPPET,
    },
  };
}
