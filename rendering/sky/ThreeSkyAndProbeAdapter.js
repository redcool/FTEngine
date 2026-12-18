// ThreeSkyAndProbeAdapter.js — 天空云 + 全局 Ambient Probe(SH16 默认 / SH9 热切) + 双份昼夜 PMREM Reflection Probe 真上屏适配器（FTEngine v0.6.4.0 · 决策 #89 · <= 380L）。
// 严格落实 PM-SH16-01~04：
//   1. 漫射 Ambient GI 默认走 SH16_Radiance（支持热切 SH9 / Off），零 GC 同步至 FT_PBR 共享 16×vec3 Uniform（0 额外纹理槽）；
//   2. 镜面 Reflection Probe 由 PmremReflectionProbeBaker 启动烘焙昼/夜双份常驻 PMREM 并绑定 scene.environment（白天默认 intensity=1.20，4 轮 +0/+0）；
//   3. bindToScene() 自动将旧 HemisphereLight 降权至 0（防双重叠加抬灰），可选 THREE.LightProbe 经精确基变换兜底未转 FT_PBR 材质。

import {
  CLOUD_NOISE_TIERS,
  DEFAULT_CLOUD_DOME_PROJECTION,
  GLSL300_PROCEDURAL_SKY_FRAG,
  GLSL300_PROCEDURAL_SKY_VERT,
  buildProceduralCloudNoise3D,
  createProceduralSkyAndClouds,
} from './ProceduralSkyAndClouds.js';
import { SH_MODES } from './SphericalHarmonicsCore.js';
import { createEnvironmentProbeSystem } from './EnvironmentProbeSystem.js';
import { convertFtSh9ToThreeSphericalHarmonics3, createDiurnalAndInteriorShController } from './ShThreeBridgeAndPresets.js';
import { PMREM_PROBE_DEFAULTS, createPmremReflectionProbeBaker } from './PmremReflectionProbeBaker.js';

export const SKY_AND_PROBE_TEXTURE_UNITS = Object.freeze({
  CLOUD_NOISE_3D: 1,
  GLOBAL_IBL: 1,
  LOCAL_IBL_MAX: 2,
  TOTAL: 4,
});

