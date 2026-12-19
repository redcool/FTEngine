// ProceduralSkyAndClouds.js — Phase G1 独立运行期过程天空与 1-Tap 3D 远景云主调度器（FTEngine v0.3.4.0 · SPEC-ENG-KISS-001 <= 450L）。
// 100% 保留原有公共导出（Shaders 与 Math/3D Noise 拆为无耦合纯子单元）。

import {
  GLSL300_PROCEDURAL_SKY_VERT,
  GLSL300_PROCEDURAL_SKY_FRAG,
  WGSL_PROCEDURAL_SKY_SHADER,
} from './ProceduralSkyShaders.js';
import {
  SKY_SCATTER_TIERS,
  CLOUD_NOISE_TIERS,
  DEFAULT_CLOUD_DOME_PROJECTION,
  DEFAULT_SKY_AND_CLOUDS_CONFIG,
  clampSky,
  clampSky01,
  sanitizeSkyFinite,
  smoothstepSky,
  lerpSkyScalar,
  normalizeSky3,
  evaluateAtmosphereScale,
  evaluateHenyeyGreenstein,
  evaluateCelestialDiskAtten,
  projectCloudDomePosition,
  buildProceduralCloudNoise3D,
  sampleProceduralCloudNoise3D,
  computeSkyVertexScatterInto,
} from './ProceduralSkyMathAndNoise.js';

export {
  SKY_SCATTER_TIERS,
  CLOUD_NOISE_TIERS,
  DEFAULT_CLOUD_DOME_PROJECTION,
  DEFAULT_SKY_AND_CLOUDS_CONFIG,
  evaluateAtmosphereScale,
  evaluateHenyeyGreenstein,
  evaluateCelestialDiskAtten,
  projectCloudDomePosition,
  buildProceduralCloudNoise3D,
  sampleProceduralCloudNoise3D,
  GLSL300_PROCEDURAL_SKY_VERT,
  GLSL300_PROCEDURAL_SKY_FRAG,
  WGSL_PROCEDURAL_SKY_SHADER,
};

const SKY_GROUND_THRESHOLD = 0.02;

const WEATHER_CLOUD_MODIFIERS = Object.freeze({
  clear: { distMin: 0.34, distMax: 0.68, intensity: 0.88, minColor: [0.46, 0.56, 0.70], maxColor: [1.0, 0.98, 0.94] },
  wind: { distMin: 0.28, distMax: 0.60, intensity: 1.0, minColor: [0.54, 0.48, 0.40], maxColor: [0.96, 0.88, 0.74] },
  snow: { distMin: 0.16, distMax: 0.46, intensity: 1.05, minColor: [0.58, 0.64, 0.72], maxColor: [0.90, 0.94, 0.98] },
  rain: { distMin: 0.12, distMax: 0.40, intensity: 1.15, minColor: [0.22, 0.26, 0.32], maxColor: [0.58, 0.64, 0.70] },
  thunder: { distMin: 0.08, distMax: 0.34, intensity: 1.25, minColor: [0.14, 0.16, 0.22], maxColor: [0.44, 0.48, 0.56] },
});

/**
 * 创建独立运行期过程天空与 1-Tap 3D 远景云控制器。
 */
