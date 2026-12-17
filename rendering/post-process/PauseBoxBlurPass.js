// PauseBoxBlurPass.js — 极速单 Pass 十字双轴 BoxBlur + Vignette 暂停/未锁指针后效（FTEngine v0.6.2.0 · 决策 #86 Wave 1A · <= 215L）。
// 架构特性：
//   1. 参考 Box_PostEffects 十字双轴单 Pass 极速 BoxBlur + CalcVignette（0 额外 RT、WebGL2 GLSL 300 es + WebGPU WGSL 双轨编译）；
//   2. 在游玩态 ESC 暂停 / 非触屏 PC 未锁指针时以 FtTime.unscaledDeltaTime 平滑淡入轻度模糊与暗角；
//   3. FTEditor 暂停排障态严格 0 模糊 0 暗角豁免（blurSize === 0, vignetteIntensity === 0），保持 100% 原始清晰画面。

import { sanitizeFinite, clampScalar } from '../../core/NumericGuards.js';
import { GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET } from '../common/ShaderLibTools.js';

export const PAUSE_BOX_BLUR_DEFAULTS = Object.freeze({
  maxBlurSize: 2.25,
  stepCount: 3,
  maxVignetteIntensity: 0.42,
  vignetteRangeMin: 0.30,
  vignetteRangeMax: 0.94,
  dimmingStrength: 0.16,
  fadeInSpeed: 9.0,
  fadeOutSpeed: 12.0,
  blurOnPointerUnlocked: true,
});

export const THREE_GLSL3_PAUSE_BOX_BLUR_VERT = /* glsl */ `
out vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const THREE_GLSL3_PAUSE_BOX_BLUR_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
uniform sampler2D uSourceTex;
uniform vec2 uHalfTexel;
uniform vec2 uDrsUvMax;
uniform float uBlurSize;
uniform float uVignetteIntensity;
uniform vec2 uVignetteRange;
uniform float uDimmingStrength;

out vec4 fragColor;

${GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET}

vec3 ftSampleCrossBoxBlur(sampler2D tex, vec2 sUv, vec2 halfTexel, vec2 drsMax, float blurSize) {
  vec2 texel = halfTexel * 2.0 * max(0.0, blurSize);
  vec3 accX = texture(tex, sUv).rgb;
  vec3 accY = accX;
  for (int i = 1; i <= 3; i++) {
    float fi = float(i);
    accX += texture(tex, ftClampDrsUvWithBounds(sUv + vec2(texel.x * fi, 0.0), halfTexel, drsMax)).rgb;
    accX += texture(tex, ftClampDrsUvWithBounds(sUv - vec2(texel.x * fi, 0.0), halfTexel, drsMax)).rgb;
    accY += texture(tex, ftClampDrsUvWithBounds(sUv + vec2(0.0, texel.y * fi), halfTexel, drsMax)).rgb;
    accY += texture(tex, ftClampDrsUvWithBounds(sUv - vec2(0.0, texel.y * fi), halfTexel, drsMax)).rgb;
  }
  return (accX + accY) * (0.5 / 7.0);
}

float ftCalcPauseVignette(vec2 uv, vec2 rangeMinMax) {
  vec2 centered = (uv - vec2(0.5)) * 2.0;
  float dist = length(centered);
  return smoothstep(rangeMinMax.x, max(rangeMinMax.x + 0.01, rangeMinMax.y), dist);
}

void main() {
  vec2 sUv = ftClampDrsUvWithBounds(vUv * uDrsUvMax, uHalfTexel, uDrsUvMax);
  vec3 col = uBlurSize > 0.001
    ? ftSampleCrossBoxBlur(uSourceTex, sUv, uHalfTexel, uDrsUvMax, uBlurSize)
    : texture(uSourceTex, sUv).rgb;
  if (uVignetteIntensity > 0.001) {
    float vig = ftCalcPauseVignette(vUv, uVignetteRange);
    float dim = 1.0 - clamp(uDimmingStrength * uVignetteIntensity, 0.0, 0.5);
    col *= dim * (1.0 - vig * clamp(uVignetteIntensity, 0.0, 0.85));
  }
  fragColor = vec4(col, 1.0);
}
`;

