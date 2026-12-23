// ThreePowerShadowFilterPatch.js — 零变体、零额外纹理槽升级 Three.js PCFSoftShadowMap 为 Power 包左上角 3-Tap / 5-Tap 锐利阴影滤波（FTEngine v0.8.7.0 · <=70L）。

import { SHADOW_FILTER_MODES, normalizeShadowFilterMode } from './EventDrivenCsmShadowSystem.js';

const THREE_POWER_SHADOW_CHUNK_MARKER = 'FT_POWER_SHADOW_FILTER_PATCH';

function sanitizeNum(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 零变体、零额外纹理槽升级 Three.js PCFSoftShadowMap 为 Power 包锐利低带宽滤波：
 *   - 'power3' (默认): 左上角 L 型 3-Tap (0.2/0.4/0.4)，替代 Three.js 内置 16-Tap 糊影，带宽直降 5.3×！
 *   - 'power5': 对称十字 5-Tap (0.2/0.25/0.25/0.15/0.15)；
 *   - 'hard': 1-Tap 硬件双线性；
 *   - 'pcf9' / 'three_default': 还原 Three.js 原始 PCFSoft 滤波。
 */
export function installThreePowerShadowFilterPatch(THREE, { mode = 'power3', softScale = 1.0 } = {}) {
  const chunk = THREE?.ShaderChunk;
  if (!chunk || typeof chunk.shadowmap_pars_fragment !== 'string') {
    return { applied: false, reason: 'no_three_shader_chunk', mode: String(mode) };
  }
  if (!chunk.__ftOriginalShadowMapPars) {
    chunk.__ftOriginalShadowMapPars = chunk.shadowmap_pars_fragment;
  }
  const orig = chunk.__ftOriginalShadowMapPars;
  const rawMode = String(mode ?? 'power3').trim().toLowerCase();
  if (rawMode === 'three_default' || rawMode === 'pcf9' || rawMode === 'pcf16') {
    chunk.shadowmap_pars_fragment = orig;
    chunk.__ftActivePowerShadowMode = rawMode;
    return { applied: true, restoredOriginal: true, mode: rawMode };
  }
  const startToken = '#elif defined( SHADOWMAP_TYPE_PCF_SOFT )';
  const endToken = '#elif defined( SHADOWMAP_TYPE_VSM )';
  const sIdx = orig.indexOf(startToken);
  const eIdx = orig.indexOf(endToken, sIdx + 1);
  if (sIdx < 0 || eIdx < 0) {
    return { applied: false, reason: 'unexpected_three_shadow_chunk_layout', mode: rawMode };
  }
  const scaleLit = Math.max(0.5, Math.min(3.0, sanitizeNum(softScale, 1.0))).toFixed(3);
  const norm = normalizeShadowFilterMode(rawMode);
  let body = '';
  if (norm === SHADOW_FILTER_MODES.HARD_1TAP) {
    body = `\n\t\t\t// ${THREE_POWER_SHADOW_CHUNK_MARKER}: hard 1-tap\n\t\t\tshadow = texture2DCompare( shadowMap, shadowCoord.xy, shadowCoord.z );\n\t\t`;
  } else if (norm === SHADOW_FILTER_MODES.POWER_5TAP) {
    body = `\n\t\t\t// ${THREE_POWER_SHADOW_CHUNK_MARKER}: power5 symmetric cross (0.2 / 0.25 / 0.25 / 0.15 / 0.15)\n\t\t\tvec2 texelSize = ( vec2( 1.0 ) / shadowMapSize ) * ${scaleLit};\n\t\t\tshadow = (\n\t\t\t\ttexture2DCompare( shadowMap, shadowCoord.xy, shadowCoord.z ) * 0.2 +\n\t\t\t\t( texture2DCompare( shadowMap, shadowCoord.xy + vec2( -texelSize.x, 0.0 ), shadowCoord.z ) +\n\t\t\t\t  texture2DCompare( shadowMap, shadowCoord.xy + vec2( 0.0, -texelSize.y ), shadowCoord.z ) ) * 0.25 +\n\t\t\t\t( texture2DCompare( shadowMap, shadowCoord.xy + vec2( texelSize.x, 0.0 ), shadowCoord.z ) +\n\t\t\t\t  texture2DCompare( shadowMap, shadowCoord.xy + vec2( 0.0, texelSize.y ), shadowCoord.z ) ) * 0.15\n\t\t\t);\n\t\t`;
  } else {
    body = `\n\t\t\t// ${THREE_POWER_SHADOW_CHUNK_MARKER}: power3 top-left 3-tap (0.2 / 0.4 / 0.4)\n\t\t\tvec2 texelSize = ( vec2( 1.0 ) / shadowMapSize ) * ${scaleLit};\n\t\t\tshadow = (\n\t\t\t\ttexture2DCompare( shadowMap, shadowCoord.xy, shadowCoord.z ) * 0.2 +\n\t\t\t\ttexture2DCompare( shadowMap, shadowCoord.xy + vec2( -texelSize.x, 0.0 ), shadowCoord.z ) * 0.4 +\n\t\t\t\ttexture2DCompare( shadowMap, shadowCoord.xy + vec2( 0.0, -texelSize.y ), shadowCoord.z ) * 0.4\n\t\t\t);\n\t\t`;
  }
  chunk.shadowmap_pars_fragment = `${orig.slice(0, sIdx + startToken.length)}${body}${orig.slice(eIdx)}`;
  chunk.__ftActivePowerShadowMode = norm === SHADOW_FILTER_MODES.POWER_5TAP ? 'power5' : (norm === SHADOW_FILTER_MODES.HARD_1TAP ? 'hard' : 'power3');
  return { applied: true, restoredOriginal: false, mode: chunk.__ftActivePowerShadowMode, softScale: Number(scaleLit) };
}

export function restoreThreeShadowFilterPatch(THREE) {
  return installThreePowerShadowFilterPatch(THREE, { mode: 'three_default' });
}
