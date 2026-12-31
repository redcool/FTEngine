// DaylightLightingPreset.js — 默认明亮白天（11:00）同步光照预设（FTEngine v0.6.4.0 · 决策 #89 PM-SH16-04 · <= 95L）。
// 统一协调天空亮度、太阳主光、Ambient Probe(SH16 默认)、Reflection Probe(PMREM IBL 1.20)、雾效与地表曝光，彻底消除阴影死黑与金属无反射！

import { resolveRenderingBackend, makeBackendColor } from '../../backend-adapter/index.js';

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
  // 决策 #89：默认启用 SH16 Ambient Probe + 明亮 PMREM Specular IBL（1.20）
  shMode: 'SH16_Radiance',
  shIntensity: 1.0,
  iblIntensity: 1.20,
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
 * 一键将 DAYLIGHT_DEFAULT 同步应用到 Three.js 场景灯光、背景、曝光及可选的天空探针适配器。
 */
export function applyDaylightDefaultToThree({
  THREE = null,
  backendAdapter = null,
  scene = null,
  sunLight = null,
  hemisphereLight = null,
  renderer = null,
  skyAndProbes = null,
  preset = DAYLIGHT_DEFAULT,
} = {}) {
  const backendCtx = resolveRenderingBackend(backendAdapter, THREE);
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
    hemisphereLight.intensity = skyAndProbes ? 0.0 : cfg.hemisphereIntensity;
  }
  if (scene) {
    const bgColor = makeBackendColor(backendCtx, cfg.backgroundColor);
    if (bgColor) scene.background = bgColor;
    if (scene.fog?.color?.set) scene.fog.color.set(cfg.fogFarColor);
    if ('environmentIntensity' in scene && Number.isFinite(cfg.iblIntensity)) {
      scene.environmentIntensity = cfg.iblIntensity;
    }
  }
  if (renderer && 'toneMappingExposure' in renderer) {
    renderer.toneMappingExposure = cfg.exposure;
  }
  if (skyAndProbes) {
    skyAndProbes.setShMode?.(cfg.shMode);
    skyAndProbes.setShIntensity?.(cfg.shIntensity);
    skyAndProbes.setIblIntensity?.(cfg.iblIntensity);
    skyAndProbes.setTimeOfDay?.(cfg.hour);
  }
  return {
    presetId: cfg.presetId,
    hour: cfg.hour,
    sunPosition: [sx, sy, sz],
    exposure: cfg.exposure,
    sunIntensity: cfg.sunIntensity,
    hemisphereIntensity: skyAndProbes ? 0.0 : cfg.hemisphereIntensity,
    shMode: cfg.shMode,
    shIntensity: cfg.shIntensity,
    iblIntensity: cfg.iblIntensity,
  };
}