export const WGSL_PAUSE_BOX_BLUR_SHADER = /* wgsl */ `
struct PauseBoxBlurUniforms {
  halfTexel: vec2<f32>,
  drsUvMax: vec2<f32>,
  blurSize: f32,
  vignetteIntensity: f32,
  vignetteMin: f32,
  vignetteMax: f32,
  dimmingStrength: f32,
  _pad0: f32,
  _pad1: f32,
  _pad2: f32,
};

struct PauseVsOut {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@group(0) @binding(0) var uSampler: sampler;
@group(0) @binding(1) var uSourceTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> uParams: PauseBoxBlurUniforms;

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> PauseVsOut {
  var pos = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  var uv = array<vec2<f32>, 3>(vec2<f32>(0.0, 0.0), vec2<f32>(2.0, 0.0), vec2<f32>(0.0, 2.0));
  var out: PauseVsOut;
  out.position = vec4<f32>(pos[vid], 0.0, 1.0);
  out.uv = uv[vid];
  return out;
}

fn clampDrsUv(uv: vec2<f32>, halfTexel: vec2<f32>, drsMax: vec2<f32>) -> vec2<f32> {
  return clamp(uv, halfTexel, max(halfTexel, drsMax - halfTexel));
}

@fragment
fn fsMain(in: PauseVsOut) -> @location(0) vec4<f32> {
  let sUv = clampDrsUv(in.uv * uParams.drsUvMax, uParams.halfTexel, uParams.drsUvMax);
  var col = textureSample(uSourceTex, uSampler, sUv).rgb;
  if (uParams.blurSize > 0.001) {
    let texel = uParams.halfTexel * 2.0 * max(0.0, uParams.blurSize);
    var accX = col;
    var accY = col;
    for (var i: i32 = 1; i <= 3; i = i + 1) {
      let fi = f32(i);
      accX += textureSample(uSourceTex, uSampler, clampDrsUv(sUv + vec2<f32>(texel.x * fi, 0.0), uParams.halfTexel, uParams.drsUvMax)).rgb;
      accX += textureSample(uSourceTex, uSampler, clampDrsUv(sUv - vec2<f32>(texel.x * fi, 0.0), uParams.halfTexel, uParams.drsUvMax)).rgb;
      accY += textureSample(uSourceTex, uSampler, clampDrsUv(sUv + vec2<f32>(0.0, texel.y * fi), uParams.halfTexel, uParams.drsUvMax)).rgb;
      accY += textureSample(uSourceTex, uSampler, clampDrsUv(sUv - vec2<f32>(0.0, texel.y * fi), uParams.halfTexel, uParams.drsUvMax)).rgb;
    }
    col = (accX + accY) * (0.5 / 7.0);
  }
  if (uParams.vignetteIntensity > 0.001) {
    let dist = length((in.uv - vec2<f32>(0.5, 0.5)) * 2.0);
    let vig = smoothstep(uParams.vignetteMin, max(uParams.vignetteMin + 0.01, uParams.vignetteMax), dist);
    let dim = 1.0 - clamp(uParams.dimmingStrength * uParams.vignetteIntensity, 0.0, 0.5);
    col = col * dim * (1.0 - vig * clamp(uParams.vignetteIntensity, 0.0, 0.85));
  }
  return vec4<f32>(col, 1.0);
}
`;

/**
 * 创建暂停/未锁指针极速 BoxBlur + Vignette 状态与参数控制器（零 GC）。
 */