export const THREE_GLSL3_PROCEDURAL_SKY_VERT = GLSL300_PROCEDURAL_SKY_VERT
  .replace(/^\s*#version\s+300\s+es\s*\n?/m, '')
  .replace(/^\s*in\s+vec3\s+aPosition;\s*\n?/m, '')
  .replace(/^\s*uniform\s+mat4\s+uViewProjNoTranslate;\s*\n?/m, '')
  .replaceAll('aPosition', 'position')
  .replace(
    'vec4 clip = uViewProjNoTranslate * vec4(position, 1.0);',
    'mat4 mvNoTrans = modelViewMatrix; mvNoTrans[3] = vec4(0.0, 0.0, 0.0, 1.0); vec4 clip = projectionMatrix * mvNoTrans * vec4(position, 1.0);'
  );

export const THREE_GLSL3_PROCEDURAL_SKY_FRAG = GLSL300_PROCEDURAL_SKY_FRAG
  .replace(/^\s*#version\s+300\s+es\s*\n?/m, '');

/** 一键创建天空散射、1-Tap 3D 云与真上屏 Ambient SH16/SH9 + 双份 PMREM IBL 反射探针适配器。 */
export function createThreeSkyAndProbeAdapter({
  THREE = null,
  scene = null,
  renderer = null,
  pbrAdapter = null,
  hemisphereLight = null,
  skyOptions = {},
  probeOptions = {},
  sphereFogSystem = null,
  cloudResolution = null,
  skyRadiusMeters = 420,
  initialHour = 11.0,
  initialShMode = SH_MODES.SH16_RADIANCE,
  initialShIntensity = 1.0,
  initialIblIntensity = PMREM_PROBE_DEFAULTS.DAY_IBL_INTENSITY,
  enableThreeLightProbe = false,
  hemisphereResidualScale = 0.0,
} = {}) {
  const skySystem = createProceduralSkyAndClouds(skyOptions);
  const probeSystem = createEnvironmentProbeSystem({ ...probeOptions, shMode: initialShMode });
  const diurnalSh = createDiurnalAndInteriorShController(probeOptions);
  const pmremBaker = createPmremReflectionProbeBaker({
    THREE, renderer, scene,
    resolution: probeOptions.pmremFaceSize || PMREM_PROBE_DEFAULTS.PC_ENV_RESOLUTION,
    initialIblIntensity,
  });

  const initialCloudRes = cloudResolution ?? skyOptions?.cloudNoiseResolution ?? CLOUD_NOISE_TIERS.PC_64;
  let cloudNoiseVolume = buildProceduralCloudNoise3D(initialCloudRes, { useCache: true });

  let boundScene = scene || null;
  let boundRenderer = renderer || null;
  let boundPbrAdapter = pbrAdapter || null;
  let boundHemiLight = hemisphereLight || null;
  let boundThreeLightProbe = null;
  let ownsThreeLightProbe = false;

  let skyMesh = null;
  let skyGeometry = null;
  let skyMaterial = null;
  let cloudTexture3D = null;
  let disposed = false;
  let elapsedCloudTime = 0;
  let currentHour = Number.isFinite(Number(initialHour)) ? Number(initialHour) : 11.0;
  let currentInteriorBlend = 0.0;
  let currentShMode = initialShMode;
  let currentShIntensity = Number.isFinite(Number(initialShIntensity)) ? Number(initialShIntensity) : 1.0;
  let manualIblOverride = null;
  let appliedIblIntensity = Number.isFinite(Number(initialIblIntensity)) ? Number(initialIblIntensity) : PMREM_PROBE_DEFAULTS.DAY_IBL_INTENSITY;
  let lastHorizonColor = [0.68, 0.78, 0.88];
  let lastEvaluatedProbe = null;
  let lastDiurnalSnapshot = diurnalSh.evaluateInto(currentHour, currentInteriorBlend);

  const initUniforms = typeof skySystem.getShaderUniforms === 'function' ? skySystem.getShaderUniforms() : null;

  if (THREE && typeof THREE.SphereGeometry === 'function') {
    if (typeof THREE.Data3DTexture === 'function') {
      const res = cloudNoiseVolume.resolution;
      cloudTexture3D = new THREE.Data3DTexture(cloudNoiseVolume.data, res, res, res);
      cloudTexture3D.format = THREE.RGBAFormat; cloudTexture3D.type = THREE.UnsignedByteType;
      cloudTexture3D.minFilter = THREE.LinearFilter; cloudTexture3D.magFilter = THREE.LinearFilter;
      cloudTexture3D.wrapS = THREE.RepeatWrapping; cloudTexture3D.wrapT = THREE.RepeatWrapping; cloudTexture3D.wrapR = THREE.RepeatWrapping;
      cloudTexture3D.needsUpdate = true;
    }
    skyGeometry = new THREE.SphereGeometry(skyRadiusMeters, 32, 16);
    if (typeof THREE.ShaderMaterial === 'function' || typeof THREE.RawShaderMaterial === 'function') {
      const MatCtor = THREE.ShaderMaterial || THREE.RawShaderMaterial;
      const matOpts = {
        vertexShader: THREE_GLSL3_PROCEDURAL_SKY_VERT, fragmentShader: THREE_GLSL3_PROCEDURAL_SKY_FRAG,
        side: THREE.BackSide, depthWrite: false,
        uniforms: {
          uCloudNoise3D: { value: cloudTexture3D },
          uSunDir: { value: initUniforms?.uSunDir ? [...initUniforms.uSunDir] : [0.35, 0.75, 0.55] },
          uSunColor: { value: initUniforms?.uSunColor ? [...initUniforms.uSunColor] : [1.0, 0.96, 0.88] },
          uSkyTint: { value: initUniforms?.uSkyTint ? [...initUniforms.uSkyTint] : [0.5, 0.5, 0.5] },
          uGroundColor: { value: initUniforms?.uGroundColor ? [...initUniforms.uGroundColor] : [0.369, 0.349, 0.341] },
          uSkyAtmoParams: { value: initUniforms?.uSkyAtmoParams ? [...initUniforms.uSkyAtmoParams] : [1.0, 1.3, 0.0, 0.0] },
          uCelestialRanges: { value: initUniforms?.uCelestialRanges ? [...initUniforms.uCelestialRanges] : [0.9, 1.0, 0.996, 1.0] },
          uCloudDomeScale: { value: initUniforms?.uCloudDomeScale ? [...initUniforms.uCloudDomeScale] : [DEFAULT_CLOUD_DOME_PROJECTION[0], DEFAULT_CLOUD_DOME_PROJECTION[1], 0.42, 1.0] },
          uCloudDistHeight: { value: initUniforms?.uCloudDistHeight ? [...initUniforms.uCloudDistHeight] : [0.28, 0.62, 0.015, 0.38] },
          uCloudScroll: { value: initUniforms?.uCloudScroll ? [...initUniforms.uCloudScroll] : [0, 0, 0, 1.0] },
          uCloudMaxColor: { value: initUniforms?.uCloudMaxColor ? [...initUniforms.uCloudMaxColor] : [1.0, 0.98, 0.94] },
          uCloudMinColor: { value: initUniforms?.uCloudMinColor ? [...initUniforms.uCloudMinColor] : [0.36, 0.44, 0.56] },
        },
      };
      if (THREE.GLSL3) matOpts.glslVersion = THREE.GLSL3;
      skyMaterial = new MatCtor(matOpts);
    }
    if (typeof THREE.Mesh === 'function' && skyMaterial) {
      skyMesh = new THREE.Mesh(skyGeometry, skyMaterial);
      skyMesh.name = 'FtProceduralSkyDome'; skyMesh.frustumCulled = false; skyMesh.renderOrder = -1000;
      if (boundScene?.add) boundScene.add(skyMesh);
    }
  }

  function applyIblToTargets(nextIntensity) {
    appliedIblIntensity = Math.max(0, Math.min(2.5, Number(nextIntensity) || 0));
    pmremBaker.setIblIntensity(appliedIblIntensity);
    // PM-SH16-04：避免 scene.environmentIntensity 与 uFtIblIntensity 重复连乘；若场景原生支持 environmentIntensity 则由 scene 驱动、uFtIblIntensity 保持 1.0，否则由 uFtIblIntensity 跨版本兜底！
    const hasSceneEnvIntensity = Boolean(boundScene && 'environmentIntensity' in boundScene);
    if (hasSceneEnvIntensity) boundScene.environmentIntensity = appliedIblIntensity;
    if (boundPbrAdapter && typeof boundPbrAdapter.setIblIntensity === 'function') {
      boundPbrAdapter.setIblIntensity(hasSceneEnvIntensity ? 1.0 : appliedIblIntensity);
    }
    return appliedIblIntensity;
  }

  function pushAmbientAndReflectionState() {
    lastDiurnalSnapshot = diurnalSh.evaluateInto(currentHour, currentInteriorBlend);
    if (boundPbrAdapter && typeof boundPbrAdapter.setAmbientSh === 'function') {
      boundPbrAdapter.setAmbientSh({
        sh9: lastDiurnalSnapshot.sh9,
        sh16: lastDiurnalSnapshot.sh16,
        mode: currentShMode,
        intensity: currentShIntensity,
        enabled: true,
      });
    }
    if (boundThreeLightProbe?.sh) {
      convertFtSh9ToThreeSphericalHarmonics3(lastDiurnalSnapshot.sh9, boundThreeLightProbe.sh);
      boundThreeLightProbe.intensity = String(currentShMode).toLowerCase() === 'off' ? 0.0 : currentShIntensity;
    }
    const targetIbl = manualIblOverride !== null ? manualIblOverride : lastDiurnalSnapshot.recommendedIblIntensity;
    pmremBaker.syncWithDiurnal({ nightFactor: lastDiurnalSnapshot.nightFactor, recommendedIblIntensity: targetIbl });
    applyIblToTargets(targetIbl);
    return lastDiurnalSnapshot;
  }

  /**
   * 3 行代码一键把 SH16(默认)/SH9 Ambient Probe + 双份 PMREM Reflection Probe 绑定到 Three.js 场景与 FT_PBR。
   */
  function bindToScene({
    renderer: r = boundRenderer,
    scene: s = boundScene,
    pbrAdapter: pbr = boundPbrAdapter,
    hemisphereLight: hemi = boundHemiLight,
    hemisphereResidualScale: hemiScale = hemisphereResidualScale,
    enableThreeLightProbe: useLightProbe = enableThreeLightProbe,
    threeLightProbe = null,
  } = {}) {
    if (disposed) return null;
    if (r) boundRenderer = r;
    if (s) boundScene = s;
    if (pbr) boundPbrAdapter = pbr;
    if (hemi) boundHemiLight = hemi;

    // PM-SH16-02：自动将旧 HemisphereLight 降权（默认 0），严防与 SH16/SH9 双重叠加抬灰！
    if (boundHemiLight && typeof boundHemiLight.intensity === 'number') {
      const clampedScale = Math.max(0, Math.min(1, Number(hemiScale) || 0));
      boundHemiLight.intensity *= clampedScale;
    }

    if (threeLightProbe) {
      boundThreeLightProbe = threeLightProbe;
      ownsThreeLightProbe = false;
    } else if (useLightProbe && THREE?.LightProbe && boundScene && !boundThreeLightProbe) {
      boundThreeLightProbe = new THREE.LightProbe();
      boundThreeLightProbe.name = 'FtAmbientLightProbeFallback';
      boundScene.add?.(boundThreeLightProbe);
      ownsThreeLightProbe = true;
    }

    const bakeResult = pmremBaker.bakeDualProbes(boundRenderer, boundScene);
    pushAmbientAndReflectionState();
    return {
      bakeResult,
      shMode: currentShMode,
      shIntensity: currentShIntensity,
      iblIntensity: appliedIblIntensity,
      hasThreeLightProbe: Boolean(boundThreeLightProbe),
      hemisphereIntensityAfterBind: boundHemiLight ? boundHemiLight.intensity : null,
    };
  }

  function setTimeOfDay(hour) {
    if (Number.isFinite(Number(hour))) currentHour = ((Number(hour) % 24) + 24) % 24;
    return pushAmbientAndReflectionState();
  }

  function setInteriorBlend(blend) {
    currentInteriorBlend = Math.max(0, Math.min(1, Number(blend) || 0));
    return pushAmbientAndReflectionState();
  }

  function setShMode(mode) {
    const s = String(mode ?? '16').trim().toLowerCase();
    currentShMode = (s === 'off' || s === 'none' || s === '-1') ? 'off'
      : (s === '9' || s === 'sh9' || s === '0' || s === 'sh9_irradiance') ? SH_MODES.SH9_IRRADIANCE
      : SH_MODES.SH16_RADIANCE;
    if (currentShMode !== 'off' && typeof probeSystem.setShMode === 'function') probeSystem.setShMode(currentShMode);
    pushAmbientAndReflectionState();
    return currentShMode;
  }

  function setShIntensity(val) {
    currentShIntensity = Math.max(0, Math.min(2.5, Number(val)));
    if (!Number.isFinite(currentShIntensity)) currentShIntensity = 1.0;
    pushAmbientAndReflectionState();
    return currentShIntensity;
  }

  function setIblIntensity(val) {
    if (val === null || val === undefined || val === 'auto') {
      manualIblOverride = null;
      pushAmbientAndReflectionState();
      return appliedIblIntensity;
    }
    const clamped = Math.max(0, Math.min(2.5, Number(val)));
    manualIblOverride = Number.isFinite(clamped) ? clamped : PMREM_PROBE_DEFAULTS.DAY_IBL_INTENSITY;
    return applyIblToTargets(manualIblOverride);
  }

  function update(deltaSeconds = 1 / 60, {
    cameraPosition = [0, 2, 0], playerPosition = [0, 1, 0], normal = [0, 1, 0], viewDir = [0, 0.3, 1],
    roughness = 0.4, sunDirection = null, cloudCoverage = null, isInterior = false, hour = null, interiorBlend = null,
  } = {}) {
    if (disposed) return null;
    const dt = Math.max(0, Number(deltaSeconds) || 0);
    elapsedCloudTime += dt;
    if (sunDirection && typeof skySystem.setSunDirection === 'function') skySystem.setSunDirection(sunDirection);
    if (Number.isFinite(Number(cloudCoverage)) && typeof skySystem.setCloudParams === 'function') skySystem.setCloudParams({ coverage: Number(cloudCoverage) });

    const skyState = typeof skySystem.update === 'function' ? skySystem.update(dt) : (skySystem.getDiagnostics?.() || {});
    if (skyMesh?.position) {
      skyMesh.position.x = cameraPosition[0] || 0;
      skyMesh.position.y = cameraPosition[1] || 0;
      skyMesh.position.z = cameraPosition[2] || 0;
    }
    if (skyState?.horizonColor) {
      lastHorizonColor = [...skyState.horizonColor];
      sphereFogSystem?.syncHorizonColor?.(lastHorizonColor);
    }
    if (skyMaterial?.uniforms) {
      const latestUniforms = skySystem.getShaderUniforms?.() || null;
      if (latestUniforms) {
        for (const [k, v] of Object.entries(latestUniforms)) {
          const slot = skyMaterial.uniforms[k];
          if (!slot) continue;
          if (Array.isArray(v) && Array.isArray(slot.value) && slot.value.length === v.length) {
            for (let i = 0; i < v.length; i += 1) slot.value[i] = v[i];
          } else slot.value = Array.isArray(v) ? [...v] : v;
        }
      }
    }

    if (hour !== null && hour !== undefined && Number.isFinite(Number(hour))) currentHour = ((Number(hour) % 24) + 24) % 24;
    if (interiorBlend !== null && interiorBlend !== undefined) currentInteriorBlend = Math.max(0, Math.min(1, Number(interiorBlend) || 0));
    else if (isInterior && currentInteriorBlend === 0) currentInteriorBlend = 1.0;

    pushAmbientAndReflectionState();

    const worldPos = Array.isArray(playerPosition) ? playerPosition : [playerPosition?.x || 0, playerPosition?.y || 1, playerPosition?.z || 0];
    lastEvaluatedProbe = probeSystem.evaluateEnvironmentAt?.({ worldPos, normal, viewDir, roughness, lanternBoost: isInterior ? 0.35 : 0.0 }) || null;

    return {
      skyState, horizonColor: lastHorizonColor, probeBlend: lastEvaluatedProbe,
      diurnalSh: lastDiurnalSnapshot, shMode: currentShMode, iblIntensity: appliedIblIntensity,
      textureUnitsUsed: SKY_AND_PROBE_TEXTURE_UNITS.TOTAL,
    };
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    skySystem.applyOriginShift?.(dx, dy, dz);
    probeSystem.applyOriginShift?.(dx, dy, dz);
    if (skyMesh?.position) { skyMesh.position.x += dx; skyMesh.position.y += dy; skyMesh.position.z += dz; }
  }

  function setCloudResolution(nextRes) {
    if (disposed) return cloudNoiseVolume.resolution;
    const target = Number(nextRes) >= 64 ? CLOUD_NOISE_TIERS.PC_64 : CLOUD_NOISE_TIERS.MOBILE_32;
    if (target === cloudNoiseVolume.resolution) return target;
    cloudNoiseVolume = buildProceduralCloudNoise3D(target, { useCache: true });
    if (THREE && typeof THREE.Data3DTexture === 'function') {
      const prevTex = cloudTexture3D;
      const res = cloudNoiseVolume.resolution;
      cloudTexture3D = new THREE.Data3DTexture(cloudNoiseVolume.data, res, res, res);
      cloudTexture3D.format = THREE.RGBAFormat; cloudTexture3D.type = THREE.UnsignedByteType;
      cloudTexture3D.minFilter = THREE.LinearFilter; cloudTexture3D.magFilter = THREE.LinearFilter;
      cloudTexture3D.wrapS = THREE.RepeatWrapping; cloudTexture3D.wrapT = THREE.RepeatWrapping; cloudTexture3D.wrapR = THREE.RepeatWrapping;
      cloudTexture3D.needsUpdate = true;
      if (skyMaterial?.uniforms?.uCloudNoise3D) skyMaterial.uniforms.uCloudNoise3D.value = cloudTexture3D;
      prevTex?.dispose?.();
    }
    return cloudNoiseVolume.resolution;
  }

  function getMemoryBytes() {
    const cloudBytes = cloudNoiseVolume?.data?.byteLength || 0;
    const probeDiag = probeSystem.getDiagnostics?.() || null;
    const probeBytes = probeDiag ? (probeDiag.pmremMemBytes ?? probeDiag.vramBytes ?? 0) : 0;
    return cloudBytes + probeBytes + diurnalSh.getMemoryBytes() + pmremBaker.getEstimatedVramBytes();
  }

  function getDiagnostics() {
    return {
      adapterName: 'ThreeSkyAndProbeAdapter', textureUnitsUsed: SKY_AND_PROBE_TEXTURE_UNITS.TOTAL,
      cloudNoiseResolution: cloudNoiseVolume.resolution, hasThreeMesh: Boolean(skyMesh),
      hasGlsl3AlignedUniforms: Boolean(!skyMaterial || (skyMaterial.uniforms?.uSunDir && skyMaterial.uniforms?.uCloudDomeScale && skyMaterial.uniforms?.uCloudScroll)),
      horizonColor: [...lastHorizonColor], shMode: currentShMode, shIntensity: currentShIntensity,
      iblIntensity: appliedIblIntensity, hour: currentHour, interiorBlend: currentInteriorBlend,
      pmrem: pmremBaker.getDiagnostics(), probeSummary: probeSystem.getDiagnostics?.() || null,
      lastEvaluatedProbe, memoryBytes: getMemoryBytes(), disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    if (skyMesh && boundScene?.remove) boundScene.remove(skyMesh);
    if (ownsThreeLightProbe && boundThreeLightProbe && boundScene?.remove) boundScene.remove(boundThreeLightProbe);
    skyGeometry?.dispose?.(); skyMaterial?.dispose?.(); cloudTexture3D?.dispose?.();
    pmremBaker.dispose(); probeSystem.dispose?.(); skySystem.dispose?.();
    skyMesh = null; skyGeometry = null; skyMaterial = null; cloudTexture3D = null;
    boundThreeLightProbe = null; boundPbrAdapter = null; boundHemiLight = null;
    disposed = true;
  }

  if (boundPbrAdapter || boundRenderer) {
    bindToScene({ renderer: boundRenderer, scene: boundScene, pbrAdapter: boundPbrAdapter, hemisphereLight: boundHemiLight, enableThreeLightProbe, hemisphereResidualScale });
  }

  return {
    skySystem, probeSystem, diurnalSh, pmremBaker,
    get cloudNoiseVolume() { return cloudNoiseVolume; },
    get skyMesh() { return skyMesh; },
    get skyMaterial() { return skyMaterial; },
    getTextureUnitCount: () => SKY_AND_PROBE_TEXTURE_UNITS.TOTAL,
    bindToScene, setCloudResolution, setTimeOfDay, setInteriorBlend, setShMode, setShIntensity, setIblIntensity,
    update, applyOriginShift, getMemoryBytes, getDiagnostics, dispose,
  };
}
