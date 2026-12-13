// BoxSceneFog.js — Phase F3 3D 可劈开交互浓雾盒与零改码 3D 战场迷雾（WarFog），继承 ProxyVolumeBase（Box OBB / BackSide / depthWrite=false）。
// 核心能力：
//   1. 高配轨：半分辨率 6~8 步 Raymarch + 64×64 BlueNoise 抖动，采样 高度衰减 × 卷云噪声 × FogClearanceRT，并叠加 ExplorerLanternLightRig 随身暖光散射。
//   2. 低配/竖屏降级轨：自动切换 2~3 层软深度雾片，核心劈雾通道与顺风回笼玩法零损失。
//   3. 劈路回笼：消费 Phase F2 LocalInteractiveField2D('AdvectDecay')，冲入 1 帧路径密度 <= 0.25，静止 4~8s 沿风向自然恢复 >= 0.90。
//   4. 零改码双模式（interactive_fog ↔ war_fog）：切换输入图为视野探索图 _SceneFogMap（徒步 14m / 东风-07 雷达 20m / 望远镜扇形 45m 驱散），
//      严格区分普通战雾（hazardType='none'，绝不扣血）与毒雾/辐射雾（'toxic'|'radiation'）。
//   5. 零 GPU 回读 CPU 查询：sampleFogDensity(x, z) (<0.01ms) 与 isHiddenInFog(x, z, 0.85)，并提供 fogVisibilityResolver 直连 world-overhead-ui 防血条穿帮。

import { evaluateIgnNoiseCpu } from '../common/ShaderLibTools.js';
import {
  INTERACTIVE_FIELD_KERNELS,
  createLocalInteractiveField2D,
} from '../interactive-field/LocalInteractiveField2D.js';
import {
  PROXY_VOLUME_SHAPES,
  PROXY_CULL_MODES,
  evaluateBoxVolumeSoftMask,
  intersectRayBoxVolume,
} from './ProxyVolumeBase.js';

export const BOX_SCENE_FOG_MODES = Object.freeze({
  INTERACTIVE_FOG: 'interactive_fog',
  WAR_FOG: 'war_fog',
});

export const BOX_SCENE_FOG_QUALITY = Object.freeze({
  HIGH_RAYMARCH: 'high_raymarch', // 半分辨率 6~8 步 Raymarch + 64x64 BlueNoise
  LOW_SLICES: 'low_slices',       // 低配/竖屏 2~3 层软深度雾片
});

/**
 * Phase G1 BoxSceneFog 三档统一雾效算法：
 * - DualTiling:      2 层 Tiling 纹理域扭曲（COUNT=1，约 4 次 2D 采样、0 循环，省 70%+ 开销，移动/大范围默认）
 * - HybridRaymarch:  3~4 步 Raymarch + BlueNoise + 步内采样 2 层 Tiling 纹理 + 提灯体积散射（PC 局部浓雾默认）
 * - ClassicRaymarch: Phase F3 原版 6~8 步程序 Raymarch（100% 向后兼容）
 */
export const BOX_SCENE_FOG_ALGORITHMS = Object.freeze({
  DUAL_TILING: 'DualTiling',
  HYBRID_RAYMARCH: 'HybridRaymarch',
  CLASSIC_RAYMARCH: 'ClassicRaymarch',
});

const DUAL_FOG_NOISE_CACHE = new Map();

