// PhysicalLensWgslAndGlsl.js — 双端（WebGPU WGSL Compute + WebGL2 GLSL 300 es）电影级物理透镜后效着色器真源（0 StorageBuffer · <=240L）。
// 职责：实现薄透镜 CoC 散景、5~9 边形光圈与变形宽银幕竖椭圆光斑、四角口径蚀猫眼散景、径向色散、桶形/枕形/Panini 曲率与狙击镜/凸面镜局部透镜。

/** WebGPU 原生 WGSL Compute 物理透镜后效（0 StorageBuffer，仅 1 Uniform + 2 纹理 + 1 采样器 + 1 输出存储纹理）。 */
export const WGSL_PHYSICAL_LENS_OPTICAL_COMPUTE = /* wgsl */ `
struct PhysicalLensUniforms {
  dimsAndMode : vec4<f32>, optics : vec4<f32>, bokeh : vec4<f32>, aberration : vec4<f32>, localLens : vec4<f32>,
};
@group(0) @binding(0) var<uniform> uLens : PhysicalLensUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var depthTex  : texture_2d<f32>;
@group(0) @binding(3) var linSamp   : sampler;
@group(0) @binding(4) var hdrOutTex : texture_storage_2d<rgba16float, write>;
const FT_PI : f32 = 3.14159265;
const FT_GOLDEN_ANGLE : f32 = 2.39996323;
fn ftLensLinearDepth(rawDepth : f32, zNear : f32, zFar : f32) -> f32 {
  let fAbs = abs(zFar);
  if (zFar < 0.0) {
    if (rawDepth <= 0.00001) { return fAbs; }
    let d = clamp(rawDepth, 0.00001, 0.99999);
    return (zNear * fAbs) / max(0.0001, zNear + d * (fAbs - zNear));
  }
  let d = clamp(rawDepth, 0.0001, 0.9999);
  return (zNear * fAbs) / max(0.0001, fAbs - d * (fAbs - zNear));
}
fn ftLensComputeCoC(depthM : f32, optics : vec4<f32>) -> f32 {
  let focalM = optics.x * 0.001; let fStop = max(1.2, optics.y);
  let focusM = max(focalM + 0.05, optics.z); let z = max(0.05, depthM);
  let signedMm = ((focalM * focalM) / (fStop * (focusM - focalM))) * ((z - focusM) / z) * 1000.0;
  return clamp(abs(signedMm) / max(6.0, optics.w), 0.0, 0.065);
}
fn ftLensWarpUv(uv : vec2<f32>, aspect : f32, k1 : f32, panini : f32) -> vec2<f32> {
  var p = uv * 2.0 - vec2<f32>(1.0);
  if (panini > 0.001) { p = vec2<f32>(p.x / (1.0 + panini * 0.22 * (1.0 - p.x * p.x)), p.y / (1.0 + panini * 0.10 * p.x * p.x)); }
  let pa = vec2<f32>(p.x * aspect, p.y);
  return clamp((p * (1.0 + k1 * dot(pa, pa) * 0.35)) * 0.5 + vec2<f32>(0.5), vec2<f32>(0.001), vec2<f32>(0.999));
}
fn ftLensApertureMask(off : vec2<f32>, blades : f32, anamorphic : f32, screenP : vec2<f32>, catsEye : f32) -> f32 {
  let st = vec2<f32>(off.x * anamorphic, off.y);
  let sector = (2.0 * FT_PI) / max(5.0, blades);
  let ang = atan2(st.y, st.x);
  let polyRad = cos(sector * 0.5) / max(0.35, cos(ang - floor(ang / sector + 0.5) * sector));
  let bladeW = 1.0 - smoothstep(polyRad * 0.88, polyRad * 1.05, length(st));
  let catsEyeW = 1.0 - smoothstep(0.85, 1.08, length(st - screenP * (catsEye * 0.72)));
  return bladeW * mix(1.0, catsEyeW, catsEye);
}
@compute @workgroup_size(8, 8, 1)
fn csPhysicalLensPost(@builtin(global_invocation_id) gid : vec3<u32>) {
  let w = i32(uLens.dimsAndMode.x); let h = i32(uLens.dimsAndMode.y);
  if (i32(gid.x) >= w || i32(gid.y) >= h) { return; }
  let dims = vec2<f32>(f32(w), f32(h)); let aspect = dims.x / max(1.0, dims.y);
  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / dims;
  let localMode = uLens.dimsAndMode.w;
  var workUv = ftLensWarpUv(uv, aspect, uLens.aberration.y, uLens.bokeh.w);
  var lensMask = 1.0;
  if (localMode > 0.5) {
    let lp = (uv - vec2<f32>(0.5)) * vec2<f32>(aspect, 1.0);
    let rLocal = length(lp); let radius = max(0.1, uLens.localLens.x);
    if (rLocal <= radius) {
      let normP = lp / radius;
      if (localMode < 1.5) {
        workUv = clamp(vec2<f32>(0.5) + (lp / max(0.5, uLens.localLens.w)) / vec2<f32>(aspect, 1.0), vec2<f32>(0.001), vec2<f32>(0.999));
        lensMask = 1.0 - smoothstep(0.76, 1.0, length(normP - uLens.localLens.yz));
      } else {
        let bulge = 1.0 / (1.0 + 0.55 * dot(normP, normP));
        workUv = clamp(vec2<f32>(0.5) + (lp * bulge) / vec2<f32>(aspect, 1.0), vec2<f32>(0.001), vec2<f32>(0.999));
        lensMask = 1.0 - smoothstep(0.92, 1.0, rLocal / radius) * 0.35;
      }
    }
  }
  let depthCoord = vec2<i32>(clamp(i32(workUv.x * dims.x), 0, w - 1), clamp(i32(workUv.y * dims.y), 0, h - 1));
  let coc = ftLensComputeCoC(ftLensLinearDepth(textureLoad(depthTex, depthCoord, 0).r, uLens.aberration.z, uLens.aberration.w), uLens.optics);
  let screenP = workUv * 2.0 - vec2<f32>(1.0);
  let caShift = screenP * (uLens.aberration.x * 0.0045);
  let cR = textureSampleLevel(hdrSrcTex, linSamp, clamp(workUv + caShift, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).r;
  let cG = textureSampleLevel(hdrSrcTex, linSamp, workUv, 0.0).g;
  let cB = textureSampleLevel(hdrSrcTex, linSamp, clamp(workUv - caShift, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).b;
  var accum = vec3<f32>(cR, cG, cB); var totalW : f32 = 1.0;
  if (coc > 0.0015) {
    let radiusUv = vec2<f32>(coc / aspect, coc); let anam = max(1.0, uLens.bokeh.x);
    for (var i : i32 = 1; i <= 12; i = i + 1) {
      let fi = f32(i); let off = vec2<f32>(cos(fi * FT_GOLDEN_ANGLE), sin(fi * FT_GOLDEN_ANGLE)) * sqrt(fi / 12.0);
      let wBlade = ftLensApertureMask(off, uLens.bokeh.y, anam, screenP, uLens.bokeh.z);
      if (wBlade > 0.01) {
        let tapUv = clamp(workUv + vec2<f32>(off.x / anam, off.y) * radiusUv, vec2<f32>(0.001), vec2<f32>(0.999));
        accum = accum + textureSampleLevel(hdrSrcTex, linSamp, tapUv, 0.0).rgb * wBlade;
        totalW = totalW + wBlade;
      }
    }
  }
  let vig = clamp(1.0 - dot(screenP, screenP) * (0.14 + uLens.bokeh.z * 0.16), 0.35, 1.0);
  textureStore(hdrOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>((accum / max(totalW, 0.0001)) * vig * lensMask, 1.0));
}
`;