export function createPauseBoxBlurPass({
  enabled = true,
  maxBlurSize = PAUSE_BOX_BLUR_DEFAULTS.maxBlurSize,
  maxVignetteIntensity = PAUSE_BOX_BLUR_DEFAULTS.maxVignetteIntensity,
  vignetteRangeMin = PAUSE_BOX_BLUR_DEFAULTS.vignetteRangeMin,
  vignetteRangeMax = PAUSE_BOX_BLUR_DEFAULTS.vignetteRangeMax,
  dimmingStrength = PAUSE_BOX_BLUR_DEFAULTS.dimmingStrength,
  fadeInSpeed = PAUSE_BOX_BLUR_DEFAULTS.fadeInSpeed,
  fadeOutSpeed = PAUSE_BOX_BLUR_DEFAULTS.fadeOutSpeed,
  blurOnPointerUnlocked = PAUSE_BOX_BLUR_DEFAULTS.blurOnPointerUnlocked,
} = {}) {
  let passEnabled = Boolean(enabled);
  let currentFactor = 0;
  const maxBlur = clampScalar(sanitizeFinite(maxBlurSize, 2.25), 0, 10);
  const maxVig = clampScalar(sanitizeFinite(maxVignetteIntensity, 0.42), 0, 0.85);
  const vMin = clampScalar(sanitizeFinite(vignetteRangeMin, 0.30), 0, 0.95);
  const vMax = clampScalar(sanitizeFinite(vignetteRangeMax, 0.94), vMin + 0.02, 1.8);
  const dim = clampScalar(sanitizeFinite(dimmingStrength, 0.16), 0, 0.6);
  const speedIn = Math.max(0.5, sanitizeFinite(fadeInSpeed, 9.0));
  const speedOut = Math.max(0.5, sanitizeFinite(fadeOutSpeed, 12.0));
  let unlockBlurEnabled = Boolean(blurOnPointerUnlocked);

  const stateOut = {
    factor: 0,
    blurSize: 0,
    vignetteIntensity: 0,
    vignetteRangeMin: vMin,
    vignetteRangeMax: vMax,
    dimmingStrength: dim,
    active: false,
    editorExempt: false,
    reason: 'active_gameplay',
  };

  function update({
    unscaledDeltaSeconds = 1 / 60,
    timeManager = null,
    isGameplayPaused = null,
    isEditorPaused = null,
    isPointerLocked = true,
    isTouchDevice = false,
    instant = false,
  } = {}) {
    const dt = clampScalar(sanitizeFinite(unscaledDeltaSeconds, timeManager?.unscaledDeltaTime ?? (1 / 60)), 0, 0.1);
    const editorPaused = isEditorPaused !== null ? Boolean(isEditorPaused) : Boolean(timeManager?.isEditorPaused?.());
    const gameplayPaused = isGameplayPaused !== null ? Boolean(isGameplayPaused) : Boolean(timeManager?.isGameplayPaused?.());

    // 铁律：FTEditor 暂停排障态严格 0 模糊 0 暗角豁免，即刻还原原始清晰画面
    if (!passEnabled || editorPaused) {
      currentFactor = 0;
      stateOut.factor = 0;
      stateOut.blurSize = 0;
      stateOut.vignetteIntensity = 0;
      stateOut.active = false;
      stateOut.editorExempt = editorPaused;
      stateOut.reason = editorPaused ? 'editor_pause_exempt' : 'disabled';
      return stateOut;
    }

    const pointerUnlockedBlur = unlockBlurEnabled && !isPointerLocked && !isTouchDevice;
    const shouldBlur = gameplayPaused || pointerUnlockedBlur;
    const target = shouldBlur ? 1.0 : 0.0;
    if (instant || dt <= 0) {
      currentFactor = target;
    } else {
      const rate = target > currentFactor ? speedIn : speedOut;
      currentFactor += (target - currentFactor) * (1 - Math.exp(-rate * dt));
      if (Math.abs(target - currentFactor) < 1e-3) currentFactor = target;
    }

    stateOut.factor = currentFactor;
    stateOut.blurSize = currentFactor * maxBlur;
    stateOut.vignetteIntensity = currentFactor * maxVig;
    stateOut.active = currentFactor > 1e-3;
    stateOut.editorExempt = false;
    stateOut.reason = gameplayPaused ? 'gameplay_paused' : (pointerUnlockedBlur ? 'pointer_unlocked' : 'active_gameplay');
    return stateOut;
  }

  return {
    get enabled() { return passEnabled; },
    get state() { return stateOut; },
    setEnabled(flag) { passEnabled = Boolean(flag); if (!passEnabled) { currentFactor = 0; stateOut.factor = 0; stateOut.blurSize = 0; stateOut.vignetteIntensity = 0; stateOut.active = false; } return passEnabled; },
    setBlurOnPointerUnlocked(flag) { unlockBlurEnabled = Boolean(flag); return unlockBlurEnabled; },
    update,
    reset() { currentFactor = 0; stateOut.factor = 0; stateOut.blurSize = 0; stateOut.vignetteIntensity = 0; stateOut.active = false; stateOut.editorExempt = false; stateOut.reason = 'active_gameplay'; },
    getDiagnostics: () => ({ enabled: passEnabled, maxBlurSize: maxBlur, maxVignetteIntensity: maxVig, blurOnPointerUnlocked: unlockBlurEnabled, ...stateOut }),
  };
}
