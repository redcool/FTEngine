// ThreePowerShadowFilterPatch.js — 零变体、零额外纹理槽升级 Three.js PCFSoftShadowMap 为 Power 3-Tap / 5-Tap 锐利滤波与可选 Bounds-Based 独占 CSM（FTEngine v1.0.0 · <=160L）。
// 多方向光契约（exclusiveCsmBlend）：
//   - 默认 exclusiveCsmBlend = true：假设场景中多个投影 DirectionalLight 属于同一主光的多级 CSM 级联，启用 Bounds-Based 单级联独占选层 + 边缘平滑过渡，消除中远景 55%/85% 漏光；
//   - 若场景存在第二盏独立投影方向光（如月光、独立轮廓补光），请显式传 { exclusiveCsmBlend: false }，保留 Power 3/5-Tap 锐利滤波的同时回退 Three.js 标准逐灯独立阴影乘算！

import { SHADOW_FILTER_MODES, normalizeShadowFilterMode } from './EventDrivenCsmShadowSystem.js';
import { getBackendShaderChunkTable } from '../../backend-adapter/index.js';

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
 *   - 'pcf9' / 'three_default': 还原 Three.js 原始 PCFSoft 滤波；
 *   - exclusiveCsmBlend (默认 true): 为 true 时将多投影方向光按同一主光 CSM 级联做 Bounds-Based 独占选层；
 *     若场景存在多盏独立方向光（如太阳+月光），请显式传 exclusiveCsmBlend: false 回退标准逐灯阴影。
 */
export function installThreePowerShadowFilterPatch(backendOrThree, { mode = 'power3', softScale = 1.0, exclusiveCsmBlend = true } = {}) {
  const chunk = getBackendShaderChunkTable(backendOrThree);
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
    if (chunk.__ftOriginalLightsFragmentBegin) chunk.lights_fragment_begin = chunk.__ftOriginalLightsFragmentBegin;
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

  // 多方向光契约控制：exclusiveCsmBlend=true 启用 Bounds-Based 单级联独占选层；false 还原标准逐灯独立阴影（支持太阳+月光等独立多方向光）
  const useExclusiveCsm = exclusiveCsmBlend !== false;
  if (typeof chunk.lights_fragment_begin === 'string') {
    if (!chunk.__ftOriginalLightsFragmentBegin) chunk.__ftOriginalLightsFragmentBegin = chunk.lights_fragment_begin;
    const origL = chunk.__ftOriginalLightsFragmentBegin;
    if (!useExclusiveCsm) {
      chunk.lights_fragment_begin = origL;
    } else {
      const dirToken = '#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )';
      const rectToken = '#if ( NUM_RECT_AREA_LIGHTS > 0 ) && defined( RE_Direct_RectArea )';
      const ds = origL.indexOf(dirToken);
      const de = origL.indexOf(rectToken, ds + 1);
      if (ds >= 0 && de > ds) {
        const csmBlock = `${dirToken}
\tDirectionalLight directionalLight;
\t#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
\tDirectionalLightShadow directionalLightShadow;
\t#endif
\t#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS >= 2
\t// ${THREE_POWER_SHADOW_CHUNK_MARKER}: Bounds-Based 独占 CSM 选层 + 边缘平滑过渡（近/中/远全程 100% 满对比度阴影，零 55%/85% 漏光）
\tfloat ftCsmVis = 1.0;
\tfloat ftCsmBlendNext = 0.0;
\tbool ftCsmSelected = false;
\tbool ftCsmBlended = false;
\tvec3 ftSc = vec3( 0.0 );
\tfloat ftEdge = 1.0;
\tbool ftIn = false;
\tfloat ftSample = 1.0;
\tif ( receiveShadow ) {
\t\t#pragma unroll_loop_start
\t\tfor ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
\t\t\tftSc = vDirectionalShadowCoord[ i ].xyz / max( vDirectionalShadowCoord[ i ].w, 1e-5 );
\t\t\tftEdge = max( abs( ftSc.x - 0.5 ), abs( ftSc.y - 0.5 ) );
\t\t\tftIn = ftEdge < 0.485 && ftSc.z > 0.0 && ftSc.z < 1.0;
\t\t\tif ( ftIn ) {
\t\t\t\tdirectionalLightShadow = directionalLightShadows[ i ];
\t\t\t\tftSample = getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] );
\t\t\t\tif ( !ftCsmSelected ) {
\t\t\t\t\tftCsmVis = ftSample;
\t\t\t\t\tftCsmSelected = true;
\t\t\t\t\tftCsmBlendNext = smoothstep( 0.415, 0.485, ftEdge );
\t\t\t\t} else if ( !ftCsmBlended && ftCsmBlendNext > 0.001 ) {
\t\t\t\t\tftCsmVis = mix( ftCsmVis, ftSample, ftCsmBlendNext );
\t\t\t\t\tftCsmBlended = true;
\t\t\t\t}
\t\t\t}
\t\t}
\t\t#pragma unroll_loop_end
\t}
\t#pragma unroll_loop_start
\tfor ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {
\t\tdirectionalLight = directionalLights[ i ];
\t\tgetDirectionalLightInfo( directionalLight, directLight );
\t\tdirectLight.color *= ( directLight.visible && receiveShadow ) ? ftCsmVis : 1.0;
\t\tRE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
\t}
\t#pragma unroll_loop_end
\t#else
\t#pragma unroll_loop_start
\tfor ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {
\t\tdirectionalLight = directionalLights[ i ];
\t\tgetDirectionalLightInfo( directionalLight, directLight );
\t\t#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )
\t\tdirectionalLightShadow = directionalLightShadows[ i ];
\t\tdirectLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;
\t\t#endif
\t\tRE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
\t}
\t#pragma unroll_loop_end
\t#endif
#endif
`;
        chunk.lights_fragment_begin = `${origL.slice(0, ds)}${csmBlock}${origL.slice(de)}`;
      }
    }
  }
  chunk.__ftActiveExclusiveCsmBlend = useExclusiveCsm;
  return { applied: true, restoredOriginal: false, mode: chunk.__ftActivePowerShadowMode, softScale: Number(scaleLit), exclusiveCsmBlend: useExclusiveCsm };
}

export function restoreThreeShadowFilterPatch(backendOrThree) {
  const chunk = getBackendShaderChunkTable(backendOrThree);
  if (chunk?.__ftOriginalLightsFragmentBegin) {
    chunk.lights_fragment_begin = chunk.__ftOriginalLightsFragmentBegin;
  }
  return installThreePowerShadowFilterPatch(backendOrThree, { mode: 'three_default' });
}
