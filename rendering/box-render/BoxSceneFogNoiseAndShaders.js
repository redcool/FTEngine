// BoxSceneFogNoiseAndShaders.js — BoxSceneFog 常量契约、无缝 128×128 / 64×64 蓝噪生成器与双轨 GLSL/WGSL 着色器子单元（SPEC-ENG-KISS-001 <=320L）。

import { evaluateIgnNoiseCpu } from '../common/ShaderLibTools.js';

export const BOX_SCENE_FOG_MODES = Object.freeze({
  INTERACTIVE_FOG: 'interactive_fog',
  WAR_FOG: 'war_fog',
});

export const BOX_SCENE_FOG_QUALITY = Object.freeze({
  HIGH_RAYMARCH: 'high_raymarch',
  LOW_SLICES: 'low_slices',
});

export const BOX_SCENE_FOG_ALGORITHMS = Object.freeze({
  DUAL_TILING: 'DualTiling',
  HYBRID_RAYMARCH: 'HybridRaymarch',
  CLASSIC_RAYMARCH: 'ClassicRaymarch',
});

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

const DUAL_FOG_NOISE_CACHE = new Map();

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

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
        v1 = clamp01(0.55 * n4 + 0.30 * n8 + 0.15 * n16);
        v2 = clamp01(0.45 * n4 + 0.35 * n8 + 0.20 * n16);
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

export function buildSeamlessFogMainNoise128x128() {
  return buildSeamlessNoise128('main');
}

export function buildSeamlessFogDetailNoise128x128() {
  return buildSeamlessNoise128('detail');
}

export function sampleSeamlessTex2D(tex, u, v) {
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

export function buildBlueNoise64x64Table() {
  const size = 64;
  const table = new Uint8Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const ign = evaluateIgnNoiseCpu(x, y);
      table[y * size + x] = Math.max(0, Math.min(255, Math.floor(ign * 255)));
    }
  }
  return table;
}

export const GLSL300_BOX_SCENE_FOG_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vScreenUv;
in vec3 vWorldPos;

uniform sampler2D uDepthTex;
uniform sampler2D uFogFieldTex;
uniform sampler2D uBlueNoiseTex;
uniform sampler2D uFogMainNoiseTex;
uniform sampler2D uFogDetailNoiseTex;
uniform mat4 uInvViewProj;
uniform mat4 uWorldToBoxLocal;
uniform vec3 uCameraPos;
uniform vec4 uFieldBounds;
uniform vec4 uFogColorDensity;
uniform vec4 uLanternPosRadius;
uniform vec4 uLanternColorInt;
uniform vec4 uFogParams;
uniform vec4 uDualTilingParams;

out vec4 fragColor;

float hashNoise(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float fbmBillow(vec2 p, float t) {
  vec2 q = p * 0.12 + vec2(t * 0.09, -t * 0.06);
  return 0.5 + 0.32 * sin(q.x * 2.1 + cos(q.y * 1.9)) + 0.18 * cos(q.y * 3.7 - q.x * 1.6);
}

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
    float heightFalloff = pow(clamp(1.0 - (lp.y + 0.5), 0.0, 1.0), 1.15);

    vec2 fieldUv = (wp.xz - uFieldBounds.xy) / max(vec2(1e-4), uFieldBounds.zw);
    float inField = step(0.0, fieldUv.x) * step(fieldUv.x, 1.0) * step(0.0, fieldUv.y) * step(fieldUv.y, 1.0);
    float clearVal = texture(uFogFieldTex, clamp(fieldUv, 0.0, 1.0)).r * inField;
    float densityFactor = clamp(1.0 - clearVal, 0.0, 1.0);

    float billow = algoMode == 1 ? sampleDualTilingFog(wp, uFogParams.y).x : fbmBillow(wp.xz, uFogParams.y);
    float localSigma = uFogColorDensity.a * boxMask * heightFalloff * densityFactor * (0.65 + 0.55 * billow);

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

export const WGSL_BOX_SCENE_FOG_SHADER = /* wgsl */ `
struct BoxSceneFogUniforms {
  invViewProj: mat4x4<f32>,
  worldToBoxLocal: mat4x4<f32>,
  cameraPosSteps: vec4<f32>,
  fieldBounds: vec4<f32>,
  fogColorDensity: vec4<f32>,
  lanternPosRadius: vec4<f32>,
  lanternColorInt: vec4<f32>,
  fogParams: vec4<f32>,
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
