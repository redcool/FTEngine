// FtHighFpsQualityPresets.js — 全引擎 120–240Hz 高帧低热 5 档画质单一真源（L0 零 ../ 零 DOM 零框架 · 决策 #191 · <=240L）。
// 宪法原则（工作纪律第 26 条）：高帧频、低延迟、低–中等发热永远高于盲目堆画质；默认档严格关闭重型体积/光追近似/高采样后效。

export const FT_HIGH_FPS_QUALITY_SCHEMA = 'ft.quality.high-fps-presets/v1';
export const DEFAULT_HIGH_FPS_QUALITY_PRESET_ID = 'high_fps_cool';

/** 120–240Hz 默认/运行档位严格禁止默认开启的 6 类高能耗重型特性清单。 */
export const FT_HEAVY_EFFECT_FLAGS = Object.freeze(['froxel3d', 'skyLut', 'ssr', 'vsm16k', 'apertureAccum', 'heavyBokeh']);

export const FT_HIGH_FPS_PRESET_ORDER = Object.freeze([
  'esports_240hz', 'high_fps_cool', 'split_screen_120hz', 'balanced_quality', 'photo_ultra',
]);

const PRESET_ALIASES = Object.freeze({
  ultra_240: 'esports_240hz',
  high_120_default: 'high_fps_cool',
  split_screen_4p_120: 'split_screen_120hz',
  handheld_60_cool: 'balanced_quality',
  showcase_quality: 'photo_ultra',
});

function buildPreset(id, overrides) {
  const heavy = Object.freeze({
    froxel3d: false, skyLut: false, ssr: false, vsm16k: false, apertureAccum: false, heavyBokeh: false,
    ...(overrides.heavyEffects || {}),
  });
  return Object.freeze({
    schema: FT_HIGH_FPS_QUALITY_SCHEMA,
    id,
    label: overrides.label || id,
    tierClass: overrides.tierClass || 'runtime_cool',
    isDefaultFactory: Boolean(overrides.isDefaultFactory),
    targetFps: overrides.targetFps ?? 120,
    maxFps: overrides.maxFps ?? 240,
    frameBudgetMs: overrides.frameBudgetMs ?? 6.5,
    thermalHeadroomPct: overrides.thermalHeadroomPct ?? 30,
    renderScale: overrides.renderScale ?? 1.0,
    fogMode: overrides.fogMode || 'sphere',
    shadowMapSize: overrides.shadowMapSize ?? 1024,
    csmCascades: overrides.csmCascades ?? 3,
    csmStaticDynamicSplit: overrides.csmStaticDynamicSplit !== false,
    sharedPrimaryCsm: overrides.sharedPrimaryCsm !== false,
    secondaryPostScale: overrides.secondaryPostScale ?? 0.75,
    maxActiveLocalShadows: overrides.maxActiveLocalShadows ?? 8,
    features: Object.freeze({
      pbrIblSh16: true,
      sphereFog: overrides.fogMode !== 'off',
      simpleBloom: overrides.simpleBloom !== false,
      cloudShadow: Boolean(overrides.cloudShadow),
      boxPostEffects: overrides.boxPostEffects !== false,
      lightDof: Boolean(overrides.lightDof),
      physicalLensPost: Boolean(overrides.physicalLensPost),
      apertureSamples: overrides.apertureSamples ?? 1,
      ...heavy,
    }),
    heavyEffects: heavy,
  });
}

export const FT_HIGH_FPS_QUALITY_PRESETS = Object.freeze({
  esports_240hz: buildPreset('esports_240hz', {
    label: '240Hz 竞技极速低热档',
    tierClass: 'esports_cool',
    targetFps: 240,
    maxFps: 240,
    frameBudgetMs: 4.16,
    thermalHeadroomPct: 35,
    renderScale: 0.9,
    fogMode: 'sphere',
    shadowMapSize: 1024,
    csmCascades: 2,
    secondaryPostScale: 0.5,
    maxActiveLocalShadows: 4,
    simpleBloom: false,
    cloudShadow: false,
    boxPostEffects: true,
  }),
  high_fps_cool: buildPreset('high_fps_cool', {
    label: '120–240Hz 高帧低热默认档（出厂默认）',
    tierClass: 'default_cool',
    isDefaultFactory: true,
    targetFps: 120,
    maxFps: 240,
    frameBudgetMs: 6.5,
    thermalHeadroomPct: 30,
    renderScale: 1.0,
    fogMode: 'sphere',
    shadowMapSize: 1024,
    csmCascades: 3,
    secondaryPostScale: 0.75,
    maxActiveLocalShadows: 8,
    simpleBloom: true,
    cloudShadow: true,
    boxPostEffects: true,
  }),
  split_screen_120hz: buildPreset('split_screen_120hz', {
    label: '2P/4P 分屏 120Hz 共享主影档',
    tierClass: 'split_screen_cool',
    targetFps: 120,
    maxFps: 165,
    frameBudgetMs: 6.5,
    thermalHeadroomPct: 30,
    renderScale: 0.85,
    fogMode: 'sphere',
    shadowMapSize: 1024,
    csmCascades: 2,
    sharedPrimaryCsm: true,
    secondaryPostScale: 0.5,
    maxActiveLocalShadows: 4,
    simpleBloom: true,
    cloudShadow: false,
    boxPostEffects: true,
  }),
  balanced_quality: buildPreset('balanced_quality', {
    label: '60–120Hz 均衡掌机/温控档',
    tierClass: 'balanced_cool',
    targetFps: 90,
    maxFps: 120,
    frameBudgetMs: 11.1,
    thermalHeadroomPct: 25,
    renderScale: 1.0,
    fogMode: 'sphere',
    shadowMapSize: 2048,
    csmCascades: 3,
    secondaryPostScale: 0.75,
    maxActiveLocalShadows: 8,
    simpleBloom: true,
    cloudShadow: true,
    boxPostEffects: true,
    lightDof: true,
    physicalLensPost: true,
  }),
  photo_ultra: buildPreset('photo_ultra', {
    label: '过场/拍照/旗舰静态高画质档（非默认）',
    tierClass: 'showcase_ultra',
    targetFps: 60,
    maxFps: 120,
    frameBudgetMs: 16.67,
    thermalHeadroomPct: 15,
    renderScale: 1.0,
    fogMode: 'froxel_3d',
    shadowMapSize: 2048,
    csmCascades: 3,
    secondaryPostScale: 1.0,
    maxActiveLocalShadows: 32,
    simpleBloom: true,
    cloudShadow: true,
    boxPostEffects: true,
    lightDof: true,
    physicalLensPost: true,
    apertureSamples: 16,
    heavyEffects: { froxel3d: true, skyLut: true, ssr: true, vsm16k: true, apertureAccum: true, heavyBokeh: true },
  }),
});

