// FtBoxPostEffectsShaders.js — 吸纳 Power Box_PostEffects Depth-Only 单 Pass 低带宽局部后效双端着色器真源（0 StorageBuffer · <=220L）。
// 纯原生 WGSL Compute + WebGL2 GLSL 300 es 重写（零 HLSL 照搬），按盒体屏幕裁剪区与深度权重单 Pass 合批：轻量模糊 + 径向色散 + 椭圆眨眼暗角 + 局部雾/畸变/扫描线。

export const FT_BOX_POST_EFFECT_PRESETS = Object.freeze({
  underwater: Object.freeze({
    id: 'underwater', label: '水下折射氛围盒',
    blurSize: 1.4, radialBlurStrength: 0.0, chromaticScale: 0.006, distortionAmp: 0.016,
    vignetteIntensity: 0.34, vignetteRange: Object.freeze([0.28, 0.95]), ovalScale: Object.freeze([1.0, 1.0]),
    vignetteColor: Object.freeze([0.05, 0.24, 0.32]), tintColor: Object.freeze([0.14, 0.56, 0.68]),
    localFogDensity: 0.35, desaturation: 0.12, scanlineIntensity: 0.0,
  }),
  poison_mist: Object.freeze({
    id: 'poison_mist', label: '毒雾/异常状态盒',
    blurSize: 1.1, radialBlurStrength: 0.08, chromaticScale: 0.015, distortionAmp: 0.012,
    vignetteIntensity: 0.56, vignetteRange: Object.freeze([0.22, 0.88]), ovalScale: Object.freeze([1.0, 0.92]),
    vignetteColor: Object.freeze([0.08, 0.28, 0.08]), tintColor: Object.freeze([0.26, 0.58, 0.18]),
    localFogDensity: 0.42, desaturation: 0.28, scanlineIntensity: 0.0,
  }),
  portal_warp: Object.freeze({
    id: 'portal_warp', label: '传送门/空间扭曲盒',
    blurSize: 0.6, radialBlurStrength: 0.36, chromaticScale: 0.024, distortionAmp: 0.062,
    vignetteIntensity: 0.48, vignetteRange: Object.freeze([0.30, 0.92]), ovalScale: Object.freeze([1.0, 1.0]),
    vignetteColor: Object.freeze([0.12, 0.08, 0.32]), tintColor: Object.freeze([0.36, 0.62, 0.95]),
    localFogDensity: 0.18, desaturation: 0.05, scanlineIntensity: 0.16,
  }),
  blink_vignette: Object.freeze({
    id: 'blink_vignette', label: '眨眼椭圆暗角/濒危低饱和盒',
    blurSize: 0.9, radialBlurStrength: 0.0, chromaticScale: 0.004, distortionAmp: 0.0,
    vignetteIntensity: 0.88, vignetteRange: Object.freeze([0.15, 0.72]), ovalScale: Object.freeze([1.0, 0.28]),
    vignetteColor: Object.freeze([0.02, 0.02, 0.03]), tintColor: Object.freeze([0.22, 0.18, 0.20]),
    localFogDensity: 0.08, desaturation: 0.52, scanlineIntensity: 0.08,
  }),
});

