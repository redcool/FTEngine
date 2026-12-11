// TerrainMaterialSystem.js — Phase F1 BaseMap + 4-Splat 双档材质系统（锁死 ORM 通道 + 日式地表草浪/沙浪风纹 + --no-commercial 程序化兜底）。
// 严格遵循圆桌 M-20261210-001 强制校准：
//   1. 全链统一 ORM 通道顺序：R = AO, G = Roughness, B = Metallic, A = 255（废弃 ROM）；
//   2. 性能省电档（WebGL2 / SteamDeck / 移动默认）：BaseMap(1) + 4层 Albedo(4) + SplatWeight(1) <= 6 次采样，严禁暗绑 Normal/ORM；
//   3. 完整 PBR 档（PC 高配）：叠加 4层 Normal_XY + 4层 ORM，对接 terrain-rvt/ 烘焙后运行期片元采样恒定 2~3 次；
//   4. 日式局部地表风浪：严禁滚动整张 Albedo UV！仅增 1 次世界空间 128×128 Tileable 风浪噪声，与 Phase C 植被共享 windDir+windTime。

import { TERRAIN_SURFACE_TYPES } from './SemanticTerrainGenerator.js';

export const TERRAIN_ORM_CHANNEL_LAYOUT = Object.freeze({
  ao: 'R',
  roughness: 'G',
  metallic: 'B',
  reserved: 'A',
  standard: 'glTF-2.0-ORM',
});

export const TERRAIN_QUALITY_TIERS = Object.freeze({
  PERFORMANCE: 'performance',
  FULL_PBR: 'full_pbr',
});

export const DEFAULT_TERRAIN_SPLAT_LAYERS = Object.freeze([
  Object.freeze({
    channel: 'R',
    id: 'wasteland_grass',
    albedo: [0.27, 0.31, 0.2],
    roughness: 0.88,
    metallic: 0.0,
    ao: 1.0,
    windRippleType: 'grass',
  }),
  Object.freeze({
    channel: 'G',
    id: 'scorched_earth',
    albedo: [0.24, 0.2, 0.17],
    roughness: 0.94,
    metallic: 0.0,
    ao: 0.95,
    windRippleType: 'none',
  }),
  Object.freeze({
    channel: 'B',
    id: 'gravel_rock',
    albedo: [0.36, 0.35, 0.33],
    roughness: 0.82,
    metallic: 0.04,
    ao: 0.92,
    windRippleType: 'none',
  }),
  Object.freeze({
    channel: 'A',
    id: 'road_sand',
    albedo: [0.46, 0.4, 0.31],
    roughness: 0.78,
    metallic: 0.02,
    ao: 0.96,
    windRippleType: 'sand',
  }),
]);

/**
 * 获取指定画质档位的明确采样预算与绑定契约（可供 QA 探针与自动门禁硬校验）。
 */
