// InteractiveFieldShadersAndContracts.js — 局部动态滚动场契约常量、固定点工具与 WebGL2/WebGPU 同源更新着色器（L2 · <=200L）。
// 单一职责：隔离 GLSL 300 es Ping-Pong 片元核、WGSL Compute 核与预算契约，供 LocalInteractiveField2D 与 CPU 仿真核共享。

import { computeDispatchDimensions } from '../common/ComputeShaderTools.js';
import { composeShaderSource } from '../common/ShaderLibTools.js';

export const INTERACTIVE_FIELD_KERNELS = Object.freeze({
  WAVE: 'wave',
  ADVECT_DECAY: 'advect_decay',
  SPRING_DECAY: 'spring_decay',
});

export const INTERACTIVE_FIELD_MAX_BYTES = 1048576; // 硬预算 < 1 MB
export const INTERACTIVE_FIELD_BUDGET = Object.freeze({
  maxMemBytes: INTERACTIVE_FIELD_MAX_BYTES,
  maxStepMs: 0.15,
});

export const INTERACTIVE_FIELD_FIXED_SCALE = 16384; // Int16 [-32767..32767] 映射 [-2.0..+2.0]，精度 0.000061
export const INTERACTIVE_FIELD_INV_FIXED_SCALE = 1 / INTERACTIVE_FIELD_FIXED_SCALE;
export const INTERACTIVE_FIELD_TILE_SIZE = 16; // 256 / 16 = 16×16 稀疏活跃瓦片，保证 CPU 参考单步 < 0.15ms

export function clampInteractiveScalar(value, minValue, maxValue) {
  return value < minValue ? minValue : value > maxValue ? maxValue : value;
}

export function encodeInteractiveFixed16(value) {
  return clampInteractiveScalar(Math.round(value * INTERACTIVE_FIELD_FIXED_SCALE), -32767, 32767);
}

/**
 * WebGL2 GLSL 300 es — Wave 水面 2D 波动方程 Ping-Pong 更新片元着色器。
 */
export const GLSL300_INTERACTIVE_FIELD_WAVE_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uPrevStateTex;   // R = h_curr, G = h_prev (编码到 [0..1] 中心 0.5)
uniform vec2 uTexelSize;
uniform vec2 uScrollDeltaUv;       // 整像素滚动偏移
uniform float uDamping;
uniform vec4 uImpulsePosRadStr;    // xy = uv, z = radiusUv, w = strength
out vec4 fragColor;

float dec(float v) { return (v - 0.5) * 4.0; }
float enc(float v) { return clamp(v * 0.25 + 0.5, 0.0, 1.0); }

void main() {
  vec2 uv = vUv + uScrollDeltaUv;
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    fragColor = vec4(0.5, 0.5, 0.5, 1.0);
    return;
  }
  vec2 c = texture(uPrevStateTex, uv).rg;
  float hCurr = dec(c.r);
  float hPrev = dec(c.g);
  float hL = dec(texture(uPrevStateTex, uv - vec2(uTexelSize.x, 0.0)).r);
  float hR = dec(texture(uPrevStateTex, uv + vec2(uTexelSize.x, 0.0)).r);
  float hD = dec(texture(uPrevStateTex, uv - vec2(0.0, uTexelSize.y)).r);
  float hU = dec(texture(uPrevStateTex, uv + vec2(0.0, uTexelSize.y)).r);

  float hNext = ((hL + hR + hD + hU) * 0.5 - hPrev) * uDamping;
  float d = length(uv - uImpulsePosRadStr.xy);
  if (uImpulsePosRadStr.z > 0.0 && d < uImpulsePosRadStr.z) {
    float w = 1.0 - smoothstep(0.0, uImpulsePosRadStr.z, d);
    hNext += uImpulsePosRadStr.w * w;
  }
  fragColor = vec4(enc(clamp(hNext, -1.8, 1.8)), enc(hCurr), 0.5, 1.0);
}
`;

/**
 * WebGL2 GLSL 300 es — AdvectDecay 浓雾劈路与顺风回笼 Ping-Pong 更新片元着色器。
 */
export const GLSL300_INTERACTIVE_FIELD_ADVECT_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uPrevStateTex;   // R = clearance [0..1] (1=完全劈开), G = sidePush
uniform vec2 uTexelSize;
uniform vec2 uScrollDeltaUv;
uniform vec3 uWindAndRecovery;     // xy = upwindOffsetUv, z = recoveryDelta
uniform vec4 uImpulsePosRadStr;
out vec4 fragColor;

void main() {
  vec2 uv = vUv + uScrollDeltaUv - uWindAndRecovery.xy;
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  float c0 = texture(uPrevStateTex, uv).r;
  float avg = (
    texture(uPrevStateTex, uv - vec2(uTexelSize.x, 0.0)).r +
    texture(uPrevStateTex, uv + vec2(uTexelSize.x, 0.0)).r +
    texture(uPrevStateTex, uv - vec2(0.0, uTexelSize.y)).r +
    texture(uPrevStateTex, uv + vec2(0.0, uTexelSize.y)).r
  ) * 0.25;
  float clearance = max(0.0, mix(c0, avg, 0.22) - uWindAndRecovery.z);
  float d = length(vUv - uImpulsePosRadStr.xy);
  if (uImpulsePosRadStr.z > 0.0 && d < uImpulsePosRadStr.z) {
    float w = 1.0 - smoothstep(0.0, uImpulsePosRadStr.z, d);
    clearance = max(clearance, clamp(w * uImpulsePosRadStr.w, 0.0, 1.0));
  }
  fragColor = vec4(clearance, 0.0, 0.0, 1.0);
}
`;