/** WebGPU 原生 WGSL Compute 单 Pass Depth-Only 局部盒多合一后效（0 StorageBuffer，裁剪区外零多余采样）。 */
export const WGSL_FT_BOX_POST_EFFECTS_COMPUTE = /* wgsl */ `
struct BoxPostUniforms {
  dimsWeightTime : vec4<f32>, // width, height, masterWeight, timeSec
  screenRect     : vec4<f32>, // minU, minV, maxU, maxV
  blurCaDistort  : vec4<f32>, // blurSizePx, radialBlurStrength, chromaticScale, distortionAmp
  vignetteParams : vec4<f32>, // intensity, rangeMin, rangeMax, ovalY
  vignetteColor  : vec4<f32>, // rgb, ovalX
  fogDesatScan   : vec4<f32>, // tintR, tintG, tintB, localFogDensity
  extraDepth     : vec4<f32>, // desaturation, scanlineIntensity, depthNear, depthFar
};
@group(0) @binding(0) var<uniform> uBp : BoxPostUniforms;
@group(0) @binding(1) var hdrSrcTex : texture_2d<f32>;
@group(0) @binding(2) var depthTex  : texture_2d<f32>;
@group(0) @binding(3) var linSamp   : sampler;
@group(0) @binding(4) var hdrOutTex : texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8, 1)
fn csBoxPostEffects(@builtin(global_invocation_id) gid : vec3<u32>) {
  let w = i32(uBp.dimsWeightTime.x); let h = i32(uBp.dimsWeightTime.y);
  if (i32(gid.x) >= w || i32(gid.y) >= h) { return; }
  let dims = vec2<f32>(f32(w), f32(h));
  let uv = (vec2<f32>(f32(gid.x), f32(gid.y)) + vec2<f32>(0.5)) / dims;
  let baseCol = textureSampleLevel(hdrSrcTex, linSamp, uv, 0.0).rgb;
  let wMaster = clamp(uBp.dimsWeightTime.z, 0.0, 1.0);
  if (wMaster <= 0.0005 || uv.x < uBp.screenRect.x || uv.x > uBp.screenRect.z || uv.y < uBp.screenRect.y || uv.y > uBp.screenRect.w) {
    textureStore(hdrOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(baseCol, 1.0));
    return;
  }
  let rectCenter = (uBp.screenRect.xy + uBp.screenRect.zw) * 0.5;
  let rectHalf = max((uBp.screenRect.zw - uBp.screenRect.xy) * 0.5, vec2<f32>(0.001));
  let localP = (uv - rectCenter) / rectHalf;
  let dist2 = dot(localP, localP);
  let wave = sin(uv.y * 28.0 + uBp.dimsWeightTime.w * 3.2) * 0.0025 * uBp.blurCaDistort.w;
  let warpedUv = clamp(uv + localP * (dist2 * uBp.blurCaDistort.w * 0.45) + vec2<f32>(wave, 0.0), vec2<f32>(0.001), vec2<f32>(0.999));

  var col = textureSampleLevel(hdrSrcTex, linSamp, warpedUv, 0.0).rgb;
  let texel = vec2<f32>(1.0) / dims;
  if (uBp.blurCaDistort.x > 0.05) {
    let d = texel * uBp.blurCaDistort.x;
    let b0 = textureSampleLevel(hdrSrcTex, linSamp, clamp(warpedUv + vec2<f32>( d.x,  d.y), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
    let b1 = textureSampleLevel(hdrSrcTex, linSamp, clamp(warpedUv + vec2<f32>(-d.x,  d.y), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
    let b2 = textureSampleLevel(hdrSrcTex, linSamp, clamp(warpedUv + vec2<f32>( d.x, -d.y), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
    let b3 = textureSampleLevel(hdrSrcTex, linSamp, clamp(warpedUv + vec2<f32>(-d.x, -d.y), vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
    col = col * 0.28 + (b0 + b1 + b2 + b3) * 0.18;
  }
  if (uBp.blurCaDistort.y > 0.005) {
    let rDir = (warpedUv - rectCenter) * (uBp.blurCaDistort.y * 0.04);
    let r1 = textureSampleLevel(hdrSrcTex, linSamp, clamp(warpedUv - rDir, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
    let r2 = textureSampleLevel(hdrSrcTex, linSamp, clamp(warpedUv - rDir * 2.0, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).rgb;
    col = col * 0.5 + r1 * 0.32 + r2 * 0.18;
  }
  if (uBp.blurCaDistort.z > 0.0005) {
    let caOff = localP * (dist2 * uBp.blurCaDistort.z);
    let cR = textureSampleLevel(hdrSrcTex, linSamp, clamp(warpedUv + caOff, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).r;
    let cB = textureSampleLevel(hdrSrcTex, linSamp, clamp(warpedUv - caOff, vec2<f32>(0.001), vec2<f32>(0.999)), 0.0).b;
    col = mix(col, vec3<f32>(cR, col.g, cB), 0.65);
  }
  let rawD = textureLoad(depthTex, vec2<i32>(i32(gid.x), i32(gid.y)), 0).r;
  let depthFactor = clamp(smoothstep(uBp.extraDepth.z, max(uBp.extraDepth.z + 0.01, uBp.extraDepth.w), rawD), 0.0, 1.0);
  col = mix(col, uBp.fogDesatScan.rgb, clamp(uBp.fogDesatScan.w * depthFactor, 0.0, 0.85));
  if (uBp.extraDepth.x > 0.005) {
    let gray = dot(col, vec3<f32>(0.299, 0.587, 0.114));
    col = mix(col, vec3<f32>(gray), clamp(uBp.extraDepth.x, 0.0, 1.0));
  }
  if (uBp.extraDepth.y > 0.005) {
    let scan = 0.5 + 0.5 * sin(f32(gid.y) * 1.5 + uBp.dimsWeightTime.w * 8.0);
    col = col * (1.0 - scan * uBp.extraDepth.y * 0.28);
  }
  let oval = vec2<f32>(max(0.1, uBp.vignetteColor.w), max(0.1, uBp.vignetteParams.w));
  let vDist = length(localP / oval);
  let vigA = smoothstep(uBp.vignetteParams.y, max(uBp.vignetteParams.y + 0.02, uBp.vignetteParams.z), vDist) * clamp(uBp.vignetteParams.x, 0.0, 1.0);
  col = mix(col, uBp.vignetteColor.rgb, vigA);
  textureStore(hdrOutTex, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(mix(baseCol, col, wMaster), 1.0));
}
`;