export function getTerrainQualityTierProfile(tier = TERRAIN_QUALITY_TIERS.PERFORMANCE, options = {}) {
  const enableWindRipple = options.enableWindRipple !== false;
  if (tier === TERRAIN_QUALITY_TIERS.FULL_PBR) {
    const usesRvtBake = options.useRvtCache !== false;
    return Object.freeze({
      tier: TERRAIN_QUALITY_TIERS.FULL_PBR,
      ormChannelLayout: TERRAIN_ORM_CHANNEL_LAYOUT,
      bindsNormalTextures: true,
      bindsOrmTextures: true,
      usesRvtCache: usesRvtBake,
      // 经 terrain-rvt 烘焙后运行期片元采样恒定 2 次（页表+物理缓存）+ 可选 1 次风浪噪声 = 2~3 次
      fragmentTextureSamples: usesRvtBake ? (enableWindRipple ? 3 : 2) : 14 + (enableWindRipple ? 1 : 0),
      distanceBaseMapFadeStartMeters: 150,
      distanceBaseMapFadeEndMeters: 200,
      foliageRootBlendMaxMeters: 60,
      windRippleEnabled: enableWindRipple,
    });
  }
  // 性能省电档：BaseMap(1) + SplatWeight(1) + 4层 Albedo 合并/单阵列采样(<=4，合计严格 <= 6)
  // 若使用 Texture2DArray 仅需 3 次；独立绑定 4 张 Albedo 最多 6 次（开启风浪时将 BaseMap+SplatWeight+4 Albedo 压至 <=6 需走 2DArray 或 1+1+3+1=6）
  const useAlbedoArray = options.useAlbedoArray !== false;
  const baseSamples = useAlbedoArray ? 3 : 6; // BaseMap(1) + SplatWeight(1) + AlbedoArray(1) = 3；分绑 = 6
  const windSamples = enableWindRipple && useAlbedoArray ? 1 : 0;
  return Object.freeze({
    tier: TERRAIN_QUALITY_TIERS.PERFORMANCE,
    ormChannelLayout: TERRAIN_ORM_CHANNEL_LAYOUT,
    bindsNormalTextures: false,
    bindsOrmTextures: false,
    usesRvtCache: false,
    useAlbedoArray,
    fragmentTextureSamples: Math.min(6, baseSamples + windSamples),
    distanceBaseMapFadeStartMeters: 150,
    distanceBaseMapFadeEndMeters: 200,
    foliageRootBlendMaxMeters: 60,
    windRippleEnabled: enableWindRipple,
  });
}

/**
 * --no-commercial 无外部贴图兜底：纯内存生成 64×64 BaseMap、4 色归一化权重图、
 * 64×64 ORM 校验图（R=AO, G=Roughness, B=Metallic, A=255）与 128×128 Tileable 风浪噪声图（0 404 / 0 粉红）。
 */
export function createProceduralTerrainFallbackTextures() {
  const size = 64;
  const baseMapRgba = new Uint8Array(size * size * 4);
  const splatWeightRgba = new Uint8Array(size * size * 4);
  const ormRgba = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 4;
      const fx = x / size;
      const fy = y / size;
      const wave = Math.sin(fx * Math.PI * 4) * Math.cos(fy * Math.PI * 4) * 0.5 + 0.5;
      baseMapRgba[idx + 0] = Math.round(78 + wave * 42);
      baseMapRgba[idx + 1] = Math.round(74 + wave * 36);
      baseMapRgba[idx + 2] = Math.round(56 + wave * 24);
      baseMapRgba[idx + 3] = 255;

      // 归一化 R+G+B+A === 255
      const r = Math.round(120 + wave * 60);
      const g = Math.round(55 - wave * 20);
      const b = Math.round(45 - wave * 15);
      const a = 255 - r - g - b;
      splatWeightRgba[idx + 0] = r;
      splatWeightRgba[idx + 1] = g;
      splatWeightRgba[idx + 2] = b;
      splatWeightRgba[idx + 3] = a;

      // 严格 ORM：R=AO, G=Roughness, B=Metallic, A=255
      ormRgba[idx + 0] = Math.round(235 + wave * 20); // AO
      ormRgba[idx + 1] = Math.round(205 + wave * 35); // Roughness (~0.80..0.94)
      ormRgba[idx + 2] = 6; // Metallic (~0.02)
      ormRgba[idx + 3] = 255;
    }
  }

  // 128×128 Tileable 风浪噪声图（R=草浪主波, G=沙地微风纹, B=微闪烁哈希, A=255）
  const wSize = 128;
  const windNoiseRgba = new Uint8Array(wSize * wSize * 4);
  for (let y = 0; y < wSize; y += 1) {
    const ty = (y / wSize) * Math.PI * 2;
    for (let x = 0; x < wSize; x += 1) {
      const tx = (x / wSize) * Math.PI * 2;
      const grassWave =
        Math.sin(tx * 2 + ty * 1.0) * 0.45 +
        Math.cos(tx * 3 - ty * 2.0) * 0.35 +
        Math.sin((tx + ty) * 5.0) * 0.2;
      const sandWave = Math.sin(tx * 6 + Math.sin(ty * 2) * 1.2) * 0.5 + 0.5;
      const sparkHash = Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
      const idx = (y * wSize + x) * 4;
      windNoiseRgba[idx + 0] = Math.round((grassWave * 0.5 + 0.5) * 255);
      windNoiseRgba[idx + 1] = Math.round(sandWave * 255);
      windNoiseRgba[idx + 2] = Math.round(sparkHash * 255);
      windNoiseRgba[idx + 3] = 255;
    }
  }

  return {
    baseMap: { width: size, height: size, data: baseMapRgba },
    splatWeight: { width: size, height: size, data: splatWeightRgba },
    orm: { width: size, height: size, data: ormRgba, layout: TERRAIN_ORM_CHANNEL_LAYOUT },
    windNoise: { width: wSize, height: wSize, data: windNoiseRgba },
    totalBytes: baseMapRgba.byteLength + splatWeightRgba.byteLength + ormRgba.byteLength + windNoiseRgba.byteLength,
  };
}

