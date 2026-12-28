// CoreShaderLibrary.js — 跨平台基础数学与数值安全抽象层（对标 Unity Core.hlsl + Common.hlsl，无引擎前缀·驼峰命名，L0 · <=135L）。
// 彻底防护移动端 fp16/mediump 除零、零向量归一化、负底数 pow 与 HDR NaN/Inf 溢出。

import {
  buildPlatformDefinesWgsl,
  buildPlatformDefinesGlsl300,
  resolveShaderPlatformProfile,
} from './ShaderApiPlatform.js';

/** 生成 WGSL Core 基础库（包含平台常量与安全数学函数）。 */
export function buildCoreShaderWgsl(profile = null) {
  const p = resolveShaderPlatformProfile('wgsl', profile);
  return `${buildPlatformDefinesWgsl(p)}

// --- ShaderLibrary: Core / Common (WGSL) ---
const PI : f32 = 3.14159265359;
const TWO_PI : f32 = 6.28318530718;
const INV_PI : f32 = 0.31830988618;
const FLT_EPS : f32 = 1e-5;
const HALF_MAX_SAFE : f32 = 65504.0;

fn Saturate(x : f32) -> f32 {
  return clamp(x, 0.0, 1.0);
}

fn Saturate3(v : vec3<f32>) -> vec3<f32> {
  return clamp(v, vec3<f32>(0.0), vec3<f32>(1.0));
}

fn SafeRcp(x : f32) -> f32 {
  let signX = select(-1.0, 1.0, x >= 0.0);
  return 1.0 / select(signX * FLT_EPS, x, abs(x) > FLT_EPS);
}

fn SafeNormalize(v : vec3<f32>) -> vec3<f32> {
  let lenSq = dot(v, v);
  return select(vec3<f32>(0.0, 1.0, 0.0), v * inverseSqrt(max(lenSq, 1e-12)), lenSq > 1e-12);
}

fn PositivePow(baseVal : f32, power : f32) -> f32 {
  return pow(max(baseVal, FLT_EPS), power);
}

fn ClampHdr(color : vec3<f32>, maxLuminance : f32) -> vec3<f32> {
  return clamp(color, vec3<f32>(0.0), vec3<f32>(min(maxLuminance, HALF_MAX_SAFE)));
}

fn Smoothstep01(x : f32) -> f32 {
  let t = clamp(x, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

fn InterleavedGradientNoise(pixelCoord : vec2<f32>) -> f32 {
  let magic = vec3<f32>(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(pixelCoord, magic.xy)));
}
`;
}

/** 生成 GLSL 300 es Core 基础库（与 WGSL 100% 数值语义等价）。 */
export function buildCoreShaderGlsl300(profile = null) {
  const p = resolveShaderPlatformProfile('glsl300', profile);
  return `${buildPlatformDefinesGlsl300(p)}

// --- ShaderLibrary: Core / Common (GLSL 300 es) ---
const float PI = 3.14159265359;
const float TWO_PI = 6.28318530718;
const float INV_PI = 0.31830988618;
const float FLT_EPS = 1e-5;
const float HALF_MAX_SAFE = 65504.0;

float Saturate(float x) {
  return clamp(x, 0.0, 1.0);
}

vec3 Saturate3(vec3 v) {
  return clamp(v, vec3(0.0), vec3(1.0));
}

float SafeRcp(float x) {
  float signX = (x >= 0.0) ? 1.0 : -1.0;
  return 1.0 / ((abs(x) > FLT_EPS) ? x : (signX * FLT_EPS));
}

vec3 SafeNormalize(vec3 v) {
  float lenSq = dot(v, v);
  return (lenSq > 1e-12) ? (v * inversesqrt(max(lenSq, 1e-12))) : vec3(0.0, 1.0, 0.0);
}

float PositivePow(float baseVal, float power) {
  return pow(max(baseVal, FLT_EPS), power);
}

vec3 ClampHdr(vec3 color, float maxLuminance) {
  return clamp(color, vec3(0.0), vec3(min(maxLuminance, HALF_MAX_SAFE)));
}

float Smoothstep01(float x) {
  float t = clamp(x, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

float InterleavedGradientNoise(vec2 pixelCoord) {
  vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(pixelCoord, magic.xy)));
}
`;
}