/**
 * WebGL2 GLSL 300 es — SpringDecay 踩草倒伏回弹 Ping-Pong 更新片元着色器。
 */
export const GLSL300_INTERACTIVE_FIELD_SPRING_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uPrevStateTex;   // RG = bendXZ 编码到 [0..1] 中心 0.5
uniform vec2 uScrollDeltaUv;
uniform float uDecayFactor;
uniform vec4 uImpulsePosRadStr;
uniform vec2 uImpulseDirXZ;
out vec4 fragColor;

void main() {
  vec2 uv = vUv + uScrollDeltaUv;
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    fragColor = vec4(0.5, 0.5, 0.0, 1.0);
    return;
  }
  vec2 bend = (texture(uPrevStateTex, uv).rg - 0.5) * 2.0 * uDecayFactor;
  float d = length(vUv - uImpulsePosRadStr.xy);
  if (uImpulsePosRadStr.z > 0.0 && d < uImpulsePosRadStr.z) {
    float w = 1.0 - smoothstep(0.0, uImpulsePosRadStr.z, d);
    vec2 outDir = d > 1e-4 ? normalize(vUv - uImpulsePosRadStr.xy) : uImpulseDirXZ;
    bend = clamp(bend + mix(outDir, uImpulseDirXZ, 0.55) * (w * uImpulsePosRadStr.w), vec2(-1.0), vec2(1.0));
  }
  fragColor = vec4(bend * 0.5 + 0.5, length(bend), 1.0);
}
`;

/**
 * WebGPU WGSL Compute Shader — 统一三核（0=Wave / 1=AdvectDecay / 2=SpringDecay）256×256 并行更新。
 * 经 ShaderLibTools.composeShaderSource 复用 thread 越界与扁平索引工具。
 */
export const WGSL_INTERACTIVE_FIELD_COMPUTE = composeShaderSource({
  target: 'wgsl',
  modules: ['thread'],
  body: /* wgsl */ `
struct FieldUniforms {
  resolutionAndKernel: vec4<u32>, // x=res, y=kernel(0=wave,1=advect,2=spring), z=scrollX, w=scrollZ
  params: vec4<f32>,              // x=dampingOrDecay, y=windX, z=windZ, w=recoveryDelta
};

@group(0) @binding(0) var<uniform> uField: FieldUniforms;
@group(0) @binding(1) var<storage, read> srcState: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read_write> dstState: array<vec2<f32>>;

@compute @workgroup_size(8, 8)
fn csStepInteractiveField(@builtin(global_invocation_id) gid: vec3<u32>) {
  let res = uField.resolutionAndKernel.x;
  if (ftIsOutOfBounds2D(gid.xy, vec2<u32>(res, res))) { return; }
  let idx = ftFlatIndex2D(gid.xy, res);
  let k = uField.resolutionAndKernel.y;
  let cur = srcState[idx];

  if (k == 0u) {
    let xm = select(gid.x - 1u, 0u, gid.x == 0u);
    let xp = min(res - 1u, gid.x + 1u);
    let ym = select(gid.y - 1u, 0u, gid.y == 0u);
    let yp = min(res - 1u, gid.y + 1u);
    let avg = (srcState[gid.y * res + xm].x + srcState[gid.y * res + xp].x + srcState[ym * res + gid.x].x + srcState[yp * res + gid.x].x) * 0.5;
    let nextH = clamp((avg - cur.y) * uField.params.x, -1.8, 1.8);
    dstState[idx] = vec2<f32>(nextH, cur.x);
  } else if (k == 1u) {
    let xm = select(gid.x - 1u, 0u, gid.x == 0u);
    let xp = min(res - 1u, gid.x + 1u);
    let ym = select(gid.y - 1u, 0u, gid.y == 0u);
    let yp = min(res - 1u, gid.y + 1u);
    let avg = (srcState[gid.y * res + xm].x + srcState[gid.y * res + xp].x + srcState[ym * res + gid.x].x + srcState[yp * res + gid.x].x) * 0.25;
    let nextClear = max(0.0, mix(cur.x, avg, 0.22) - uField.params.w);
    dstState[idx] = vec2<f32>(nextClear, cur.y * 0.9);
  } else {
    dstState[idx] = cur * uField.params.x;
  }
}
`,
});

export function computeInteractiveFieldDispatchDims(resolution = 256, out = null) {
  return computeDispatchDimensions(resolution, resolution, 1, [8, 8, 1], out);
}
