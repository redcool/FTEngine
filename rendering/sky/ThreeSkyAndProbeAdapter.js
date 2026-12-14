// ThreeSkyAndProbeAdapter.js — 天空云与 IBL/SH 环境探针 Three.js 开箱即用适配层（FTEngine v0.1.0.0 Stage R1 深度对齐）。
// 践行 8 号文档设计哲学：职责正交切块、命名见名知意、零 DOM 依赖、零开发期编辑器依赖；
// 修复 Three.js WebGL2 GLSL3 穹顶着色器内置 attribute/uniform 对齐，并直连 EnvironmentProbeSystem.evaluateEnvironmentAt。

import {
  CLOUD_NOISE_TIERS,
  DEFAULT_CLOUD_DOME_PROJECTION,
  GLSL300_PROCEDURAL_SKY_FRAG,
  GLSL300_PROCEDURAL_SKY_VERT,
  buildProceduralCloudNoise3D,
  createProceduralSkyAndClouds,
} from './ProceduralSkyAndClouds.js';
import { createEnvironmentProbeSystem } from './EnvironmentProbeSystem.js';

export const SKY_AND_PROBE_TEXTURE_UNITS = Object.freeze({
  CLOUD_NOISE_3D: 1,
  GLOBAL_IBL: 1,
  LOCAL_IBL_MAX: 2,
  TOTAL: 4,
});

// 将纯 WebGL2 GLSL300 源码转为 Three.js ShaderMaterial(glslVersion: GLSL3) 100% 原生可编译版本（零重定义 #version、原生 position / modelViewMatrix / projectionMatrix）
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

/**
 * 一键创建天空散射、1-Tap 3D 远景云与统一 IBL+SH 环境探针的 Three.js 运行期适配器。
 */