/** WebGL2 GLSL 300 es 顶点着色器（与 FRAG 自动成对 gl.linkProgram 校验）。 */
export const GLSL300_FT_BOX_POST_EFFECTS_VERT = /* glsl */ `#version 300 es
precision highp float;
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }
`;

/** WebGL2 GLSL 300 es 片元着色器（与 WGSL Compute 1:1 数学同源，供低带宽双端落地）。 */
export const GLSL300_FT_BOX_POST_EFFECTS_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSceneTex;
uniform sampler2D uDepthTex;
uniform vec4 uDimsWeightTime;
uniform vec4 uScreenRect;
uniform vec4 uBlurCaDistort;
uniform vec4 uVignetteParams;
uniform vec4 uVignetteColor;
uniform vec4 uFogDesatScan;
uniform vec4 uExtraDepth;
out vec4 fragColor;

void main() {
  vec3 baseCol = texture(uSceneTex, vUv).rgb;
  float wMaster = clamp(uDimsWeightTime.z, 0.0, 1.0);
  if (wMaster <= 0.0005 || vUv.x < uScreenRect.x || vUv.x > uScreenRect.z || vUv.y < uScreenRect.y || vUv.y > uScreenRect.w) {
    fragColor = vec4(baseCol, 1.0);
    return;
  }
  vec2 rectCenter = (uScreenRect.xy + uScreenRect.zw) * 0.5;
  vec2 rectHalf = max((uScreenRect.zw - uScreenRect.xy) * 0.5, vec2(0.001));
  vec2 localP = (vUv - rectCenter) / rectHalf;
  float dist2 = dot(localP, localP);
  float wave = sin(vUv.y * 28.0 + uDimsWeightTime.w * 3.2) * 0.0025 * uBlurCaDistort.w;
  vec2 warpedUv = clamp(vUv + localP * (dist2 * uBlurCaDistort.w * 0.45) + vec2(wave, 0.0), vec2(0.001), vec2(0.999));

  vec3 col = texture(uSceneTex, warpedUv).rgb;
  vec2 texel = vec2(1.0) / max(uDimsWeightTime.xy, vec2(1.0));
  if (uBlurCaDistort.x > 0.05) {
    vec2 d = texel * uBlurCaDistort.x;
    vec3 b0 = texture(uSceneTex, clamp(warpedUv + vec2( d.x,  d.y), vec2(0.001), vec2(0.999))).rgb;
    vec3 b1 = texture(uSceneTex, clamp(warpedUv + vec2(-d.x,  d.y), vec2(0.001), vec2(0.999))).rgb;
    vec3 b2 = texture(uSceneTex, clamp(warpedUv + vec2( d.x, -d.y), vec2(0.001), vec2(0.999))).rgb;
    vec3 b3 = texture(uSceneTex, clamp(warpedUv + vec2(-d.x, -d.y), vec2(0.001), vec2(0.999))).rgb;
    col = col * 0.28 + (b0 + b1 + b2 + b3) * 0.18;
  }
  if (uBlurCaDistort.y > 0.005) {
    vec2 rDir = (warpedUv - rectCenter) * (uBlurCaDistort.y * 0.04);
    col = col * 0.5 + texture(uSceneTex, clamp(warpedUv - rDir, vec2(0.001), vec2(0.999))).rgb * 0.32 + texture(uSceneTex, clamp(warpedUv - rDir * 2.0, vec2(0.001), vec2(0.999))).rgb * 0.18;
  }
  if (uBlurCaDistort.z > 0.0005) {
    vec2 caOff = localP * (dist2 * uBlurCaDistort.z);
    col = mix(col, vec3(texture(uSceneTex, clamp(warpedUv + caOff, vec2(0.001), vec2(0.999))).r, col.g, texture(uSceneTex, clamp(warpedUv - caOff, vec2(0.001), vec2(0.999))).b), 0.65);
  }
  float rawD = texture(uDepthTex, vUv).r;
  float depthFactor = clamp(smoothstep(uExtraDepth.z, max(uExtraDepth.z + 0.01, uExtraDepth.w), rawD), 0.0, 1.0);
  col = mix(col, uFogDesatScan.rgb, clamp(uFogDesatScan.w * depthFactor, 0.0, 0.85));
  if (uExtraDepth.x > 0.005) { col = mix(col, vec3(dot(col, vec3(0.299, 0.587, 0.114))), clamp(uExtraDepth.x, 0.0, 1.0)); }
  if (uExtraDepth.y > 0.005) { col *= (1.0 - (0.5 + 0.5 * sin(gl_FragCoord.y * 1.5 + uDimsWeightTime.w * 8.0)) * uExtraDepth.y * 0.28); }
  vec2 oval = vec2(max(0.1, uVignetteColor.w), max(0.1, uVignetteParams.w));
  float vigA = smoothstep(uVignetteParams.y, max(uVignetteParams.y + 0.02, uVignetteParams.z), length(localP / oval)) * clamp(uVignetteParams.x, 0.0, 1.0);
  fragColor = vec4(mix(baseCol, mix(col, uVignetteColor.rgb, vigA), wMaster), 1.0);
}
`;

/** 纯 CPU 参考评估器（验证屏幕裁剪区外零扰动、眨眼椭圆暗角与局部雾衰减 1:1 一致性）。 */
export function evaluateBoxPostEffectPixelCpu({ uv = [0.5, 0.5], screenRect = [0, 0, 1, 1], preset = FT_BOX_POST_EFFECT_PRESETS.blink_vignette, masterWeight = 1.0 } = {}) {
  const inside = uv[0] >= screenRect[0] && uv[0] <= screenRect[2] && uv[1] >= screenRect[1] && uv[1] <= screenRect[3];
  if (!inside || masterWeight <= 0.0005) return { insideRect: false, vignetteAlpha: 0, chromaticOffset: [0, 0] };
  const cx = (screenRect[0] + screenRect[2]) * 0.5, cy = (screenRect[1] + screenRect[3]) * 0.5;
  const hx = Math.max(0.001, (screenRect[2] - screenRect[0]) * 0.5), hy = Math.max(0.001, (screenRect[3] - screenRect[1]) * 0.5);
  const lx = (uv[0] - cx) / hx, ly = (uv[1] - cy) / hy;
  const ovX = Math.max(0.1, preset.ovalScale?.[0] ?? 1.0), ovY = Math.max(0.1, preset.ovalScale?.[1] ?? 1.0);
  const vDist = Math.hypot(lx / ovX, ly / ovY);
  const r0 = preset.vignetteRange?.[0] ?? 0.2, r1 = Math.max(r0 + 0.02, preset.vignetteRange?.[1] ?? 0.9);
  const t = Math.max(0, Math.min(1, (vDist - r0) / (r1 - r0)));
  const vigA = (t * t * (3 - 2 * t)) * Math.max(0, Math.min(1, preset.vignetteIntensity ?? 0.5)) * Math.max(0, Math.min(1, masterWeight));
  const d2 = lx * lx + ly * ly;
  const ca = preset.chromaticScale ?? 0;
  return { insideRect: true, vignetteAlpha: vigA, chromaticOffset: [lx * d2 * ca, ly * d2 * ca] };
}
