// DaylightLightingPreset.js — 默认明亮白天（11:00）同步光照预设（FTEngine v0.6.3.0 · 决策 #87 模块 C · <= 80L）。
// 统一协调天空亮度、太阳主光、半球补光、雾效与地表曝光比例，彻底消除「天空过亮、地面发黑」的视觉割裂感；零 DOM、零开发态依赖。

export const DAYLIGHT_DEFAULT = Object.freeze({
  presetId: 'daylight_default',
  name: '清朗白天默认（11:00）',
  hour: 11.0,
  sunElevationDeg: 58,
  sunAzimuthDeg: 148,
  sunColor: '#fff6e6',
  sunIntensity: 2.15,
  hemisphereSkyColor: '#cde4fa',
  hemisphereGroundColor: '#5c5346',
  hemisphereIntensity: 0.85,
  ambientColor: '#9fb4c9',
  ambientIntensity: 0.35,
  skyBrightnessScale: 0.82,
  skyZenithColor: '#3f76b8',
  skyHorizonColor: '#b7cfe4',
  backgroundColor: '#7ea9d1',
  fogFarColor: '#9db6cc',
  fogMieColor: '#fff1d6',
  exposure: 1.06,
  sunToAmbientRatio: 2.53,
});

/**
 * 一键将 DAYLIGHT_DEFAULT 同步应用到 Three.js 场景灯光、背景与曝光，防止天空过曝与地面死黑。
 */
export function applyDaylightDefaultToThree({
  THREE = null,
  scene = null,
  sunLight = null,
  hemisphereLight = null,
  renderer = null,
  preset = DAYLIGHT_DEFAULT,
} = {}) {
  const cfg = preset || DAYLIGHT_DEFAULT;
  const elevRad = (cfg.sunElevationDeg * Math.PI) / 180;
  const azimRad = (cfg.sunAzimuthDeg * Math.PI) / 180;
  const sunRadius = 26;
  const sx = Math.cos(azimRad) * Math.cos(elevRad) * sunRadius;
  const sy = Math.sin(elevRad) * sunRadius;
  const sz = Math.sin(azimRad) * Math.cos(elevRad) * sunRadius;

  if (sunLight) {
    sunLight.color?.set?.(cfg.sunColor);
    sunLight.intensity = cfg.sunIntensity;
    sunLight.position?.set?.(sx, sy, sz);
  }
  if (hemisphereLight) {
    hemisphereLight.color?.set?.(cfg.hemisphereSkyColor);
    hemisphereLight.groundColor?.set?.(cfg.hemisphereGroundColor);
    hemisphereLight.intensity = cfg.hemisphereIntensity;
  }
  if (scene) {
    if (THREE?.Color) scene.background = new THREE.Color(cfg.backgroundColor);
    if (scene.fog?.color?.set) scene.fog.color.set(cfg.fogFarColor);
  }
  if (renderer && 'toneMappingExposure' in renderer) {
    renderer.toneMappingExposure = cfg.exposure;
  }
  return {
    presetId: cfg.presetId,
    hour: cfg.hour,
    sunPosition: [sx, sy, sz],
    exposure: cfg.exposure,
    sunIntensity: cfg.sunIntensity,
    hemisphereIntensity: cfg.hemisphereIntensity,
  };
}