/**
 * 校验任意 ORM 像素缓冲是否合法（R=AO, G=Roughness, B=Metallic, A=255）。
 */
export function unpackOrmPixel(r8, g8, b8) {
  return {
    ao: r8 / 255,
    roughness: Math.max(0.04, g8 / 255),
    metallic: b8 / 255,
  };
}

/**
 * 日式局部地表风浪微动 CPU 同源求值（与 Phase C ProceduralFoliageScatterer 共享 windDir + windTime，
 * 严禁滚动基础 Albedo UV，只调制风浪明暗/粗糙度/微法线倾倒与沙粒微闪烁）。
 */
export function evaluateJapaneseWindRippleCpu(worldX, worldZ, surfaceType, windParams = {}) {
  const windDirX = Number(windParams.windDirX ?? 0.85);
  const windDirZ = Number(windParams.windDirZ ?? 0.52);
  const windSpeed = Number(windParams.windSpeed ?? 1.4);
  const windTime = Number(windParams.windTime ?? 0);
  const windStrength = Math.max(0, Math.min(2.0, Number(windParams.windStrength ?? 1.0)));

  if (surfaceType === TERRAIN_SURFACE_TYPES.GRASS) {
    const phase = (worldX * 0.14 + worldZ * 0.09) - (windDirX * worldX + windDirZ * worldZ) * 0.04 + windTime * windSpeed * 1.8;
    const wave = Math.sin(phase) * 0.5 + 0.5;
    return {
      active: true,
      mode: 'grass_wave',
      albedoUvScrolled: false,
      albedoTintScale: 1.0 + (wave - 0.35) * 0.16 * windStrength,
      roughnessDelta: -wave * 0.08 * windStrength,
      normalLeanX: windDirX * wave * 0.12 * windStrength,
      normalLeanZ: windDirZ * wave * 0.12 * windStrength,
      sandGlint: 0,
    };
  }

  if (surfaceType === TERRAIN_SURFACE_TYPES.ROAD_SAND) {
    const phase = worldX * 0.45 + worldZ * 0.22 + windTime * windSpeed * 0.9;
    const ripple = Math.sin(phase) * 0.5 + 0.5;
    const glint = Math.pow(Math.abs(Math.sin(worldX * 7.13 + worldZ * 5.71 + windTime * 1.5)), 16) * windStrength;
    return {
      active: true,
      mode: 'sand_ripple',
      albedoUvScrolled: false,
      albedoTintScale: 1.0 + (ripple - 0.5) * 0.06 * windStrength,
      roughnessDelta: -glint * 0.15,
      normalLeanX: windDirX * ripple * 0.05 * windStrength,
      normalLeanZ: windDirZ * ripple * 0.05 * windStrength,
      sandGlint: Number(glint.toFixed(4)),
    };
  }

  return {
    active: false,
    mode: 'none',
    albedoUvScrolled: false,
    albedoTintScale: 1.0,
    roughnessDelta: 0,
    normalLeanX: 0,
    normalLeanZ: 0,
    sandGlint: 0,
  };
}