/** WebGL2 GLSL 300 es 全屏物理透镜顶点着色器（与 FRAG 自动成对 gl.linkProgram 校验）。 */
export const GLSL300_PHYSICAL_LENS_VERT = /* glsl */ `#version 300 es
precision highp float;
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }
`;

/** WebGL2 GLSL 300 es 电影物理透镜片元着色器（与 WGSL Compute 1:1 光学公式同源）。 */
export const GLSL300_PHYSICAL_LENS_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSceneTex;
uniform sampler2D uDepthTex;
uniform vec4 uLensDimsAndMode;
uniform vec4 uLensOptics;
uniform vec4 uLensBokeh;
uniform vec4 uLensAberration;
uniform vec4 uLensLocal;
out vec4 fragColor;
const float FT_PI = 3.14159265;
const float FT_GOLDEN_ANGLE = 2.39996323;
float ftLensLinearDepth(float rawDepth, float zNear, float zFar) {
  float fAbs = abs(zFar);
  if (zFar < 0.0) {
    if (rawDepth <= 0.00001) { return fAbs; }
    float d = clamp(rawDepth, 0.00001, 0.99999);
    return (zNear * fAbs) / max(0.0001, zNear + d * (fAbs - zNear));
  }
  float d = clamp(rawDepth, 0.0001, 0.9999);
  return (zNear * fAbs) / max(0.0001, fAbs - d * (fAbs - zNear));
}
float ftLensComputeCoC(float depthM, vec4 optics) {
  float focalM = optics.x * 0.001; float fStop = max(1.2, optics.y);
  float focusM = max(focalM + 0.05, optics.z); float z = max(0.05, depthM);
  float signedMm = ((focalM * focalM) / (fStop * (focusM - focalM))) * ((z - focusM) / z) * 1000.0;
  return clamp(abs(signedMm) / max(6.0, optics.w), 0.0, 0.065);
}
vec2 ftLensWarpUv(vec2 uv, float aspect, float k1, float panini) {
  vec2 p = uv * 2.0 - vec2(1.0);
  if (panini > 0.001) { p = vec2(p.x / (1.0 + panini * 0.22 * (1.0 - p.x * p.x)), p.y / (1.0 + panini * 0.10 * p.x * p.x)); }
  vec2 pa = vec2(p.x * aspect, p.y);
  return clamp((p * (1.0 + k1 * dot(pa, pa) * 0.35)) * 0.5 + vec2(0.5), vec2(0.001), vec2(0.999));
}
float ftLensApertureMask(vec2 off, float blades, float anamorphic, vec2 screenP, float catsEye) {
  vec2 st = vec2(off.x * anamorphic, off.y);
  float sector = (2.0 * FT_PI) / max(5.0, blades);
  float ang = atan(st.y, st.x);
  float polyRad = cos(sector * 0.5) / max(0.35, cos(ang - floor(ang / sector + 0.5) * sector));
  float bladeW = 1.0 - smoothstep(polyRad * 0.88, polyRad * 1.05, length(st));
  float catsEyeW = 1.0 - smoothstep(0.85, 1.08, length(st - screenP * (catsEye * 0.72)));
  return bladeW * mix(1.0, catsEyeW, catsEye);
}
void main() {
  float aspect = uLensDimsAndMode.x / max(1.0, uLensDimsAndMode.y);
  vec2 workUv = ftLensWarpUv(vUv, aspect, uLensAberration.y, uLensBokeh.w);
  float lensMask = 1.0;
  if (uLensDimsAndMode.w > 0.5) {
    vec2 lp = (vUv - vec2(0.5)) * vec2(aspect, 1.0);
    float rLocal = length(lp); float radius = max(0.1, uLensLocal.x);
    if (rLocal <= radius) {
      vec2 normP = lp / radius;
      if (uLensDimsAndMode.w < 1.5) {
        workUv = clamp(vec2(0.5) + (lp / max(0.5, uLensLocal.w)) / vec2(aspect, 1.0), vec2(0.001), vec2(0.999));
        lensMask = 1.0 - smoothstep(0.76, 1.0, length(normP - uLensLocal.yz));
      } else {
        float bulge = 1.0 / (1.0 + 0.55 * dot(normP, normP));
        workUv = clamp(vec2(0.5) + (lp * bulge) / vec2(aspect, 1.0), vec2(0.001), vec2(0.999));
        lensMask = 1.0 - smoothstep(0.92, 1.0, rLocal / radius) * 0.35;
      }
    }
  }
  float coc = ftLensComputeCoC(ftLensLinearDepth(texture(uDepthTex, workUv).r, uLensAberration.z, uLensAberration.w), uLensOptics);
  vec2 screenP = workUv * 2.0 - vec2(1.0);
  vec2 caShift = screenP * (uLensAberration.x * 0.0045);
  vec3 accum = vec3(texture(uSceneTex, clamp(workUv + caShift, vec2(0.001), vec2(0.999))).r, texture(uSceneTex, workUv).g, texture(uSceneTex, clamp(workUv - caShift, vec2(0.001), vec2(0.999))).b);
  float totalW = 1.0;
  if (coc > 0.0015) {
    vec2 radiusUv = vec2(coc / aspect, coc); float anam = max(1.0, uLensBokeh.x);
    for (int i = 1; i <= 12; i++) {
      float fi = float(i); vec2 off = vec2(cos(fi * FT_GOLDEN_ANGLE), sin(fi * FT_GOLDEN_ANGLE)) * sqrt(fi / 12.0);
      float wBlade = ftLensApertureMask(off, uLensBokeh.y, anam, screenP, uLensBokeh.z);
      if (wBlade > 0.01) {
        accum += texture(uSceneTex, clamp(workUv + vec2(off.x / anam, off.y) * radiusUv, vec2(0.001), vec2(0.999))).rgb * wBlade;
        totalW += wBlade;
      }
    }
  }
  float vig = clamp(1.0 - dot(screenP, screenP) * (0.14 + uLensBokeh.z * 0.16), 0.35, 1.0);
  fragColor = vec4((accum / max(totalW, 0.0001)) * vig * lensMask, 1.0);
}
`;

/** 纯 CPU 深度线性化参考函数（与 WGSL/GLSL ftLensLinearDepth 1:1 同源，支持正 Z 与 Reversed-Z）。 */
export function linearizePhysicalLensDepthCpu(rawDepth, zNear = 0.1, zFar = 1000.0, reversedZ = false) {
  const n = Math.max(0.01, Number(zNear) || 0.1);
  const f = Math.max(n + 1.0, Math.abs(Number(zFar) || 1000.0));
  const useRev = Boolean(reversedZ) || Number(zFar) < 0;
  if (useRev) {
    if (rawDepth <= 0.00001) return f;
    const d = Math.max(0.00001, Math.min(0.99999, Number(rawDepth) || 0));
    return (n * f) / Math.max(0.0001, n + d * (f - n));
  }
  const d = Math.max(0.0001, Math.min(0.9999, Number(rawDepth) || 0));
  return (n * f) / Math.max(0.0001, f - d * (f - n));
}

/** 纯 CPU 参考光学评估器（供 Node 单元测试校验口径蚀、色散偏移、Eyebox 暗角与畸变重映射 1:1 一致性）。 */
export function evaluatePhysicalLensPixelCpu({
  uv = [0.5, 0.5], aspect = 16 / 9, distortionK1 = 0, paniniCompression = 0,
  chromaticAberration = 0.1, catsEyeVignette = 0.25, localLensMode = 0, localLensRadius = 0.36, eyeboxParallax = [0, 0],
} = {}) {
  let px = uv[0] * 2 - 1, py = uv[1] * 2 - 1;
  if (paniniCompression > 0.001) {
    px = px / (1 + paniniCompression * 0.22 * (1 - px * px));
    py = py / (1 + paniniCompression * 0.10 * px * px);
  }
  const scale = 1 + distortionK1 * ((px * aspect) * (px * aspect) + py * py) * 0.35;
  const wu = Math.max(0.001, Math.min(0.999, px * scale * 0.5 + 0.5));
  const wv = Math.max(0.001, Math.min(0.999, py * scale * 0.5 + 0.5));
  const sx = wu * 2 - 1, sy = wv * 2 - 1;
  const vignette = Math.max(0.35, Math.min(1.0, 1.0 - (sx * sx + sy * sy) * (0.14 + catsEyeVignette * 0.16)));
  let eyeboxMask = 1.0;
  if (localLensMode === 1) {
    const lx = (uv[0] - 0.5) * aspect, ly = uv[1] - 0.5;
    if (Math.hypot(lx, ly) <= localLensRadius) {
      const ed = Math.hypot(lx / localLensRadius - (eyeboxParallax[0] || 0), ly / localLensRadius - (eyeboxParallax[1] || 0));
      const t = Math.max(0, Math.min(1, (ed - 0.76) / 0.24));
      eyeboxMask = 1.0 - t * t * (3 - 2 * t);
    }
  }
  return { warpedUv: [wu, wv], chromaticShiftUv: [sx * chromaticAberration * 0.0045, sy * chromaticAberration * 0.0045], vignette, eyeboxMask };
}
