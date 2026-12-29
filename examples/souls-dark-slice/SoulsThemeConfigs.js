// SoulsThemeConfigs.js — 决策 #132 Wave 2 双主题 JSON 色盘配置与热切换控制器（<=195L）。
// 支持运行期按 T 键 0ms 无缝切换 dark_fantasy（默认宁姆格福暗金暖阳×冷灰迷雾）与 wasteland_scifi（8:2 狂怒琥珀沙尘×电离青光）。

export const SOULS_THEME_IDS = Object.freeze({
  DARK_FANTASY: 'dark_fantasy',
  WASTELAND_SCIFI: 'wasteland_scifi',
});

export const SOULS_THEMES = Object.freeze({
  [SOULS_THEME_IDS.DARK_FANTASY]: Object.freeze({
    id: SOULS_THEME_IDS.DARK_FANTASY,
    label: 'Dark Fantasy · 黄金律法暗金',
    shortLabel: 'Dark Fantasy',
    sun: Object.freeze({
      elevationDeg: 17.0,
      azimuthDeg: 304.0,
      color: '#ffd68a',
      intensity: 3.85,
      ambientSkyColor: '#5c789c',
      ambientGroundColor: '#26211b',
      ambientIntensity: 1.32,
      rimColor: '#ffe0a3',
    }),
    sky: Object.freeze({
      zenithColor: '#101a2b',
      midSkyColor: '#2d4159',
      horizonColor: '#9c7f54',
      sunGlowColor: '#ffd480',
      sunDiscSize: 0.036,
      hazeExponent: 2.45,
    }),
    fog: Object.freeze({
      nearColor: '#243244',
      midColor: '#485868',
      farHorizonColor: '#c99b52',
      density: 0.0044,
      heightBase: 1.2,
      heightFalloff: 0.068,
      maxFogFactor: 0.62,
    }),
    post: Object.freeze({
      toneMappingExposure: 1.12,
      bloomStrength: 0.34,
      bloomRadius: 0.56,
      bloomThreshold: 0.78,
    }),
    accents: Object.freeze({
      spireWindowEmissive: '#ffb84d',
      spireEmissiveIntensity: 2.15,
      bonfireLightColor: '#ff9638',
      brazierLightColor: '#ff8a30',
      emberColor: '#ffd478',
      bossPhase2AuraColor: '#ffbe45',
      slashTintPrimary: '#ffe1a6',
      slashTintHeavy: '#ff9938',
      grassBaseTint: '#ffffff',
    }),
  }),
  [SOULS_THEME_IDS.WASTELAND_SCIFI]: Object.freeze({
    id: SOULS_THEME_IDS.WASTELAND_SCIFI,
    label: 'Wasteland Sci-Fi · 8:2 琥珀电离青',
    shortLabel: 'Wasteland 8:2',
    sun: Object.freeze({
      elevationDeg: 20.5,
      azimuthDeg: 294.0,
      color: '#ffa654',
      intensity: 4.05,
      ambientSkyColor: '#825f46',
      ambientGroundColor: '#2c1f17',
      ambientIntensity: 1.34,
      rimColor: '#4ce8ff',
    }),
    sky: Object.freeze({
      zenithColor: '#1b1624',
      midSkyColor: '#664530',
      horizonColor: '#d98848',
      sunGlowColor: '#ffb15c',
      sunDiscSize: 0.042,
      hazeExponent: 2.1,
    }),
    fog: Object.freeze({
      nearColor: '#3d2c21',
      midColor: '#855d3d',
      farHorizonColor: '#36d6e8',
      density: 0.0049,
      heightBase: 2.0,
      heightFalloff: 0.058,
      maxFogFactor: 0.66,
    }),
    post: Object.freeze({
      toneMappingExposure: 1.15,
      bloomStrength: 0.40,
      bloomRadius: 0.54,
      bloomThreshold: 0.76,
    }),
    accents: Object.freeze({
      spireWindowEmissive: '#38e8ff',
      spireEmissiveIntensity: 2.45,
      bonfireLightColor: '#ff8830',
      brazierLightColor: '#34d8f0',
      emberColor: '#52ecff',
      bossPhase2AuraColor: '#38e8ff',
      slashTintPrimary: '#63f2ff',
      slashTintHeavy: '#ff8c3a',
      grassBaseTint: '#e8c49a',
    }),
  }),
});

export const SOULS_THEME_ORDER = Object.freeze([
  SOULS_THEME_IDS.DARK_FANTASY,
  SOULS_THEME_IDS.WASTELAND_SCIFI,
]);

/**
 * 计算低角度太阳方向向量（指向太阳的单位向量 [x, y, z]）。
 */
export function computeSunDirectionFromTheme(theme) {
  const elevRad = ((Number(theme?.sun?.elevationDeg) || 16) * Math.PI) / 180;
  const azimRad = ((Number(theme?.sun?.azimuthDeg) || 216) * Math.PI) / 180;
  const cosE = Math.cos(elevRad);
  return [
    Math.sin(azimRad) * cosE,
    Math.sin(elevRad),
    Math.cos(azimRad) * cosE,
  ];
}

/**
 * 创建双主题状态与监听控制器（支持按 T 键一键切换并广播给天空/太阳/高度雾/巨塔自发光/Bloom/HUD）。
 */
export function createSoulsThemeController({
  initialTheme = SOULS_THEME_IDS.DARK_FANTASY,
  onThemeChange = null,
} = {}) {
  let currentId = SOULS_THEMES[initialTheme] ? initialTheme : SOULS_THEME_IDS.DARK_FANTASY;
  const listeners = new Set();
  if (typeof onThemeChange === 'function') listeners.add(onThemeChange);

  function getThemeId() { return currentId; }
  function getTheme() { return SOULS_THEMES[currentId]; }
  function listThemes() { return SOULS_THEME_ORDER.map((id) => SOULS_THEMES[id]); }

  function setTheme(nextId) {
    const resolvedId = SOULS_THEMES[nextId] ? nextId : SOULS_THEME_IDS.DARK_FANTASY;
    currentId = resolvedId;
    const theme = SOULS_THEMES[currentId];
    for (const fn of listeners) {
      try {
        fn(theme, currentId);
      } catch (err) {
        console.warn('[SoulsThemeController] listener error:', err?.message || err);
      }
    }
    return theme;
  }

  function toggleTheme() {
    const idx = SOULS_THEME_ORDER.indexOf(currentId);
    const nextId = SOULS_THEME_ORDER[(idx + 1) % SOULS_THEME_ORDER.length];
    return setTheme(nextId);
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function dispose() {
    listeners.clear();
  }

  return {
    getThemeId,
    getTheme,
    listThemes,
    setTheme,
    toggleTheme,
    subscribe,
    dispose,
  };
}