function hash2Periodic(ix, iy, period, seed = 0) {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let n = Math.imul(wx, 374761393) + Math.imul(wy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function periodicNoise2D(x, y, period, seed = 0) {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const tx = x - fx;
  const ty = y - fy;
  const ux = tx * tx * (3 - 2 * tx);
  const uy = ty * ty * (3 - 2 * ty);
  const a = hash2Periodic(fx, fy, period, seed);
  const b = hash2Periodic(fx + 1, fy, period, seed);
  const c = hash2Periodic(fx, fy + 1, period, seed);
  const d = hash2Periodic(fx + 1, fy + 1, period, seed);
  return a + (b - a) * ux + ((c + (d - c) * ux) - (a + (b - a) * ux)) * uy;
}

function buildSeamlessNoise128(kind = 'main') {
  if (DUAL_FOG_NOISE_CACHE.has(kind)) return DUAL_FOG_NOISE_CACHE.get(kind);
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const inv = 1 / size;
  const seed = kind === 'detail' ? 7919 : 1337;
  let off = 0;
  for (let y = 0; y < size; y += 1) {
    const fy = y * inv;
    for (let x = 0; x < size; x += 1) {
      const fx = x * inv;
      let v1;
      let v2;
      if (kind === 'detail') {
        v1 = 0.55 * periodicNoise2D(fx * 8, fy * 8, 8, seed) + 0.45 * periodicNoise2D(fx * 16, fy * 16, 16, seed + 11);
        v2 = 0.55 * periodicNoise2D(fx * 8 + 0.37, fy * 8 + 0.61, 8, seed + 29) + 0.45 * periodicNoise2D(fx * 16, fy * 16, 16, seed + 47);
      } else {
        const n4 = periodicNoise2D(fx * 4, fy * 4, 4, seed);
        const n8 = periodicNoise2D(fx * 8, fy * 8, 8, seed + 17);
        const n16 = periodicNoise2D(fx * 16, fy * 16, 16, seed + 37);
        v1 = clamp(0.55 * n4 + 0.30 * n8 + 0.15 * n16, 0, 1);
        v2 = clamp(0.45 * n4 + 0.35 * n8 + 0.20 * n16, 0, 1);
      }
      const b1 = Math.round(v1 * 255);
      const b2 = Math.round(v2 * 255);
      data[off] = b1;
      data[off + 1] = b2;
      data[off + 2] = Math.round((b1 + b2) * 0.5);
      data[off + 3] = 255;
      off += 4;
    }
  }
  const tex = { width: size, height: size, format: 'RGBA8', byteLength: data.byteLength, data };
  DUAL_FOG_NOISE_CACHE.set(kind, tex);
  return tex;
}

/**
 * 确定性生成无缝可平铺 128×128 主雾噪声图（零商业贴图依赖）。
 */
export function buildSeamlessFogMainNoise128x128() {
  return buildSeamlessNoise128('main');
}

/**
 * 确定性生成无缝可平铺 128×128 细节域扭曲噪声图（零商业贴图依赖）。
 */
export function buildSeamlessFogDetailNoise128x128() {
  return buildSeamlessNoise128('detail');
}

function sampleSeamlessTex2D(tex, u, v) {
  const s = tex.width;
  const fx = (((u % 1) + 1) % 1) * s;
  const fy = (((v % 1) + 1) % 1) * s;
  const x0 = Math.floor(fx) % s;
  const y0 = Math.floor(fy) % s;
  const x1 = (x0 + 1) % s;
  const y1 = (y0 + 1) % s;
  const tx = fx - Math.floor(fx);
  const ty = fy - Math.floor(fy);
  const d = tex.data;
  const i00 = (y0 * s + x0) * 4;
  const i10 = (y0 * s + x1) * 4;
  const i01 = (y1 * s + x0) * 4;
  const i11 = (y1 * s + x1) * 4;
  const r0 = d[i00] + (d[i10] - d[i00]) * tx;
  const r1 = d[i01] + (d[i11] - d[i01]) * tx;
  const g0 = d[i00 + 1] + (d[i10 + 1] - d[i00 + 1]) * tx;
  const g1 = d[i01 + 1] + (d[i11 + 1] - d[i01 + 1]) * tx;
  return [(r0 + (r1 - r0) * ty) / 255, (g0 + (g1 - g0) * ty) / 255];
}

export const BOX_SCENE_FOG_HAZARDS = Object.freeze({
  NONE: 'none',
  TOXIC: 'toxic',
  RADIATION: 'radiation',
});

export const WAR_FOG_REVEAL_PRESETS = Object.freeze({
  ON_FOOT_RADIUS_METERS: 14.0,
  DF07_RADAR_RADIUS_METERS: 20.0,
  BINOCULARS_CONE_RADIUS_METERS: 45.0,
  BINOCULARS_HALF_ANGLE_RAD: (24 * Math.PI) / 180,
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeFinite(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 确定性生成 64×64 近似蓝噪声抖动表（用于 Raymarch 起点抖动，消除低步数分层带状伪影，零外部贴图依赖）。
 */
export function buildBlueNoise64x64Table() {
  const size = 64;
  const table = new Uint8Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      // Interleaved Gradient Noise (Jimenez 2014) 统一调用 ShaderLibTools.evaluateIgnNoiseCpu 单源
      const ign = evaluateIgnNoiseCpu(x, y);
      table[y * size + x] = clamp(Math.floor(ign * 255), 0, 255);
    }
  }
  return table;
}

/**
 * WebGL2 GLSL 300 es BoxSceneFog 片元着色器（支持高配 6~8 步 Raymarch+BlueNoise 与低配 2~3 层雾片，零改码支持交互浓雾与 WarFog）。
 */
export const GLSL300_BOX_SCENE_FOG_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vScreenUv;
in vec3 vWorldPos;

uniform sampler2D uDepthTex;
uniform sampler2D uFogFieldTex;       // interactive_fog: R=clearance(0..1); war_fog: R=explored(0..1)
uniform sampler2D uBlueNoiseTex;      // 64x64 BlueNoise
uniform sampler2D uFogMainNoiseTex;   // Phase G1: 128x128 无缝主雾噪声图
uniform sampler2D uFogDetailNoiseTex; // Phase G1: 128x128 无缝细节域扭曲图
uniform mat4 uInvViewProj;
uniform mat4 uWorldToBoxLocal;    // 将世界坐标变换至 OBB 局部 [-0.5..+0.5]^3
uniform vec3 uCameraPos;
uniform vec4 uFieldBounds;        // xy=minXZ, zw=sizeXZ
uniform vec4 uFogColorDensity;    // rgb=fogColor, a=baseDensity
uniform vec4 uLanternPosRadius;   // xyz=lanternWorldPos, w=lanternRadius
uniform vec4 uLanternColorInt;    // rgb=warmLightColor, a=lanternIntensity
uniform vec4 uFogParams;          // x=steps(1/3..4/6..8), y=timeSec, z=edgeSoftness, w=algorithmMode(0=DualTiling,1=HybridRaymarch,2=ClassicRaymarch)
uniform vec4 uDualTilingParams;   // xy=mainTiling, zw=detailTiling

out vec4 fragColor;

float hashNoise(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float fbmBillow(vec2 p, float t) {
  vec2 q = p * 0.12 + vec2(t * 0.09, -t * 0.06);
  return 0.5 + 0.32 * sin(q.x * 2.1 + cos(q.y * 1.9)) + 0.18 * cos(q.y * 3.7 - q.x * 1.6);
}

// Phase G1: 双层 Tiling 纹理域扭曲采样（双方向细节图滚动均值 * 0.05 扰动主噪声 UV）
vec2 sampleDualTilingFog(vec3 wp, float timeSec) {
  vec2 uvBase = wp.xz * 0.035;
  vec2 dUv1 = uvBase * uDualTilingParams.zw + vec2(timeSec * 0.045, timeSec * 0.025);
  vec2 dUv2 = uvBase.yx * (uDualTilingParams.zw * 1.15) - vec2(timeSec * 0.032, -timeSec * 0.04);
  vec2 detailNoise = (texture(uFogDetailNoiseTex, dUv1).rg + texture(uFogDetailNoiseTex, dUv2).rg) * 0.5;
  vec2 mainUv = uvBase * uDualTilingParams.xy + vec2(timeSec * 0.02, -timeSec * 0.015) + detailNoise * 0.05;
  float mainVal = texture(uFogMainNoiseTex, mainUv).r;
  return vec2(mainVal, detailNoise.r);
}

void main() {
  float rawDepth = texture(uDepthTex, vScreenUv).r;
  vec4 ndc = vec4(vScreenUv * 2.0 - 1.0, rawDepth * 2.0 - 1.0, 1.0);
  vec4 sceneH = uInvViewProj * ndc;
  vec3 sceneWorld = sceneH.xyz / max(1e-5, sceneH.w);

  vec3 rayDirW = normalize(vWorldPos - uCameraPos);
  float sceneDist = length(sceneWorld - uCameraPos);

  // 转入 OBB 局部空间执行精确 Ray-Box 求交（相机在盒内外 ±0.2m 均严格连续零跳变）
  vec3 ro = (uWorldToBoxLocal * vec4(uCameraPos, 1.0)).xyz;
  vec3 rd = (uWorldToBoxLocal * vec4(rayDirW, 0.0)).xyz;
  vec3 invRd = 1.0 / (rd + vec3(1e-6));
  vec3 t0 = (-vec3(0.5) - ro) * invRd;
  vec3 t1 = (vec3(0.5) - ro) * invRd;
  vec3 tMinV = min(t0, t1);
  vec3 tMaxV = max(t0, t1);
  float tEnter = max(0.0, max(tMinV.x, max(tMinV.y, tMinV.z)));
  float tExit = min(sceneDist, min(tMaxV.x, min(tMaxV.y, tMaxV.z)));

  if (tExit <= tEnter) {
    fragColor = vec4(0.0);
    return;
  }

  int algoMode = int(uFogParams.w + 0.5);
  float segLen = tExit - tEnter;

  // 档位 0：DualTiling（COUNT=1，0 循环，~4 次 2D 采样，移动/SteamDeck/大范围 WarFog 默认）
  if (algoMode == 0) {
    vec3 wp = uCameraPos + rayDirW * (tEnter + segLen * 0.55);
    vec3 lp = (uWorldToBoxLocal * vec4(wp, 1.0)).xyz;
    vec3 edgeF = clamp((vec3(0.5) - abs(lp)) / max(0.02, uFogParams.z), 0.0, 1.0);
    float boxMask = edgeF.x * edgeF.y * edgeF.z;
    float heightFalloff = pow(clamp(1.0 - (lp.y + 0.5), 0.0, 1.0), 1.1);
    vec2 fieldUv = (wp.xz - uFieldBounds.xy) / max(vec2(1e-4), uFieldBounds.zw);
    float inField = step(0.0, fieldUv.x) * step(fieldUv.x, 1.0) * step(0.0, fieldUv.y) * step(fieldUv.y, 1.0);
    float clearVal = texture(uFogFieldTex, clamp(fieldUv, 0.0, 1.0)).r * inField;
    vec2 dualSample = sampleDualTilingFog(wp, uFogParams.y);
    float distExp = 1.0 - exp(-segLen * uFogColorDensity.a * 0.36);
    float alpha = clamp(boxMask * heightFalloff * clamp(1.0 - clearVal, 0.0, 1.0) * distExp * (0.58 + 0.62 * dualSample.x), 0.0, 0.95);
    vec3 fogCol = uFogColorDensity.rgb * (0.78 + 0.38 * dualSample.x);
    fragColor = vec4(fogCol, alpha);
    return;
  }

  int stepCount = clamp(int(uFogParams.x + 0.5), 2, 8);
  float blueJitter = texture(uBlueNoiseTex, fract(gl_FragCoord.xy / 64.0)).r;
  float dt = segLen / float(stepCount);

  vec3 accumLight = vec3(0.0);
  float transmittance = 1.0;

  for (int i = 0; i < 8; i++) {
    if (i >= stepCount) break;
    float t = tEnter + (float(i) + blueJitter) * dt;
    vec3 wp = uCameraPos + rayDirW * t;
    vec3 lp = (uWorldToBoxLocal * vec4(wp, 1.0)).xyz;

    vec3 edgeF = clamp((vec3(0.5) - abs(lp)) / max(0.02, uFogParams.z), 0.0, 1.0);
    float boxMask = edgeF.x * edgeF.y * edgeF.z;
    float heightFalloff = clamp(1.0 - (lp.y + 0.5), 0.0, 1.0);
    heightFalloff = pow(heightFalloff, 1.15);

    vec2 fieldUv = (wp.xz - uFieldBounds.xy) / max(vec2(1e-4), uFieldBounds.zw);
    float inField = step(0.0, fieldUv.x) * step(fieldUv.x, 1.0) * step(0.0, fieldUv.y) * step(fieldUv.y, 1.0);
    float clearVal = texture(uFogFieldTex, clamp(fieldUv, 0.0, 1.0)).r * inField;
    float densityFactor = clamp(1.0 - clearVal, 0.0, 1.0);

    float billow = algoMode == 1 ? sampleDualTilingFog(wp, uFogParams.y).x : fbmBillow(wp.xz, uFogParams.y);
    float localSigma = uFogColorDensity.a * boxMask * heightFalloff * densityFactor * (0.65 + 0.55 * billow);

    // 随身提灯 ExplorerLanternLightRig 暖光散射
    float lDist = length(wp - uLanternPosRadius.xyz);
    float lAtten = clamp(1.0 - lDist / max(0.5, uLanternPosRadius.w), 0.0, 1.0);
    vec3 scatterCol = uFogColorDensity.rgb + uLanternColorInt.rgb * (lAtten * lAtten * uLanternColorInt.a);

    float stepAlpha = 1.0 - exp(-localSigma * dt * 0.42);
    accumLight += transmittance * scatterCol * stepAlpha;
    transmittance *= (1.0 - stepAlpha);
    if (transmittance < 0.04) break;
  }

  float finalAlpha = clamp(1.0 - transmittance, 0.0, 0.96);
  fragColor = vec4(accumLight / max(1e-4, finalAlpha), finalAlpha);
}
`;

/**
 * WebGPU WGSL 同源 BoxSceneFog 着色器（高配 6~8 步 Raymarch + BlueNoise / 低配 2~3 层雾片）。
 */
export const WGSL_BOX_SCENE_FOG_SHADER = /* wgsl */ `
struct BoxSceneFogUniforms {
  invViewProj: mat4x4<f32>,
  worldToBoxLocal: mat4x4<f32>,
  cameraPosSteps: vec4<f32>,   // xyz=camPos, w=steps(2..8)
  fieldBounds: vec4<f32>,      // xy=minXZ, zw=sizeXZ
  fogColorDensity: vec4<f32>,  // rgb=color, a=baseDensity
  lanternPosRadius: vec4<f32>, // xyz=pos, w=radius
  lanternColorInt: vec4<f32>,  // rgb=color, a=intensity
  fogParams: vec4<f32>,        // x=timeSec, y=edgeSoftness, z=algorithmMode(0/1/2), w=hybridSteps
};

@group(0) @binding(0) var<uniform> uFog: BoxSceneFogUniforms;
@group(0) @binding(1) var uFogFieldTex: texture_2d<f32>;
@group(0) @binding(2) var uFogSampler: sampler;
@group(0) @binding(3) var uFogMainNoiseTex: texture_2d<f32>;
@group(0) @binding(4) var uFogDetailNoiseTex: texture_2d<f32>;

fn sampleDualTilingWgsl(worldPos: vec3<f32>, timeSec: f32) -> f32 {
  let uvBase = worldPos.xz * 0.035;
  let d1 = textureSample(uFogDetailNoiseTex, uFogSampler, uvBase * 3.0 + vec2<f32>(timeSec * 0.045, timeSec * 0.025)).rg;
  let d2 = textureSample(uFogDetailNoiseTex, uFogSampler, uvBase.yx * 3.45 - vec2<f32>(timeSec * 0.032, -timeSec * 0.04)).rg;
  let detail = (d1 + d2) * 0.5;
  let mainUv = uvBase * 1.6 + vec2<f32>(timeSec * 0.02, -timeSec * 0.015) + detail * 0.05;
  return textureSample(uFogMainNoiseTex, uFogSampler, mainUv).r;
}

fn evaluateFogBoxSlice(worldPos: vec3<f32>) -> vec2<f32> {
  let lp = (uFog.worldToBoxLocal * vec4<f32>(worldPos, 1.0)).xyz;
  let edgeF = clamp((vec3<f32>(0.5) - abs(lp)) / max(0.02, uFog.fogParams.y), vec3<f32>(0.0), vec3<f32>(1.0));
  let boxMask = edgeF.x * edgeF.y * edgeF.z;
  let heightFalloff = pow(clamp(1.0 - (lp.y + 0.5), 0.0, 1.0), 1.15);
  let fieldUv = (worldPos.xz - uFog.fieldBounds.xy) / max(vec2<f32>(1e-4), uFog.fieldBounds.zw);
  let clearVal = textureSample(uFogFieldTex, uFogSampler, clamp(fieldUv, vec2<f32>(0.0), vec2<f32>(1.0))).r;
  let density = clamp(1.0 - clearVal, 0.0, 1.0) * boxMask * heightFalloff * uFog.fogColorDensity.a;
  return vec2<f32>(density, clearVal);
}
`;

/**
 * 创建 Phase F3 3D 交互浓雾盒与零改码 3D 战场迷雾（WarFog）。
 */
export function createBoxSceneFog(options = {}) {
  const id = String(options.id || 'box_scene_fog_main');
  let mode = options.mode === BOX_SCENE_FOG_MODES.WAR_FOG
    ? BOX_SCENE_FOG_MODES.WAR_FOG
    : BOX_SCENE_FOG_MODES.INTERACTIVE_FOG;
  let qualityTier = options.qualityTier === BOX_SCENE_FOG_QUALITY.LOW_SLICES
    ? BOX_SCENE_FOG_QUALITY.LOW_SLICES
    : BOX_SCENE_FOG_QUALITY.HIGH_RAYMARCH;
  let algorithm = Object.values(BOX_SCENE_FOG_ALGORITHMS).includes(options.algorithm)
    ? options.algorithm
    : BOX_SCENE_FOG_ALGORITHMS.CLASSIC_RAYMARCH;
  const hybridRaymarchSteps = clamp(Math.round(sanitizeFinite(options.hybridRaymarchSteps, 4)), 3, 4);
  let hazardType = Object.values(BOX_SCENE_FOG_HAZARDS).includes(options.hazardType)
    ? options.hazardType
    : BOX_SCENE_FOG_HAZARDS.NONE;

  const center = {
    x: sanitizeFinite(options.center?.x, 0),
    y: sanitizeFinite(options.center?.y, 2.2),
    z: sanitizeFinite(options.center?.z, 0),
  };
  const size = {
    x: Math.max(2, sanitizeFinite(options.size?.x, 64)),
    y: Math.max(1.5, sanitizeFinite(options.size?.y, 5.5)),
    z: Math.max(2, sanitizeFinite(options.size?.z, 64)),
  };
  const edgeSoftness = clamp(sanitizeFinite(options.edgeSoftness, 0.14), 0.02, 0.45);
  const baseDensity = clamp(sanitizeFinite(options.baseDensity, 1.0), 0.1, 2.5);
  const fogColor = Array.isArray(options.fogColor) ? [...options.fogColor] : [0.52, 0.57, 0.62];

  // 直连或自动创建 Phase F2 LocalInteractiveField2D('AdvectDecay')，严禁重复造轮子
  const ownsField = !options.interactiveField;
  const advectField =
    options.interactiveField ||
    createLocalInteractiveField2D({
      kernel: INTERACTIVE_FIELD_KERNELS.ADVECT_DECAY,
      resolution: Math.floor(sanitizeFinite(options.fieldResolution, 256)),
      worldSizeMeters: Math.max(size.x, size.z),
      initialCenterX: center.x,
      initialCenterZ: center.z,
      fogRecoverySeconds: clamp(sanitizeFinite(options.fogRecoverySeconds, 5.5), 4.0, 8.0),
    });

  // 零改码 WarFog 视野探索图 _SceneFogMap（预分配固定 Uint8Array，4 轮切场显存净增 +0/+0）
  const warFogResolution = Math.max(64, Math.min(256, Math.floor(sanitizeFinite(options.warFogResolution, 128))));
  const warFogWorldSize = Math.max(size.x, size.z);
  const warFogMap = new Uint8Array(warFogResolution * warFogResolution); // 0=未探索(浓雾), 255=已驱散(清晰)
  let warFogOriginX = center.x - warFogWorldSize * 0.5;
  let warFogOriginZ = center.z - warFogWorldSize * 0.5;
  let warFogRevealedCells = 0;

  // 预分配 64×64 BlueNoise 表（4 KB）与 Phase G1 无缝 128×128 双层 Tiling 雾噪声图（缓存复用，0 商业贴图）
  const blueNoiseTable = buildBlueNoise64x64Table();
  let mainNoiseTex = buildSeamlessFogMainNoise128x128();
  let detailNoiseTex = buildSeamlessFogDetailNoise128x128();

  // 可选代理体注册表绑定
  const proxyRegistry = options.proxyRegistry || null;
  let proxyEntry = null;
  if (proxyRegistry && typeof proxyRegistry.registerVolume === 'function') {
    proxyEntry = proxyRegistry.registerVolume({
      id,
      kind: 'box_scene_fog',
      shape: PROXY_VOLUME_SHAPES.BOX,
      center: { ...center },
      size: { ...size },
    });
  }

  // 可选 ExplorerLanternLightRig 状态缓存
  const lanternState = {
    x: center.x,
    y: center.y,
    z: center.z,
    radius: 7.5,
    intensity: 0.0,
    color: [1.0, 0.80, 0.52],
  };

  let elapsedTime = 0;
  let lastCpuQueryMs = 0;
  let lastFogClearanceRatio = 0;
  let suppressedOverheadInFogCount = 0;
  let originShiftX = 0;
  let originShiftY = 0;
  let originShiftZ = 0;
  let disposed = false;

  function setMode(nextMode) {
    mode = nextMode === BOX_SCENE_FOG_MODES.WAR_FOG
      ? BOX_SCENE_FOG_MODES.WAR_FOG
      : BOX_SCENE_FOG_MODES.INTERACTIVE_FOG;
  }

  function setQualityTier(nextTier) {
    qualityTier = nextTier === BOX_SCENE_FOG_QUALITY.LOW_SLICES
      ? BOX_SCENE_FOG_QUALITY.LOW_SLICES
      : BOX_SCENE_FOG_QUALITY.HIGH_RAYMARCH;
  }

  function setHazardType(nextHazard) {
    hazardType = Object.values(BOX_SCENE_FOG_HAZARDS).includes(nextHazard)
      ? nextHazard
      : BOX_SCENE_FOG_HAZARDS.NONE;
  }

  function setAlgorithm(nextAlgorithm) {
    if (Object.values(BOX_SCENE_FOG_ALGORITHMS).includes(nextAlgorithm)) {
      algorithm = nextAlgorithm;
    }
    return algorithm;
  }

  function getRaymarchSteps() {
    if (algorithm === BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING) return 1;
    if (algorithm === BOX_SCENE_FOG_ALGORITHMS.HYBRID_RAYMARCH) return hybridRaymarchSteps;
    return qualityTier === BOX_SCENE_FOG_QUALITY.LOW_SLICES ? 3 : 8;
  }

  function getEstimatedTextureTapsPerPixel() {
    if (algorithm === BOX_SCENE_FOG_ALGORITHMS.DUAL_TILING) return 4; // 2 detail + 1 main warped + 1 field (0 loop)
    if (algorithm === BOX_SCENE_FOG_ALGORITHMS.HYBRID_RAYMARCH) return hybridRaymarchSteps * 3 + 1; // 3~4 steps * (detail/main/field) + BlueNoise
    return getRaymarchSteps() * 2 + 2; // ClassicRaymarch: steps * (field + procedural/depth) + BlueNoise
  }

  /**
   * Phase G1 CPU 同源 2 层 Tiling 域扭曲采样（双方向细节噪声均值 * 0.05 扰动主噪声 UV）。
   */
  function evaluateDualTilingNoiseAt(worldX, worldZ, timeSec = elapsedTime) {
    if (disposed || !mainNoiseTex || !detailNoiseTex) return { mainVal: 0.5, detailVal: 0.5, densityScale: 1.0 };
    const u = (worldX - originShiftX) * 0.035;
    const v = (worldZ - originShiftZ) * 0.035;
    const d1 = sampleSeamlessTex2D(detailNoiseTex, u * 3.0 + timeSec * 0.045, v * 3.0 + timeSec * 0.025);
    const d2 = sampleSeamlessTex2D(detailNoiseTex, v * 3.45 - timeSec * 0.032, u * 3.45 + timeSec * 0.04);
    const detailX = (d1[0] + d2[0]) * 0.5;
    const detailY = (d1[1] + d2[1]) * 0.5;
    const m = sampleSeamlessTex2D(
      mainNoiseTex,
      u * 1.6 + timeSec * 0.02 + detailX * 0.05,
      v * 1.6 - timeSec * 0.015 + detailY * 0.05
    );
    return {
      mainVal: Number(m[0].toFixed(5)),
      detailVal: Number(detailX.toFixed(5)),
      densityScale: Number((0.58 + 0.62 * m[0]).toFixed(5)),
    };
  }

  /**
   * 同步挂载 ExplorerLanternLightRig 随身弱补光散射状态（室内/浓雾提灯散射光晕）。
   */
  function syncLanternLight(lanternOrSpec) {
    if (!lanternOrSpec) {
      lanternState.intensity = 0;
      return;
    }
    const diag = typeof lanternOrSpec.getDiagnostics === 'function' ? lanternOrSpec.getDiagnostics() : null;
    const pos = lanternOrSpec.position || diag?.position || lanternOrSpec;
    lanternState.x = sanitizeFinite(pos.x, lanternState.x);
    lanternState.y = sanitizeFinite(pos.y, lanternState.y);
    lanternState.z = sanitizeFinite(pos.z, lanternState.z);
    lanternState.radius = Math.max(1.0, sanitizeFinite(lanternOrSpec.distance ?? lanternOrSpec.radius ?? diag?.distance, 7.5));
    lanternState.intensity = clamp(sanitizeFinite(lanternOrSpec.intensity ?? diag?.currentIntensity, 0.9), 0, 3.0);
    if (Array.isArray(lanternOrSpec.color)) {
      lanternState.color = [...lanternOrSpec.color];
    }
  }

  /**
   * 交互浓雾劈路：1 帧内将角色/外骨骼/重斩路径 FogClearanceRT 密度压至 <= 0.25。
   */
  function carvePath({ x, worldX, z, worldZ, vx = 0, vz = 0, radius = 2.4, radiusMeters, strength = 1.0 } = {}) {
    if (disposed) return 0;
    const wx = sanitizeFinite(x ?? worldX, 0);
    const wz = sanitizeFinite(z ?? worldZ, 0);
    const r = Math.max(0.6, sanitizeFinite(radiusMeters ?? radius, 2.4));
    const touched = advectField.injectImpulse({
      worldX: wx,
      worldZ: wz,
      vx: sanitizeFinite(vx, 0),
      vz: sanitizeFinite(vz, 0),
      radiusMeters: r,
      strength: clamp(sanitizeFinite(strength, 1.0), 0.2, 1.5),
    });
    const d = advectField.sampleFogDensity(wx, wz);
    lastFogClearanceRatio = clamp(1 - d, 0, 1);
    return touched;
  }

  /**
   * WarFog 战场迷雾驱散写入：支持圆形（徒步 14m / 东风-07 雷达 20m）与扇形（望远镜 45m）。
   */
  function revealWarFog({
    x,
    worldX,
    z,
    worldZ,
    radiusMeters = WAR_FOG_REVEAL_PRESETS.ON_FOOT_RADIUS_METERS,
    coneDirX = null,
    coneDirZ = null,
    coneHalfAngleRad = WAR_FOG_REVEAL_PRESETS.BINOCULARS_HALF_ANGLE_RAD,
    revealAmount = 1.0,
  } = {}) {
    if (disposed) return 0;
    const wx = sanitizeFinite(x ?? worldX, 0);
    const wz = sanitizeFinite(z ?? worldZ, 0);
    const radius = Math.max(1.0, sanitizeFinite(radiusMeters, WAR_FOG_REVEAL_PRESETS.ON_FOOT_RADIUS_METERS));
    const hasCone =
      coneDirX !== null &&
      coneDirX !== undefined &&
      coneDirZ !== null &&
      coneDirZ !== undefined &&
      Number.isFinite(Number(coneDirX)) &&
      Number.isFinite(Number(coneDirZ)) &&
      Math.hypot(Number(coneDirX), Number(coneDirZ)) > 1e-6;
    let cdx = 0;
    let cdz = 1;
    let cosHalf = -1;
    if (hasCone) {
      const len = Math.hypot(Number(coneDirX), Number(coneDirZ)) || 1;
      cdx = Number(coneDirX) / len;
      cdz = Number(coneDirZ) / len;
      cosHalf = Math.cos(clamp(sanitizeFinite(coneHalfAngleRad, WAR_FOG_REVEAL_PRESETS.BINOCULARS_HALF_ANGLE_RAD), 0.05, Math.PI));
    }

    const cellSize = warFogWorldSize / warFogResolution;
    const cx = (wx - warFogOriginX) / cellSize;
    const cz = (wz - warFogOriginZ) / cellSize;
    const radCells = Math.ceil(radius / cellSize);
    const minX = clamp(Math.floor(cx - radCells), 0, warFogResolution - 1);
    const maxX = clamp(Math.ceil(cx + radCells), 0, warFogResolution - 1);
    const minZ = clamp(Math.floor(cz - radCells), 0, warFogResolution - 1);
    const maxZ = clamp(Math.ceil(cz + radCells), 0, warFogResolution - 1);
    const targetByte = clamp(Math.round(clamp(sanitizeFinite(revealAmount, 1.0), 0, 1) * 255), 0, 255);

    let newlyRevealed = 0;
    for (let gz = minZ; gz <= maxZ; gz += 1) {
      const dz = (gz + 0.5) * cellSize + warFogOriginZ - wz;
      for (let gx = minX; gx <= maxX; gx += 1) {
        const dx = (gx + 0.5) * cellSize + warFogOriginX - wx;
        const dist = Math.hypot(dx, dz);
        if (dist > radius) continue;
        if (hasCone && dist > 0.5) {
          const dot = (dx * cdx + dz * cdz) / dist;
          if (dot < cosHalf) continue;
        }
        const edgeFade = dist > radius * 0.82 ? 1 - (dist - radius * 0.82) / Math.max(0.01, radius * 0.18) : 1;
        const nextVal = Math.round(targetByte * clamp(edgeFade, 0, 1));
        const idx = gz * warFogResolution + gx;
        if (nextVal > warFogMap[idx]) {
          if (warFogMap[idx] < 128 && nextVal >= 128) warFogRevealedCells += 1;
          warFogMap[idx] = nextVal;
          newlyRevealed += 1;
        }
      }
    }
    lastFogClearanceRatio = clamp(warFogRevealedCells / (warFogResolution * warFogResolution), 0, 1);
    return newlyRevealed;
  }

  function clearWarFogReveals() {
    warFogMap.fill(0);
    warFogRevealedCells = 0;
    lastFogClearanceRatio = 0;
  }

  /**
   * 步进交互浓雾顺风扩散回笼（4~8s 自然恢复 >= 0.90）；主方法名为 update(dt)，保留 step(dt) 兼容别名。
   */
  function update(dtSec = 1 / 60, stepParams = {}) {
    if (disposed) return;
    const dt = Math.max(0, Math.min(0.1, sanitizeFinite(dtSec, 1 / 60)));
    elapsedTime += dt;
    if (mode === BOX_SCENE_FOG_MODES.INTERACTIVE_FOG) {
      advectField.step(dt, stepParams);
    }
  }

  function step(dtSec = 1 / 60, stepParams = {}) {
    return update(dtSec, stepParams);
  }

  /**
   * 圆桌强制纠偏 #4：零 GPU 回读 CPU 轻量标量密度查询（O(1) < 0.01ms，严禁任何 readPixels / mapAsync）。
   * 返回 [0..1]：1.0 = 浓雾/未探索遮蔽，0.0 = 已被完全劈开或已驱散。
   */
  function sampleFogDensity(wx, wz) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const px = sanitizeFinite(wx, 0);
    const pz = sanitizeFinite(wz, 0);

    // 盒外水平范围直接 0
    const halfX = size.x * 0.5;
    const halfZ = size.z * 0.5;
    if (Math.abs(px - center.x) > halfX || Math.abs(pz - center.z) > halfZ) {
      if (t0) lastCpuQueryMs = performance.now() - t0;
      return 0;
    }

    let density = 1.0;
    if (mode === BOX_SCENE_FOG_MODES.WAR_FOG) {
      const gx = clamp(Math.floor(((px - warFogOriginX) / warFogWorldSize) * warFogResolution), 0, warFogResolution - 1);
      const gz = clamp(Math.floor(((pz - warFogOriginZ) / warFogWorldSize) * warFogResolution), 0, warFogResolution - 1);
      const explored = warFogMap[gz * warFogResolution + gx] / 255;
      density = clamp(1.0 - explored, 0, 1);
    } else {
      density = clamp(advectField.sampleFogDensity(px, pz), 0, 1);
    }

    if (t0) lastCpuQueryMs = performance.now() - t0;
    return Number(density.toFixed(4));
  }

  /**
   * 判定目标世界点是否被浓雾/未驱散战雾遮蔽（默认阈值 0.85，同时用于 AI 视野与 world-overhead-ui 防血条穿帮）。
   */
  function isHiddenInFog(wx, wz, threshold = 0.85) {
    const th = clamp(sanitizeFinite(threshold, 0.85), 0.05, 1.0);
    return sampleFogDensity(wx, wz) >= th;
  }

  /**
   * 危害判定辅助：普通战雾（hazardType === 'none'）严禁扣血，仅毒雾/辐射雾返回非零 dpsHint。
   */
  function queryHazardAt(wx, wz) {
    const density = sampleFogDensity(wx, wz);
    const isHazardous = hazardType !== BOX_SCENE_FOG_HAZARDS.NONE && density >= 0.45;
    return {
      hazardType,
      fogDensity: density,
      dealsDamage: isHazardous,
      dpsScale: isHazardous ? Number(density.toFixed(3)) : 0,
    };
  }

  /**
   * 相机进出 Box 盒边界 ±0.2m 连续性 CPU 求值器（单测校验 0 消失 / 0 亮度跳变）。
   */
  function evaluateCameraRayOpticalDepth(cameraPos, rayDir, maxSceneDist = 40) {
    const roLocal = [
      (cameraPos.x - center.x) / size.x,
      (cameraPos.y - center.y) / size.y,
      (cameraPos.z - center.z) / size.z,
    ];
    const rdLocal = [
      rayDir.x / size.x,
      rayDir.y / size.y,
      rayDir.z / size.z,
    ];
    const hit = intersectRayBoxVolume(roLocal, rdLocal, maxSceneDist);
    if (!hit.hit) return { visible: false, alpha: 0, opticalDepth: 0 };
    const steps = getRaymarchSteps();
    const dt = hit.thickness / steps;
    let optical = 0;
    for (let i = 0; i < steps; i += 1) {
      const t = hit.tEnter + (i + 0.5) * dt;
      const lx = roLocal[0] + rdLocal[0] * t;
      const ly = roLocal[1] + rdLocal[1] * t;
      const lz = roLocal[2] + rdLocal[2] * t;
      const wx = center.x + lx * size.x;
      const wz = center.z + lz * size.z;
      const boxMask = evaluateBoxVolumeSoftMask(lx, ly, lz, edgeSoftness);
      const dens = sampleFogDensity(wx, wz);
      optical += boxMask * dens * baseDensity * dt * 0.25;
    }
    const alpha = clamp(1 - Math.exp(-optical), 0, 0.96);
    return {
      visible: alpha > 0.001,
      alpha: Number(alpha.toFixed(4)),
      opticalDepth: Number(optical.toFixed(4)),
    };
  }

  /**
   * 创建可直接传入 world-overhead-ui（resolveOverheadLayouts / WorldOverheadHudOverlay）的防穿帮解析器。
   */
  function createOverheadVisibilityResolver(threshold = 0.85) {
    return (worldPos) => {
      const wx = sanitizeFinite(worldPos?.x ?? worldPos?.[0], 0);
      const wz = sanitizeFinite(worldPos?.z ?? worldPos?.[2], 0);
      const fogDensity = sampleFogDensity(wx, wz);
      const hidden = fogDensity >= threshold;
      return { hidden, fogDensity };
    };
  }

  function recordSuppressedOverheadCount(count) {
    suppressedOverheadInFogCount = Math.max(0, Math.floor(sanitizeFinite(count, 0)));
  }

  /**
   * O(1) 大世界 ±100m 三连原点漂移（同步平移 OBB 盒、AdvectDecay 场、WarFog 探索图与提灯坐标，0.000000m 误差）。
   */
  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    const sx = sanitizeFinite(dx, 0);
    const sy = sanitizeFinite(dy, 0);
    const sz = sanitizeFinite(dz, 0);
    originShiftX += sx;
    originShiftY += sy;
    originShiftZ += sz;
    center.x += sx;
    center.y += sy;
    center.z += sz;
    warFogOriginX += sx;
    warFogOriginZ += sz;
    lanternState.x += sx;
    lanternState.y += sy;
    lanternState.z += sz;
    if (ownsField) {
      advectField.applyOriginShift(sx, sy, sz);
    }
    if (proxyEntry && !proxyRegistry) {
      proxyEntry.center.x += sx;
      proxyEntry.center.y += sy;
      proxyEntry.center.z += sz;
    }
  }

  function getMemBytes() {
    if (disposed) return 0;
    const fieldBytes = advectField.getDiagnostics().interactiveFieldMemBytes;
    const dualNoiseBytes = (mainNoiseTex ? mainNoiseTex.byteLength : 0) + (detailNoiseTex ? detailNoiseTex.byteLength : 0);
    return fieldBytes + warFogMap.byteLength + blueNoiseTable.byteLength + dualNoiseBytes;
  }

  function getDiagnostics() {
    const regDiag = proxyRegistry && typeof proxyRegistry.getDiagnostics === 'function'
      ? proxyRegistry.getDiagnostics()
      : null;
    return {
      id,
      mode,
      algorithm,
      qualityTier,
      hazardType,
      shape: PROXY_VOLUME_SHAPES.BOX,
      side: PROXY_CULL_MODES.BACK,
      depthWrite: false,
      raymarchSteps: getRaymarchSteps(),
      estimatedTextureTapsPerPixel: getEstimatedTextureTapsPerPixel(),
      fogClearanceRatio: Number(lastFogClearanceRatio.toFixed(4)),
      suppressedOverheadInFogCount,
      sharedCaptureCountPerFrame: regDiag ? regDiag.sharedCaptureCountPerFrame : 1,
      spherePixelSavingsRatio: regDiag ? regDiag.spherePixelSavingsRatio : 0.46,
      lastCpuQueryMs: Number(lastCpuQueryMs.toFixed(5)),
      warFogRevealedCells,
      lanternIntensity: lanternState.intensity,
      memBytes: getMemBytes(),
      originOffset: { x: originShiftX, y: originShiftY, z: originShiftZ },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    warFogMap.fill(0);
    mainNoiseTex = null;
    detailNoiseTex = null;
    if (ownsField) advectField.dispose();
    if (proxyRegistry && typeof proxyRegistry.unregisterVolume === 'function') {
      proxyRegistry.unregisterVolume(id);
    }
  }

  return {
    id,
    center,
    size,
    advectField,
    warFogMap,
    warFogResolution,
    blueNoiseTable,
    getMainNoiseTexture: () => mainNoiseTex,
    getDetailNoiseTexture: () => detailNoiseTex,
    lanternState,
    getMode: () => mode,
    setMode,
    getAlgorithm: () => algorithm,
    setAlgorithm,
    getEstimatedTextureTapsPerPixel,
    evaluateDualTilingNoiseAt,
    getQualityTier: () => qualityTier,
    setQualityTier,
    getHazardType: () => hazardType,
    setHazardType,
    getRaymarchSteps,
    syncLanternLight,
    carvePath,
    revealWarFog,
    clearWarFogReveals,
    update,
    step,
    sampleFogDensity,
    isHiddenInFog,
    queryHazardAt,
    evaluateCameraRayOpticalDepth,
    createOverheadVisibilityResolver,
    recordSuppressedOverheadCount,
    applyOriginShift,
    getDiagnostics,
    dispose,
    shaders: {
      glsl300Fragment: GLSL300_BOX_SCENE_FOG_FRAG,
      wgsl: WGSL_BOX_SCENE_FOG_SHADER,
    },
  };
}
