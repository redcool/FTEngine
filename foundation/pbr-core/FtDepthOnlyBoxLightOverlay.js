// FtDepthOnlyBoxLightOverlay.js — L0 纯深度轻量艺术氛围 BoxLight 叠加契约（0 G-Buffer / 0 DOM / 0 Three · <=220L）。
// 架构定位（决策 #167）：
//   - 轻艺术氛围补光 / 空间光晕 / 环境染色叠加（Additive Blend），仅采深度缓冲重建世界坐标，完全不碰 G-Buffer；
//   - 与 3D Clustered 主物理 PBR 照明职责正交、互不替代，零显存膨胀且跨 WebGPU / WebGL2 1:1 同源！

export const DEPTH_ONLY_BOX_LIGHT_SHAPES = Object.freeze({
  SPHERE: 0,
  BOX: 1,
});

export const DEPTH_ONLY_BOX_LIGHT_STRIDE_F32 = 16;
export const DEPTH_ONLY_BOX_LIGHT_STRIDE_BYTES = 64;

function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
function smoothstep(e0, e1, x) {
  if (Math.abs(e1 - e0) < 1e-6) return x >= e1 ? 1 : 0;
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function normalizeQuat(q) {
  const qx = Number(q?.[0]) || 0, qy = Number(q?.[1]) || 0, qz = Number(q?.[2]) || 0;
  const qw = Number.isFinite(Number(q?.[3])) ? Number(q[3]) : 1;
  const l = Math.hypot(qx, qy, qz, qw);
  if (l <= 1e-6) return [0, 0, 0, 1];
  const s = qw < 0 ? -1 / l : 1 / l;
  return [qx * s, qy * s, qz * s, qw * s];
}

function rotateByInvQuat(vx, vy, vz, q) {
  // 单位四元数共轭 (-qx, -qy, -qz, qw)
  const qx = -q[0], qy = -q[1], qz = -q[2], qw = q[3];
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

/** 创建标准化的纯深度轻量氛围 BoxLight 规格（仅做艺术氛围加性补光，不替代 3D Clustered 主物理 PBR）。 */
export function createDepthOnlyBoxLightSpec(options = {}) {
  const rawShape = String(options.shape || 'box').toLowerCase();
  const shape = rawShape === 'sphere' || options.shape === DEPTH_ONLY_BOX_LIGHT_SHAPES.SPHERE ? 'sphere' : 'box';
  const pos = Array.isArray(options.position) && options.position.length >= 3
    ? [Number(options.position[0]) || 0, Number(options.position[1]) || 0, Number(options.position[2]) || 0]
    : [Number(options.x) || 0, Number(options.y) || 0, Number(options.z) || 0];
  const defaultExt = Number.isFinite(Number(options.radius)) && Number(options.radius) > 0 ? Number(options.radius) : 6.0;
  const halfExtents = Array.isArray(options.halfExtents) && options.halfExtents.length >= 3
    ? [0, 1, 2].map((i) => Math.max(0.05, Number(options.halfExtents[i]) || defaultExt))
    : [defaultExt, defaultExt, defaultExt];
  const color = Array.isArray(options.color) && options.color.length >= 3
    ? [0, 1, 2].map((i) => Math.max(0, Number(options.color[i]) || 0))
    : [1.0, 0.72, 0.42];
  return {
    id: String(options.id || 'depth_box_light'),
    enabled: options.enabled !== false,
    shape,
    shapeId: shape === 'sphere' ? DEPTH_ONLY_BOX_LIGHT_SHAPES.SPHERE : DEPTH_ONLY_BOX_LIGHT_SHAPES.BOX,
    position: pos,
    halfExtents,
    rotationQuat: normalizeQuat(options.rotationQuat),
    color,
    intensity: Math.max(0, Number.isFinite(Number(options.intensity)) ? Number(options.intensity) : 0.65),
    edgeSoftness: Math.max(0.02, Math.min(1.0, Number.isFinite(Number(options.edgeSoftness)) ? Number(options.edgeSoftness) : 0.45)),
    falloffPower: Math.max(0.25, Math.min(8.0, Number.isFinite(Number(options.falloffPower)) ? Number(options.falloffPower) : 1.5)),
    blendMode: 'additive',
    gBufferRequired: false,
  };
}

/** 将 Depth-Only BoxLight 规格打包为 16B 对齐 64B GPU 浮点缓冲（enabled===false 强制 intensity=0）。 */
export function packDepthOnlyBoxLightFloat32(spec, out16 = new Float32Array(DEPTH_ONLY_BOX_LIGHT_STRIDE_F32)) {
  const s = createDepthOnlyBoxLightSpec(spec);
  const effInt = s.enabled ? s.intensity : 0.0;
  out16[0] = s.position[0]; out16[1] = s.position[1]; out16[2] = s.position[2]; out16[3] = s.shapeId;
  out16[4] = s.halfExtents[0]; out16[5] = s.halfExtents[1]; out16[6] = s.halfExtents[2]; out16[7] = s.edgeSoftness;
  out16[8] = s.color[0]; out16[9] = s.color[1]; out16[10] = s.color[2]; out16[11] = effInt;
  out16[12] = s.rotationQuat[0]; out16[13] = s.rotationQuat[1]; out16[14] = s.rotationQuat[2]; out16[15] = s.falloffPower;
  return out16;
}

/** CPU 同源评估 Depth-Only 轻氛围 BoxLight 叠加辐射度（盒/球内柔和渐变、外部严格归零）。 */
export function evalDepthOnlyBoxLightCpu(spec, worldPos3) {
  const s = createDepthOnlyBoxLightSpec(spec);
  if (!s.enabled || s.intensity <= 1e-6 || !Array.isArray(worldPos3) || worldPos3.length < 3) {
    return { weight: 0, inside: false, color: [0, 0, 0] };
  }
  const dx = (Number(worldPos3[0]) || 0) - s.position[0];
  const dy = (Number(worldPos3[1]) || 0) - s.position[1];
  const dz = (Number(worldPos3[2]) || 0) - s.position[2];
  const [lx, ly, lz] = rotateByInvQuat(dx, dy, dz, s.rotationQuat);
  const qx = lx / s.halfExtents[0], qy = ly / s.halfExtents[1], qz = lz / s.halfExtents[2];

  let metric = 0;
  let coreFalloff = 0;
  if (s.shapeId === DEPTH_ONLY_BOX_LIGHT_SHAPES.SPHERE) {
    metric = Math.hypot(qx, qy, qz);
    if (metric >= 1.0) return { weight: 0, inside: false, color: [0, 0, 0] };
    coreFalloff = Math.pow(Math.max(0, 1.0 - metric * metric), s.falloffPower);
  } else {
    metric = Math.max(Math.abs(qx), Math.abs(qy), Math.abs(qz));
    if (metric >= 1.0) return { weight: 0, inside: false, color: [0, 0, 0] };
    coreFalloff = 0.35 + 0.65 * Math.pow(Math.max(0, 1.0 - metric), s.falloffPower);
  }
  const edge = smoothstep(1.0, Math.max(0.0, 1.0 - s.edgeSoftness), metric);
  const weight = clamp01(edge * coreFalloff);
  const gain = s.intensity * weight;
  return {
    weight,
    inside: weight > 0,
    color: [s.color[0] * gain, s.color[1] * gain, s.color[2] * gain],
  };
}

/** WGSL 纯深度轻量氛围 BoxLight 叠加片段（仅需深度重建世界坐标，0 G-Buffer 依赖，100% 独立编译通过）。 */
export const WGSL_DEPTH_ONLY_BOX_LIGHT_OVERLAY = /* wgsl */ `
struct FtDepthOnlyBoxLight {
  posAndShape : vec4<f32>,         // xyz = center, w = 0(sphere) | 1(box)
  halfExtAndSoftness : vec4<f32>,  // xyz = halfExtents, w = edgeSoftness [0.02..1]
  colorAndIntensity : vec4<f32>,   // rgb = moodColor, w = intensity
  rotXyzAndPower : vec4<f32>,      // xyz = quat.xyz (qw >= 0 reconstructed), w = falloffPower
};

fn ftDepthBoxUnprojectRevZ(ndcXY : vec2<f32>, revZ : f32, invViewProj : mat4x4<f32>) -> vec3<f32> {
  let ndcZ = 1.0 - 2.0 * revZ;
  let w4 = invViewProj * vec4<f32>(ndcXY, ndcZ, 1.0);
  let invW = 1.0 / select(max(w4.w, 1e-5), min(w4.w, -1e-5), w4.w < 0.0);
  return w4.xyz * invW;
}

fn ftDepthBoxRotInvQuat(v : vec3<f32>, qxyz : vec3<f32>) -> vec3<f32> {
  let qw = sqrt(max(0.0, 1.0 - dot(qxyz, qxyz)));
  let iq = -qxyz;
  let t = 2.0 * cross(iq, v);
  return v + qw * t + cross(iq, t);
}

fn ftEvalDepthOnlyBoxLight(box : FtDepthOnlyBoxLight, wp : vec3<f32>) -> vec3<f32> {
  if (box.colorAndIntensity.w <= 1e-5) { return vec3<f32>(0.0); }
  let localP = ftDepthBoxRotInvQuat(wp - box.posAndShape.xyz, box.rotXyzAndPower.xyz);
  let q = localP / max(box.halfExtAndSoftness.xyz, vec3<f32>(0.05));
  let isBox = box.posAndShape.w > 0.5;
  let metric = select(length(q), max(max(abs(q.x), abs(q.y)), abs(q.z)), isBox);
  if (metric >= 1.0) { return vec3<f32>(0.0); }
  let soft = clamp(box.halfExtAndSoftness.w, 0.02, 1.0);
  let pwr = clamp(box.rotXyzAndPower.w, 0.25, 8.0);
  let edge = smoothstep(1.0, max(0.0, 1.0 - soft), metric);
  let core = select(pow(max(0.0, 1.0 - metric * metric), pwr), 0.35 + 0.65 * pow(max(0.0, 1.0 - metric), pwr), isBox);
  return box.colorAndIntensity.rgb * (box.colorAndIntensity.w * clamp(edge * core, 0.0, 1.0));
}
`;

/** GLSL 300 es 同源纯深度轻量氛围 BoxLight 叠加片段（WebGL2 保底 0 G-Buffer 对齐）。 */
export const GLSL300_DEPTH_ONLY_BOX_LIGHT_OVERLAY = /* glsl */ `
vec3 ftEvalDepthOnlyBoxLight(
  vec3 wp, vec3 center, vec3 halfExtents, float shapeId, float edgeSoftness, vec3 color, float intensity, float falloffPower
) {
  if (intensity <= 1e-5) return vec3(0.0);
  vec3 q = (wp - center) / max(halfExtents, vec3(0.05));
  bool isBox = shapeId > 0.5;
  float metric = isBox ? max(max(abs(q.x), abs(q.y)), abs(q.z)) : length(q);
  if (metric >= 1.0) return vec3(0.0);
  float soft = clamp(edgeSoftness, 0.02, 1.0);
  float pwr = clamp(falloffPower, 0.25, 8.0);
  float edge = smoothstep(1.0, max(0.0, 1.0 - soft), metric);
  float core = isBox ? (0.35 + 0.65 * pow(max(0.0, 1.0 - metric), pwr)) : pow(max(0.0, 1.0 - metric * metric), pwr);
  return color * (intensity * clamp(edge * core, 0.0, 1.0));
}
`;
