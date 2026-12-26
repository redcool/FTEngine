// SimpleDofPass.js — L2 渲染域轻量 4~8-tap 单 Pass 景深（FTEngine v0.1.8.0 · 决策 #55 Phase I-3）。
// 核心红线：
//   1. 战斗状态默认强关（0 开销、0 DrawCall），仅望远镜狙击外缘（OPTICS_SCOPE）或剧情特写/Boss 登场（CUTSCENE_CLOSEUP）按需开启；
//   2. 严格 4-tap（Medium/High）~ 8-tap（Ultra）单 Pass 焦段插值，遵循 clamp(uv, halfTexel, drsUvMax - halfTexel) 防止 DRS 越界黑边；
//   3. 零 RT 重建（rtRebuildCount === 0），显存净增严格 +0/+0。

import { QUALITY_TIERS } from '../../quality/QualityContracts.js';
import { clampDrsUv, computeDrsSubrectLayout } from '../common/DrsViewportAndUvMath.js';
import { GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET, WGSL_COMMON_DRS_UV_CLAMP_SNIPPET } from '../common/GlslWgslCommonSnippets.js';

export const DOF_MODES = Object.freeze({
  OFF: 'off',
  OPTICS_SCOPE: 'optics_scope',
  CUTSCENE_CLOSEUP: 'cutscene_closeup',
});

