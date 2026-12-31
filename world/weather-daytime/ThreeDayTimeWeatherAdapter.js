// ThreeDayTimeWeatherAdapter.js — 昼夜、雨雪风雷天气与静动分离 CSM 阴影 Three.js 运行期适配层（FTEngine v0.0.1.32）。
// 一键桥接 DayTimeSystem + WeatherSystem + EventDrivenCsmShadowSystem（太阳静止 0 DrawCall 守卫）
// + Three.js DirectionalLight/HemisphereLight + FT_PBR 湿润/积雪/全局风绑定；零 DOM、零开发期编辑器依赖。

import { resolveSystemsBackendAdapter } from '../../core/FtBackendAdapterBridge.js';
import { createDayTimeSystem } from './DayTimeSystem.js';
import { createWeatherSystem } from './WeatherSystem.js';
import { createEventDrivenCsmShadowSystem } from '../../rendering/shadows/EventDrivenCsmShadowSystem.js';

export const DAYTIME_WEATHER_TEXTURE_UNITS = Object.freeze({
  CSM_SHADOW_ATLAS: 1,
  TOTAL: 1,
});

/**
 * 创建昼夜天气与事件驱动 CSM 阴影的 Three.js 运行期适配器。
 */
export function createThreeDayTimeWeatherAdapter({
  backendAdapter = null,
  THREE = null,
  scene = null,
  dayTimeOptions = {},
  weatherOptions = {},
  csmOptions = {},
  skyAndClouds = null,
  sphereFog = null,
  forceFieldSystem = null,
} = {}) {
  const adapter = resolveSystemsBackendAdapter(backendAdapter || THREE);
  const dayTimeSystem = createDayTimeSystem({
    skyAndClouds,
    sphereFog,
    ...dayTimeOptions,
  });
  const weatherSystem = createWeatherSystem({
    skyAndClouds,
    ...weatherOptions,
  });
  const csmShadowSystem = createEventDrivenCsmShadowSystem(csmOptions);

  let sunLight = null;
  let hemiLight = null;
  let disposed = false;
  let lastLightSnapshot = null;
  let lastWeatherSnapshot = null;
  let lastCsmResult = null;

  if (adapter && typeof adapter.createDirectionalLight === 'function') {
    sunLight = adapter.createDirectionalLight(0xfff1dc, 2.2);
    if (sunLight) {
      sunLight.name = 'FtWorldSunLight';
      sunLight.castShadow = true;
      if (scene && typeof scene.add === 'function') {
        scene.add(sunLight);
        if (sunLight.target) scene.add(sunLight.target);
      }
    }
  }
  if (adapter && typeof adapter.createHemisphereLight === 'function') {
    hemiLight = adapter.createHemisphereLight(0x88b4e8, 0x3b352e, 0.65);
    if (hemiLight) {
      hemiLight.name = 'FtWorldHemiLight';
      if (scene && typeof scene.add === 'function') scene.add(hemiLight);
    }
  }

  function setTimeOfDay(hour24) {
    if (typeof dayTimeSystem.setTimeOfDay === 'function') {
      return dayTimeSystem.setTimeOfDay(hour24);
    }
    return null;
  }

  function setWeather(weatherType, transitionSeconds = 0.0) {
    if (typeof weatherSystem.setWeather === 'function') {
      return weatherSystem.setWeather(weatherType, {
        instant: transitionSeconds <= 0,
        transitionSec: transitionSeconds,
      });
    }
    return null;
  }

  function update(deltaSeconds = 1 / 60, {
    cameraPosition = [0, 2, 0],
    playerPosition = [0, 1, 0],
    targetPbrMaterials = [],
  } = {}) {
    if (disposed) return null;

    lastLightSnapshot = typeof dayTimeSystem.update === 'function'
      ? dayTimeSystem.update(deltaSeconds)
      : dayTimeSystem.getFrameState();
    lastWeatherSnapshot = typeof weatherSystem.update === 'function'
      ? weatherSystem.update(deltaSeconds)
      : weatherSystem.getFrameState();

    const sunDir = lastLightSnapshot?.sunDirection || [0.35, 0.78, 0.52];
    const sunColor = lastLightSnapshot?.sunColor || [1.0, 0.95, 0.86];
    const sunIntensity = (lastLightSnapshot?.sunIntensity ?? 2.0) + (lastWeatherSnapshot?.lightningFlashIntensity || 0);

    // 静动分离 CSM：太阳静止时静态通道严格 0 DrawCall
    lastCsmResult = typeof csmShadowSystem.evaluateFrame === 'function'
      ? csmShadowSystem.evaluateFrame({
        cameraPosition: { x: cameraPosition[0] || 0, y: cameraPosition[1] || 0, z: cameraPosition[2] || 0 },
        sunDirection: { x: sunDir[0], y: sunDir[1], z: sunDir[2] },
      })
      : { staticDrawCalls: 0 };

    if (sunLight) {
      const px = playerPosition[0] || 0;
      const py = playerPosition[1] || 0;
      const pz = playerPosition[2] || 0;
      if (sunLight.position) {
        sunLight.position.x = px + sunDir[0] * 60;
        sunLight.position.y = py + sunDir[1] * 60;
        sunLight.position.z = pz + sunDir[2] * 60;
      }
      // 同步更新平行光 target 跟随主角，杜绝 5km 大世界移动后阳光照射角偏斜
      if (sunLight.target?.position) {
        sunLight.target.position.x = px;
        sunLight.target.position.y = py;
        sunLight.target.position.z = pz;
        if (typeof sunLight.target.updateMatrixWorld === 'function') {
          sunLight.target.updateMatrixWorld();
        }
      }
      if (sunLight.color && typeof sunLight.color.setRGB === 'function') {
        sunLight.color.setRGB(sunColor[0], sunColor[1], sunColor[2]);
      }
      sunLight.intensity = sunIntensity;
    }

    if (hemiLight && lastLightSnapshot) {
      if (Array.isArray(lastLightSnapshot.skyColor) && hemiLight.color && typeof hemiLight.color.setRGB === 'function') {
        hemiLight.color.setRGB(lastLightSnapshot.skyColor[0], lastLightSnapshot.skyColor[1], lastLightSnapshot.skyColor[2]);
      }
      if (Array.isArray(lastLightSnapshot.groundColor) && hemiLight.groundColor && typeof hemiLight.groundColor.setRGB === 'function') {
        hemiLight.groundColor.setRGB(lastLightSnapshot.groundColor[0], lastLightSnapshot.groundColor[1], lastLightSnapshot.groundColor[2]);
      }
      if (Number.isFinite(Number(lastLightSnapshot.ambientIntensity))) {
        hemiLight.intensity = Math.max(0.25, Number(lastLightSnapshot.ambientIntensity));
      }
    }

    // 同步全局风至物理力场系统
    const windVec = lastWeatherSnapshot?.windVector || [1, 0, 0.2];
    if (forceFieldSystem && typeof forceFieldSystem.syncWeatherWind === 'function') {
      forceFieldSystem.syncWeatherWind({
        windDirection: windVec,
        windStrength: Math.hypot(windVec[0], windVec[1], windVec[2]) || 2.0,
      });
    }

    // 同步 FT_PBR 湿润/积雪/风参数至所有登记材质
    const wet = lastWeatherSnapshot?.wetness ?? 0;
    const snow = lastWeatherSnapshot?.snowCoverage ?? 0;
    for (let i = 0; i < targetPbrMaterials.length; i += 1) {
      const m = targetPbrMaterials[i];
      if (!m) continue;
      if (m.uniforms) {
        if (m.uniforms.uWeatherWetness) m.uniforms.uWeatherWetness.value = wet;
        if (m.uniforms.uWeatherSnow) m.uniforms.uWeatherSnow.value = snow;
      }
      if (m.userData) {
        m.userData.ftWeatherWetness = wet;
        m.userData.ftWeatherSnow = snow;
      }
    }

    return {
      dayTime: lastLightSnapshot,
      weather: lastWeatherSnapshot,
      csm: lastCsmResult,
      sunDirection: sunDir,
      textureUnitsUsed: DAYTIME_WEATHER_TEXTURE_UNITS.TOTAL,
    };
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    if (typeof csmShadowSystem.applyOriginShift === 'function') csmShadowSystem.applyOriginShift(dx, dy, dz);
    if (sunLight?.position) {
      sunLight.position.x += dx; sunLight.position.y += dy; sunLight.position.z += dz;
    }
    if (sunLight?.target?.position) {
      sunLight.target.position.x += dx; sunLight.target.position.y += dy; sunLight.target.position.z += dz;
    }
  }

  function getMemoryBytes() {
    return 0;
  }

  function getDiagnostics() {
    return {
      adapterName: 'ThreeDayTimeWeatherAdapter',
      backendName: adapter?.backendName || 'headless-no-light',
      textureUnitsUsed: DAYTIME_WEATHER_TEXTURE_UNITS.TOTAL,
      dayTime: typeof dayTimeSystem.getDiagnostics === 'function' ? dayTimeSystem.getDiagnostics() : null,
      weather: typeof weatherSystem.getDiagnostics === 'function' ? weatherSystem.getDiagnostics() : null,
      csmStaticDrawCalls: lastCsmResult?.staticDrawCalls ?? 0,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    if (sunLight && scene && typeof scene.remove === 'function') {
      scene.remove(sunLight);
      if (sunLight.target) scene.remove(sunLight.target);
    }
    if (hemiLight && scene && typeof scene.remove === 'function') scene.remove(hemiLight);
    if (sunLight) adapter?.disposeResource?.(sunLight);
    if (hemiLight) adapter?.disposeResource?.(hemiLight);
    if (typeof csmShadowSystem.dispose === 'function') csmShadowSystem.dispose();
    sunLight = null;
    hemiLight = null;
    disposed = true;
  }

  return {
    dayTimeSystem,
    weatherSystem,
    csmShadowSystem,
    get sunLight() { return sunLight; },
    get hemiLight() { return hemiLight; },
    getTextureUnitCount: () => DAYTIME_WEATHER_TEXTURE_UNITS.TOTAL,
    setTimeOfDay,
    setWeather,
    update,
    applyOriginShift,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}
export const createDayTimeWeatherBackendAdapter = createThreeDayTimeWeatherAdapter;