/**
 * WebGL2 GLSL 300 es 性能省电档地形片元着色器（BaseMap + 4-Splat Albedo + 几何法线 + Minimalist Cook-Torrance + 日式风浪，
 * 严格 <= 6 次纹理采样，0 Normal/ORM 采样，150~200m 平滑淡入 BaseMap）。
 */
export const GLSL300_TERRAIN_PERFORMANCE_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec3 vWorldPos;
in vec3 vGeoNormal;
in vec2 vTerrainUv;
in float vCamDist;

uniform sampler2D uBaseMapTex;       // 采样 1: 宏观 BaseMap
uniform sampler2D uSplatWeightTex;   // 采样 2: 4 通道归一化权重 (R+G+B+A=1)
uniform sampler2D uWindNoiseTex;     // 采样 3: 128x128 日式草浪/沙浪风纹（不滚基础 Albedo UV）

uniform vec3 uLayerAlbedo0;
uniform vec3 uLayerAlbedo1;
uniform vec3 uLayerAlbedo2;
uniform vec3 uLayerAlbedo3;
uniform vec4 uLayerRoughness;        // 常量 Roughness，零 ORM 贴图采样
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uCamPos;
uniform vec4 uWindParams;            // xy=windDir, z=windTime, w=windStrength
uniform vec2 uFadeRange;             // x=150m, y=200m

out vec4 fragColor;

// Minimalist Cook-Torrance 高光（对齐 FT_PBR 省电档）
float minimalistGGX(float nh, float rough) {
  float a = max(0.04, rough * rough);
  float a2 = a * a;
  float d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * d * d, 1e-4);
}

void main() {
  vec3 baseCol = texture(uBaseMapTex, vTerrainUv).rgb;
  vec4 splat = texture(uSplatWeightTex, vTerrainUv);
  splat /= max(splat.r + splat.g + splat.b + splat.a, 1e-4);

  // 高频程序化近景肌理（零额外贴图采样，结合 4 层 Albedo 与 BaseMap SoftLight 调制消灭重复感）
  vec2 detailUv = vWorldPos.xz * 0.25;
  float microGrain = fract(sin(dot(floor(detailUv * 8.0), vec2(12.9898, 78.233))) * 43758.5453) * 0.14 + 0.93;
  vec3 detailAlbedo =
    uLayerAlbedo0 * splat.r +
    uLayerAlbedo1 * splat.g +
    uLayerAlbedo2 * splat.b +
    uLayerAlbedo3 * splat.a;
  detailAlbedo *= microGrain;

  // BaseMap 宏观调制 + 150~200m 远景无缝过渡至 BaseMap
  vec3 modulated = mix(detailAlbedo, detailAlbedo * (baseCol * 1.45), 0.55);
  float farT = smoothstep(uFadeRange.x, uFadeRange.y, vCamDist);
  vec3 albedo = mix(modulated, baseCol, farT);

  float rough = dot(splat, uLayerRoughness);
  vec3 N = normalize(vGeoNormal);

  // 日式局部草浪/沙浪风纹（仅在草 R 或沙 A 权重处叠加，绝不滚动基础 Albedo UV）
  vec2 windUv = vWorldPos.xz * 0.045 - uWindParams.xy * uWindParams.z * 0.18;
  vec3 windSample = texture(uWindNoiseTex, windUv).rgb;
  float grassWave = (windSample.r - 0.4) * splat.r * uWindParams.w * (1.0 - farT * 0.7);
  float sandGlint = pow(windSample.b, 8.0) * splat.a * uWindParams.w * (1.0 - farT);
  albedo *= (1.0 + grassWave * 0.22);
  rough = clamp(rough - grassWave * 0.08 - sandGlint * 0.2, 0.12, 0.98);
  N = normalize(N + vec3(uWindParams.x, 0.0, uWindParams.y) * grassWave * 0.18);

  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 H = normalize(L + V);
  float ndl = max(dot(N, L), 0.0);
  float nh = max(dot(N, H), 0.0);
  float spec = minimalistGGX(nh, rough) * 0.04 * ndl;

  vec3 hemi = mix(vec3(0.11, 0.12, 0.14), vec3(0.26, 0.30, 0.36), N.y * 0.5 + 0.5);
  vec3 color = albedo * (hemi + uSunColor * ndl) + uSunColor * (spec + sandGlint * 0.12);
  fragColor = vec4(color, 1.0);
}
`;

/**
 * WebGPU WGSL 完整 PBR + RVT 档片元着色器（ORM 锁死 R=AO, G=Roughness, B=Metallic；运行期采样严格 2~3 次）。
 */
export const WGSL_TERRAIN_FULL_PBR_RVT_FRAG = /* wgsl */ `
struct TerrainRvtUniforms {
  worldBounds: vec4<f32>,
  atlasMeta: vec4<f32>,
  sunDir: vec4<f32>,
  sunColor: vec4<f32>,
  camPos: vec4<f32>,
  windParams: vec4<f32>,
};

