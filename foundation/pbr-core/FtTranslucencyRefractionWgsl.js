// FtTranslucencyRefractionWgsl.js — L0 屏幕空间透明折射、色散、深度防前景穿帮与 WBOIT+3D Clustered 受光着色核（WGSL/GLSL 同源 · 0 StorageBuffer · <=240L）。

export const FT_REFRACTION_STORAGE_BUFFER_COUNT = 0; // 仅使用只读采样纹理与 Uniform，严守 <=8 StorageBuffer

/** 玻璃/冰霜/能量护盾/薄雾等半透明物理材质预设（IOR 折射率、色散、WBOIT 深度权重系数）。 */
export const FT_TRANSLUCENCY_PRESETS = Object.freeze({
  glass: Object.freeze({ ior: 1.52, dispersion: 0.035, refractionStrength: 0.045, roughness: 0.08, opacity: 0.32, tintRgb: [0.92, 0.98, 1.0], wboitDepthScale: 0.03 }),
  ice: Object.freeze({ ior: 1.31, dispersion: 0.028, refractionStrength: 0.055, roughness: 0.22, opacity: 0.58, tintRgb: [0.76, 0.92, 1.0], wboitDepthScale: 0.035 }),
  energy_shield: Object.freeze({ ior: 1.18, dispersion: 0.06, refractionStrength: 0.038, roughness: 0.14, opacity: 0.42, tintRgb: [0.28, 0.85, 1.0], wboitDepthScale: 0.025 }),
  thin_mist: Object.freeze({ ior: 1.02, dispersion: 0.005, refractionStrength: 0.008, roughness: 0.85, opacity: 0.24, tintRgb: [0.88, 0.91, 0.95], wboitDepthScale: 0.02 }),
});