export function createThreeSkyAndProbeAdapter({
  THREE = null,
  scene = null,
  skyOptions = {},
  probeOptions = {},
  sphereFogSystem = null,
  cloudResolution = null,
  skyRadiusMeters = 420,
} = {}) {
  const skySystem = createProceduralSkyAndClouds(skyOptions);
  const probeSystem = createEnvironmentProbeSystem(probeOptions);
  const initialCloudRes = cloudResolution ?? skyOptions?.cloudNoiseResolution ?? CLOUD_NOISE_TIERS.PC_64;
  let cloudNoiseVolume = buildProceduralCloudNoise3D(initialCloudRes, { useCache: true });

  let skyMesh = null;
  let skyGeometry = null;
  let skyMaterial = null;
  let cloudTexture3D = null;
  let disposed = false;
  let elapsedCloudTime = 0;
  let lastHorizonColor = [0.68, 0.78, 0.88];
  let lastEvaluatedProbe = null;

  const initUniforms = typeof skySystem.getShaderUniforms === 'function' ? skySystem.getShaderUniforms() : null;

  // 若传入 Three.js 命名空间，立即装配开箱即用的穹顶网格与 3D 云噪声纹理（对齐 GLSL3 与全部 uniform）
  if (THREE && typeof THREE.SphereGeometry === 'function') {
    if (typeof THREE.Data3DTexture === 'function') {
      const res = cloudNoiseVolume.resolution;
      cloudTexture3D = new THREE.Data3DTexture(cloudNoiseVolume.data, res, res, res);
      cloudTexture3D.format = THREE.RGBAFormat;
      cloudTexture3D.type = THREE.UnsignedByteType;
      cloudTexture3D.minFilter = THREE.LinearFilter;
      cloudTexture3D.magFilter = THREE.LinearFilter;
      cloudTexture3D.wrapS = THREE.RepeatWrapping;
      cloudTexture3D.wrapT = THREE.RepeatWrapping;
      cloudTexture3D.wrapR = THREE.RepeatWrapping;
      cloudTexture3D.needsUpdate = true;
    }

    skyGeometry = new THREE.SphereGeometry(skyRadiusMeters, 32, 16);
    if (typeof THREE.ShaderMaterial === 'function' || typeof THREE.RawShaderMaterial === 'function') {
      const MatCtor = THREE.ShaderMaterial || THREE.RawShaderMaterial;
      const matOpts = {
        vertexShader: THREE_GLSL3_PROCEDURAL_SKY_VERT,
        fragmentShader: THREE_GLSL3_PROCEDURAL_SKY_FRAG,
        side: THREE.BackSide,
        depthWrite: false,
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
      if (THREE.GLSL3) {
        matOpts.glslVersion = THREE.GLSL3;
      }
      skyMaterial = new MatCtor(matOpts);
    }
    if (typeof THREE.Mesh === 'function' && skyMaterial) {
      skyMesh = new THREE.Mesh(skyGeometry, skyMaterial);
      skyMesh.name = 'FtProceduralSkyDome';
      skyMesh.frustumCulled = false;
      skyMesh.renderOrder = -1000;
      if (scene && typeof scene.add === 'function') {
        scene.add(skyMesh);
      }
    }
  }

  function update(deltaSeconds = 1 / 60, {
    cameraPosition = [0, 2, 0],
    playerPosition = [0, 1, 0],
    normal = [0, 1, 0],
    viewDir = [0, 0.3, 1],
    roughness = 0.4,
    sunDirection = null,
    cloudCoverage = null,
    isInterior = false,
  } = {}) {
    if (disposed) return null;

    const dt = Math.max(0, Number(deltaSeconds) || 0);
    elapsedCloudTime += dt;

    if (sunDirection && typeof skySystem.setSunDirection === 'function') {
      skySystem.setSunDirection(sunDirection);
    }
    if (Number.isFinite(Number(cloudCoverage)) && typeof skySystem.setCloudParams === 'function') {
      skySystem.setCloudParams({ coverage: Number(cloudCoverage) });
    }

    const skyState = typeof skySystem.update === 'function'
      ? skySystem.update(dt)
      : (typeof skySystem.getDiagnostics === 'function' ? skySystem.getDiagnostics() : {});

    // 穹顶紧随相机平移，杜绝远距离穿出天空球
    if (skyMesh && skyMesh.position) {
      skyMesh.position.x = cameraPosition[0] || 0;
      skyMesh.position.y = cameraPosition[1] || 0;
      skyMesh.position.z = cameraPosition[2] || 0;
    }

    if (skyState?.horizonColor) {
      lastHorizonColor = [...skyState.horizonColor];
      if (sphereFogSystem && typeof sphereFogSystem.syncHorizonColor === 'function') {
        sphereFogSystem.syncHorizonColor(lastHorizonColor);
      }
    }

    if (skyMaterial?.uniforms) {
      const latestUniforms = typeof skySystem.getShaderUniforms === 'function' ? skySystem.getShaderUniforms() : null;
      if (latestUniforms) {
        for (const [k, v] of Object.entries(latestUniforms)) {
          const slot = skyMaterial.uniforms[k];
          if (!slot) continue;
          if (Array.isArray(v) && Array.isArray(slot.value) && slot.value.length === v.length) {
            // 原地写入避免每帧分配新数组（零 GC）
            for (let i = 0; i < v.length; i += 1) slot.value[i] = v[i];
          } else {
            slot.value = Array.isArray(v) ? [...v] : v;
          }
        }
      } else {
        if (sunDirection && skyMaterial.uniforms.uSunDir) {
          if (Array.isArray(skyMaterial.uniforms.uSunDir.value) && skyMaterial.uniforms.uSunDir.value.length >= 3) {
            skyMaterial.uniforms.uSunDir.value[0] = sunDirection[0];
            skyMaterial.uniforms.uSunDir.value[1] = sunDirection[1];
            skyMaterial.uniforms.uSunDir.value[2] = sunDirection[2];
          } else {
            skyMaterial.uniforms.uSunDir.value = [...sunDirection];
          }
        }
        if (skyMaterial.uniforms.uCloudScroll && Array.isArray(skyMaterial.uniforms.uCloudScroll.value)) {
          skyMaterial.uniforms.uCloudScroll.value[0] = elapsedCloudTime * 0.015;
          skyMaterial.uniforms.uCloudScroll.value[2] = elapsedCloudTime * 0.008;
        }
      }
    }

    // 精确调用 EnvironmentProbeSystem.evaluateEnvironmentAt（不再调用不存在的 evaluateAtPosition）
    const worldPos = Array.isArray(playerPosition)
      ? playerPosition
      : [playerPosition?.x || 0, playerPosition?.y || 1, playerPosition?.z || 0];
    lastEvaluatedProbe = typeof probeSystem.evaluateEnvironmentAt === 'function'
      ? probeSystem.evaluateEnvironmentAt({
        worldPos,
        normal,
        viewDir,
        roughness,
        lanternBoost: isInterior ? 0.35 : 0.0,
      })
      : null;

    return {
      skyState,
      horizonColor: lastHorizonColor,
      probeBlend: lastEvaluatedProbe,
      textureUnitsUsed: SKY_AND_PROBE_TEXTURE_UNITS.TOTAL,
    };
  }

  function applyOriginShift(dx, dy, dz) {
    if (disposed) return;
    if (typeof skySystem.applyOriginShift === 'function') skySystem.applyOriginShift(dx, dy, dz);
    if (typeof probeSystem.applyOriginShift === 'function') probeSystem.applyOriginShift(dx, dy, dz);
    if (skyMesh && skyMesh.position) {
      skyMesh.position.x += dx;
      skyMesh.position.y += dy;
      skyMesh.position.z += dz;
    }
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
      cloudTexture3D.format = THREE.RGBAFormat;
      cloudTexture3D.type = THREE.UnsignedByteType;
      cloudTexture3D.minFilter = THREE.LinearFilter;
      cloudTexture3D.magFilter = THREE.LinearFilter;
      cloudTexture3D.wrapS = THREE.RepeatWrapping;
      cloudTexture3D.wrapT = THREE.RepeatWrapping;
      cloudTexture3D.wrapR = THREE.RepeatWrapping;
      cloudTexture3D.needsUpdate = true;
      if (skyMaterial?.uniforms?.uCloudNoise3D) skyMaterial.uniforms.uCloudNoise3D.value = cloudTexture3D;
      if (prevTex && typeof prevTex.dispose === 'function') prevTex.dispose();
    }
    return cloudNoiseVolume.resolution;
  }

  function setShMode(mode) {
    if (typeof probeSystem.setShMode === 'function') {
      return probeSystem.setShMode(mode);
    }
    return mode;
  }

  function getMemoryBytes() {
    const cloudBytes = cloudNoiseVolume?.data?.byteLength || 0;
    const probeDiag = typeof probeSystem.getDiagnostics === 'function' ? probeSystem.getDiagnostics() : null;
    const probeBytes = probeDiag ? (probeDiag.pmremMemBytes ?? probeDiag.vramBytes ?? 0) : 0;
    return cloudBytes + probeBytes;
  }

  function getDiagnostics() {
    return {
      adapterName: 'ThreeSkyAndProbeAdapter',
      textureUnitsUsed: SKY_AND_PROBE_TEXTURE_UNITS.TOTAL,
      cloudNoiseResolution: cloudNoiseVolume.resolution,
      hasThreeMesh: Boolean(skyMesh),
      hasGlsl3AlignedUniforms: Boolean(!skyMaterial || (skyMaterial.uniforms?.uSunDir && skyMaterial.uniforms?.uCloudDomeScale && skyMaterial.uniforms?.uCloudScroll)),
      horizonColor: [...lastHorizonColor],
      probeSummary: typeof probeSystem.getDiagnostics === 'function' ? probeSystem.getDiagnostics() : null,
      lastEvaluatedProbe,
      memoryBytes: getMemoryBytes(),
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    if (skyMesh && scene && typeof scene.remove === 'function') scene.remove(skyMesh);
    if (skyGeometry && typeof skyGeometry.dispose === 'function') skyGeometry.dispose();
    if (skyMaterial && typeof skyMaterial.dispose === 'function') skyMaterial.dispose();
    if (cloudTexture3D && typeof cloudTexture3D.dispose === 'function') cloudTexture3D.dispose();
    if (typeof probeSystem.dispose === 'function') probeSystem.dispose();
    if (typeof skySystem.dispose === 'function') skySystem.dispose();
    skyMesh = null;
    skyGeometry = null;
    skyMaterial = null;
    cloudTexture3D = null;
    disposed = true;
  }

  return {
    skySystem,
    probeSystem,
    get cloudNoiseVolume() { return cloudNoiseVolume; },
    get skyMesh() { return skyMesh; },
    get skyMaterial() { return skyMaterial; },
    getTextureUnitCount: () => SKY_AND_PROBE_TEXTURE_UNITS.TOTAL,
    setCloudResolution,
    setShMode,
    update,
    applyOriginShift,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}
