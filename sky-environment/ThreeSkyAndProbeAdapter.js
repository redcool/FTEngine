// ThreeSkyAndProbeAdapter.js — 天空云与 IBL/SH 环境探针 Three.js 开箱即用适配层（FTEngine v0.0.1.32）。
// 践行 8 号文档设计哲学：职责正交切块、命名见名知意、零 DOM 依赖、零开发期编辑器依赖；
// 传入真实 THREE 实例时自动装配穹顶网格 / Data3DTexture(32³/64³) / EnvironmentProbeSystem，
// 在无头 Node 环境中同样可零异常运行全部状态同步与诊断预算校验。

import {
  CLOUD_NOISE_TIERS,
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

/**
 * 一键创建天空散射、1-Tap 3D 远景云与统一 IBL+SH 环境探针的 Three.js 运行期适配器。
 */
export function createThreeSkyAndProbeAdapter({
  THREE = null,
  scene = null,
  skyOptions = {},
  probeOptions = {},
  sphereFogSystem = null,
  cloudResolution = CLOUD_NOISE_TIERS.MOBILE_32,
  skyRadiusMeters = 420,
} = {}) {
  const skySystem = createProceduralSkyAndClouds(skyOptions);
  const probeSystem = createEnvironmentProbeSystem(probeOptions);
  const cloudNoiseVolume = buildProceduralCloudNoise3D(cloudResolution, { useCache: true });

  let skyMesh = null;
  let skyGeometry = null;
  let skyMaterial = null;
  let cloudTexture3D = null;
  let disposed = false;
  let lastHorizonColor = [0.68, 0.78, 0.88];
  let lastEvaluatedProbe = null;

  // 若传入 Three.js 命名空间，立即装配开箱即用的穹顶网格与 3D 云噪声纹理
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
    if (typeof THREE.RawShaderMaterial === 'function' || typeof THREE.ShaderMaterial === 'function') {
      const MatCtor = THREE.RawShaderMaterial || THREE.ShaderMaterial;
      skyMaterial = new MatCtor({
        vertexShader: GLSL300_PROCEDURAL_SKY_VERT,
        fragmentShader: GLSL300_PROCEDURAL_SKY_FRAG,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uCloudNoise3D: { value: cloudTexture3D },
          uSunDir: { value: [0.35, 0.75, 0.55] },
          uCloudTime: { value: 0 },
          uCloudCoverage: { value: 0.42 },
          uDomeProjection: { value: [0.032, 0.06] },
        },
      });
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
    sunDirection = null,
    cloudCoverage = null,
    isInterior = false,
  } = {}) {
    if (disposed) return null;

    if (sunDirection && typeof skySystem.setSunDirection === 'function') {
      skySystem.setSunDirection(sunDirection);
    }
    if (Number.isFinite(Number(cloudCoverage)) && typeof skySystem.setCloudParams === 'function') {
      skySystem.setCloudParams({ coverage: Number(cloudCoverage) });
    }

    const skyState = typeof skySystem.update === 'function'
      ? skySystem.update(deltaSeconds)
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
      if (skyMaterial.uniforms.uCloudTime) {
        skyMaterial.uniforms.uCloudTime.value += Math.max(0, Number(deltaSeconds) || 0);
      }
      if (sunDirection && skyMaterial.uniforms.uSunDir) {
        skyMaterial.uniforms.uSunDir.value = [...sunDirection];
      }
    }

    lastEvaluatedProbe = typeof probeSystem.evaluateAtPosition === 'function'
      ? probeSystem.evaluateAtPosition(playerPosition, { isInterior })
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

  function setShMode(mode) {
    if (typeof probeSystem.setShMode === 'function') {
      return probeSystem.setShMode(mode);
    }
    return mode;
  }

  function getMemoryBytes() {
    const cloudBytes = cloudNoiseVolume?.data?.byteLength || 0;
    const probeBytes = typeof probeSystem.getDiagnostics === 'function'
      ? (probeSystem.getDiagnostics().vramBytes || 0)
      : 0;
    return cloudBytes + probeBytes;
  }

  function getDiagnostics() {
    return {
      adapterName: 'ThreeSkyAndProbeAdapter',
      textureUnitsUsed: SKY_AND_PROBE_TEXTURE_UNITS.TOTAL,
      cloudNoiseResolution: cloudNoiseVolume.resolution,
      hasThreeMesh: Boolean(skyMesh),
      horizonColor: [...lastHorizonColor],
      probeSummary: typeof probeSystem.getDiagnostics === 'function' ? probeSystem.getDiagnostics() : null,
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
    cloudNoiseVolume,
    get skyMesh() { return skyMesh; },
    getTextureUnitCount: () => SKY_AND_PROBE_TEXTURE_UNITS.TOTAL,
    setShMode,
    update,
    applyOriginShift,
    getMemoryBytes,
    getDiagnostics,
    dispose,
  };
}