/** 解析指定画质档位（支持官方 ID 与语义别名），并在 2P/4P 分屏模式下自动注入共享主光 CSM 与降级后效保护。 */
export function resolveHighFpsQualityPreset(id = DEFAULT_HIGH_FPS_QUALITY_PRESET_ID, { splitScreenViewports = 1 } = {}) {
  const key = String(id || DEFAULT_HIGH_FPS_QUALITY_PRESET_ID).trim();
  const canonicalId = PRESET_ALIASES[key] || key;
  const base = FT_HIGH_FPS_QUALITY_PRESETS[canonicalId] || FT_HIGH_FPS_QUALITY_PRESETS[DEFAULT_HIGH_FPS_QUALITY_PRESET_ID];
  const viewports = Math.max(1, Math.min(4, Math.trunc(Number(splitScreenViewports) || 1)));

  if (viewports <= 1) {
    return {
      ...base,
      splitScreenViewports: 1,
      effectiveViewportBudgetMs: base.frameBudgetMs,
      features: { ...base.features },
      heavyEffects: { ...base.heavyEffects },
    };
  }

  // 2P/4P 分屏铁律：无论原始档位如何，均强制共享 1 份主光 CSM、次级后效缩放 <=0.5 并关闭高能耗重型特性保 120Hz 低热
  const coolHeavy = { froxel3d: false, skyLut: false, ssr: false, vsm16k: false, apertureAccum: false, heavyBokeh: false };
  return {
    ...base,
    splitScreenViewports: viewports,
    effectiveViewportBudgetMs: Number((base.frameBudgetMs / viewports).toFixed(3)),
    sharedPrimaryCsm: true,
    csmStaticDynamicSplit: true,
    secondaryPostScale: Math.min(base.secondaryPostScale, 0.5),
    renderScale: Math.min(base.renderScale, viewports >= 4 ? 0.8 : 0.9),
    fogMode: 'sphere',
    features: { ...base.features, ...coolHeavy, apertureSamples: 1, sphereFog: true },
    heavyEffects: coolHeavy,
  };
}

/** 校验画质预设是否严格满足第 26 条「高帧低热默认档」宪法红线（默认/运行档所有重型特效必为 false）。 */
export function assertLowThermalDefaults(preset, { throwOnViolation = false } = {}) {
  const target = typeof preset === 'string' ? resolveHighFpsQualityPreset(preset) : preset;
  const issues = [];
  if (!target || typeof target !== 'object') {
    issues.push('preset 必须为合法预设对象');
  } else {
    if (Number(target.targetFps) < 60) issues.push(`targetFps=${target.targetFps} 低于 60Hz 底线`);
    if (Number(target.thermalHeadroomPct) < 25) issues.push(`thermalHeadroomPct=${target.thermalHeadroomPct}% 低于 25% 低热余量红线`);
    if (target.csmStaticDynamicSplit !== true) issues.push('主太阳 CSM 未开启 csmStaticDynamicSplit');
    if (target.sharedPrimaryCsm !== true) issues.push('未开启 sharedPrimaryCsm 多视口主影共享');
    for (const flag of FT_HEAVY_EFFECT_FLAGS) {
      if (target.features?.[flag] === true || target.heavyEffects?.[flag] === true) {
        issues.push(`高能耗重型特性 ${flag} 严禁在默认低热档位开启`);
      }
    }
  }
  const result = { valid: issues.length === 0, presetId: target?.id || null, issues };
  if (throwOnViolation && !result.valid) {
    throw new Error(`违反高帧低热默认档宪法(${result.presetId}): ${issues.join('; ')}`);
  }
  return result;
}

/** 列出全部 5 套官方画质预设摘要（供 Editor/UI/QA 零硬编码渲染下拉列表）。 */
export function listHighFpsQualityPresets() {
  return FT_HIGH_FPS_PRESET_ORDER.map((id) => {
    const p = FT_HIGH_FPS_QUALITY_PRESETS[id];
    return {
      id: p.id, label: p.label, tierClass: p.tierClass, isDefaultFactory: p.isDefaultFactory,
      targetFps: p.targetFps, maxFps: p.maxFps, frameBudgetMs: p.frameBudgetMs, thermalHeadroomPct: p.thermalHeadroomPct,
    };
  });
}