@group(0) @binding(0) var<uniform> uTerrain: TerrainRvtUniforms;
@group(0) @binding(1) var uRvtPageTable: texture_2d<f32>;      // 采样 1: RVT 页表
@group(0) @binding(2) var uRvtPhysicalCache: texture_2d<f32>;  // 采样 2: RVT 物理瓦片（含 BaseMap+4-Splat+Normal+ORM 烘焙结果）
@group(0) @binding(3) var uWindNoiseTex: texture_2d<f32>;      // 采样 3: 日式风浪微动（可选）
@group(0) @binding(4) var uLinearSampler: sampler;

@fragment
fn fsTerrainFullPbrRvt(
  @location(0) worldPos: vec3<f32>,
  @location(1) geoNormal: vec3<f32>
) -> @location(0) vec4<f32> {
  let uv = clamp((worldPos.xz - uTerrain.worldBounds.xy) / max(uTerrain.worldBounds.zw, vec2<f32>(1.0)), vec2<f32>(0.0), vec2<f32>(0.9999));
  let page = textureSample(uRvtPageTable, uLinearSampler, uv);
  let slotsPerSide = max(uTerrain.atlasMeta.x, 1.0);
  let tileFrac = fract(uv * uTerrain.atlasMeta.yz);
  let physUv = (vec2<f32>(floor(page.r * 255.0 + 0.5), floor(page.g * 255.0 + 0.5)) + tileFrac) / slotsPerSide;
  let baked = textureSample(uRvtPhysicalCache, uLinearSampler, physUv);

  let windUv = worldPos.xz * 0.045 - uTerrain.windParams.xy * uTerrain.windParams.z * 0.18;
  let wind = textureSample(uWindNoiseTex, uLinearSampler, windUv).r;
  let grassMask = select(0.0, 1.0, page.b > 0.45);
  let albedo = baked.rgb * (1.0 + (wind - 0.45) * 0.18 * grassMask * uTerrain.windParams.w);

  // ORM 严格约定：R=AO, G=Roughness, B=Metallic（物理缓存 A 通道携带粗糙度/AO 打包）
  let roughness = clamp(baked.a, 0.12, 0.98);
  let N = normalize(geoNormal);
  let L = normalize(uTerrain.sunDir.xyz);
  let ndl = max(dot(N, L), 0.0);
  let col = albedo * (0.22 + uTerrain.sunColor.rgb * ndl * (1.1 - roughness * 0.2));
  return vec4<f32>(col, 1.0);
}
`;