export function createProceduralSkyAndClouds(options = {}) {
  const cfg = {
    scatterTier: options.scatterTier === SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP
      ? SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP
      : SKY_SCATTER_TIERS.HIGH_DUAL_SAMPLE,
    cloudNoiseResolution: options.cloudNoiseResolution >= 64
      ? CLOUD_NOISE_TIERS.PC_64
      : CLOUD_NOISE_TIERS.MOBILE_32,
    atmosphereThickness: clampSky(sanitizeSkyFinite(options.atmosphereThickness, DEFAULT_SKY_AND_CLOUDS_CONFIG.atmosphereThickness), 0.05, 5.0),
    skyTint: Array.isArray(options.skyTint) ? [...options.skyTint] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.skyTint],
    groundColor: Array.isArray(options.groundColor) ? [...options.groundColor] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.groundColor],
    exposure: clampSky(sanitizeSkyFinite(options.exposure, DEFAULT_SKY_AND_CLOUDS_CONFIG.exposure), 0.1, 8.0),
    sunSizeRange: Array.isArray(options.sunSizeRange) ? [...options.sunSizeRange] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.sunSizeRange],
    moonSizeRange: Array.isArray(options.moonSizeRange) ? [...options.moonSizeRange] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.moonSizeRange],
    cloudEnabled: options.cloudEnabled !== false,
    domeProjection: Array.isArray(options.domeProjection)
      ? [clampSky(sanitizeSkyFinite(options.domeProjection[0], 0.032), 0.004, 0.5), clampSky(sanitizeSkyFinite(options.domeProjection[1], 0.06), 0.005, 0.5)]
      : [...DEFAULT_CLOUD_DOME_PROJECTION],
    cloudScale: clampSky(sanitizeSkyFinite(options.cloudScale, DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudScale), 0.05, 4.0),
    cloudSpeed: clampSky(sanitizeSkyFinite(options.cloudSpeed, DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudSpeed), 0, 2.0),
    cloudDistribution: Array.isArray(options.cloudDistribution) ? [...options.cloudDistribution] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudDistribution],
    cloudIntensity: clampSky(sanitizeSkyFinite(options.cloudIntensity, DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudIntensity), 0, 2.5),
    cloudDisappearHeight: clampSky(sanitizeSkyFinite(options.cloudDisappearHeight, DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudDisappearHeight), -0.2, 0.5),
    cloudMaxColor: Array.isArray(options.cloudMaxColor) ? [...options.cloudMaxColor] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudMaxColor],
    cloudMinColor: Array.isArray(options.cloudMinColor) ? [...options.cloudMinColor] : [...DEFAULT_SKY_AND_CLOUDS_CONFIG.cloudMinColor],
    silverLiningStrength: clampSky(sanitizeSkyFinite(options.silverLiningStrength, DEFAULT_SKY_AND_CLOUDS_CONFIG.silverLiningStrength), 0, 1.5),
  };

  let cloudNoiseVolume = buildProceduralCloudNoise3D(cfg.cloudNoiseResolution);
  let disposed = false;
  let elapsedSec = 0;

  const sunDir = [0.45, 0.72, 0.52];
  normalizeSky3(sunDir[0], sunDir[1], sunDir[2], sunDir);
  const sunColor = [1.0, 0.96, 0.88];
  const windDir = [1.0, 0.0, 0.2];
  let windStrength = 1.0;
  const cloudScroll = [0, 0, 0];
  const originOffset = { x: 0, y: 0, z: 0 };
  const horizonColor = [0.48, 0.58, 0.70];
  const scratchRay = [0, 1, 0];
  const scratchDome = [0, 0, 0];
  const scratchNoise = [0, 0, 0, 0];
  const scratchSkyCol = [0, 0, 0];
  const scratchGroundCol = [0, 0, 0];
  const scratchSunCol = [0, 0, 0];
  const scratchNegSun = [0, 0, 0];

  function evaluateSkyAndCloudAtDirection(dirX, dirY, dirZ, { includeClouds = cfg.cloudEnabled } = {}) {
    normalizeSky3(dirX, dirY, dirZ, scratchRay);
    computeSkyVertexScatterInto(cfg, sunDir, sunColor, scratchRay, scratchSkyCol, scratchGroundCol, scratchSunCol);
    const t = clampSky01(scratchRay[1] / SKY_GROUND_THRESHOLD);
    let r = lerpSkyScalar(scratchGroundCol[0], scratchSkyCol[0], t);
    let g = lerpSkyScalar(scratchGroundCol[1], scratchSkyCol[1], t);
    let b = lerpSkyScalar(scratchGroundCol[2], scratchSkyCol[2], t);

    let sunDisk = 0;
    let moonDisk = 0;
    let cloudAlpha = 0;
    let cloudTextureTaps = 0;

    if (scratchRay[1] > 0) {
      sunDisk = evaluateCelestialDiskAtten(sunDir, scratchRay, cfg.sunSizeRange[0], cfg.sunSizeRange[1]);
      scratchNegSun[0] = -sunDir[0]; scratchNegSun[1] = -sunDir[1]; scratchNegSun[2] = -sunDir[2];
      moonDisk = evaluateCelestialDiskAtten(scratchNegSun, scratchRay, cfg.moonSizeRange[0], cfg.moonSizeRange[1]);
      r += scratchSunCol[0] * sunDisk + 0.68 * moonDisk * 0.85;
      g += scratchSunCol[1] * sunDisk + 0.78 * moonDisk * 0.85;
      b += scratchSunCol[2] * sunDisk + 0.96 * moonDisk * 0.85;

      if (includeClouds && !disposed) {
        projectCloudDomePosition(scratchRay, cfg.domeProjection, scratchDome);
        sampleProceduralCloudNoise3D(
          cloudNoiseVolume,
          scratchDome[0] * cfg.cloudScale + cloudScroll[0],
          scratchDome[1] * cfg.cloudScale + cloudScroll[1],
          scratchDome[2] * cfg.cloudScale + cloudScroll[2],
          scratchNoise
        );
        cloudTextureTaps = 1;
        const upAtten = Math.max(0.08, clampSky01(sunDir[1]));
        const shapeAtten = clampSky((1 - scratchNoise[1]) * 0.45 + (1 - scratchNoise[2]) * 0.85, 0.15, 1.0);
        const rawCloud = smoothstepSky(cfg.cloudDistribution[0], cfg.cloudDistribution[1], 1 - scratchNoise[0]) * cfg.cloudIntensity;
        const horizonFade = smoothstepSky(0, 0.22, scratchRay[1] - cfg.cloudDisappearHeight);
        cloudAlpha = clampSky(rawCloud * horizonFade * shapeAtten, 0, 0.92);

        const dotL = clampSky01(sunDir[0] * scratchRay[0] + sunDir[1] * scratchRay[1] + sunDir[2] * scratchRay[2]);
        const silver = Math.pow(dotL, 8) * cfg.silverLiningStrength * upAtten;
        const litT = clampSky01(shapeAtten * upAtten + 0.2);
        const cr = lerpSkyScalar(cfg.cloudMinColor[0], cfg.cloudMaxColor[0], litT) + scratchSunCol[0] * silver * 0.12;
        const cg = lerpSkyScalar(cfg.cloudMinColor[1], cfg.cloudMaxColor[1], litT) + scratchSunCol[1] * silver * 0.12;
        const cb = lerpSkyScalar(cfg.cloudMinColor[2], cfg.cloudMaxColor[2], litT) + scratchSunCol[2] * silver * 0.12;

        r = lerpSkyScalar(r, cr, cloudAlpha);
        g = lerpSkyScalar(g, cg, cloudAlpha);
        b = lerpSkyScalar(b, cb, cloudAlpha);
      }
    }

    return {
      color: [Number(r.toFixed(5)), Number(g.toFixed(5)), Number(b.toFixed(5))],
      sunDisk: Number(sunDisk.toFixed(5)),
      moonDisk: Number(moonDisk.toFixed(5)),
      cloudAlpha: Number(cloudAlpha.toFixed(5)),
      cloudTextureTaps,
    };
  }

  function recomputeHorizonColor() {
    const samples = [
      evaluateSkyAndCloudAtDirection(1, 0.04, 0, { includeClouds: false }).color,
      evaluateSkyAndCloudAtDirection(-1, 0.04, 0, { includeClouds: false }).color,
      evaluateSkyAndCloudAtDirection(0, 0.04, 1, { includeClouds: false }).color,
      evaluateSkyAndCloudAtDirection(0, 0.04, -1, { includeClouds: false }).color,
    ];
    for (let c = 0; c < 3; c += 1) {
      horizonColor[c] = clampSky((samples[0][c] + samples[1][c] + samples[2][c] + samples[3][c]) * 0.25, 0.02, 1.5);
    }
    return horizonColor;
  }

  function setSunState({ direction = null, color = null, exposure = null } = {}) {
    if (Array.isArray(direction) && direction.length >= 3) normalizeSky3(direction[0], direction[1], direction[2], sunDir);
    else if (direction && typeof direction === 'object') normalizeSky3(direction.x, direction.y, direction.z, sunDir);
    if (Array.isArray(color) && color.length >= 3) {
      sunColor[0] = clampSky(sanitizeSkyFinite(color[0], 1), 0, 4);
      sunColor[1] = clampSky(sanitizeSkyFinite(color[1], 1), 0, 4);
      sunColor[2] = clampSky(sanitizeSkyFinite(color[2], 1), 0, 4);
    }
    if (exposure !== null && exposure !== undefined) cfg.exposure = clampSky(sanitizeSkyFinite(exposure, cfg.exposure), 0.1, 8.0);
    recomputeHorizonColor();
  }

  function setScatterTier(tier) {
    cfg.scatterTier = tier === SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP
      ? SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP
      : SKY_SCATTER_TIERS.HIGH_DUAL_SAMPLE;
    recomputeHorizonColor();
    return cfg.scatterTier;
  }

  function applySkyAndCloudsPreset(skyPreset = {}) {
    if (!skyPreset || typeof skyPreset !== 'object') return;
    if (skyPreset.atmosphereThickness !== undefined) {
      cfg.atmosphereThickness = clampSky(sanitizeSkyFinite(skyPreset.atmosphereThickness, cfg.atmosphereThickness), 0.05, 5.0);
    }
    if (skyPreset.exposure !== undefined) cfg.exposure = clampSky(sanitizeSkyFinite(skyPreset.exposure, cfg.exposure), 0.1, 8.0);
    if (Array.isArray(skyPreset.skyTint) && skyPreset.skyTint.length >= 3) cfg.skyTint = [...skyPreset.skyTint];
    if (Array.isArray(skyPreset.groundColor) && skyPreset.groundColor.length >= 3) cfg.groundColor = [...skyPreset.groundColor];
    if (Array.isArray(skyPreset.domeProjection) && skyPreset.domeProjection.length >= 2) {
      cfg.domeProjection = [
        clampSky(sanitizeSkyFinite(skyPreset.domeProjection[0], 0.032), 0.004, 0.5),
        clampSky(sanitizeSkyFinite(skyPreset.domeProjection[1], 0.06), 0.005, 0.5),
      ];
    }
    if (Array.isArray(skyPreset.cloudDistribution) && skyPreset.cloudDistribution.length >= 2) {
      cfg.cloudDistribution = [...skyPreset.cloudDistribution];
    }
    if (skyPreset.cloudIntensity !== undefined) {
      cfg.cloudIntensity = clampSky(sanitizeSkyFinite(skyPreset.cloudIntensity, cfg.cloudIntensity), 0, 2.5);
    }
    recomputeHorizonColor();
  }

  function syncFromDayTime(dayTimeFrameOrSystem) {
    const frame = typeof dayTimeFrameOrSystem?.getFrameState === 'function'
      ? dayTimeFrameOrSystem.getFrameState()
      : dayTimeFrameOrSystem;
    if (!frame || typeof frame !== 'object') return horizonColor;
    const isNight = frame.anchorId === 'night' || (Number.isFinite(frame.hour) && (frame.hour < 4.8 || frame.hour >= 20.0));
    const rawDir = frame.sunDirection || [0.45, 0.72, 0.52];
    const dir = isNight ? [rawDir[0], -Math.abs(rawDir[1] || 0.35), rawDir[2]] : [rawDir[0], rawDir[1], rawDir[2]];
    setSunState({
      direction: dir,
      color: frame.sunColor || sunColor,
      exposure: frame.skyExposure ?? (isNight ? 0.52 : clampSky(0.75 + (frame.sunIntensity ?? 1.0) * 0.42, 0.45, 2.2)),
    });
    if (frame.skyAndClouds) applySkyAndCloudsPreset(frame.skyAndClouds);
    return horizonColor;
  }

  function syncFromWeather(weatherFrameOrSystem) {
    const frame = typeof weatherFrameOrSystem?.getFrameState === 'function'
      ? weatherFrameOrSystem.getFrameState()
      : weatherFrameOrSystem;
    if (!frame || typeof frame !== 'object') return cfg;
    if (Array.isArray(frame.windDir) && frame.windDir.length >= 3) normalizeSky3(frame.windDir[0], 0, frame.windDir[2], windDir);
    else if (frame.wind && Array.isArray(frame.wind.dir)) normalizeSky3(frame.wind.dir[0], 0, frame.wind.dir[2], windDir);
    windStrength = Math.max(0, sanitizeSkyFinite(frame.windStrength ?? frame.wind?.strength, 1.0));
    const stateName = String(frame.currentState || frame.activeState || 'clear').toLowerCase();
    const mod = WEATHER_CLOUD_MODIFIERS[stateName] || WEATHER_CLOUD_MODIFIERS.clear;
    cfg.cloudDistribution[0] = mod.distMin;
    cfg.cloudDistribution[1] = mod.distMax;
    cfg.cloudIntensity = mod.intensity;
    cfg.cloudMinColor = [...mod.minColor];
    cfg.cloudMaxColor = [...mod.maxColor];
    return cfg;
  }

  function syncHorizonToSphereFog(sphereFogSystem, zoneId = 0) {
    recomputeHorizonColor();
    if (!sphereFogSystem) return [...horizonColor];
    const nextFar = [...horizonColor];
    const nextNear = [
      clampSky(horizonColor[0] * 1.06, 0, 1.4),
      clampSky(horizonColor[1] * 1.04, 0, 1.4),
      clampSky(horizonColor[2] * 1.02, 0, 1.4),
    ];
    if (typeof sphereFogSystem.getZone === 'function' && typeof sphereFogSystem.registerZone === 'function') {
      const existing = sphereFogSystem.getZone(zoneId);
      if (existing) sphereFogSystem.registerZone(zoneId, { ...existing, farColor: nextFar, nearColor: nextNear });
    } else if (typeof sphereFogSystem.updateZone === 'function') {
      sphereFogSystem.updateZone(zoneId, { farColor: nextFar, nearColor: nextNear });
    } else if (Array.isArray(sphereFogSystem.zones) && sphereFogSystem.zones[zoneId]) {
      sphereFogSystem.zones[zoneId].farColor = nextFar;
      sphereFogSystem.zones[zoneId].nearColor = nextNear;
    }
    return nextFar;
  }

  function step(dtSec) {
    const dt = clampSky(sanitizeSkyFinite(dtSec, 0), 0, 0.25);
    elapsedSec += dt;
    const speed = cfg.cloudSpeed * (0.45 + 0.55 * windStrength);
    cloudScroll[0] = (cloudScroll[0] + windDir[0] * speed * dt) % 1024;
    cloudScroll[2] = (cloudScroll[2] + windDir[2] * speed * dt) % 1024;
    return getDiagnostics();
  }

  function applyOriginShift(dx = 0, dy = 0, dz = 0) {
    originOffset.x += sanitizeSkyFinite(dx, 0);
    originOffset.y += sanitizeSkyFinite(dy, 0);
    originOffset.z += sanitizeSkyFinite(dz, 0);
  }

  function getUniformSnapshot() {
    return {
      sunDir: [...sunDir], sunColor: [...sunColor], skyTint: [...cfg.skyTint], groundColor: [...cfg.groundColor],
      atmosphereThickness: cfg.atmosphereThickness, exposure: cfg.exposure,
      mobileSingleStep: cfg.scatterTier === SKY_SCATTER_TIERS.MOBILE_SINGLE_STEP ? 1 : 0,
      sunSizeRange: [...cfg.sunSizeRange], moonSizeRange: [...cfg.moonSizeRange],
      domeProjection: [...cfg.domeProjection], cloudScale: cfg.cloudScale, cloudIntensity: cfg.cloudIntensity,
      cloudDistribution: [...cfg.cloudDistribution], cloudDisappearHeight: cfg.cloudDisappearHeight,
      silverLiningStrength: cfg.silverLiningStrength, cloudScroll: [...cloudScroll],
      cloudEnabled: cfg.cloudEnabled ? 1 : 0, cloudMaxColor: [...cfg.cloudMaxColor],
      cloudMinColor: [...cfg.cloudMinColor], horizonColor: [...horizonColor],
    };
  }

  function getDiagnostics() {
    return {
      scatterTier: cfg.scatterTier, cloudNoiseResolution: cfg.cloudNoiseResolution,
      cloudNoiseBytes: disposed ? 0 : cloudNoiseVolume.byteLength,
      cloudTextureTapsPerPixel: cfg.cloudEnabled ? 1 : 0,
      domeProjection: [...cfg.domeProjection],
      horizonColor: horizonColor.map((c) => Number(c.toFixed(4))),
      sunDir: sunDir.map((c) => Number(c.toFixed(4))),
      cloudScroll: cloudScroll.map((c) => Number(c.toFixed(5))),
      elapsedSec: Number(elapsedSec.toFixed(4)),
      originOffset: { ...originOffset }, disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cloudNoiseVolume = null;
  }

  recomputeHorizonColor();

  return {
    config: cfg,
    getCloudNoiseVolume: () => cloudNoiseVolume,
    getHorizonColor: () => [...horizonColor],
    setSunState, setScatterTier, applySkyAndCloudsPreset, syncFromDayTime, syncFromWeather,
    syncHorizonToSphereFog, evaluateSkyAndCloudAtDirection, step, applyOriginShift,
    getUniformSnapshot, getDiagnostics, dispose,
    shaders: {
      glsl300Vertex: GLSL300_PROCEDURAL_SKY_VERT,
      glsl300Fragment: GLSL300_PROCEDURAL_SKY_FRAG,
      wgsl: WGSL_PROCEDURAL_SKY_SHADER,
    },
  };
}