function finite(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function clamp(value, lo, hi) { return value < lo ? lo : (value > hi ? hi : value); }

/** 基于折射率 IOR 精确计算电介质法向反射率 F0 与 Schlick Fresnel 系数。 */
export function computeSchlickFresnelFromIorCpu(nDotV, ior = 1.52) {
  const safeIor = clamp(finite(ior, 1.52), 1.0, 2.5);
  const f0Root = (safeIor - 1.0) / (safeIor + 1.0);
  const f0 = f0Root * f0Root;
  const oneMinus = clamp(1.0 - clamp(finite(nDotV, 0.5), 0.0, 1.0), 0.0, 1.0);
  const pow5 = oneMinus * oneMinus * oneMinus * oneMinus * oneMinus;
  return f0 + (1.0 - f0) * pow5;
}

/**
 * CPU 1:1 同源屏幕空间折射 UV、RGB 色散偏移与深度防前景穿帮校验。
 * 若折射采样点落在玻璃前方的前景遮挡物上（backgroundLinearDepth < surfaceLinearDepth - bias），自动拒绝并回退至未折射 UV。
 */
export function computeRefractionScreenUvCpu({
  screenUv = [0.5, 0.5], viewNormal = [0, 0, 1], surfaceLinearDepth = 5.0, backgroundLinearDepth = 12.0,
  ior = 1.52, refractionStrength = 0.045, dispersion = 0.035, depthBiasMeters = 0.02,
} = {}) {
  const u0 = clamp(finite(screenUv[0], 0.5), 0.002, 0.998), v0 = clamp(finite(screenUv[1], 0.5), 0.002, 0.998);
  const scale = (1.0 - 1.0 / clamp(finite(ior, 1.52), 1.0, 2.5)) * Math.max(0, finite(refractionStrength, 0.045));
  const offX = clamp(finite(viewNormal[0], 0) * scale, -0.15, 0.15);
  const offY = clamp(-finite(viewNormal[1], 0) * scale, -0.15, 0.15);
  const foregroundBlocked = Math.max(0, finite(backgroundLinearDepth, 12.0)) < Math.max(0.01, finite(surfaceLinearDepth, 5.0)) - Math.max(0, finite(depthBiasMeters, 0.02));
  const effScale = foregroundBlocked ? 0.0 : 1.0;
  const disp = clamp(finite(dispersion, 0.035), 0.0, 0.25);
  const makeUv = (factor) => [clamp(u0 + offX * effScale * factor, 0.002, 0.998), clamp(v0 + offY * effScale * factor, 0.002, 0.998)];
  return { uvR: makeUv(1.0 - disp), uvG: makeUv(1.0), uvB: makeUv(1.0 + disp), foregroundBlocked, refractedOffset: [(offX * effScale) || 0, (offY * effScale) || 0] };
}

/** McGuire-Bavoil 标准 WBOIT 无排序透明权重公式（近景高权、远景低权，严格有界 [1e-2, 3e3]）。 */
export function computeWboitWeightCpu(linearDepth, alpha, depthScale = 0.03) {
  const a = clamp(finite(alpha, 0.5), 0.0, 1.0);
  const z = Math.max(0.01, finite(linearDepth, 1.0));
  const scaled = z * Math.max(1e-4, finite(depthScale, 0.03));
  const denom = 1e-5 + scaled * scaled * scaled * scaled;
  const weight = a * clamp(0.03 / denom, 1e-2, 3e3);
  return { weight, revealage: a };
}

/** CPU 同源半透明受光与 WBOIT 缓冲输出求值（含 3D Clustered 局部光 + 菲涅尔反射 + 折射透射混合）。 */
export function evalTranslucencyWboitCpu({
  worldPos = [0, 0, 0], normal = [0, 0, 1], viewDir = [0, 0, 1],
  refractionRgb = [0.2, 0.4, 0.6], tintRgb = [0.92, 0.98, 1.0],
  ior = 1.52, roughness = 0.1, opacity = 0.35, linearDepth = 5.0,
  lights = [], wboitDepthScale = 0.03,
} = {}) {
  const nLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const nx = normal[0] / nLen, ny = normal[1] / nLen, nz = normal[2] / nLen;
  const vLen = Math.hypot(viewDir[0], viewDir[1], viewDir[2]) || 1;
  const vx = viewDir[0] / vLen, vy = viewDir[1] / vLen, vz = viewDir[2] / vLen;
  const ndv = clamp(nx * vx + ny * vy + nz * vz, 0.001, 1.0);
  const fresnel = computeSchlickFresnelFromIorCpu(ndv, ior);
  const shininess = Math.pow(2.0, 10.0 * (1.0 - clamp(roughness, 0.04, 1.0)) + 1.0);

  let litR = 0, litG = 0, litB = 0;
  for (let i = 0; i < lights.length; i += 1) {
    const light = lights[i];
    if (!light || light.enabled === false) continue;
    const lx = finite(light.position?.[0] ?? light.x, 0) - worldPos[0];
    const ly = finite(light.position?.[1] ?? light.y, 0) - worldPos[1];
    const lz = finite(light.position?.[2] ?? light.z, 0) - worldPos[2];
    const dist = Math.hypot(lx, ly, lz);
    const radius = Math.max(0.05, finite(light.radius ?? light.range, 8));
    if (dist >= radius) continue;
    const invD = 1 / Math.max(1e-4, dist);
    const dx = lx * invD, dy = ly * invD, dz = lz * invD;
    const s = dist / radius;
    const atten = ((1 - s * s) * (1 - s * s)) / (1 + 2.0 * s * s);
    const ndl = Math.max(0, nx * dx + ny * dy + nz * dz);
    const hx = dx + vx, hy = dy + vy, hz = dz + vz;
    const hLen = Math.hypot(hx, hy, hz) || 1;
    const ndh = Math.max(0, (nx * hx + ny * hy + nz * hz) / hLen);
    const spec = Math.pow(ndh, shininess) * (0.25 + 0.75 * fresnel);
    const gain = finite(light.intensity, 1) * atten * (ndl * 0.35 + spec);
    litR += finite(light.color?.[0], 1) * gain;
    litG += finite(light.color?.[1], 1) * gain;
    litB += finite(light.color?.[2], 1) * gain;
  }

  const effAlpha = clamp(opacity + fresnel * (1.0 - opacity), 0.01, 0.99);
  const outR = refractionRgb[0] * tintRgb[0] * (1.0 - fresnel * 0.5) + litR;
  const outG = refractionRgb[1] * tintRgb[1] * (1.0 - fresnel * 0.5) + litG;
  const outB = refractionRgb[2] * tintRgb[2] * (1.0 - fresnel * 0.5) + litB;
  const { weight, revealage } = computeWboitWeightCpu(linearDepth, effAlpha, wboitDepthScale);
  return {
    fresnel: Number(fresnel.toFixed(4)), effectiveAlpha: Number(effAlpha.toFixed(4)),
    litRgb: [Number(litR.toFixed(4)), Number(litG.toFixed(4)), Number(litB.toFixed(4))],
    colorRgb: [Number(outR.toFixed(4)), Number(outG.toFixed(4)), Number(outB.toFixed(4))],
    wboitWeight: Number(weight.toFixed(4)),
    accumRgba: [outR * effAlpha * weight, outG * effAlpha * weight, outB * effAlpha * weight, effAlpha * weight],
    revealage,
  };
}

/** 原生 WGSL 屏幕空间折射+色散+深度防穿帮+3D Clustered 受光+WBOIT MRT 输出核（0 StorageBuffer，100% 独立编译）。 */
export const WGSL_FT_TRANSLUCENCY_REFRACTION_WBOIT = /* wgsl */ `
struct FtTranslucencyUniforms {
  refractParams : vec4<f32>, // x=ior, y=refractionStrength, z=dispersion, w=depthBiasMeters
  surfaceParams : vec4<f32>, // x=roughness, y=opacity, z=wboitDepthScale, w=zNear
  tintAndLog    : vec4<f32>, // rgb=tintRgb, w=invLogRatio
  clusterDims   : vec4<u32>, // xyz=gridDims(32,18,24), w=maxLights
};
struct FtTranslucencyIn {
  @location(0) screenUv : vec2<f32>, @location(1) worldPos : vec3<f32>, @location(2) worldNormal : vec3<f32>,
  @location(3) viewNormal : vec3<f32>, @location(4) viewDir : vec3<f32>, @location(5) linearDepth : f32,
};
struct FtWboitOut { @location(0) accum : vec4<f32>, @location(1) revealage : f32, };

@group(0) @binding(0) var<uniform> uTrans : FtTranslucencyUniforms;
@group(0) @binding(1) var uOpaqueColorTex : texture_2d<f32>;
@group(0) @binding(2) var uLinearDepthTex : texture_2d<f32>;
@group(0) @binding(3) var uClusterLightTex : texture_2d<u32>;
@group(0) @binding(4) var uLightsTex : texture_2d<f32>;
@group(0) @binding(5) var uLinearSamp : sampler;

fn ftSchlickFresnelFromIor(ndv : f32, ior : f32) -> f32 {
  let sIor = clamp(ior, 1.0, 2.5);
  let r0 = (sIor - 1.0) / (sIor + 1.0);
  let f0 = r0 * r0;
  let om = clamp(1.0 - clamp(ndv, 0.0, 1.0), 0.0, 1.0);
  return f0 + (1.0 - f0) * om * om * om * om * om;
}

fn ftComputeWboitWeight(linearDepth : f32, alpha : f32, depthScale : f32) -> f32 {
  let s = max(0.01, linearDepth) * max(1e-4, depthScale);
  let s2 = s * s;
  return clamp(alpha, 0.0, 1.0) * clamp(0.03 / (1e-5 + s2 * s2), 1e-2, 3000.0);
}

fn ftSampleRefractedOpaqueSafe(uv : vec2<f32>, viewN : vec3<f32>, surfDepth : f32) -> vec3<f32> {
  let ior = clamp(uTrans.refractParams.x, 1.0, 2.5);
  let scale = (1.0 - 1.0 / ior) * max(0.0, uTrans.refractParams.y);
  let baseOff = clamp(vec2<f32>(viewN.x, -viewN.y) * scale, vec2<f32>(-0.15), vec2<f32>(0.15));
  let probeUv = clamp(uv + baseOff, vec2<f32>(0.002), vec2<f32>(0.998));
  let bgDepth = textureSampleLevel(uLinearDepthTex, uLinearSamp, probeUv, 0.0).r;
  // 深度防前景穿帮：若折射目标在玻璃前方则回退零偏移，彻底消除前景边缘重影
  let effOff = select(baseOff, vec2<f32>(0.0), bgDepth < surfDepth - max(0.0, uTrans.refractParams.w));
  let disp = clamp(uTrans.refractParams.z, 0.0, 0.25);
  let uvR = clamp(uv + effOff * (1.0 - disp), vec2<f32>(0.002), vec2<f32>(0.998));
  let uvG = clamp(uv + effOff, vec2<f32>(0.002), vec2<f32>(0.998));
  let uvB = clamp(uv + effOff * (1.0 + disp), vec2<f32>(0.002), vec2<f32>(0.998));
  let r = textureSampleLevel(uOpaqueColorTex, uLinearSamp, uvR, 0.0).r;
  let g = textureSampleLevel(uOpaqueColorTex, uLinearSamp, uvG, 0.0).g;
  let b = textureSampleLevel(uOpaqueColorTex, uLinearSamp, uvB, 0.0).b;
  return vec3<f32>(r, g, b);
}

fn ftEvalClusteredTranslucencyLight(uv : vec2<f32>, zLin : f32, wp : vec3<f32>, wn : vec3<f32>, vd : vec3<f32>, fresnel : f32) -> vec3<f32> {
  let gx = max(uTrans.clusterDims.x, 1u); let gy = max(uTrans.clusterDims.y, 1u); let gz = max(uTrans.clusterDims.z, 1u);
  let zn = max(uTrans.surfaceParams.w, 0.05);
  let cz = u32(clamp(floor(log(max(zLin, zn) / zn) * uTrans.tintAndLog.w * f32(gz)), 0.0, f32(gz - 1u)));
  let cx = min(u32(clamp(uv.x, 0.0, 0.999999) * f32(gx)), gx - 1u);
  let cy = min(u32(clamp(uv.y, 0.0, 0.999999) * f32(gy)), gy - 1u);
  let baseCoord = vec2<i32>(i32(cx * 4u), i32(cz * gy + cy));
  let t0 = textureLoad(uClusterLightTex, baseCoord, 0);
  let count = min(t0.x, 12u);
  let shininess = pow(2.0, 10.0 * (1.0 - clamp(uTrans.surfaceParams.x, 0.04, 1.0)) + 1.0);
  var sum = vec3<f32>(0.0);
  for (var i : u32 = 0u; i < count; i = i + 1u) {
    let word = select(t0.w, select(t0.y, t0.z, (i / 4u) == 1u), (i / 4u) < 2u);
    let lid = i32((word >> ((i % 4u) * 8u)) & 255u);
    let p0 = textureLoad(uLightsTex, vec2<i32>(0, lid), 0);
    let p1 = textureLoad(uLightsTex, vec2<i32>(1, lid), 0);
    let toL = p0.xyz - wp;
    let dist = length(toL);
    let radius = max(0.05, p0.w);
    if (dist < radius && p1.w > 0.0001) {
      let ld = toL / max(dist, 1e-4);
      let s = dist / radius;
      let att = ((1.0 - s * s) * (1.0 - s * s)) / (1.0 + 2.0 * s * s);
      let ndl = max(dot(wn, ld), 0.0);
      let ndh = max(dot(wn, normalize(ld + vd)), 0.0);
      let spec = pow(ndh, shininess) * (0.25 + 0.75 * fresnel);
      sum = sum + p1.rgb * (p1.w * att * (ndl * 0.35 + spec));
    }
  }
  return sum;
}

@fragment
fn fsTranslucencyRefractionWboit(inp : FtTranslucencyIn) -> FtWboitOut {
  let wn = normalize(inp.worldNormal);
  let vd = normalize(inp.viewDir);
  let fresnel = ftSchlickFresnelFromIor(max(dot(wn, vd), 0.001), uTrans.refractParams.x);
  let refractRgb = ftSampleRefractedOpaqueSafe(inp.screenUv, inp.viewNormal, inp.linearDepth);
  let litRgb = ftEvalClusteredTranslucencyLight(inp.screenUv, inp.linearDepth, inp.worldPos, wn, vd, fresnel);
  let effAlpha = clamp(uTrans.surfaceParams.y + fresnel * (1.0 - uTrans.surfaceParams.y), 0.01, 0.99);
  let finalRgb = refractRgb * uTrans.tintAndLog.rgb * (1.0 - fresnel * 0.5) + litRgb;
  let w = ftComputeWboitWeight(inp.linearDepth, effAlpha, uTrans.surfaceParams.z);
  return FtWboitOut(vec4<f32>(finalRgb * effAlpha * w, effAlpha * w), effAlpha);
}
`;

/** GLSL 300 es 1:1 同源屏幕空间折射+防前景穿帮+WBOIT 权重片段（WebGL2 实编译通过）。 */
export const GLSL300_FT_TRANSLUCENCY_REFRACTION_WBOIT = /* glsl */ `
float ftSchlickFresnelFromIor(float ndv, float ior) {
  float sIor = clamp(ior, 1.0, 2.5);
  float r0 = (sIor - 1.0) / (sIor + 1.0);
  float f0 = r0 * r0;
  float om = clamp(1.0 - clamp(ndv, 0.0, 1.0), 0.0, 1.0);
  return f0 + (1.0 - f0) * om * om * om * om * om;
}
vec2 ftComputeRefractedUvWithDepthGuard(vec2 uv, vec3 viewN, float surfDepth, float bgDepth, float ior, float strength, float depthBias) {
  float sIor = clamp(ior, 1.0, 2.5);
  float scale = (1.0 - 1.0 / sIor) * max(0.0, strength);
  vec2 off = clamp(vec2(viewN.x, -viewN.y) * scale, vec2(-0.15), vec2(0.15));
  if (bgDepth < surfDepth - max(0.0, depthBias)) return clamp(uv, vec2(0.002), vec2(0.998));
  return clamp(uv + off, vec2(0.002), vec2(0.998));
}
float ftComputeWboitWeight(float linearDepth, float alpha, float depthScale) {
  float s = max(0.01, linearDepth) * max(1e-4, depthScale);
  float s2 = s * s;
  return clamp(alpha, 0.0, 1.0) * clamp(0.03 / (1e-5 + s2 * s2), 1e-2, 3000.0);
}
`;