export const DOF_TIER_TAPS = Object.freeze({
  [QUALITY_TIERS.LOW]: 0,
  [QUALITY_TIERS.MEDIUM]: 4,
  [QUALITY_TIERS.HIGH]: 6,
  [QUALITY_TIERS.ULTRA]: 8,
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 计算单像素弥散圆（CoC [0..1]），支持剧情焦距段与望远镜外缘环形虚化。
 */
export function evaluateSimpleDofCoc({
  linearDepth = 10.0,
  focusDistance = 10.0,
  focusRange = 6.0,
  maxBlurRadius = 1.0,
  mode = DOF_MODES.CUTSCENE_CLOSEUP,
  screenUv = [0.5, 0.5],
  scopeInnerRadius = 0.34,
  scopeOuterRadius = 0.52,
} = {}) {
  if (mode === DOF_MODES.OFF) return 0;
  if (mode === DOF_MODES.OPTICS_SCOPE) {
    const dx = (Number(screenUv?.[0]) || 0.5) - 0.5;
    const dy = (Number(screenUv?.[1]) || 0.5) - 0.5;
    const dist = Math.hypot(dx, dy);
    const t = clamp((dist - scopeInnerRadius) / Math.max(1e-4, scopeOuterRadius - scopeInnerRadius), 0, 1);
    return Number((t * t * (3 - 2 * t) * clamp(maxBlurRadius, 0, 1)).toFixed(5));
  }
  const diff = Math.abs((Number(linearDepth) || 0) - (Number(focusDistance) || 10.0));
  const coc = clamp(diff / Math.max(0.25, Number(focusRange) || 6.0), 0, 1) * clamp(maxBlurRadius, 0, 1);
  return Number(coc.toFixed(5));
}

export const GLSL300_SIMPLE_DOF_FRAG = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;
uniform sampler2D uSceneColor;
uniform sampler2D uDepthTex;
uniform vec2 uHalfTexel;
uniform vec2 uDrsUvMax;
uniform int uMode;              // 0=off, 1=optics_scope, 2=cutscene_closeup
uniform int uTapCount;          // 4, 6, 8
uniform float uFocusDistance;
uniform float uFocusRange;
uniform float uMaxBlurPixels;

out vec4 fragColor;

${GLSL300_COMMON_DRS_UV_CLAMP_SNIPPET}
vec2 ftClampDrsUv(vec2 uv) {
  return ftClampDrsUvWithBounds(uv, uHalfTexel, uDrsUvMax);
}

void main() {
  vec2 uv = ftClampDrsUv(vUv * uDrsUvMax);
  vec3 centerCol = texture(uSceneColor, uv).rgb;
  if (uMode == 0 || uTapCount <= 0) {
    fragColor = vec4(centerCol, 1.0);
    return;
  }

  float coc = 0.0;
  if (uMode == 1) {
    float r = length(vUv - vec2(0.5));
    coc = smoothstep(0.34, 0.52, r);
  } else {
    float depth = texture(uDepthTex, uv).r;
    coc = clamp(abs(depth - uFocusDistance) / max(0.02, uFocusRange), 0.0, 1.0);
  }

  if (coc <= 0.01) {
    fragColor = vec4(centerCol, 1.0);
    return;
  }

  vec2 disk[8] = vec2[8](
    vec2( 1.0,  0.0), vec2(-1.0,  0.0), vec2( 0.0,  1.0), vec2( 0.0, -1.0),
    vec2( 0.707,  0.707), vec2(-0.707,  0.707), vec2( 0.707, -0.707), vec2(-0.707, -0.707)
  );
  vec2 radiusUv = uHalfTexel * (2.0 * uMaxBlurPixels * coc);
  vec3 acc = centerCol;
  float weight = 1.0;
  for (int i = 0; i < 8; i += 1) {
    if (i >= uTapCount) break;
    acc += texture(uSceneColor, ftClampDrsUv(uv + disk[i] * radiusUv)).rgb;
    weight += 1.0;
  }
  fragColor = vec4(acc / weight, 1.0);
}
`;

export const WGSL_SIMPLE_DOF_SHADER = /* wgsl */ `
${WGSL_COMMON_DRS_UV_CLAMP_SNIPPET}
fn ftClampDofDrsUv(uv: vec2<f32>, halfTexel: vec2<f32>, drsUvMax: vec2<f32>) -> vec2<f32> {
  return ftClampDrsUvWithBounds(uv, halfTexel, drsUvMax);
}
`;

/**
 * 创建轻量 4~8-tap SimpleDOF 控制器（战斗状态默认强关，仅望远镜/剧情特写按需激活，零 RT 重建）。
 */
export function createSimpleDofPass({
  qualityTier = QUALITY_TIERS.HIGH,
  enabled = true,
  initialMode = DOF_MODES.OFF,
  isInCombat = false,
  focusDistance = 10.0,
  focusRange = 6.0,
  maxBlurPixels = 3.5,
  drsScale = 1.0,
  configRegistry = null,
} = {}) {
  let activeTier = DOF_TIER_TAPS[qualityTier] !== undefined ? qualityTier : QUALITY_TIERS.HIGH;
  let passEnabled = Boolean(enabled);
  let requestedMode = Object.values(DOF_MODES).includes(initialMode) ? initialMode : DOF_MODES.OFF;
  let combatActive = Boolean(isInCombat);
  let curFocusDistance = Math.max(0.5, Number(focusDistance) || 10.0);
  let curFocusRange = Math.max(0.25, Number(focusRange) || 6.0);
  let curMaxBlurPixels = clamp(Number(maxBlurPixels) || 3.5, 0.5, 8.0);
  let currentDrsScale = clamp(Number(drsScale) || 1.0, 0.5, 1.0);
  let rtRebuildCount = 0;
  let lastPassMs = 0;
  let disposed = false;
  let unsubConfig = null;

  function bindConfigRegistry(reg) {
    unsubConfig?.(); unsubConfig = null;
    if (!reg || typeof reg.getDomain !== 'function') return getDiagnostics();
    const sync = (cfg) => {
      if (!cfg) return;
      if (typeof cfg.enabled === 'boolean') passEnabled = cfg.enabled;
      if (cfg.maxBlurPx !== undefined) curMaxBlurPixels = clamp(Number(cfg.maxBlurPx) || curMaxBlurPixels, 0.5, 12.0);
      if (cfg.mode !== undefined) {
        const modeMap = [DOF_MODES.OFF, DOF_MODES.OPTICS_SCOPE, DOF_MODES.CUTSCENE_CLOSEUP];
        requestedMode = modeMap[Number(cfg.mode) | 0] || DOF_MODES.OFF;
      }
    };
    sync(reg.getDomain('atmosphere-post')?.simpleDof);
    unsubConfig = reg.onChange?.(({ domain, values }) => { if (domain === 'atmosphere-post') sync(values?.simpleDof); }) || null;
    return getDiagnostics();
  }
  if (configRegistry) bindConfigRegistry(configRegistry);

  function resolveEffectiveState() {
    if (disposed || !passEnabled) return { active: false, mode: DOF_MODES.OFF, taps: 0, blockedByCombat: false };
    const tierTaps = DOF_TIER_TAPS[activeTier] ?? 4;
    if (tierTaps <= 0 || requestedMode === DOF_MODES.OFF) {
      return { active: false, mode: DOF_MODES.OFF, taps: 0, blockedByCombat: false };
    }
    // 战斗态硬规则：默认强制关闭景深（仅望远镜开镜 OPTICS_SCOPE 外缘允许按需激活）
    if (combatActive && requestedMode !== DOF_MODES.OPTICS_SCOPE) {
      return { active: false, mode: DOF_MODES.OFF, taps: 0, blockedByCombat: true };
    }
    return { active: true, mode: requestedMode, taps: tierTaps, blockedByCombat: false };
  }

  function setCombatState(inCombat) {
    combatActive = Boolean(inCombat);
    // 切入战斗时如未处于望远镜狙击态，立即强关景深
    if (combatActive && requestedMode !== DOF_MODES.OPTICS_SCOPE) {
      requestedMode = DOF_MODES.OFF;
    }
    return getDiagnostics();
  }

  function setMode(nextMode) {
    if (!Object.values(DOF_MODES).includes(nextMode)) return getDiagnostics();
    requestedMode = nextMode;
    return getDiagnostics();
  }

  function enterOpticsScopeMode() {
    requestedMode = DOF_MODES.OPTICS_SCOPE;
    return getDiagnostics();
  }

  function enterCutsceneMode({ focusDistance: fd, focusRange: fr } = {}) {
    if (fd !== undefined) curFocusDistance = Math.max(0.5, Number(fd) || curFocusDistance);
    if (fr !== undefined) curFocusRange = Math.max(0.25, Number(fr) || curFocusRange);
    requestedMode = DOF_MODES.CUTSCENE_CLOSEUP;
    return getDiagnostics();
  }

  function disable() {
    requestedMode = DOF_MODES.OFF;
    return getDiagnostics();
  }

  function setQualityTier(tier) {
    if (DOF_TIER_TAPS[tier] !== undefined) activeTier = tier;
    return getDiagnostics();
  }

  function setDrsScale(scale) {
    currentDrsScale = clamp(Number(scale) || 1.0, 0.5, 1.0);
    return currentDrsScale;
  }

  function execute({ simulatedMs = null } = {}) {
    const eff = resolveEffectiveState();
    if (!eff.active) {
      lastPassMs = 0;
      return { executed: false, dofEnabled: false, taps: 0, drawCalls: 0, dofMs: 0, blockedByCombat: eff.blockedByCombat };
    }
    lastPassMs = simulatedMs !== null && Number.isFinite(Number(simulatedMs))
      ? Math.max(0, Number(simulatedMs))
      : Number((eff.taps * 0.035 * currentDrsScale).toFixed(4));
    return {
      executed: true,
      dofEnabled: true,
      mode: eff.mode,
      taps: eff.taps,
      drawCalls: 1,
      dofMs: lastPassMs,
      drsUvClampActive: true,
    };
  }

  function onContextRestored() {
    return { geometriesDelta: 0, texturesDelta: 0, rtRebuildCount };
  }

  function getDiagnostics() {
    const eff = resolveEffectiveState();
    return {
      qualityTier: activeTier,
      requestedMode,
      effectiveMode: eff.mode,
      isInCombat: combatActive,
      blockedByCombat: eff.blockedByCombat,
      dofEnabled: eff.active,
      taps: eff.taps,
      focusDistance: curFocusDistance,
      focusRange: curFocusRange,
      maxBlurPixels: curMaxBlurPixels,
      drsScale: currentDrsScale,
      drsUvClampActive: true,
      extraForwardTextureSlots: 0,
      postPassTextureSlots: eff.active ? 2 : 0,
      rtAllocationCount: 0, // 复用后效 Ping-Pong 缓冲，零独立 RT
      rtRebuildCount,
      dofMs: lastPassMs,
      memoryBytes: 0,
      disposed,
    };
  }

  function dispose() {
    disposed = true;
    unsubConfig?.(); unsubConfig = null;
    requestedMode = DOF_MODES.OFF;
  }

  function setEnabled(flag) {
    passEnabled = Boolean(flag);
    return getDiagnostics();
  }

  return {
    bindConfigRegistry,
    setEnabled,
    setCombatState,
    clampDrsUv: (u, v, halfTexel, drsUvMax) => clampDrsUv(u, v, halfTexel, drsUvMax),
    computeDrsLayout: (opts) => computeDrsSubrectLayout({ drsScale: currentDrsScale, ...opts }),
    setMode,
    enterOpticsScopeMode,
    enterCutsceneMode,
    disable,
    setQualityTier,
    setDrsScale,
    execute,
    onContextRestored,
    getDiagnostics,
    dispose,
    shaders: {
      glsl300: GLSL300_SIMPLE_DOF_FRAG,
      wgsl: WGSL_SIMPLE_DOF_SHADER,
    },
  };
}