/**
 * 将天空穹顶的 uViewProjNoTranslate 矩阵同步绑定到 Mesh.onBeforeRender（零每帧 GC），
 * 确保正常游玩与 FTEditor 暂停态移动相机时，天空矩阵与写入深度的 camera 100% 同帧一致，彻底根治暂停态天空冻结撕裂。
 */
export function attachSkyDomeCameraSync(skyMesh, { uniformName = 'uViewProjNoTranslate', THREE = null } = {}) {
  if (!skyMesh || typeof skyMesh !== 'object') return () => {};
  const prevOnBeforeRender = typeof skyMesh.onBeforeRender === 'function' ? skyMesh.onBeforeRender : null;
  const viewNoTranslate = THREE && typeof THREE.Matrix4 === 'function'
    ? new THREE.Matrix4()
    : { elements: new Float32Array(16), copy(m) { if (m?.elements) this.elements.set(m.elements); return this; } };

  skyMesh.onBeforeRender = function ftSkyDomeSyncOnBeforeRender(renderer, scene, camera, geometry, material, group) {
    if (prevOnBeforeRender) prevOnBeforeRender.call(this, renderer, scene, camera, geometry, material, group);
    const uMat = this.material?.uniforms?.[uniformName]?.value;
    if (!uMat || !camera) return;
    if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld();
    if (camera.matrixWorld && camera.matrixWorldInverse && typeof camera.matrixWorldInverse.copy === 'function') {
      camera.matrixWorldInverse.copy(camera.matrixWorld);
      if (typeof camera.matrixWorldInverse.invert === 'function') camera.matrixWorldInverse.invert();
    }
    if (camera.matrixWorldInverse && typeof viewNoTranslate.copy === 'function') {
      viewNoTranslate.copy(camera.matrixWorldInverse);
      if (viewNoTranslate.elements) {
        viewNoTranslate.elements[12] = 0;
        viewNoTranslate.elements[13] = 0;
        viewNoTranslate.elements[14] = 0;
      }
      if (camera.projectionMatrix && typeof uMat.multiplyMatrices === 'function') {
        uMat.multiplyMatrices(camera.projectionMatrix, viewNoTranslate);
      }
    }
  };
  return () => {
    skyMesh.onBeforeRender = prevOnBeforeRender || (() => {});
  };
}
